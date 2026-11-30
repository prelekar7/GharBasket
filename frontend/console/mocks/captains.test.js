import assert from "node:assert/strict";
import { test } from "node:test";
import { captainsHandlers } from "./captains.js";
import { getResponse, invalidOnPurpose } from "./contract.js";
import { SOCIETY_ID } from "./ids.js";
import { partnersStore } from "./partners.js";

const SUNRISE = SOCIETY_ID["sunrise-towers"];
const KRISHNA = SOCIETY_ID["krishna-kunj"];
let keyCount = 0;

/**
 * @param {string} method @param {string} path
 * @param {{ body?: unknown, role?: string }} [options]
 */
async function call(method, path, { body, role = "hub_manager" } = {}) {
  const headers = /** @type {Record<string, string>} */ ({ "x-gb-role": role });
  if (method === "POST") headers["idempotency-key"] = `k${++keyCount}`;
  const response = await getResponse(
    captainsHandlers,
    new Request(`http://mock.gharbasket.local${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  assert.ok(response, `no handler for ${method} ${path}`);
  return { status: response.status, body: /** @type {any} */ (await response.json()) };
}

const partner = (/** @type {string} */ name) =>
  /** @type {any} */ (partnersStore().find((p) => p.name === name)).id;

test("a society lists its captains newest first, and only staff see them", async () => {
  const all = await call("GET", `/v1/societies/${SUNRISE}/captains`);
  assert.deepEqual(
    all.body.items.map((/** @type {any} */ c) => [c.display_name, c.status]),
    [
      ["Meena tai", "active"],
      ["Rekha tai", "ended"],
    ],
  );
  const active = await call("GET", `/v1/societies/${SUNRISE}/captains?status=active`);
  assert.equal(active.body.items.length, 1);
  const franchise = await call("GET", `/v1/societies/${SUNRISE}/captains`, {
    role: "franchise_owner",
  });
  assert.equal(franchise.status, 403);
  const unknown = await call("GET", "/v1/societies/0199ffff-0000-7000-8000-000000000000/captains");
  assert.equal(unknown.body.code, "community.society_not_found");
});

test("appointing follows the M9 rules, and ending frees the society", async () => {
  const savita = partner("Savita Kale");
  const meena = partner("Meena Jadhav");
  const lata = partner("Lata Shinde");
  const appoint = (/** @type {string} */ society, /** @type {object} */ body) =>
    call("POST", `/v1/societies/${society}/captains`, { body });

  assert.equal(
    (await appoint(KRISHNA, { partner_id: lata })).body.code,
    "community.partner_not_eligible",
  );
  assert.equal(
    (await appoint(KRISHNA, { partner_id: meena })).body.code,
    "community.captain_not_resident",
  );
  const made = await appoint(KRISHNA, { partner_id: savita });
  assert.equal(made.status, 201);
  assert.deepEqual(
    [made.body.status, made.body.appointed_by, made.body.display_name],
    ["active", "hub", "Savita tai"],
  );
  assert.equal(
    (await appoint(KRISHNA, { partner_id: savita })).body.code,
    "community.captain_exists",
  );
  assert.equal(
    (await appoint(SUNRISE, { partner_id: savita })).body.code,
    "community.captain_not_resident",
  );

  const end = (/** @type {string} */ id, /** @type {object} */ body) =>
    call("POST", `/v1/captains/${id}/end`, { body });
  assert.equal((await invalidOnPurpose(() => end(made.body.id, { reason: "bored" }))).status, 422);
  const ended = await end(made.body.id, { reason: "hub_decision", note: "moved away" });
  assert.deepEqual([ended.body.status, ended.body.end_reason], ["ended", "hub_decision"]);
  assert.ok(ended.body.until);
  assert.equal(
    (await end(made.body.id, { reason: "hub_decision" })).body.code,
    "community.captain_already_ended",
  );
  assert.equal(
    (await end("0199ffff-0000-7000-8000-000000000000", { reason: "hub_decision" })).status,
    404,
  );
  // The society can have a captain again.
  assert.equal((await appoint(KRISHNA, { partner_id: savita })).status, 201);
});

test("replace ends the current captain and appoints the new one", async () => {
  // A second verified captain who lives in Sunrise Towers, where Meena serves.
  partnersStore().push({
    .../** @type {any} */ (partnersStore().find((p) => p.name === "Savita Kale")),
    id: "0199b300-0000-7000-8000-0000000000a1",
    name: "Pooja Rane",
    display_name: "Pooja tai",
    requested_society: { id: SUNRISE, name: "Sunrise Towers" },
  });
  const pooja = partner("Pooja Rane");
  const refused = await call("POST", `/v1/societies/${SUNRISE}/captains`, {
    body: { partner_id: pooja },
  });
  assert.equal(refused.body.code, "community.captain_exists");
  assert.ok(refused.body.captain_id);
  const replaced = await call("POST", `/v1/societies/${SUNRISE}/captains`, {
    body: { partner_id: pooja, replace: true },
  });
  assert.equal(replaced.status, 201);
  const history = await call("GET", `/v1/societies/${SUNRISE}/captains`);
  const meena = history.body.items.find((/** @type {any} */ c) => c.display_name === "Meena tai");
  assert.deepEqual([meena.status, meena.end_reason], ["ended", "replaced"]);
});
