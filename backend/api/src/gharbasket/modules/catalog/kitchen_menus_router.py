"""HTTP endpoints of the kitchen's own tiffin menus (spec §3.5).

A kitchen partner (`tiffin_menus:write`) reads, creates, edits and withdraws the menus of her own
kitchen; another kitchen's menu is a 404. No money or order moves, so there is no
Idempotency-Key: a repeated create is 409 `catalog.menu_exists`, a repeated withdraw a 200.
"""

import uuid
from datetime import date, timedelta
from typing import Annotated

from fastapi import APIRouter, Query, Response, status

from gharbasket.modules.catalog import kitchen_menus
from gharbasket.modules.catalog import permissions as _permissions  # noqa: F401 (registers rules)
from gharbasket.modules.catalog.admin_router import problem
from gharbasket.modules.catalog.models import TiffinMenu
from gharbasket.modules.catalog.schemas import (
    KitchenMenus,
    TiffinMenuIn,
    TiffinMenuPatch,
    TiffinMenuReview,
)
from gharbasket.modules.catalog.tiffin_review import reviews
from gharbasket.modules.partners.api import PartnerRef
from gharbasket.platform.db import DbSession
from gharbasket.platform.errors import ProblemError
from gharbasket.platform.etag import IfMatch, set_etag
from gharbasket.platform.locale import Lang
from gharbasket.platform.permissions import Permit, require

router = APIRouter(tags=["catalog"])

CanWrite = Annotated[Permit, require("tiffin_menus:write")]
MENUS = "/kitchens/me/tiffin-menus"
MENU = MENUS + "/{menu_id}"
OWN = {
    403: problem("auth.forbidden"),
    404: problem("catalog.kitchen_not_found, catalog.menu_not_found"),
}
INVALID = problem(
    "catalog.menu_invalid (reasons: date_out_of_range, recipe_inactive, price_invalid, "
    "skills_missing; skills), request.invalid"
)


async def _kitchen(session: DbSession, permit: Permit) -> PartnerRef:
    """Her kitchen, in a hub her kitchen_partner grant covers."""
    kitchen = await kitchen_menus.own_kitchen(session, permit.principal.user_id)
    if not permit.allows(kitchen.hub_id):
        raise kitchen_menus.kitchen_not_found()
    return kitchen


async def _answer(
    session: DbSession, menu: TiffinMenu, lang: Lang, response: Response
) -> TiffinMenuReview:
    [out] = await reviews(session, [menu], lang)
    await session.commit()
    response.headers["Cache-Control"] = "no-store"
    set_etag(response, out.version)
    return out


@router.get(
    MENUS,
    summary="Your kitchen's tiffin menus of every status, by date and meal "
    "(default: today to 7 days on; at most 31 days)",
    responses={**OWN, 422: problem("request.invalid")},
)
async def my_menus(
    permit: CanWrite,
    session: DbSession,
    lang: Lang,
    response: Response,
    start: Annotated[date | None, Query(alias="from", description="Default: today (IST)")] = None,
    end: Annotated[date | None, Query(alias="to", description="Default: today + 7 days")] = None,
) -> KitchenMenus:
    kitchen = await _kitchen(session, permit)
    first = start or kitchen_menus.today()
    last = end or first + timedelta(days=kitchen_menus.LIST_DAYS)
    if last < first or (last - first).days > kitchen_menus.LIST_MAX_DAYS:
        raise ProblemError(422, "request.invalid", "Choose `to` within 31 days after `from`.")
    menus = await kitchen_menus.list_own(session, kitchen.id, first, last)
    response.headers["Cache-Control"] = "no-store"
    return KitchenMenus(items=await reviews(session, menus, lang))


@router.post(
    MENUS,
    status_code=status.HTTP_201_CREATED,
    summary="Offer a tiffin for a date and meal: it goes to the hub's review",
    responses={
        **OWN,
        409: problem("catalog.menu_exists (menu_id), catalog.kitchen_not_active"),
        422: INVALID,
    },
)
async def create_menu(
    body: TiffinMenuIn, permit: CanWrite, session: DbSession, lang: Lang, response: Response
) -> TiffinMenuReview:
    kitchen = await _kitchen(session, permit)
    menu = await kitchen_menus.create(
        session,
        kitchen,
        permit.principal.user_id,
        on_date=body.date,
        meal=body.meal,
        recipe_ids=body.recipe_ids,
        price_paise=body.price_paise,
        name=body.name,
    )
    return await _answer(session, menu, lang, response)


@router.patch(
    MENU,
    summary="Edit your menu while it waits, was sent back or was withdrawn: it goes to review "
    "again (If-Match)",
    responses={
        **OWN,
        409: problem("catalog.menu_approved, catalog.menu_closed, catalog.kitchen_not_active"),
        412: problem("catalog.version_conflict"),
        422: INVALID,
        428: problem("request.precondition_required"),
    },
)
async def edit_menu(
    menu_id: uuid.UUID,
    body: TiffinMenuPatch,
    permit: CanWrite,
    session: DbSession,
    lang: Lang,
    expected: IfMatch,
    response: Response,
) -> TiffinMenuReview:
    kitchen = await _kitchen(session, permit)
    menu = await kitchen_menus.edit(
        session,
        kitchen,
        permit.principal.user_id,
        menu_id,
        expected=expected,
        changes=body.model_dump(exclude_unset=True),
    )
    return await _answer(session, menu, lang, response)


@router.post(
    MENU + "/withdraw",
    summary="Take your menu down (a withdrawn menu: 200, unchanged); booked orders stand",
    responses={**OWN, 409: problem("catalog.menu_closed (past order_by)")},
)
async def withdraw_menu(
    menu_id: uuid.UUID, permit: CanWrite, session: DbSession, lang: Lang, response: Response
) -> TiffinMenuReview:
    kitchen = await _kitchen(session, permit)
    menu = await kitchen_menus.withdraw(session, kitchen, permit.principal.user_id, menu_id)
    return await _answer(session, menu, lang, response)
