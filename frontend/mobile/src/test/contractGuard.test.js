import { describe, expect, it } from "vitest";
import { checkRequest, guardRequest, skipContractGuard, takeViolations } from "./contractGuard.js";

// The guard itself: what it refuses, and that it answers the way the API does.

const ID = "0199a000-0000-7000-8000-000000000001";

/** @param {string} method @param {string} path @param {unknown} [body] @param {Record<string, string>} [headers] */
const req = (method, path, body, headers = {}) =>
  new Request(`http://localhost${path}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

/** The problem the guard answers with, or null when the request matches the contract. @param {Request} r */
async function refusal(r) {
  const found = await checkRequest(r);
  return found ? { status: found.response.status, ...(await found.response.json()) } : null;
}

const consent = { purpose: "whatsapp", version: "v1", granted: true };

describe("contract guard (backend/api/openapi.json)", () => {
  it("lets a request that matches the contract through", async () => {
    expect(await refusal(req("POST", "/v1/consents", consent))).toBeNull();
    expect(await refusal(req("GET", "/v1/households/me"))).toBeNull();
  });

  it("refuses an unknown field, a missing one, a value outside the enum, naming the field", async () => {
    const extra = await refusal(req("POST", "/v1/consents", { ...consent, note: "x" }));
    expect(extra).toMatchObject({ status: 422, code: "request.invalid" });
    expect(extra.errors[0]).toMatchObject({ loc: ["body", "note"], type: "additionalProperties" });
    const missing = await refusal(
      req("POST", "/v1/consents", { purpose: "whatsapp", version: "v1" }),
    );
    expect(missing.errors[0]).toMatchObject({ loc: ["body", "granted"], type: "required" });
    const purpose = await refusal(req("POST", "/v1/consents", { ...consent, purpose: "sms" }));
    expect(purpose.errors[0]).toMatchObject({ loc: ["body", "purpose"], type: "enum" });
  });

  it("follows $refs into nested schemas, with types and bounds", async () => {
    const pings = (/** @type {object} */ ping) => ({
      route_id: ID,
      pings: [{ at: "2026-11-01T06:00:00Z", lat: 19, lng: 73, accuracy_m: 9, ...ping }],
    });
    expect(await refusal(req("POST", "/v1/riders/me/location", pings({})))).toBeNull();
    const heading = await refusal(req("POST", "/v1/riders/me/location", pings({ heading: 360 })));
    expect(heading.errors.map((/** @type {any} */ e) => e.loc.join("."))).toContain(
      "body.pings.0.heading",
    );
    const type = await refusal(req("POST", "/v1/riders/me/location", pings({ lat: "19" })));
    expect(type.errors[0].loc).toEqual(["body", "pings", 0, "lat"]);
  });

  it("checks path and query parameters, and refuses unknown query parameters", async () => {
    const path = await refusal(req("POST", "/v1/notifications/n-1/read"));
    expect(path.errors[0]).toMatchObject({ loc: ["path", "notification_id"] });
    expect(await refusal(req("POST", `/v1/notifications/${ID}/read`))).toBeNull();
    const query = await refusal(req("GET", "/v1/wallet/entries?limit=1&page=2"));
    expect(query.errors[0]).toMatchObject({ loc: ["query", "page"], type: "unknown" });
    expect((await refusal(req("GET", "/v1/wallet/entries?limit=101"))).errors[0].loc).toEqual([
      "query",
      "limit",
    ]);
  });

  it("answers 400 without an Idempotency-Key and 428 without If-Match, where the API needs them", async () => {
    const rating = { order_id: ID, score: 4 };
    expect(await refusal(req("POST", "/v1/ratings", rating))).toMatchObject({
      status: 400,
      code: "request.idempotency_key_required",
    });
    expect(
      await refusal(req("POST", "/v1/ratings", rating, { "idempotency-key": "k" })),
    ).toBeNull();
    expect(
      await refusal(req("PATCH", `/v1/households/${ID}`, { diet: "veg" }, { "if-match": '"1"' })),
    ).toBeNull();
    expect(await refusal(req("PATCH", `/v1/households/${ID}`, { diet: "veg" }))).toMatchObject({
      status: 428,
      code: "request.precondition_required",
    });
  });

  it("refuses a path or a method the API does not have, and leaves the uncontracted mandates alone", async () => {
    expect((await refusal(req("GET", "/v1/nowhere"))).status).toBe(404);
    expect((await refusal(req("DELETE", "/v1/consents"))).status).toBe(405);
    expect(await refusal(req("POST", "/v1/mandates", { max_paise: 1 }))).toBeNull();
    expect(
      await refusal(new Request("https://r2.example/obj?sig=1", { method: "PUT" })),
    ).toBeNull();
  });

  it("records each refusal for the test to fail, and skips only what a test asks it to", async () => {
    const bad = () => req("POST", "/v1/consents", { ...consent, purpose: "sms" });
    skipContractGuard(1);
    expect(await guardRequest(bad())).toBeNull();
    const refused = await guardRequest(bad());
    expect(refused?.status).toBe(422);
    expect(takeViolations()).toEqual([expect.stringContaining("POST /v1/consents: body.purpose")]);
  });
});
