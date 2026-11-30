"""Kits from recipes (spec §3.6, US-7): a cut-vegetable kit is a product of kind `kit` whose lines
are worked out from a recipe and a number of servings, never typed by hand.

A line is a non-optional vegetable, fruit or salad ingredient, `qty_per_serving * servings`
rounded up (whole g and ml, quarter pieces and bunches). Kits are created inactive, so an admin
checks the lines before activating one like any product; M6 buys and packs a kit as its
ingredients (M6 §3.7). A recipe change does not move a kit's
lines until an admin regenerates it, audited.
"""

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import ROUND_CEILING, Decimal
from typing import Any

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from gharbasket.modules.catalog import events
from gharbasket.modules.catalog.admin import checked_names
from gharbasket.modules.catalog.models import Category, Kit, KitLine, Product, Recipe
from gharbasket.modules.catalog.recipe_admin import get as get_recipe
from gharbasket.modules.catalog.recipe_admin import ingredients
from gharbasket.modules.catalog.schemas import KitIn
from gharbasket.modules.catalog.service import rebuild_terms
from gharbasket.modules.catalog.substitutes import RESTRICTED_TAGS
from gharbasket.platform import audit
from gharbasket.platform.errors import ProblemError
from gharbasket.platform.outbox import publish

# What the hub washes and cuts; staples (dal, rice, oil, spices) stay out of a kit.
FRESH_KINDS = frozenset({"veg", "fruit", "salad"})
# A line is rounded up to this much of its unit.
GRAIN = {"g": Decimal(1), "ml": Decimal(1), "piece": Decimal("0.25"), "bunch": Decimal("0.25")}
MILLI = Decimal("0.001")
NAME_FORMS = {
    "en": "{name} kit, serves {n}",
    "hi": "{name} किट, {n} लोगों के लिए",
    "mr": "{name} किट, {n} जणांसाठी",
}
NAME_MAX, SLUG_MAX = 80, 60


@dataclass(frozen=True)
class Line:
    product: Product
    qty: Decimal
    unit: str


@dataclass(frozen=True)
class KitView:
    kit: Kit
    product: Product
    recipe: Recipe
    lines: list[Line]


def kit_not_found() -> ProblemError:
    return ProblemError(404, "catalog.kit_not_found", "No such kit.")


def line_qty(per_serving: Decimal, servings: int, unit: str) -> Decimal:
    """One pack's quantity of an ingredient, rounded up to its unit's grain."""
    grain = GRAIN[unit]
    return ((per_serving * servings / grain).to_integral_value(ROUND_CEILING) * grain).quantize(
        MILLI
    )


def default_slug(recipe: Recipe, servings: int) -> str:
    suffix = f"-kit-{servings}"
    return recipe.slug[: SLUG_MAX - len(suffix)].rstrip("-") + suffix


def default_names(recipe: Recipe, servings: int) -> dict[str, str]:
    names: dict[str, str] = {}
    for lang, form in NAME_FORMS.items():
        room = NAME_MAX - len(form.format(name="", n=servings))
        names[lang] = form.format(name=recipe.names[lang][:room].rstrip(), n=servings)
    return names


def tags_of(lines: list[Line]) -> list[str]:
    """The restricted tags of what goes in, so diet filters treat a kit like its contents."""
    return sorted({tag for line in lines for tag in line.product.tags} & RESTRICTED_TAGS)


async def active_recipe(session: AsyncSession, recipe_id: uuid.UUID) -> Recipe:
    recipe = await get_recipe(session, recipe_id)
    if not recipe.active:
        raise ProblemError(422, "catalog.recipe_inactive", "This recipe is not active.")
    return recipe


async def lines_for(session: AsyncSession, recipe: Recipe, servings: int) -> list[Line]:
    """The kit lines of a recipe for these servings (§3.6), by the ingredient's English name."""
    fresh = [
        i
        for i in (await ingredients(session, [recipe.id]))[recipe.id]
        if not i.optional and i.product.kind in FRESH_KINDS
    ]
    if not fresh:
        raise ProblemError(
            422,
            "catalog.kit_empty",
            "This recipe has no vegetable, fruit or salad ingredient to cut for a kit.",
        )
    if inactive := sorted(str(i.product.id) for i in fresh if not i.product.active):
        raise ProblemError(
            422,
            "catalog.kit_ingredient_inactive",
            "Some of the recipe's vegetables are not on sale.",
            extra={"product_ids": inactive},
        )
    return [Line(i.product, line_qty(i.qty, servings, i.unit), i.unit) for i in fresh]


def _lines_view(lines: list[Line]) -> list[dict[str, Any]]:
    return sorted(
        (
            {"product_id": str(line.product.id), "qty": float(line.qty), "unit": line.unit}
            for line in lines
        ),
        key=lambda line: line["product_id"],
    )


async def _write_lines(session: AsyncSession, kit_id: uuid.UUID, lines: list[Line]) -> None:
    await session.execute(delete(KitLine).where(KitLine.kit_id == kit_id))
    session.add_all(
        KitLine(kit_id=kit_id, product_id=line.product.id, qty=line.qty, unit=line.unit)
        for line in lines
    )
    await session.flush()


async def create(session: AsyncSession, body: KitIn, actor: uuid.UUID) -> uuid.UUID:
    recipe = await active_recipe(session, body.recipe_id)
    lines = await lines_for(session, recipe, body.servings)
    names = checked_names(body.names) if body.names else default_names(recipe, body.servings)
    if await session.get(Category, body.category_id) is None:
        raise ProblemError(422, "catalog.category_unknown", "No such category.")
    existing = await session.scalar(
        select(Kit.product_id).where(Kit.recipe_id == recipe.id, Kit.servings == body.servings)
    )
    if existing:
        raise ProblemError(
            409,
            "catalog.kit_exists",
            "A kit for this recipe and servings exists.",
            extra={"product_id": str(existing)},
        )
    slug = body.slug or default_slug(recipe, body.servings)
    taken = ProblemError(409, "catalog.slug_taken", "Another product has this slug.")
    if await session.scalar(select(Product.id).where(Product.slug == slug)):
        raise taken
    product = Product(
        slug=slug,
        kind="kit",
        category_id=body.category_id,
        names=names,
        step_qty=1,
        step_unit="pack",
        shelf_life_h=body.shelf_life_h,
        tags=tags_of(lines),
        nutrition=None,
        active=False,  # the admin checks the lines, then activates it (§3.6)
        data_source="real",
        version=1,
        updated_by=actor,
    )
    try:
        async with session.begin_nested():  # two admins saving the same slug or kit at once
            session.add(product)
            await session.flush()
            session.add(
                Kit(
                    product_id=product.id,
                    recipe_id=recipe.id,
                    servings=body.servings,
                    recipe_version=recipe.version,
                    generated_by=actor,
                )
            )
            await session.flush()
    except IntegrityError:
        raise taken from None
    await _write_lines(session, product.id, lines)
    await rebuild_terms(session, product, [])
    after = {
        "slug": slug,
        "names": names,
        "recipe_id": str(recipe.id),
        "servings": body.servings,
        "recipe_version": recipe.version,
        "kit_lines": _lines_view(lines),
        "tags": product.tags,
        "active": False,
    }
    await _record(session, product, actor, "created", None, after)
    return product.id


async def get(session: AsyncSession, product_id: uuid.UUID, *, lock: bool = False) -> KitView:
    stmt = (
        select(Kit, Product, Recipe)
        .join(Product, Product.id == Kit.product_id)
        .join(Recipe, Recipe.id == Kit.recipe_id)
        .where(Kit.product_id == product_id)
    )
    row = (await session.execute(stmt.with_for_update(of=(Kit, Product)) if lock else stmt)).first()
    if row is None:
        raise kit_not_found()
    kit, product, recipe = row
    found = await session.execute(
        select(KitLine, Product)
        .join(Product, Product.id == KitLine.product_id)
        .where(KitLine.kit_id == kit.product_id)
        .order_by(Product.names["en"].astext)
    )
    lines = [Line(p, line.qty, line.unit) for line, p in found.all()]
    return KitView(kit, product, recipe, lines)


async def regenerate(session: AsyncSession, product_id: uuid.UUID, actor: uuid.UUID) -> None:
    """Remake a kit's lines and tags from its recipe as it is now; a no-op if nothing moved."""
    view = await get(session, product_id, lock=True)
    kit, product = view.kit, view.product
    recipe = await active_recipe(session, kit.recipe_id)
    lines = await lines_for(session, recipe, kit.servings)

    def snapshot(lines: list[Line], tags: list[str], version: int) -> dict[str, Any]:
        return {"kit_lines": _lines_view(lines), "tags": tags, "recipe_version": version}

    before = snapshot(view.lines, list(product.tags), kit.recipe_version)
    after = snapshot(lines, tags_of(lines), recipe.version)
    changed = [name for name in after if after[name] != before[name]]
    if not changed:
        return
    await _write_lines(session, kit.product_id, lines)
    product.tags = after["tags"]
    product.version += 1
    product.updated_by = actor
    kit.recipe_version = recipe.version
    kit.generated_at = datetime.now(UTC)
    kit.generated_by = actor
    await session.flush()
    await _record(
        session,
        product,
        actor,
        "regenerated",
        {name: before[name] for name in changed},
        {name: after[name] for name in changed},
    )


async def _record(
    session: AsyncSession,
    product: Product,
    actor: uuid.UUID,
    verb: str,
    before: dict[str, Any] | None,
    after: dict[str, Any],
) -> None:
    # Logged against the product, so the product's History shows it too.
    await audit.record(
        session,
        actor_user_id=actor,
        action=f"catalog.kit_{verb}",
        entity_type="product",
        entity_id=str(product.id),
        before=before,
        after=after,
    )
    await publish(
        session,
        events.PRODUCT_CHANGED,
        {"product_id": str(product.id), "changed": sorted(after), "active": product.active},
    )
