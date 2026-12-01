import assert from "node:assert/strict";
import { test } from "node:test";
import { deletionBody, deletionRefusal, supportReply } from "./account-deletion.js";

const valid = {
  reason: "  Email request,   ticket 4412 ",
  verifiedBy: "call_to_registered_number",
  note: "",
};

test("the body is tidied and leaves an empty note out", () => {
  assert.deepEqual(deletionBody(valid), {
    body: { reason: "Email request, ticket 4412", verified_by: "call_to_registered_number" },
  });
  assert.deepEqual(deletionBody({ ...valid, note: " Called at 11:05 " }), {
    body: {
      reason: "Email request, ticket 4412",
      verified_by: "call_to_registered_number",
      note: "Called at 11:05",
    },
  });
});

test("a phone number or email address never goes into the reason or note", () => {
  for (const reason of ["From 98000 10020", "+91-98000-10020 asked", "asha@example.in wrote"]) {
    const out = deletionBody({ ...valid, reason });
    assert.ok("error" in out && out.error.reason?.includes("phone numbers"), reason);
  }
  const note = deletionBody({ ...valid, note: "reply to a@b.in" });
  assert.ok("error" in note && note.error.note);
  // A ticket number or a date and time is fine.
  assert.ok("body" in deletionBody({ ...valid, reason: "Ticket 2026-1201-77" }));
  assert.ok("body" in deletionBody({ ...valid, reason: "Email of 2026-12-01 11:05" }));
});

test("a reason and a verification method are needed", () => {
  const out = deletionBody({ reason: "x", verifiedBy: "email", note: "" });
  assert.ok("error" in out);
  assert.deepEqual(Object.keys(out.error).sort(), ["reason", "verifiedBy"]);
});

test("a partner's open work is listed in plain words", () => {
  const refused = deletionRefusal("identity.deletion_blocked_open_duties", {
    duties: [
      { kind: "captain_bags", count: 3 },
      { kind: "rider_route", count: 1 },
    ],
  });
  assert.match(refused.message, /hub manager/);
  assert.deepEqual(refused.duties, [
    "3 bags still with her at the society (captain)",
    "A route for today or a coming day (rider)",
  ]);
});

test("other refusals read plainly and show the date of a deletion already scheduled", () => {
  const already = deletionRefusal("identity.deletion_already_scheduled", {
    purge_on: "2026-12-31",
  });
  assert.equal(already.message, "This account is already being deleted; it goes on 31 Dec.");
  assert.deepEqual(already.duties, []);
  assert.match(
    deletionRefusal("identity.staff_account", { roles: ["admin"] }).message,
    /staff roles/,
  );
  assert.match(deletionRefusal("something.new", {}).message, /did not work/);
});

test("the reply tells the person the date, the refund and how to keep the account", () => {
  const reply = supportReply({ purge_on: "2026-12-31", wallet_refund: { amount_paise: 41000 } });
  assert.match(reply, /31 Dec/);
  assert.match(reply, /₹410/);
  assert.match(reply, /Keep my account/);
  assert.doesNotMatch(supportReply({ purge_on: "2026-12-31", wallet_refund: null }), /wallet/);
});
