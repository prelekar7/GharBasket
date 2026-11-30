"""Kits from recipes (M2 §3.6, US-7): lines from the recipe's fresh, non-optional ingredients per
serving times servings, rounded up; the refusals; kits created inactive and activated by an admin;
regenerate after a recipe change, audited; the facade M6 will read; who may do what."""

import uuid
from decimal import Decimal
from typing import Any

import httpx2
import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from gharbasket.modules.catalog import api as catalog_api
from gharbasket.modules.catalog.kits import line_qty
from gharbasket.modules.catalog.models import Category, Product, Recipe
from gharbasket.platform.models import AuditEntry, OutboxEvent

from ..identity.conftest import ClientFactory, bearer, sign_in
from ..identity.fake_firebase import FakeGoogle

PRIYA = "+919800001001"  # customer
VIKRAM = "+919800001008"  # hub manager
NEHA = "+919800001011"  # admin
KITS = "/v1/admin/kits"


def test_a_line_is_per_serving_times_servings_rounded_up_to_its_grain() -> None:
    assert line_qty(Decimal("30"), 3, "g") == Decimal("90.000")
    assert line_qty(Decimal("12.5"), 3, "g") == Decimal("38.000")  # 37.5 g -> 38 g
    assert line_qty(Decimal("2.25"), 3, "ml") == Decimal("7.000")
    assert line_qty(Decimal("0.25"), 4, "piece") == Decimal("1.000")
    assert line_qty(Decimal("0.25"), 3, "piece") == Decimal("0.750")
    assert line_qty(Decimal("0.1"), 3, "bunch") == Decimal("0.500")  # 0.3 -> a half
    assert line_qty(Decimal("0.05"), 3, "bunch") == Decimal("0.250")


async def _as(api: httpx2.AsyncClient, google: FakeGoogle, phone: str) -> dict[str, str]:
    signed_in = await sign_in(api, google, phone_number=phone, sub=f"uid{phone}")
    return bearer(signed_in["access_token"])


async def _id(db: AsyncSession, model: Any, slug: str) -> uuid.UUID:
    return (await db.execute(select(model.id).where(model.slug == slug))).scalar_one()


async def _body(db: AsyncSession, recipe: str = "kanda-poha", **more: Any) -> dict[str, Any]:
    return {
        "recipe_id": str(await _id(db, Recipe, recipe)),
        "servings": 3,
        "category_id": str(await _id(db, Category, "vegetables")),
        **more,
    }


async def _create(api: httpx2.AsyncClient, auth: dict[str, str], body: dict) -> httpx2.Response:
    return await api.post(KITS, json=body, headers={**auth, "Idempotency-Key": uuid.uuid4().hex})


def _lines(out: dict[str, Any]) -> list[tuple[str, float, str]]:
    return [(line["slug"], line["qty"], line["unit"]) for line in out["lines"]]


def _code(answer: httpx2.Response) -> tuple[int, str]:
    return answer.status_code, answer.json()["code"]


# Kanda poha for 3: onion and potato 30 g, green chilli 3 g and curry leaves 0.05 bunch a serving;
# the poha, spices and oil are staples, the lemon and coriander optional.
KANDA_POHA_3 = [
    ("curry-leaves", 0.25, "bunch"),
    ("green-chilli", 9, "g"),
    ("onion", 90, "g"),
    ("potato", 90, "g"),
]


@pytest.mark.anyio
@pytest.mark.services
@pytest.mark.usefixtures("world")
async def test_an_admin_makes_an_inactive_kit_from_a_recipe(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    neha = await _as(api, google, NEHA)
    body = await _body(db_session)
    key = {**neha, "Idempotency-Key": uuid.uuid4().hex}

    preview = await api.get(
        f"{KITS}/preview", params={"recipe_id": body["recipe_id"], "servings": 3}, headers=neha
    )
    created = await api.post(KITS, json=body, headers=key)
    replayed = await api.post(KITS, json=body, headers=key)

    assert preview.status_code == 200, preview.text
    assert _lines(preview.json()) == KANDA_POHA_3
    assert preview.json()["slug"] == "kanda-poha-kit-3"
    assert created.status_code == 201, created.text
    out = created.json()
    assert _lines(out) == KANDA_POHA_3
    assert [line["label"] for line in out["lines"]] == ["0.25 bunch", "9 g", "90 g", "90 g"]
    assert out["slug"] == "kanda-poha-kit-3" and out["names"] == preview.json()["names"]
    assert out["names"]["en"].endswith(" kit, serves 3")
    assert out["names"]["mr"].endswith(" किट, 3 जणांसाठी")
    assert out["tags"] == ["onion_garlic", "root"] == preview.json()["tags"]
    assert out["active"] is False and out["version"] == 1 and out["shelf_life_h"] == 24
    assert out["recipe"]["slug"] == "kanda-poha" and out["servings"] == 3
    assert out["stale"] is False and out["generated_by"]["name"] == "Neha Iyer"
    assert created.headers["etag"] == '"1"' and replayed.json() == out

    product = await db_session.get(Product, uuid.UUID(out["product_id"]))
    assert product is not None and (product.kind, product.step_qty, product.step_unit) == (
        "kit",
        1,
        "pack",
    )
    read = await api.get(f"{KITS}/{out['product_id']}", headers=neha)
    assert read.status_code == 200 and read.json() == out
    listed = await api.get("/v1/admin/products", params={"kind": "kit"}, headers=neha)
    assert [p["slug"] for p in listed.json()["items"]] == ["kanda-poha-kit-3"]
    # Inactive until an admin activates it: not on the customer's list.
    public = await api.get("/v1/products", params={"kind": "kit"}, headers=neha)
    assert public.json()["items"] == []
    [entry] = (
        await db_session.execute(
            select(AuditEntry).where(AuditEntry.entity_id == out["product_id"])
        )
    ).scalars()
    assert entry.action == "catalog.kit_created" and entry.after is not None
    assert len(entry.after["kit_lines"]) == 4
    events = await db_session.execute(
        select(OutboxEvent.payload).where(OutboxEvent.event_type == "catalog.product_changed")
    )
    assert any(e["product_id"] == out["product_id"] for e in events.scalars())

    lines = await catalog_api.kit_lines(db_session, [uuid.UUID(out["product_id"]), uuid.uuid4()])
    assert list(lines) == [uuid.UUID(out["product_id"])]
    onion = await _id(db_session, Product, "onion")
    assert catalog_api.KitLineRef(onion, Decimal("90.000"), "g") in lines[product.id]


@pytest.mark.anyio
@pytest.mark.services
@pytest.mark.usefixtures("world")
async def test_a_kit_is_refused_when_the_recipe_cannot_make_one(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    neha = await _as(api, google, NEHA)
    body = await _body(db_session)

    empty = await _create(api, neha, await _body(db_session, "varan-bhaat"))  # staples only
    unknown = await _create(api, neha, {**body, "recipe_id": str(uuid.uuid4())})
    no_category = await _create(api, neha, {**body, "category_id": str(uuid.uuid4())})
    half_names = await _create(api, neha, {**body, "names": {"en": "Poha kit"}})
    slug_taken = await _create(api, neha, {**body, "slug": "onion"})
    too_many = await _create(api, neha, {**body, "servings": 13})
    first = await _create(api, neha, body)
    again = await _create(api, neha, {**body, "slug": "another-poha-kit"})

    assert _code(empty) == (422, "catalog.kit_empty")
    assert _code(unknown) == (404, "catalog.recipe_not_found")
    assert _code(no_category) == (422, "catalog.category_unknown")
    assert _code(half_names) == (422, "catalog.names_incomplete")
    assert _code(slug_taken) == (409, "catalog.slug_taken")
    assert too_many.status_code == 422
    assert first.status_code == 201, first.text
    assert _code(again) == (409, "catalog.kit_exists")
    assert again.json()["product_id"] == first.json()["product_id"]

    potato = await _id(db_session, Product, "potato")
    await db_session.execute(update(Product).where(Product.id == potato).values(active=False))
    await db_session.commit()
    inactive = await _create(api, neha, {**body, "servings": 4})
    assert _code(inactive) == (422, "catalog.kit_ingredient_inactive")
    assert inactive.json()["product_ids"] == [str(potato)]

    await db_session.execute(update(Recipe).where(Recipe.slug == "kanda-poha").values(active=False))
    await db_session.commit()
    retired = await _create(api, neha, {**body, "servings": 5})
    assert _code(retired) == (422, "catalog.recipe_inactive")
    missing = await api.get(f"{KITS}/{uuid.uuid4()}", headers=neha)
    assert _code(missing) == (404, "catalog.kit_not_found")


@pytest.mark.anyio
@pytest.mark.services
@pytest.mark.usefixtures("world")
async def test_a_kit_follows_its_recipe_only_when_regenerated(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    neha = await _as(api, google, NEHA)
    created = (await _create(api, neha, await _body(db_session))).json()
    kit = f"{KITS}/{created['product_id']}"
    recipe_id = created["recipe"]["id"]

    recipe = (await api.get(f"/v1/admin/recipes/{recipe_id}", headers=neha)).json()
    ingredients = [
        {
            "product_id": i["product_id"],
            "qty": 40 if i["slug"] == "onion" else i["qty"],
            "unit": i["unit"],
            "optional": i["optional"],
        }
        for i in recipe["ingredients"]
    ]
    edited = await api.patch(
        f"/v1/admin/recipes/{recipe_id}",
        json={"ingredients": ingredients},
        headers={**neha, "If-Match": f'"{recipe["version"]}"'},
    )
    assert edited.status_code == 200, edited.text

    unchanged = (await api.get(kit, headers=neha)).json()
    assert unchanged["stale"] is True and _lines(unchanged) == KANDA_POHA_3

    regenerated = await api.post(f"{kit}/regenerate", headers=neha)
    again = await api.post(f"{kit}/regenerate", headers=neha)

    assert regenerated.status_code == 200, regenerated.text
    out = regenerated.json()
    assert ("onion", 120, "g") in _lines(out)
    assert out["stale"] is False and out["version"] == 2 and regenerated.headers["etag"] == '"2"'
    assert out["recipe_version"] == edited.json()["version"]
    assert again.json() == out  # nothing moved: no write
    entries = (
        await db_session.execute(
            select(AuditEntry)
            .where(AuditEntry.entity_id == created["product_id"])
            .order_by(AuditEntry.at)
        )
    ).scalars()
    actions = [(e.action, sorted(e.after or {})) for e in entries]
    assert actions == [
        ("catalog.kit_created", actions[0][1]),
        ("catalog.kit_regenerated", ["kit_lines", "recipe_version"]),
    ]
    history = await api.get(f"/v1/admin/products/{created['product_id']}/history", headers=neha)
    assert history.json()["items"][0]["action"] == "catalog.kit_regenerated"


@pytest.mark.anyio
@pytest.mark.services
@pytest.mark.usefixtures("world")
async def test_an_admin_activates_a_kit_which_has_no_substitutes_and_weighs_its_lines(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    neha = await _as(api, google, NEHA)
    created = (await _create(api, neha, await _body(db_session))).json()
    product = f"/v1/admin/products/{created['product_id']}"
    kit_id = uuid.UUID(created["product_id"])

    renamed = await api.patch(
        product, json={"shelf_life_h": 36}, headers={**neha, "If-Match": '"1"'}
    )
    activate = await api.patch(product, json={"active": True}, headers={**neha, "If-Match": '"2"'})

    assert renamed.status_code == 200, renamed.text
    assert activate.status_code == 200, activate.text
    read = (await api.get(f"{KITS}/{created['product_id']}", headers=neha)).json()
    assert (read["shelf_life_h"], read["active"]) == (36, True)
    public = await api.get("/v1/products", params={"kind": "kit"}, headers=neha)
    assert [p["slug"] for p in public.json()["items"]] == ["kanda-poha-kit-3"]
    # Another kit is another recipe: never a substitute (M2 §3.6), so M6 refunds a short kit.
    assert await catalog_api.substitute_ids(db_session, kit_id, None) == []
    # A pack weighs its lines: 9 + 90 + 90 g, and a quarter bunch of curry leaves by its unit_g.
    nutrition = await db_session.scalar(
        select(Product.nutrition).where(Product.slug == "curry-leaves")
    )
    assert nutrition is not None
    [pack, two] = await catalog_api.line_grams(
        db_session, [(kit_id, 1, 1, "pack"), (kit_id, 2, 1, "pack")]
    )
    assert pack is not None and pack == pytest.approx(189 + 0.25 * nutrition["unit_g"])
    assert two == pytest.approx(2 * pack)


@pytest.mark.anyio
@pytest.mark.services
@pytest.mark.usefixtures("world")
async def test_only_an_admin_makes_kits_and_staff_read_them(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    neha, vikram = await _as(api, google, NEHA), await _as(api, google, VIKRAM)
    priya = await _as(api, google, PRIYA)
    body = await _body(db_session)
    created = (await _create(api, neha, body)).json()
    kit = f"{KITS}/{created['product_id']}"
    preview = {"recipe_id": body["recipe_id"], "servings": 2}

    assert (await _create(api, vikram, {**body, "servings": 2})).status_code == 403
    assert (await api.post(f"{kit}/regenerate", headers=vikram)).status_code == 403
    assert (await api.get(kit, headers=vikram)).status_code == 200
    assert (await api.get(f"{KITS}/preview", params=preview, headers=vikram)).status_code == 200
    assert (await api.get(kit, headers=priya)).status_code == 403
    assert (await api.get(f"{KITS}/preview", params=preview, headers=priya)).status_code == 403
