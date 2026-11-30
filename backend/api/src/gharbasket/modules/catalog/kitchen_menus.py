"""The kitchen's own tiffin menus (spec §3.5): she creates one per date and meal, edits it while it
waits or after a send-back, and withdraws it. Each write sends the menu to the hub's review (§3.4).

Each menu owns its tiffin product (kind `tiffin`), whose tags are the skills a cook needs, derived
from the dishes (M8 §3.4); orders reference it, so it is never deleted. Nothing moves after the
menu's cut-off (21:00 IST the day before), because customers may have booked it.
"""

import uuid
from datetime import date, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from gharbasket.modules.catalog import events
from gharbasket.modules.catalog.models import Category, Product, Recipe, TiffinMenu
from gharbasket.modules.catalog.schemas import MenuNameIn
from gharbasket.modules.catalog.tiffin_review import IST, now, order_by
from gharbasket.modules.partners import api as partners_api
from gharbasket.platform import audit
from gharbasket.platform.errors import ProblemError
from gharbasket.platform.locale import SUPPORTED, localised
from gharbasket.platform.outbox import publish

PRICE_MIN, PRICE_MAX = 2_000, 100_000  # paise per portion: ₹20 to ₹1,000
HORIZON_DAYS = 14  # the capacity window (M8 §3.4)
LIST_DAYS, LIST_MAX_DAYS = 7, 31
WRITERS = ("active", "paused")  # a suspended or departed kitchen reads and withdraws only
# A kitchen skill (M8 §3.4) and the recipe rule (§3.2) every dish needs for the menu to claim it.
RULE_SKILLS = (
    ("jain", "jain_ok"),
    ("no_onion_garlic", "no_onion_garlic"),
    ("diabetic", "diabetic_ok"),
)
CATEGORY = "tiffins"
CATEGORY_NAMES = {"en": "Tiffins", "hi": "टिफ़िन", "mr": "जेवणाचे डबे"}
SHELF_LIFE_H = 6
NAME_MAX = 120  # a name made of the dishes' names


def today() -> date:
    return now().astimezone(IST).date()


def first_open_date() -> date:
    """The first date whose cut-off is still ahead: tomorrow, or the day after from 21:00 IST."""
    tomorrow = today() + timedelta(days=1)
    return tomorrow if now() < order_by(tomorrow) else tomorrow + timedelta(days=1)


def kitchen_not_found() -> ProblemError:
    return ProblemError(404, "catalog.kitchen_not_found", "You have no kitchen.")


def _not_found() -> ProblemError:
    return ProblemError(404, "catalog.menu_not_found", "No such tiffin menu.")


def _closed() -> ProblemError:
    return ProblemError(
        409, "catalog.menu_closed", "This menu is past its cut-off; customers may have booked it."
    )


async def own_kitchen(session: AsyncSession, user_id: uuid.UUID) -> partners_api.PartnerRef:
    kitchen = await partners_api.partner_for_user(session, user_id, "kitchen")
    if kitchen is None:
        raise kitchen_not_found()
    return kitchen


def _ensure_writer(kitchen: partners_api.PartnerRef) -> None:
    if kitchen.status not in WRITERS:
        raise ProblemError(
            409, "catalog.kitchen_not_active", "Your kitchen cannot offer menus right now."
        )


async def list_own(
    session: AsyncSession, partner_id: uuid.UUID, first: date, last: date
) -> list[TiffinMenu]:
    rows = await session.execute(
        select(TiffinMenu)
        .where(TiffinMenu.partner_id == partner_id, TiffinMenu.on_date.between(first, last))
        .order_by(TiffinMenu.on_date, TiffinMenu.meal)
    )
    return list(rows.scalars())


async def get_own(
    session: AsyncSession, partner_id: uuid.UUID, menu_id: uuid.UUID, *, lock: bool = False
) -> TiffinMenu:
    """Her menu; another kitchen's is a 404 like an unknown id. `lock` takes the row lock and
    reloads it, so a review decision and her write never cross (§3.4)."""
    stmt = select(TiffinMenu).where(TiffinMenu.id == menu_id, TiffinMenu.partner_id == partner_id)
    if lock:
        stmt = stmt.with_for_update().execution_options(populate_existing=True)
    menu = (await session.execute(stmt)).scalar_one_or_none()
    if menu is None:
        raise _not_found()
    return menu


async def _checked(
    session: AsyncSession,
    kitchen: partners_api.PartnerRef,
    *,
    on_date: date | None,
    recipe_ids: list[uuid.UUID],
    price_paise: int,
) -> tuple[list[Recipe], list[str]]:
    """The dishes in menu order and the product's tags, or 422 `catalog.menu_invalid` with every
    reason. `on_date` is checked only on a create (an edit keeps the date)."""
    reasons: list[str] = []
    extra: dict[str, Any] = {}
    if on_date is not None and not (
        first_open_date() <= on_date <= today() + timedelta(days=HORIZON_DAYS)
    ):
        reasons.append("date_out_of_range")
    found = await session.execute(select(Recipe).where(Recipe.id.in_(recipe_ids), Recipe.active))
    by_id = {r.id: r for r in found.scalars()}
    dishes = [by_id[rid] for rid in recipe_ids if rid in by_id]
    if len(dishes) != len(recipe_ids):
        reasons.append("recipe_inactive")
    if not PRICE_MIN <= price_paise <= PRICE_MAX:
        reasons.append("price_invalid")
    skills = set(await partners_api.kitchen_skills(session, kitchen.id) or [])
    diet = "egg" if any(d.diet == "egg" for d in dishes) else "veg"
    if diet not in skills:
        reasons.append("skills_missing")
        extra["skills"] = [diet]
    if reasons:
        raise ProblemError(
            422,
            "catalog.menu_invalid",
            "The menu cannot be offered as it is.",
            extra={"reasons": reasons, **extra},
        )
    tags = [diet] + [
        skill
        for skill, rule in RULE_SKILLS
        if skill in skills and all(d.rules.get(rule, False) for d in dishes)
    ]
    if all(d.rules.get("fasting_ok", False) for d in dishes):
        tags.append("fasting_ok")
    return dishes, tags


def _names(name: MenuNameIn | None, dishes: list[Recipe]) -> dict[str, str]:
    """The given name (hi and mr default to en), or the dishes' names joined, per language."""
    if name is not None:
        return {"en": name.en, "hi": name.hi or name.en, "mr": name.mr or name.en}
    return {
        lang: ", ".join(localised(d.names, lang) for d in dishes)[:NAME_MAX] for lang in SUPPORTED
    }


async def _category_id(session: AsyncSession) -> uuid.UUID:
    """The `tiffins` category, made on first use."""
    await session.execute(
        insert(Category)
        .values(slug=CATEGORY, names=CATEGORY_NAMES, sort_order=100)
        .on_conflict_do_nothing(index_elements=["slug"])
    )
    found = await session.execute(select(Category.id).where(Category.slug == CATEGORY))
    return found.scalar_one()


async def _record(
    session: AsyncSession,
    menu: TiffinMenu,
    actor: uuid.UUID,
    *,
    action: str,
    before: dict[str, Any] | None,
    after: dict[str, Any],
    event: str,
    payload: dict[str, Any],
) -> None:
    await audit.record(
        session,
        actor_user_id=actor,
        action=action,
        entity_type="tiffin_menu",
        entity_id=str(menu.id),
        before=before,
        after=after,
    )
    await publish(
        session,
        event,
        {
            "menu_id": str(menu.id),
            "partner_id": str(menu.partner_id),
            "hub_id": str(menu.hub_id),
            "date": menu.on_date.isoformat(),
            "meal": menu.meal,
            **payload,
        },
    )


def _state(menu: TiffinMenu) -> dict[str, Any]:
    return {
        "status": menu.status,
        "recipe_ids": [str(rid) for rid in menu.recipe_ids],
        "price_paise": menu.price_paise,
    }


async def _submitted(
    session: AsyncSession, menu: TiffinMenu, actor: uuid.UUID, before: Any
) -> None:
    await _record(
        session,
        menu,
        actor,
        action=events.TIFFIN_MENU_SUBMITTED,
        before=before,
        after=_state(menu),
        event=events.TIFFIN_MENU_SUBMITTED,
        payload={"version": menu.version},
    )


def _exists(menu_id: uuid.UUID | None) -> ProblemError:
    return ProblemError(
        409,
        "catalog.menu_exists",
        "You already have a menu for this date and meal.",
        extra={"menu_id": str(menu_id) if menu_id else None},
    )


async def create(
    session: AsyncSession,
    kitchen: partners_api.PartnerRef,
    actor: uuid.UUID,
    *,
    on_date: date,
    meal: str,
    recipe_ids: list[uuid.UUID],
    price_paise: int,
    name: MenuNameIn | None,
) -> TiffinMenu:
    _ensure_writer(kitchen)
    dishes, tags = await _checked(
        session, kitchen, on_date=on_date, recipe_ids=recipe_ids, price_paise=price_paise
    )
    taken = select(TiffinMenu.id).where(
        TiffinMenu.partner_id == kitchen.id, TiffinMenu.on_date == on_date, TiffinMenu.meal == meal
    )
    if (existing := (await session.execute(taken)).scalar_one_or_none()) is not None:
        raise _exists(existing)
    category_id = await _category_id(session)
    try:
        async with session.begin_nested():  # two POSTs at once: the unique key settles it
            product = Product(
                slug=f"tiffin-{uuid.uuid4().hex}",
                kind="tiffin",
                category_id=category_id,
                names=_names(name, dishes),
                step_qty=1,
                step_unit="piece",
                shelf_life_h=SHELF_LIFE_H,
                tags=tags,
            )
            session.add(product)
            await session.flush()
            menu = TiffinMenu(
                hub_id=kitchen.hub_id,
                partner_id=kitchen.id,
                on_date=on_date,
                meal=meal,
                product_id=product.id,
                recipe_ids=recipe_ids,
                price_paise=price_paise,
                status="submitted",
                submitted_at=now(),
                version=1,
            )
            session.add(menu)
            await session.flush()
    except IntegrityError:
        raise _exists((await session.execute(taken)).scalar_one_or_none()) from None
    await _submitted(session, menu, actor, None)
    return menu


async def edit(
    session: AsyncSession,
    kitchen: partners_api.PartnerRef,
    actor: uuid.UUID,
    menu_id: uuid.UUID,
    *,
    expected: int,
    changes: dict[str, Any],
) -> TiffinMenu:
    """Change her menu and send it to review again (version + 1); a withdrawn menu is offered
    again this way. An approved menu is not edited: customers booked what they saw."""
    menu = await get_own(session, kitchen.id, menu_id, lock=True)
    _ensure_writer(kitchen)
    if menu.version != expected:
        raise ProblemError(412, "catalog.version_conflict", "The menu changed; reload it.")
    if menu.status == "approved":
        raise ProblemError(
            409,
            "catalog.menu_approved",
            "This menu is approved; withdraw it or ask the hub to reopen it.",
        )
    if now() >= order_by(menu.on_date):
        raise _closed()
    recipe_ids: list[uuid.UUID] = changes.get("recipe_ids") or list(menu.recipe_ids)
    price = changes.get("price_paise")
    price_paise: int = menu.price_paise if price is None else price
    dishes, tags = await _checked(
        session, kitchen, on_date=None, recipe_ids=recipe_ids, price_paise=price_paise
    )
    before = _state(menu)
    product = await session.get(Product, menu.product_id)
    if product is not None and product.kind == "tiffin":  # the menu's own product (§3.5)
        if "name" in changes:
            name = changes["name"]
            product.names = _names(None if name is None else MenuNameIn(**name), dishes)
        product.tags = tags
        product.version += 1
    menu.recipe_ids = recipe_ids
    menu.price_paise = price_paise
    menu.status = "submitted"
    menu.submitted_at = now()
    menu.decided_at = menu.decided_by = menu.decision_note = None
    menu.version += 1
    await session.flush()
    await _submitted(session, menu, actor, before)
    return menu


async def withdraw(
    session: AsyncSession, kitchen: partners_api.PartnerRef, actor: uuid.UUID, menu_id: uuid.UUID
) -> TiffinMenu:
    """Take her menu down: it leaves the customers' list at once; orders already booked stand
    (M4 §3.5). A withdrawn menu again is a 200, unchanged."""
    menu = await get_own(session, kitchen.id, menu_id, lock=True)
    if menu.status == "withdrawn":
        return menu
    if now() >= order_by(menu.on_date):
        raise _closed()
    was = menu.status
    menu.status = "withdrawn"
    menu.version += 1
    await session.flush()
    await _record(
        session,
        menu,
        actor,
        action=events.TIFFIN_MENU_WITHDRAWN,
        before={"status": was},
        after={"status": "withdrawn"},
        event=events.TIFFIN_MENU_WITHDRAWN,
        payload={"was": was},
    )
    return menu
