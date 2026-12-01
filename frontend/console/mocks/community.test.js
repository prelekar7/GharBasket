import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { communityHandlers } from "./community.js";
import { getResponse, invalidOnPurpose } from "./contract.js";
import { KHARGHAR_HUB_ID } from "./hubs.js";
import { NGO_ID } from "./ids.js";

const handlers = communityHandlers;
let keys = 0;

/**
 * @param {string} method @param {string} path
 * @param {{ role?: string | null, body?: unknown, key?: string, headers?: Record<string, string> }} [options]
 */
async function call(method, path, { role = "hub_manager", body, key, headers: extra = {} } = {}) {
  const headers = /** @type {Record<string, string>} */ ({ ...extra });
  if (role) headers["x-gb-role"] = role;
  if (method === "POST") headers["idempotency-key"] = key ?? `test-key-${++keys}`;
  return /** @type {Response} */ (
    await getResponse(
      handlers,
      new Request(`http://mock.gharbasket.local/v1/${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    )
  );
}
const id = (/** @type {string} */ group, /** @type {number} */ n) =>
  `0199${group}-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;

describe("point rates and drives", () => {
  test("rates carry the code, unit, points and the cap per donation", async () => {
    const { items } = await (await call("GET", "point-rates")).json();
    assert.deepEqual(
      items.find((/** @type {{ code: string }} */ r) => r.code === "clothes"),
      {
        code: "clothes",
        label: "Clothes",
        unit: "kg",
        points: 40,
        max_qty: 15,
      },
    );
    assert.equal((await call("GET", "point-rates", { role: null })).status, 401);
  });

  test("drives: running and upcoming by default, `state` asks for another; uuids and the contract's fields", async () => {
    const run = await (await call("GET", "drives")).json();
    assert.deepEqual(
      run.items.map((/** @type {{ state: string }} */ d) => d.state),
      ["running"],
    );
    const [diwali] = run.items;
    assert.match(diwali.id, /^[0-9a-f-]{36}$/);
    for (const key of [
      "code",
      "scope",
      "hub_id",
      "society_id",
      "codes",
      "multiplier",
      "ngo",
      "goal_items",
      "progress",
    ])
      assert.ok(key in diwali, key);
    const ended = await (await call("GET", "drives?state=ended")).json();
    assert.equal(ended.items[0].state, "ended");
    assert.equal(ended.next_cursor, null);
  });

  test("a hub manager starts a hub drive; platform drives are for admins; dates are checked", async () => {
    const body = {
      code: "winter-2026",
      name: { en: "Winter drive", hi: "Winter drive", mr: "Winter drive" },
      description: null,
      scope: "hub",
      hub_id: KHARGHAR_HUB_ID,
      society_id: null,
      codes: ["clothes"],
      multiplier: 1.5,
      starts_on: "2026-12-01",
      ends_on: "2026-12-31",
      ngo_id: null,
      goal_items: null,
    };
    const made = await call("POST", "admin/drives", { body });
    assert.equal(made.status, 201);
    assert.equal((await made.json()).state, "upcoming");
    const platform = await call("POST", "admin/drives", {
      body: { ...body, scope: "platform", hub_id: null },
    });
    assert.equal(platform.status, 403);
    assert.equal((await platform.json()).code, "auth.forbidden");
    assert.equal(
      (
        await call("POST", "admin/drives", {
          role: "admin",
          body: { ...body, scope: "platform", hub_id: null },
        })
      ).status,
      201,
    );
    const backwards = await call("POST", "admin/drives", {
      body: { ...body, ends_on: "2026-11-01" },
    });
    assert.equal((await backwards.json()).code, "community.drive_dates_invalid");
    const noKey = await invalidOnPurpose(() =>
      getResponse(
        handlers,
        new Request("http://mock.gharbasket.local/v1/admin/drives", {
          method: "POST",
          headers: { "x-gb-role": "admin" },
          body: "{}",
        }),
      ),
    );
    assert.equal(noKey?.status, 400);
  });

  test("a repeated Idempotency-Key replays the first drive", async () => {
    const body = {
      code: "once",
      name: { en: "Once", hi: "Once", mr: "Once" },
      scope: "hub",
      hub_id: KHARGHAR_HUB_ID,
      codes: ["toys"],
      multiplier: 2,
      starts_on: "2026-11-01",
      ends_on: "2026-11-02",
    };
    const a = await (await call("POST", "admin/drives", { body, key: "same" })).json();
    const b = await (await call("POST", "admin/drives", { body, key: "same" })).json();
    assert.equal(a.id, b.id);
  });
});

describe("NGOs", () => {
  test("only admins add one; a coordinator lists only their own; it starts unverified", async () => {
    // NgoIn: what the Drives page sends (drives/actions.js addNgo).
    const body = {
      name: "Seva Shala",
      kind: "school",
      hub_ids: [KHARGHAR_HUB_ID],
      accepts: ["items"],
    };
    assert.equal((await call("POST", "admin/ngos", { body })).status, 403);
    const made = await call("POST", "admin/ngos", { role: "admin", body });
    assert.equal(made.status, 201);
    const ngo = await made.json();
    assert.equal(ngo.verified, false);
    assert.equal(ngo.coordinator, null);
    const own = await (await call("GET", "ngos", { role: "ngo_coordinator" })).json();
    assert.deepEqual(
      own.items.map((/** @type {{ id: string }} */ n) => n.id),
      [NGO_ID.first],
    );
    const bad = await invalidOnPurpose(() =>
      call("POST", "admin/ngos", {
        role: "admin",
        body: { name: "", kind: "nope" },
      }),
    );
    assert.equal(bad.status, 422);
  });
});

describe("donations", () => {
  test("scheduled pickups come with their photo links before the van collects them", async () => {
    const { items } = await (
      await call("GET", `admin/donations?hub_id=${KHARGHAR_HUB_ID}&status=scheduled`)
    ).json();
    assert.equal(items.length, 1);
    assert.equal(items[0].status, "scheduled");
    assert.equal(items[0].picked_up_by, null);
    assert.equal(items[0].photo_urls.length, items[0].photos);
  });

  test("the queue is oldest first, with the donor's place and photo links, filtered by status", async () => {
    const { items } = await (
      await call("GET", `admin/donations?hub_id=${KHARGHAR_HUB_ID}&status=picked_up`)
    ).json();
    assert.equal(items.length, 2);
    assert.ok(
      items.every(
        (/** @type {Record<string, any>} */ d) =>
          d.status === "picked_up" && d.tower && d.flat && d.photo_urls.length === d.photos,
      ),
    );
    assert.equal((await call("GET", "admin/donations", { role: "ngo_coordinator" })).status, 403);
  });

  test("verify: points by the spec's rule, counted may add a code, verified once, a second verify is 409", async () => {
    const [first] = (await (await call("GET", "admin/donations?status=picked_up")).json()).items;
    const nothing = await call("POST", `donations/${first.id}/verify`, {
      body: { counted: { toys: 0, books: 0 }, has_unsuitable: false },
    });
    assert.equal((await nothing.json()).code, "community.nothing_counted");
    const step = await call("POST", `donations/${first.id}/verify`, {
      body: { counted: { toys: 1.5 }, has_unsuitable: false },
    });
    assert.equal((await step.json()).code, "community.donation_qty_invalid");
    const ok = await call("POST", `donations/${first.id}/verify`, {
      body: { counted: { toys: 4, books: 5 }, has_unsuitable: false },
    });
    assert.equal(ok.status, 200);
    const done = await ok.json();
    assert.equal(done.status, "verified");
    assert.equal(done.points_awarded, (4 * 15 + 5 * 10) * 2);
    assert.equal(
      done.items.reduce(
        (/** @type {number} */ n, /** @type {{ points: number }} */ i) => n + i.points,
        0,
      ),
      done.points_awarded,
    );
    const again = await call("POST", `donations/${first.id}/verify`, {
      body: { counted: { toys: 1 }, has_unsuitable: false },
    });
    assert.equal(again.status, 409);
    assert.equal((await again.json()).code, "community.donation_already_verified");
  });

  test("reject: a reason is needed, it earns nothing, and it cannot then be verified", async () => {
    const [second] = (await (await call("GET", "admin/donations?status=picked_up")).json()).items;
    assert.equal(
      (
        await invalidOnPurpose(() =>
          call("POST", `donations/${second.id}/reject`, { body: { reason: "nope" } }),
        )
      ).status,
      422,
    );
    const done = await (
      await call("POST", `donations/${second.id}/reject`, { body: { reason: "unusable" } })
    ).json();
    assert.equal(done.status, "rejected");
    assert.equal(done.points_awarded, null);
    const late = await call("POST", `donations/${second.id}/verify`, {
      body: { counted: { books: 1 } },
    });
    assert.equal(late.status, 409);
  });

  test("an unknown donation is 404 community.donation_not_found", async () => {
    const res = await call("POST", `donations/${id("ba00", 999)}/verify`, {
      body: { counted: { books: 1 } },
    });
    assert.equal(res.status, 404);
    assert.equal((await res.json()).code, "community.donation_not_found");
  });
});

describe("changing point rates, NGOs and drives", () => {
  const ADMIN = { role: "admin" };
  const label = { en: "Clothes", hi: "कपड़े", mr: "कपडे" };

  test("a point rate is changed by an admin only, in three languages, and the GET follows the request's language", async () => {
    const put = (/** @type {object} */ body, role = "admin") =>
      call("PUT", "admin/point-rates/clothes", { role, body });
    const rate = { points: 45, max_qty: 12.5, label };
    assert.equal((await put(rate, "hub_manager")).status, 403);
    assert.equal((await invalidOnPurpose(() => put({ ...rate, points: 0 }))).status, 422);
    assert.equal((await put({ ...rate, max_qty: 12.3 })).status, 422);
    assert.equal(
      (await invalidOnPurpose(() => put({ ...rate, label: { en: "Clothes" } }))).status,
      422,
    );
    assert.equal(
      (await call("PUT", "admin/point-rates/shoes", { ...ADMIN, body: rate })).status,
      404,
    );
    const done = await (await put(rate)).json();
    assert.deepEqual([done.code, done.points, done.max_qty], ["clothes", 45, 12.5]);
    const hi = await (
      await call("GET", "point-rates", { headers: { "accept-language": "hi" } })
    ).json();
    assert.equal(hi.items.find((/** @type {any} */ r) => r.code === "clothes").label, "कपड़े");
    const en = await (await call("GET", "point-rates")).json();
    assert.equal(en.items.find((/** @type {any} */ r) => r.code === "clothes").points, 45);
    await put({ points: 40, max_qty: 15, label }); // as seeded, for the donation tests
  });

  test("an NGO needs its version in If-Match, a stale one is refused, and a change bumps it", async () => {
    const { items } = await (await call("GET", "ngos", ADMIN)).json();
    const ngo = items.find((/** @type {any} */ n) => !n.verified);
    const path = `admin/ngos/${ngo.id}`;
    const patch = (/** @type {object} */ body, /** @type {number} */ version, role = "admin") =>
      call("PATCH", path, { role, body, headers: { "if-match": `"${version}"` } });
    assert.equal(
      (await invalidOnPurpose(() => call("PATCH", path, { ...ADMIN, body: { verified: true } })))
        .status,
      428,
    );
    const stale = await patch({ verified: true }, 99);
    assert.equal(stale.status, 412);
    assert.equal((await stale.json()).code, "request.version_mismatch");
    const body = await (
      await patch({ verified: true, status: "paused", note: null }, ngo.version)
    ).json();
    assert.deepEqual(
      [body.verified, body.status, body.note, body.version],
      [true, "paused", null, ngo.version + 1],
    );
    const same = await (await patch({ verified: true }, body.version)).json();
    assert.equal(same.version, body.version, "nothing changed, so the version stays");
    assert.equal((await patch({}, 1, "hub_manager")).status, 403);
    assert.equal((await invalidOnPurpose(() => patch({ kind: "zoo" }, body.version))).status, 422);
  });

  test("drive names are read per language and changed in all three at once; a description can be cleared to null", async () => {
    const list = async (/** @type {string} */ lang) =>
      (
        await (
          await call("GET", "drives", { ...ADMIN, headers: { "accept-language": lang } })
        ).json()
      ).items;
    const find = (/** @type {any[]} */ items) => items.find((d) => d.code === "diwali-2026");
    const [en, hi, mr] = [find(await list("en")), find(await list("hi")), find(await list("mr"))];
    assert.deepEqual(
      [en.name, hi.name, mr.name],
      ["Diwali drive", "दिवाली अभियान", "दिवाळी मोहीम"],
    );
    const patch = (/** @type {any} */ drive, /** @type {object} */ body) =>
      call("PATCH", `admin/drives/${drive.id}`, {
        ...ADMIN,
        body,
        headers: { "if-match": `"${drive.version}"`, "accept-language": "mr" },
      });
    assert.equal(
      (await invalidOnPurpose(() => patch(en, { name: { en: "Diwali drive", hi: "x" } }))).status,
      422,
    );
    assert.equal(
      (await invalidOnPurpose(() => patch(en, { description: { en: "only English" } }))).status,
      422,
    );
    const renamed = await (
      await patch(en, { name: { en: "Festival drive", hi: "उत्सव अभियान", mr: "सण मोहीम" } })
    ).json();
    assert.equal(renamed.name, "सण मोहीम", "the answer follows the request's language");
    assert.equal(find(await list("hi")).name, "उत्सव अभियान");
    assert.equal(find(await list("en")).name, "Festival drive");
    const cleared = await (await patch(renamed, { description: null })).json();
    assert.equal(cleared.description, null);
    assert.equal(find(await list("hi")).description, null);
    await patch(cleared, {
      name: { en: "Diwali drive", hi: "दिवाली अभियान", mr: "दिवाळी मोहीम" },
    }); // as seeded, for the next test
  });

  test("a running drive can only be extended, a hub manager keeps to their hub, and cancelling is final", async () => {
    const { items } = await (await call("GET", "drives", ADMIN)).json();
    const diwali = items.find((/** @type {any} */ d) => d.code === "diwali-2026");
    const patch = (/** @type {any} */ drive, /** @type {object} */ body, role = "admin") =>
      call("PATCH", `admin/drives/${drive.id}`, {
        role,
        body,
        headers: { "if-match": `"${drive.version}"` },
      });
    const shorter = await patch(diwali, { ends_on: "2026-10-20" });
    assert.equal(shorter.status, 422);
    assert.equal((await shorter.json()).code, "community.drive_dates_invalid");
    assert.equal((await invalidOnPurpose(() => patch(diwali, { multiplier: 3.5 }))).status, 422);
    assert.equal(
      (await patch(diwali, {}, "hub_manager")).status,
      403,
      "a platform drive is the admin's",
    );
    const longer = await (
      await patch(diwali, { ends_on: "2026-11-10", goal_items: 300, multiplier: 2.5 })
    ).json();
    assert.deepEqual(
      [longer.ends_on, longer.goal_items, longer.multiplier, longer.version],
      ["2026-11-10", 300, 2.5, diwali.version + 1],
    );
    const unset = await (await patch(longer, { ngo_id: null })).json();
    assert.equal(unset.ngo, null);
    const cancelled = await (await patch(unset, { state: "cancelled" })).json();
    assert.equal(cancelled.state, "cancelled");
    const gone = await call("GET", "drives?state=cancelled", ADMIN);
    assert.ok((await gone.json()).items.some((/** @type {any} */ d) => d.id === diwali.id));
  });
});
