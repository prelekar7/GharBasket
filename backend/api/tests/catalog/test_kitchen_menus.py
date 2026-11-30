"""The kitchen's own tiffin menus (M2 §3.5): create with a product of its own whose tags are the
skills the dishes need, edit and re-submit, withdraw; the date window, the cut-off and the checks;
whose menus a kitchen may touch; and the review (§3.4) and the customers' list around them."""

import uuid
from datetime import UTC, date, datetime
from typing import Any

import httpx2
import pytest
import time_machine
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from gharbasket.modules.catalog.models import Product, Recipe, TiffinMenu
from gharbasket.modules.identity.service import find_or_create_user
from gharbasket.modules.partners.models import Kitchen, Partner
from gharbasket.platform.models import AuditEntry, OutboxEvent

from ..identity.conftest import ClientFactory
from ..identity.fake_firebase import FakeGoogle
from ..partners.conftest import LATA, PRIYA, VIKRAM, as_user
from ..partners.tiffins import kitchen

pytestmark = [pytest.mark.anyio, pytest.mark.services, pytest.mark.usefixtures("world")]

NOW = datetime(2026, 10, 10, 10, 0, tzinfo=UTC)  # Sat 15:30 IST; tomorrow's cut-off is 21:00 IST
TOMORROW = date(2026, 10, 11)
CUTOFF = datetime(2026, 10, 10, 15, 30, tzinfo=UTC)  # 21:00 IST
GITA = "+919800000881"  # a second kitchen
MENUS = "/v1/kitchens/me/tiffin-menus"


def code(answer: httpx2.Response) -> tuple[int, str]:
    return answer.status_code, answer.json().get("code", "")


async def recipe_ids(db: AsyncSession, *slugs: str) -> list[str]:
    rows = await db.execute(select(Recipe.slug, Recipe.id).where(Recipe.slug.in_(slugs)))
    found = {slug: rid for slug, rid in rows.all()}
    return [str(found[slug]) for slug in slugs]


def body(dishes: list[str]) -> dict[str, Any]:
    return {"date": str(TOMORROW), "meal": "lunch", "recipe_ids": dishes, "price_paise": 11_000}


async def rules(db: AsyncSession) -> dict[str, tuple[str, dict[str, bool]]]:
    """Each recipe's diet and rules, as plain values (the requests expire the session's rows)."""
    rows = await db.execute(select(Recipe.slug, Recipe.diet, Recipe.rules))
    return {slug: (diet, dict(found)) for slug, diet, found in rows.all()}


async def lata(
    api: httpx2.AsyncClient, google: FakeGoogle, db: AsyncSession, *skills: str
) -> tuple[dict[str, str], uuid.UUID]:
    partner_id = await kitchen(db, LATA, "Lata tai", skills=skills or ("veg",))
    headers, _ = await as_user(api, google, LATA)
    return headers, partner_id


@time_machine.travel(NOW, tick=False)
async def test_a_kitchen_offers_a_menu_with_a_product_of_its_own_and_the_hub_sees_it(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    auth, partner_id = await lata(api, google, db_session)
    vikram, _ = await as_user(api, google, VIKRAM)
    dishes = await recipe_ids(db_session, "dal-tadka", "chapati")

    made = await api.post(MENUS, json=body(dishes), headers=auth)
    again = await api.post(MENUS, json=body(dishes), headers=auth)
    named = await api.post(
        MENUS,
        json={
            **body(dishes),
            "meal": "dinner",
            "name": {"en": "Ghar ki thali", "hi": "घर की थाली"},
        },
        headers=auth,
    )
    mine = await api.get(MENUS, headers={**auth, "Accept-Language": "hi"})
    hub = await api.get(f"/v1/hubs/{made.json()['hub_id']}/tiffin-menus", headers=vikram)
    products = await api.get("/v1/products?limit=100", headers=auth)
    tiffins = await api.get("/v1/products?kind=tiffin", headers=auth)

    assert made.status_code == 201, made.text
    assert made.headers["ETag"] == '"1"' and made.headers["Cache-Control"] == "no-store"
    out = made.json()
    assert (out["status"], out["version"], out["date"], out["meal"]) == (
        "submitted",
        1,
        str(TOMORROW),
        "lunch",
    )
    assert out["kitchen"] == {"partner_id": str(partner_id), "display_name": "Lata tai"}
    assert [d["recipe_id"] for d in out["dishes"]] == dishes
    assert out["price_paise"] == 11_000 and out["note"] is None
    assert out["order_by"] == "2026-10-10T15:30:00Z"
    assert code(again) == (409, "catalog.menu_exists")
    assert again.json()["menu_id"] == out["id"]

    menu = await db_session.get(TiffinMenu, uuid.UUID(out["id"]))
    assert menu is not None
    product = await db_session.get(Product, menu.product_id)
    assert product is not None
    assert product.kind == "tiffin" and product.slug.startswith("tiffin-")
    assert (product.step_qty, product.step_unit) == (1, "piece")
    names = await db_session.execute(
        select(Recipe.names).where(Recipe.slug.in_(["dal-tadka", "chapati"])).order_by(Recipe.slug)
    )
    chapati, dal = [n["en"] for (n,) in names.all()]
    assert product.names["en"] == f"{dal}, {chapati}"  # the dishes' names, in menu order
    known = await rules(db_session)
    assert product.tags[0] == "veg"  # the tags follow the dishes' rules
    fasting = all(known[s][1].get("fasting_ok") for s in ("dal-tadka", "chapati"))
    assert ("fasting_ok" in product.tags) == fasting
    assert "jain" not in product.tags  # she has only the veg skill
    assert out["product"]["tags"] == product.tags

    assert named.status_code == 201, named.text
    named_product = named.json()["product"]
    assert named_product["name"] == "Ghar ki thali"
    hindi = next(m for m in mine.json()["items"] if m["meal"] == "dinner")
    assert hindi["product"]["name"] == "घर की थाली"
    assert [m["meal"] for m in mine.json()["items"]] == ["dinner", "lunch"]  # by date and meal

    assert {m["id"]: m["status"] for m in hub.json()["items"]} == {
        out["id"]: "submitted",
        named.json()["id"]: "submitted",
    }
    assert all(p["kind"] != "tiffin" for p in products.json()["items"])
    assert {p["id"] for p in tiffins.json()["items"]} >= {out["product"]["id"]}

    events = (
        await db_session.execute(
            select(OutboxEvent).where(OutboxEvent.event_type == "catalog.tiffin_menu_submitted")
        )
    ).scalars()
    assert {e.payload["menu_id"]: e.payload["version"] for e in events} == {
        out["id"]: 1,
        named.json()["id"]: 1,
    }
    audit = await db_session.scalar(
        select(AuditEntry).where(
            AuditEntry.entity_id == out["id"], AuditEntry.action == "catalog.tiffin_menu_submitted"
        )
    )
    assert audit is not None and audit.after is not None
    assert audit.after["status"] == "submitted"


@time_machine.travel(NOW, tick=False)
async def test_skills_follow_the_dishes_and_what_the_kitchen_can_cook(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    auth, _ = await lata(api, google, db_session, "veg", "jain", "diabetic", "no_onion_garlic")
    known = await rules(db_session)
    jain = sorted(s for s, (diet, r) in known.items() if r.get("jain_ok") and diet == "veg")[:2]
    assert jain, "the seed has jain-friendly dishes"

    made = await api.post(MENUS, json=body(await recipe_ids(db_session, *jain)), headers=auth)
    egg = await api.post(
        MENUS,
        json={**body(await recipe_ids(db_session, "egg-curry")), "meal": "dinner"},
        headers=auth,
    )

    assert made.status_code == 201, made.text
    tags = made.json()["product"]["tags"]
    dishes = [known[s][1] for s in jain]
    assert tags[0] == "veg" and "jain" in tags
    assert ("diabetic" in tags) == all(d.get("diabetic_ok") for d in dishes)
    assert ("no_onion_garlic" in tags) == all(d.get("no_onion_garlic") for d in dishes)
    assert code(egg) == (422, "catalog.menu_invalid")
    assert egg.json()["reasons"] == ["skills_missing"] and egg.json()["skills"] == ["egg"]


@time_machine.travel(NOW, tick=False)
async def test_a_menu_must_have_an_open_date_active_dishes_and_a_fair_price(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    auth, _ = await lata(api, google, db_session)
    dal = await recipe_ids(db_session, "dal-tadka")
    await db_session.execute(update(Recipe).where(Recipe.slug == "masoor-dal").values(active=False))
    await db_session.commit()
    inactive = await recipe_ids(db_session, "masoor-dal")

    today = await api.post(MENUS, json={**body(dal), "date": "2026-10-10"}, headers=auth)
    far = await api.post(MENUS, json={**body(dal), "date": "2026-10-25"}, headers=auth)
    last = await api.post(MENUS, json={**body(dal), "date": "2026-10-24"}, headers=auth)
    everything = await api.post(
        MENUS,
        json={
            **body([*inactive, str(uuid.uuid4())]),
            "date": "2026-10-09",
            "price_paise": 1_999,
        },
        headers=auth,
    )
    dear = await api.post(MENUS, json={**body(dal), "price_paise": 100_001}, headers=auth)
    twice = await api.post(MENUS, json=body(dal + dal), headers=auth)
    empty = await api.post(MENUS, json=body([]), headers=auth)
    status = await api.post(MENUS, json={**body(dal), "status": "approved"}, headers=auth)

    assert code(today) == (422, "catalog.menu_invalid")
    assert today.json()["reasons"] == ["date_out_of_range"]
    assert far.json()["reasons"] == ["date_out_of_range"]
    assert last.status_code == 201, last.text  # today + 14
    assert everything.json()["reasons"] == ["date_out_of_range", "recipe_inactive", "price_invalid"]
    assert dear.json()["reasons"] == ["price_invalid"]
    assert code(twice) == (422, "request.invalid")
    assert code(empty) == (422, "request.invalid")
    assert code(status) == (422, "request.invalid")

    with time_machine.travel(CUTOFF, tick=False):  # from 21:00 IST tomorrow is closed
        auth, _ = await as_user(api, google, LATA)
        closed = await api.post(MENUS, json=body(dal), headers=auth)
        after = await api.post(MENUS, json={**body(dal), "date": "2026-10-12"}, headers=auth)
    assert closed.json()["reasons"] == ["date_out_of_range"]
    assert after.status_code == 201, after.text


@time_machine.travel(NOW, tick=False)
async def test_she_edits_a_waiting_or_sent_back_menu_and_it_goes_to_review_again(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    auth, _ = await lata(api, google, db_session)
    vikram, _ = await as_user(api, google, VIKRAM)
    menu_id = (
        await api.post(MENUS, json=body(await recipe_ids(db_session, "dal-tadka")), headers=auth)
    ).json()["id"]
    url = f"{MENUS}/{menu_id}"
    dishes = await recipe_ids(db_session, "palak-dal", "jowar-bhakri")

    missing = await api.patch(url, json={"price_paise": 12_000}, headers=auth)
    stale = await api.patch(url, json={"price_paise": 12_000}, headers={**auth, "If-Match": '"9"'})
    fixed_date = await api.patch(
        url, json={"date": "2026-10-12"}, headers={**auth, "If-Match": '"1"'}
    )
    edited = await api.patch(
        url, json={"price_paise": 12_000, "recipe_ids": dishes}, headers={**auth, "If-Match": '"1"'}
    )
    sent = await api.post(
        f"/v1/tiffin-menus/{menu_id}/send-back", json={"note": "Add a sweet"}, headers=vikram
    )
    seen = (await api.get(MENUS, headers=auth)).json()["items"][0]
    resubmitted = await api.patch(
        url, json={"name": {"en": "Sunday thali"}}, headers={**auth, "If-Match": '"3"'}
    )
    approved = await api.post(f"/v1/tiffin-menus/{menu_id}/approve", json={}, headers=vikram)
    locked = await api.patch(url, json={"price_paise": 9_000}, headers={**auth, "If-Match": '"5"'})

    assert code(missing) == (428, "request.precondition_required")
    assert code(stale) == (412, "catalog.version_conflict")
    assert code(fixed_date) == (422, "request.invalid")
    assert edited.status_code == 200, edited.text
    assert edited.headers["ETag"] == '"2"'
    assert (edited.json()["status"], edited.json()["price_paise"]) == ("submitted", 12_000)
    assert [d["recipe_id"] for d in edited.json()["dishes"]] == dishes
    assert sent.status_code == 200, sent.text
    assert (seen["status"], seen["note"], seen["version"]) == ("sent_back", "Add a sweet", 3)
    assert seen["decided_by"]["user_id"]
    assert resubmitted.status_code == 200, resubmitted.text
    out = resubmitted.json()
    assert (out["status"], out["version"], out["note"], out["decided_by"]) == (
        "submitted",
        4,
        None,
        None,
    )
    assert out["product"]["name"] == "Sunday thali"
    assert approved.json()["status"] == "approved"
    assert code(locked) == (409, "catalog.menu_approved")


@time_machine.travel(NOW, tick=False)
async def test_she_withdraws_a_menu_it_leaves_the_customers_list_and_she_can_offer_it_again(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    auth, _ = await lata(api, google, db_session)
    vikram, _ = await as_user(api, google, VIKRAM)
    priya, _ = await as_user(api, google, PRIYA)
    menu_id = (
        await api.post(MENUS, json=body(await recipe_ids(db_session, "dal-tadka")), headers=auth)
    ).json()["id"]
    await api.post(f"/v1/tiffin-menus/{menu_id}/approve", json={}, headers=vikram)
    listed = await api.get(f"/v1/tiffin-menus?date={TOMORROW}", headers=priya)

    gone = await api.post(f"{MENUS}/{menu_id}/withdraw", json={}, headers=auth)
    again = await api.post(f"{MENUS}/{menu_id}/withdraw", json={}, headers=auth)
    after = await api.get(f"/v1/tiffin-menus?date={TOMORROW}", headers=priya)
    offered = await api.patch(f"{MENUS}/{menu_id}", json={}, headers={**auth, "If-Match": '"3"'})

    assert menu_id in [m["id"] for m in listed.json()["items"]]
    assert gone.status_code == 200, gone.text
    assert (gone.json()["status"], gone.json()["version"]) == ("withdrawn", 3)
    assert (again.json()["status"], again.json()["version"]) == ("withdrawn", 3)
    assert menu_id not in [m["id"] for m in after.json()["items"]]
    assert (offered.json()["status"], offered.json()["version"]) == ("submitted", 4)
    withdrawn = (
        (
            await db_session.execute(
                select(OutboxEvent).where(OutboxEvent.event_type == "catalog.tiffin_menu_withdrawn")
            )
        )
        .scalars()
        .all()
    )
    assert [e.payload["was"] for e in withdrawn] == ["approved"]  # the repeat published nothing


@time_machine.travel(NOW, tick=False)
async def test_nothing_moves_after_the_cut_off(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    auth, _ = await lata(api, google, db_session)
    menu_id = (
        await api.post(MENUS, json=body(await recipe_ids(db_session, "dal-tadka")), headers=auth)
    ).json()["id"]

    with time_machine.travel(CUTOFF, tick=False):
        auth, _ = await as_user(api, google, LATA)
        edit = await api.patch(
            f"{MENUS}/{menu_id}", json={"price_paise": 9_000}, headers={**auth, "If-Match": '"1"'}
        )
        gone = await api.post(f"{MENUS}/{menu_id}/withdraw", json={}, headers=auth)

    assert code(edit) == (409, "catalog.menu_closed")
    assert code(gone) == (409, "catalog.menu_closed")


@time_machine.travel(NOW, tick=False)
async def test_only_her_own_kitchen_and_only_while_it_may_cook(
    clients: ClientFactory, google: FakeGoogle, db_session: AsyncSession
) -> None:
    api = clients()
    priya, _ = await as_user(api, google, PRIYA)
    before, _ = await as_user(api, google, LATA)
    no_kitchen = await api.get(MENUS, headers=before)
    auth, partner_id = await lata(api, google, db_session)
    await find_or_create_user(db_session, GITA)
    await db_session.commit()
    await kitchen(db_session, GITA, "Gita")
    gita, _ = await as_user(api, google, GITA)
    dal = await recipe_ids(db_session, "dal-tadka")
    menu_id = (await api.post(MENUS, json=body(dal), headers=auth)).json()["id"]

    customer = await api.post(MENUS, json=body(dal), headers=priya)
    other_edit = await api.patch(
        f"{MENUS}/{menu_id}", json={"price_paise": 1}, headers={**gita, "If-Match": '"1"'}
    )
    other_withdraw = await api.post(f"{MENUS}/{menu_id}/withdraw", json={}, headers=gita)
    others_list = await api.get(MENUS, headers=gita)
    unknown = await api.post(f"{MENUS}/{uuid.uuid4()}/withdraw", json={}, headers=auth)
    wide = await api.get(f"{MENUS}?from=2026-10-01&to=2026-11-02", headers=auth)
    backwards = await api.get(f"{MENUS}?from=2026-10-12&to=2026-10-11", headers=auth)

    await db_session.execute(update(Partner).where(Partner.id == partner_id).values(status="left"))
    await db_session.commit()
    departed = await api.post(MENUS, json={**body(dal), "meal": "dinner"}, headers=auth)
    edit = await api.patch(
        f"{MENUS}/{menu_id}", json={"price_paise": 9_000}, headers={**auth, "If-Match": '"1"'}
    )
    take_down = await api.post(f"{MENUS}/{menu_id}/withdraw", json={}, headers=auth)

    assert code(no_kitchen) == (404, "catalog.kitchen_not_found")
    assert code(customer) == (403, "auth.forbidden")
    assert code(other_edit) == (404, "catalog.menu_not_found")
    assert code(other_withdraw) == (404, "catalog.menu_not_found")
    assert others_list.json()["items"] == []
    assert code(unknown) == (404, "catalog.menu_not_found")
    assert code(wide) == (422, "request.invalid")
    assert code(backwards) == (422, "request.invalid")
    assert code(departed) == (409, "catalog.kitchen_not_active")
    assert code(edit) == (409, "catalog.kitchen_not_active")
    assert take_down.json()["status"] == "withdrawn"
    assert await db_session.get(Kitchen, partner_id) is not None
