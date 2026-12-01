// Staff-assisted deletion (M1 §3.5): the mock answers with the real contract's fields and refusals, and the
// contract guard checks every request body against openapi.json.
import assert from "node:assert/strict";
import { test } from "node:test";
import { deletionBody } from "../lib/account-deletion.js";
import { adminHandlers } from "./admin.js";
import { ContractViolation, getResponse } from "./contract.js";
import { mockUuid } from "./util.js";

const PRIYA = mockUuid("b600", 8); // a customer with ₹410 in her wallet
const ARJUN = mockUuid("b600", 6); // a rider with today's route
const VIKRAM = mockUuid("b600", 2); // a hub manager

/** @param {string} userId @param {unknown} body @param {{ role?: string, key?: string }} [options] */
async function schedule(userId, body, { role = "admin", key = crypto.randomUUID() } = {}) {
  const response = await getResponse(
    adminHandlers,
    new Request(`http://mock.gharbasket.local/v1/admin/users/${userId}/deletion`, {
      method: "POST",
      headers: { "x-gb-role": role, "content-type": "application/json", "idempotency-key": key },
      body: JSON.stringify(body),
    }),
  );
  assert.ok(response, "no handler");
  return { status: response.status, body: await response.json() };
}

const made = deletionBody({
  reason: "Email request, ticket 4412",
  verifiedBy: "call_to_registered_number",
  note: "Called back at 11:05",
});
assert.ok("body" in made);
const BODY = made.body;

test("the page's body passes the contract and schedules the deletion with the refund", async () => {
  const first = await schedule(PRIYA, BODY, { key: "priya-once" });
  assert.equal(first.status, 202);
  assert.deepEqual(Object.keys(first.body).sort(), [
    "purge_on",
    "requested_at",
    "status",
    "user_id",
    "wallet_refund",
  ]);
  assert.equal(first.body.wallet_refund.amount_paise, 41000);
  assert.match(first.body.purge_on, /^\d{4}-\d\d-\d\d$/);

  const replay = await schedule(PRIYA, BODY, { key: "priya-once" });
  assert.deepEqual(replay, first);
  const again = await schedule(PRIYA, BODY);
  assert.equal(again.status, 409);
  assert.equal(again.body.code, "identity.deletion_already_scheduled");
  assert.equal(again.body.purge_on, first.body.purge_on);
});

test("a staff account and a partner with open work are refused", async () => {
  const staff = await schedule(VIKRAM, BODY);
  assert.equal(staff.status, 409);
  assert.equal(staff.body.code, "identity.staff_account");
  assert.deepEqual(staff.body.roles, ["hub_manager"]);

  const rider = await schedule(ARJUN, BODY);
  assert.equal(rider.status, 409);
  assert.equal(rider.body.code, "identity.deletion_blocked_open_duties");
  assert.deepEqual(rider.body.duties, [{ kind: "rider_route", count: 1 }]);
});

test("only an admin may schedule it, and the contract refuses a bad verification method", async () => {
  const manager = await schedule(PRIYA, BODY, { role: "hub_manager" });
  assert.equal(manager.status, 403);

  // The API would answer 422 request.invalid; the guard stops the test instead.
  await assert.rejects(
    schedule(ARJUN, { reason: "Ticket 1", verified_by: "email", extra: true }),
    (error) =>
      error instanceof ContractViolation &&
      /verified_by/.test(error.message) &&
      /extra/.test(error.message),
  );
});
