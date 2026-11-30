"""Kits in the hub (M6 §3.7): a kit's packs are bought and drawn down as its ingredients. The
expansion's units and rounding, the plan (kits summed with plain lines, at risk, never taken off an
ingredient's forecast), the 12:30 draw-down, the shortages read, and the whole way from an admin's
new kit to its ingredients leaving their lots."""

import uuid
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from typing import Any

import pytest
import time_machine
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from gharbasket.modules.billing import api as billing_api
from gharbasket.modules.billing.wallet import credit_topup
from gharbasket.modules.catalog import api as catalog_api
from gharbasket.modules.catalog import kits as catalog_kits
from gharbasket.modules.catalog.models import Category, Product, Recipe
from gharbasket.modules.catalog.schemas import KitIn
from gharbasket.modules.hub_ops import procurement, stock, waste
from gharbasket.modules.hub_ops.models import StockMove
from gharbasket.modules.identity import api as identity_api
from gharbasket.modules.orders import api as orders_api
from gharbasket.modules.orders import service as order_service
from gharbasket.tools.seed import SEED_HUB_ID

from ..identity.conftest import ClientFactory
from ..identity.fake_firebase import FakeGoogle
from .conftest import KAVITA, NEHA, PRIYA, VIKRAM, as_user, key
from .test_packer_actions import act
from .test_packing import MEENA, TASKS, locked_order, user_id
from .test_procurement import EARLY, NOW, order, plan_lines, store_forecast, world
from .test_shortages import read as read_shortages
from .test_surplus import AT_1230, TODAY, make_lot, make_task, paid_line

pytestmark = pytest.mark.anyio
__all__ = ["world"]  # the fixture, imported so this module can use it

KANDA_POHA = (
    "kanda-poha-kit-3"  # onion 90 g, potato 90 g, green chilli 9 g, curry leaves 0.25 bunch
)
ALOO_GOBI = "aloo-gobi-kit-2"  # potato 160 g, onion 50 g, tomato 60 g, ginger 6 g, cauliflower 0.5
D = Decimal


async def make_kit(db: AsyncSession, recipe: str, servings: int) -> uuid.UUID:
    """An active kit made by the seed admin from a seed recipe; committed."""
    recipe_id = (await db.execute(select(Recipe.id).where(Recipe.slug == recipe))).scalar_one()
    category = (
        await db.execute(select(Category.id).where(Category.slug == "vegetables"))
    ).scalar_one()
    body = KitIn(recipe_id=recipe_id, servings=servings, category_id=category)
    kit_id = await catalog_kits.create(db, body, await user_id(db, NEHA))
    await db.execute(update(Product).where(Product.id == kit_id).values(active=True))
    await db.commit()
    return kit_id


def sku(slug: str, step_qty: int, step_unit: str, unit_g: float | None = None) -> Any:
    return catalog_api.StockProduct(
        id=uuid.uuid5(uuid.NAMESPACE_DNS, slug),
        slug=slug,
        kind="veg",
        names={"en": slug},
        step_qty=step_qty,
        step_unit=step_unit,
        shelf_life_h=72,
        unit_g=unit_g,
        shelf=(1, "vegetables"),
        active=True,
    )


def part(line: tuple[str, str], product: Any) -> tuple[Decimal, str] | None:
    found = procurement.kit_part(catalog_api.KitLineRef(product.id, D(line[0]), line[1]), product)
    return None if found is None else (found.qty, found.unit)


# --- the expansion -------------------------------------------------------------------------------


def test_a_kit_line_counts_in_its_ingredients_operations_unit() -> None:
    onion, milk = sku("onion", 1, "kg"), sku("milk", 500, "ml")
    leaves, cabbage = sku("curry-leaves", 1, "bunch", 20), sku("cabbage", 1, "piece", 800)
    tomato, lemon = sku("tomato", 500, "g", 100), sku("lemon", 4, "piece")
    assert part(("90", "g"), onion) == (D("0.09"), "kg")  # g / 1000 into kg
    assert part(("250", "ml"), milk) == (D("0.25"), "l")
    assert part(("0.25", "bunch"), leaves) == (D("0.25"), "bunch")  # as it is
    assert part(("0.75", "piece"), lemon) == (D("0.75"), "piece")
    # The recipe counts one way, the hub the other: through the catalog's grams per piece.
    assert part(("200", "g"), cabbage) == (D("0.25"), "piece")
    assert part(("2", "piece"), tomato) == (D("0.2"), "kg")
    # Nothing to convert with: left out (and logged).
    assert part(("2", "piece"), onion) is None
    assert part(("1", "bunch"), tomato) is None
    assert part(("100", "g"), lemon) is None  # a piece without unit_g
    # Packs times a pack, half up to 3 decimals.
    third = procurement.KitPart(onion.id, D(1) / 3, "piece")
    assert procurement.expand(D(2), [third]) == [(onion.id, D("0.667"), "piece")]
    assert procurement.expand(D(3), [procurement.KitPart(onion.id, D("0.09"), "kg")]) == [
        (onion.id, D("0.270"), "kg")
    ]


# --- the plan (§3.3) -----------------------------------------------------------------------------


@pytest.mark.services
@pytest.mark.usefixtures("world")
@time_machine.travel(NOW, tick=False)
async def test_the_plan_buys_kits_as_their_ingredients_with_the_plain_lines(
    db_session: AsyncSession,
) -> None:
    await make_kit(db_session, "kanda-poha", 3)
    await make_kit(db_session, "aloo-gobi", 2)
    await order(db_session, "locked", {"onion": 1})  # a box: 1 kg
    await order(db_session, "locked", {KANDA_POHA: 2}, kind="addon")
    # An add-on line on a box: 2 packs, 1 short at packing; tomato 2 steps of 500 g beside it.
    await order(db_session, "picking", {"tomato": 2, ALOO_GOBI: (2, 1)}, line_kind="addon")
    await order(db_session, "payment_failed", {KANDA_POHA: 1}, kind="addon")

    plan, _ = await procurement.build(db_session, SEED_HUB_ID, date(2026, 10, 13))

    lines = await plan_lines(db_session, plan)
    assert KANDA_POHA not in lines and ALOO_GOBI not in lines  # a kit is never bought itself
    found = {slug: (x.unit, x.committed_qty, x.at_risk_qty) for slug, x in lines.items()}
    assert found == {
        "onion": ("kg", D("1.23"), D("0.09")),  # 1 + 2 x 0.09 + 0.05
        "potato": ("kg", D("0.34"), D("0.09")),  # 2 x 0.09 + 0.16
        "tomato": ("kg", D("1.06"), D(0)),  # 1 kg on its own and 60 g in the aloo gobi kit
        "green-chilli": ("kg", D("0.018"), D("0.009")),
        "ginger": ("kg", D("0.006"), D(0)),
        "curry-leaves": ("bunch", D("0.5"), D("0.25")),
        "cauliflower": ("piece", D("0.5"), D(0)),
    }
    # The rule buffer and rounding as for any line: 1.23 + 10 % = 1.353 -> 1.4 kg; half a
    # cauliflower and half a bunch are bought whole.
    assert lines["onion"].order_qty == D("1.4")
    assert (lines["cauliflower"].order_qty, lines["curry-leaves"].order_qty) == (1, 1)


@pytest.mark.services
@pytest.mark.usefixtures("world")
@time_machine.travel(EARLY, tick=False)
async def test_kit_packs_are_never_taken_off_an_ingredients_forecast(
    db_session: AsyncSession,
) -> None:
    await make_kit(db_session, "kanda-poha", 3)
    await order(db_session, "locked", {"onion": 2}, kind="addon")  # onion add-ons: 2 kg
    await order(db_session, "locked", {KANDA_POHA: 10}, kind="addon")  # 0.9 kg onion, 0.9 potato
    await store_forecast(db_session, {"onion": (2, 3), KANDA_POHA: (5, 8)})

    plan, _ = await procurement.build(db_session, SEED_HUB_ID, date(2026, 10, 13))

    lines = await plan_lines(db_session, plan)
    onion, potato = lines["onion"], lines["potato"]
    # M10's onion forecast (3 kg) counts onion add-ons, not kits: only the 2 kg come off it.
    assert (onion.committed_qty, onion.basis, onion.buffer_qty) == (D("2.9"), "forecast", 1)
    assert onion.suggested_qty == D("3.9")
    # No forecast for potato: the rule buffer on the kits' potato. The kit's forecast buys nothing.
    assert (potato.committed_qty, potato.basis, potato.suggested_qty) == (D("0.9"), "buffer", 1)
    assert KANDA_POHA not in lines


# --- the draw-down (§3.4) ------------------------------------------------------------------------


def ist(day: str, clock: str) -> datetime:
    return datetime.fromisoformat(f"{day}T{clock}+05:30")


async def pack_moves(db: AsyncSession, task_id: uuid.UUID) -> dict[tuple[str, Any], Decimal]:
    """The task's `pack` moves by (product slug, lot id or None)."""
    rows = await db.execute(
        select(Product.slug, StockMove.lot_id, StockMove.qty)
        .join(Product, Product.id == StockMove.product_id)
        .where(StockMove.kind == "pack", StockMove.ref_id == task_id)
    )
    return {(slug, lot): qty for slug, lot, qty in rows.all()}


async def unit_g(db: AsyncSession, slug: str) -> Decimal:
    nutrition = await db.scalar(select(Product.nutrition).where(Product.slug == slug))
    assert nutrition is not None
    return D(str(nutrition["unit_g"]))


@pytest.mark.services
@pytest.mark.usefixtures("world")
@time_machine.travel(AT_1230, tick=False)
async def test_the_draw_down_takes_a_kits_ingredients_first_expiry_first(
    db_session: AsyncSession,
) -> None:
    await make_kit(db_session, "kanda-poha", 3)
    soon = await make_lot(db_session, "onion", 0.1, best_before=ist("2026-10-15", "12:00"))
    later = await make_lot(db_session, "onion", 2, best_before=ist("2026-10-20", "12:00"))
    potato = await make_lot(db_session, "potato", 1, best_before=ist("2026-10-20", "12:00"))
    leaves = await make_lot(db_session, "curry-leaves", 3, best_before=ist("2026-10-15", "12:00"))
    # Two packs of the kit, and a plain onion line (1 kg) in the same bag; no green chilli lot.
    task = await make_task(
        db_session,
        "packed",
        [
            await paid_line(db_session, KANDA_POHA, 2, 2),
            await paid_line(db_session, "onion", 1, 1),
        ],
    )

    drawn = await draw(db_session)

    assert drawn == 1
    assert await pack_moves(db_session, task) == {
        ("onion", soon): D("-0.1"),  # 1 kg + 2 x 0.09 kg, first expiry first
        ("onion", later): D("-1.08"),
        ("potato", potato): D("-0.18"),
        ("curry-leaves", leaves): D("-0.5"),
        ("green-chilli", None): D("-0.018"),  # unlotted: no green chilli was received
    }
    # Sold: the onion line and the kit by its ingredients' weight.
    [day] = await waste.summary_days(db_session, SEED_HUB_ID, TODAY, TODAY)
    per_pack = (D(189) + D("0.25") * await unit_g(db_session, "curry-leaves")) / 1000
    assert (day.sold_kg, day.unweighed_lines) == (1 + 2 * per_pack, 0)
    assert await draw(db_session) == 0  # once


async def draw(db: AsyncSession) -> int:
    drawn = await stock.draw_down(db, SEED_HUB_ID, TODAY, AT_1230)
    await db.commit()
    return drawn


# --- shortages (§3.6) ----------------------------------------------------------------------------

PACKING = datetime(2026, 10, 12, 23, 45, tzinfo=UTC)  # Tue 13 Oct, 05:15 IST


@pytest.mark.services
@pytest.mark.usefixtures("floor")
@time_machine.travel(PACKING, tick=False)
async def test_a_kit_is_short_when_one_ingredient_is_and_is_refunded_by_the_pack(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    kit = await make_kit(db_session, "kanda-poha", 3)
    _, ids = await locked_order(db_session, PRIYA, {KANDA_POHA: (1, 4_500), "potato": (1, 4_000)})
    meena, _ = await locked_order(db_session, MEENA, {KANDA_POHA: (1, 4_500)}, start=time(9))
    manager = await as_user(api, google, VIKRAM)
    built = await api.post(
        f"{TASKS}/build", json={"date": "2026-10-13"}, headers={**manager, **key()}
    )
    assert built.status_code == 200, built.text
    fresh = PACKING + timedelta(days=3)
    for slug, qty in (("onion", 5), ("green-chilli", 1), ("curry-leaves", 5), ("potato", 1.15)):
        await make_lot(db_session, slug, qty, best_before=fresh)

    body = (await read_shortages(api, manager)).json()

    # Potato: 1.15 kg, of which Priya's own 1 kg line comes first: 0.15 kg is one pack (0.09 kg).
    [short] = [x for x in body["items"] if x["slug"] == KANDA_POHA]
    assert (short["needed"], short["received"], short["short_by"]) == (2, 1, 1)
    assert short["step"]["unit"] == "pack"
    [bag] = short["bags"]  # the end of the queue: Meena's bag; no substitute for a kit
    assert (bag["qty"], bag["outcome"], bag["substitute"], bag["refund_paise"]) == (
        1,
        "refund",
        None,
        4_500,
    )
    assert "potato" not in {x["slug"] for x in body["items"]}  # its own line is covered

    # The packer records it as any shortage, by the pack; a substitute is refused.
    packer = await as_user(api, google, KAVITA)
    listed = await api.get(TASKS, params={"date": "2026-10-13"}, headers=manager)
    task = next(t for t in listed.json()["items"] if t["order_id"] == str(meena))
    assert bag["task_id"] == task["id"]
    started = await act(api, packer, task["id"], "start")
    assert started.status_code == 200, started.text
    swap = await act(
        api,
        packer,
        task["id"],
        "shortage",
        {"product_id": str(kit), "short_qty": 1, "substitute_product_id": str(ids["potato"])},
    )
    assert (swap.status_code, swap.json()["code"]) == (422, "hub_ops.substitute_invalid")
    refund = await act(
        api, packer, task["id"], "shortage", {"product_id": str(kit), "short_qty": 1}
    )
    assert refund.status_code == 200, refund.text
    reported = next(
        x for x in (await read_shortages(api, manager)).json()["items"] if x["slug"] == KANDA_POHA
    )
    assert [(b["task_id"], b["qty"], b["outcome"]) for b in reported["reported"]] == [
        (task["id"], 1, "refund")
    ]
    assert reported["reported"][0]["refund_paise"] == 4_500  # the pack, at its paid price


# --- the whole way -------------------------------------------------------------------------------

MONDAY = datetime(2026, 10, 12, 10, 0, tzinfo=UTC)  # 15:30 IST, before Tuesday's cut-off
AFTER_CUTOFF = datetime(2026, 10, 12, 16, 0, tzinfo=UTC)  # 21:30 IST
RECEIVING = datetime(2026, 10, 12, 22, 45, tzinfo=UTC)  # Tue 04:15 IST


@pytest.mark.services
@pytest.mark.usefixtures("floor")
async def test_an_admins_kit_is_priced_ordered_bought_packed_and_drawn_from_its_ingredients(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    hub = f"/v1/hubs/{SEED_HUB_ID}"
    with time_machine.travel(MONDAY, tick=False):
        # The admin makes the kit from the recipe and activates it.
        admin = await as_user(api, google, NEHA)
        recipe = await db_session.scalar(select(Recipe.id).where(Recipe.slug == "kanda-poha"))
        category = await db_session.scalar(select(Category.id).where(Category.slug == "vegetables"))
        made = await api.post(
            "/v1/admin/kits",
            json={"recipe_id": str(recipe), "servings": 3, "category_id": str(category)},
            headers={**admin, **key()},
        )
        assert made.status_code == 201, made.text
        kit = made.json()["product_id"]
        activated = await api.patch(
            f"/v1/admin/products/{kit}", json={"active": True}, headers={**admin, "If-Match": '"1"'}
        )
        assert activated.status_code == 200, activated.text

        # The hub manager prices it per pack on today's list (the other prices as they are).
        manager = await as_user(api, google, VIKRAM)
        active = list(await db_session.scalars(select(Product.id).where(Product.active)))
        priced = await catalog_api.line_products(db_session, active, hub_id=SEED_HUB_ID)
        items = [
            {"product_id": str(p), "price_paise": x.price_paise}
            for p, x in priced.items()
            if x.price_paise is not None
        ]
        published = await api.post(
            f"{hub}/price-lists",
            json={
                "valid_from": "2026-10-12",
                "items": [*items, {"product_id": kit, "price_paise": 4_500}],
            },
            headers={**manager, **key()},
        )
        assert published.status_code == 201, published.text

        # Priya adds two packs to her box for Tuesday.
        owner = await user_id(db_session, PRIYA)
        household = await identity_api.household_for_user(db_session, owner)
        assert household is not None
        box = await box_order(db_session, household)
        customer = await as_user(api, google, PRIYA)
        added = await api.post(
            f"/v1/orders/{box}/addons",
            json={"items": [{"product_id": kit, "qty": 2}]},
            headers={**customer, **key(), "If-Match": '"1"'},
        )
        assert added.status_code == 200, added.text
        [addon] = [x for x in added.json()["lines"] if x["kind"] == "addon"]
        assert (addon["product_id"], addon["qty"], addon["unit_price_paise"]) == (kit, 2, 4_500)

    with time_machine.travel(AFTER_CUTOFF, tick=False):
        total = (await orders_api.get(db_session, box)).total_paise
        await credit_topup(
            db_session, owner, total, payment_ref=uuid.uuid4().hex, topup_id=uuid.uuid4()
        )
        await billing_api.debit_for_order(db_session, owner, box, total, TODAY)
        await orders_api.transition(db_session, box, "locked", actor="system")
        await db_session.commit()
        # The 21:10 plan buys the kit's ingredients beside the box's tomato, never the kit.
        manager = await as_user(api, google, VIKRAM)
        plan = await api.post(
            f"{hub}/procurement-plans/build",
            json={"date": "2026-10-13"},
            headers={**manager, **key()},
        )
        assert plan.status_code == 200, plan.text
        bought = {x["slug"]: (x["committed_qty"], x["order_qty"]) for x in plan.json()["lines"]}
        assert bought == {
            "tomato": (1.0, 1.1),
            "onion": (0.18, 0.2),
            "potato": (0.18, 0.2),
            "green-chilli": (0.018, 0.1),
            "curry-leaves": (0.5, 1.0),
        }

    with time_machine.travel(RECEIVING, tick=False):
        fresh = ist("2026-10-20", "12:00")
        lots = {
            slug: await make_lot(db_session, slug, qty, best_before=fresh)
            for slug, qty in (("onion", 1), ("potato", 1), ("curry-leaves", 2), ("tomato", 2))
        }

    with time_machine.travel(PACKING, tick=False):
        manager = await as_user(api, google, VIKRAM)
        built = await api.post(
            f"{TASKS}/build", json={"date": "2026-10-13"}, headers={**manager, **key()}
        )
        assert built.json() == {"created": 1, "existing": 0}
        packer = await as_user(api, google, KAVITA)
        task = (await api.post(f"{TASKS}/next", headers={**packer, **key()})).json()
        kit_line = next(x for x in task["lines"] if x["product_id"] == kit)
        assert (kit_line["step"]["unit"], kit_line["qty"]) == ("pack", 2)
        for line in task["lines"]:
            picked = await act(
                api,
                packer,
                task["id"],
                "pick",
                {"product_id": line["product_id"], "picked_qty": line["qty"]},
            )
            assert picked.status_code == 200, picked.text
        done = await act(api, packer, task["id"], "complete")
        assert done.status_code == 200, done.text
        assert (await orders_api.get(db_session, box)).status == "packed"

    with time_machine.travel(AT_1230, tick=False):
        manager = await as_user(api, google, VIKRAM)
        run = await api.post(f"{hub}/surplus/run", headers={**manager, **key()})
        assert run.status_code == 200, run.text
        assert run.json()["drawn_tasks"] == 1
        assert await pack_moves(db_session, uuid.UUID(task["id"])) == {
            ("tomato", lots["tomato"]): D(-1),
            ("onion", lots["onion"]): D("-0.18"),
            ("potato", lots["potato"]): D("-0.18"),
            ("curry-leaves", lots["curry-leaves"]): D("-0.5"),
            ("green-chilli", None): D("-0.018"),  # never received: unlotted
        }


async def box_order(db: AsyncSession, household: Any) -> uuid.UUID:
    """Priya's approved box for Tuesday: 2 steps of tomato (500 g); committed."""
    slot = await order_service.create_slot(
        db,
        hub_id=SEED_HUB_ID,
        label=f"Kits {uuid.uuid4().hex[:8]}",
        kind="box",
        start=time(7),
        end=time(9),
        capacity=10,
    )
    ids = await catalog_api.product_ids_by_slug(db, ["tomato"])
    order = await orders_api.create_from_cycle(
        db,
        orders_api.ApprovedCycle(
            cycle_id=uuid.uuid4(),
            household_id=household.id,
            hub_id=SEED_HUB_ID,
            society_id=household.society_id,
            delivery_date=TODAY,
            slot_id=slot.id,
            lines=(orders_api.CycleLine(ids["tomato"], 2, 2_500),),
        ),
    )
    await db.commit()
    return order.id
