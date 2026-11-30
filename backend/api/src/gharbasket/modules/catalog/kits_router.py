"""HTTP endpoints of kits from recipes (spec §3.6): preview, create, read and regenerate.

Admins write (`catalog:write`); admins, hub managers and catalog editors read
(`catalog:admin_read`). A kit is read by its product id; its ETag is the product's version.
"""

import uuid
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Query, Response, status

from gharbasket.modules.catalog import kits
from gharbasket.modules.catalog import permissions as _permissions  # noqa: F401 (registers rules)
from gharbasket.modules.catalog.admin_router import CanRead, CanWrite, problem
from gharbasket.modules.catalog.schemas import AdminKit, KitIn, KitLineOut, KitPreview
from gharbasket.modules.catalog.service import step_label
from gharbasket.modules.identity import api as identity_api
from gharbasket.platform.db import DbSession
from gharbasket.platform.etag import set_etag
from gharbasket.platform.idempotency import Idempotent
from gharbasket.platform.locale import Lang, Language, localised

router = APIRouter(tags=["catalog"])

KITS = "/admin/kits"
REFUSALS = (
    "catalog.recipe_inactive, catalog.kit_empty, catalog.kit_ingredient_inactive (product_ids)"
)


def _number(qty: Decimal) -> int | float:
    """200.000 → 200, 0.250 → 0.25 (for labels)."""
    return int(qty) if qty == int(qty) else float(qty)


def _lines_out(lines: list[kits.Line], lang: Language) -> list[KitLineOut]:
    return [
        KitLineOut(
            product_id=line.product.id,
            slug=line.product.slug,
            name=localised(line.product.names, lang),
            qty=float(line.qty),
            unit=line.unit,  # pyright: ignore[reportArgumentType]
            label=step_label(_number(line.qty), line.unit, lang),
        )
        for line in lines
    ]


async def _out(session: DbSession, view: kits.KitView, lang: Language) -> AdminKit:
    kit, product, recipe = view.kit, view.product, view.recipe
    by = kit.generated_by
    names = await identity_api.user_names(session, {by} if by else set())
    return AdminKit.model_validate(
        {
            "product_id": product.id,
            "slug": product.slug,
            "name": localised(product.names, lang),
            "names": product.names,
            "category_id": product.category_id,
            "active": product.active,
            "shelf_life_h": product.shelf_life_h,
            "tags": product.tags,
            "version": product.version,
            "recipe": {
                "id": recipe.id,
                "slug": recipe.slug,
                "name": localised(recipe.names, lang),
                "active": recipe.active,
                "version": recipe.version,
            },
            "servings": kit.servings,
            "recipe_version": kit.recipe_version,
            "stale": kit.recipe_version != recipe.version,
            "lines": _lines_out(view.lines, lang),
            "generated_at": kit.generated_at,
            "generated_by": by and {"id": by, "name": names.get(by)},
        }
    )


@router.get(
    KITS + "/preview",
    summary="The kit a recipe and servings would make, without saving it",
    responses={
        403: problem("auth.forbidden"),
        404: problem("catalog.recipe_not_found"),
        422: problem(REFUSALS),
    },
)
async def preview_kit(
    _permit: CanRead,
    session: DbSession,
    lang: Lang,
    response: Response,
    recipe_id: uuid.UUID,
    servings: Annotated[int, Query(ge=1, le=12)],
) -> KitPreview:
    recipe = await kits.active_recipe(session, recipe_id)
    lines = await kits.lines_for(session, recipe, servings)
    response.headers["Cache-Control"] = "no-store"
    return KitPreview.model_validate(
        {
            "slug": kits.default_slug(recipe, servings),
            "names": kits.default_names(recipe, servings),
            "tags": kits.tags_of(lines),
            "lines": _lines_out(lines, lang),
        }
    )


@router.post(
    KITS,
    status_code=status.HTTP_201_CREATED,
    summary="Make a kit from a recipe (admin; Idempotency-Key; created inactive; audit-logged)",
    responses={
        403: problem("auth.forbidden"),
        404: problem("catalog.recipe_not_found"),
        409: problem("catalog.kit_exists (product_id), catalog.slug_taken"),
        422: problem(f"{REFUSALS}, catalog.names_incomplete, catalog.category_unknown"),
    },
)
async def create_kit(
    body: KitIn,
    permit: CanWrite,
    session: DbSession,
    idem: Idempotent,
    lang: Lang,
    response: Response,
) -> AdminKit:
    product_id = await kits.create(session, body, permit.principal.user_id)
    view = await kits.get(session, product_id)
    out = await _out(session, view, lang)
    await idem.save(201, out)
    await session.commit()
    set_etag(response, view.product.version)
    return out


@router.get(
    KITS + "/{product_id}",
    summary="One kit with its lines (ETag: the product's version)",
    responses={403: problem("auth.forbidden"), 404: problem("catalog.kit_not_found")},
)
async def get_kit(
    product_id: uuid.UUID, _permit: CanRead, session: DbSession, lang: Lang, response: Response
) -> AdminKit:
    view = await kits.get(session, product_id)
    set_etag(response, view.product.version)
    response.headers["Cache-Control"] = "no-store"
    return await _out(session, view, lang)


@router.post(
    KITS + "/{product_id}/regenerate",
    summary="Remake a kit's lines from its recipe as it is now (admin; audit-logged if changed)",
    responses={
        403: problem("auth.forbidden"),
        404: problem("catalog.kit_not_found"),
        422: problem(REFUSALS),
    },
)
async def regenerate_kit(
    product_id: uuid.UUID, permit: CanWrite, session: DbSession, lang: Lang, response: Response
) -> AdminKit:
    await kits.regenerate(session, product_id, permit.principal.user_id)
    await session.commit()
    view = await kits.get(session, product_id)
    set_etag(response, view.product.version)
    return await _out(session, view, lang)
