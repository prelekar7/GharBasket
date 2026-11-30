import { describe, expect, it } from "vitest";
import { skipContractGuard } from "@/test/contractGuard.js";
import { mockFetch } from "./index.js";

// The referral mock (M9 §3.3) answers like the API: my code and link, one claim per person, and the
// contract's refusals in its order.

const post = (/** @type {string} */ path, /** @type {object} */ body, key = "key-1") =>
  mockFetch(
    new Request(`http://localhost${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": key },
      body: JSON.stringify(body),
    }),
  );
const signIn = (/** @type {string} */ phone) =>
  mockFetch(
    new Request("http://localhost/v1/auth/exchange", {
      method: "POST",
      headers: { "content-type": "application/json", "x-gb-client": "web" },
      body: JSON.stringify({ dev_phone: phone, device: { platform: "web", push_token: null } }),
    }),
  );
const getJson = async (/** @type {string} */ path) =>
  (await mockFetch(new Request(`http://localhost${path}`))).json();

describe("referrals (M9 §3.3)", () => {
  it("shows my code, the link with ?ref= and the rewards, never the neighbour", async () => {
    await signIn("+919800000002");
    const r = await getJson("/v1/referrals");
    expect(r.code).toBe("K7Q2XD");
    expect(r.link).toMatch(/\/s\/[a-z0-9-]+\?ref=K7Q2XD$/);
    expect(r.rewards).toEqual({ referrer_points: 250, referee_points: 250, monthly_cap: 10 });
    expect(r.referred_by).toBeNull();
    expect(Object.keys(r.items[0]).sort()).toEqual(
      ["converted_on", "id", "joined_on", "points", "status"].sort(),
    );
  });

  it("takes a claim once, in any case, and the same key replays the same answer", async () => {
    await signIn("+919800000003");
    const first = await post("/v1/referrals", { code: " m4n8pq " }, "ref-1");
    expect(first.status).toBe(201);
    const made = await first.json();
    expect(made).toMatchObject({ status: "joined", referee_points: 250 });
    const replay = await post("/v1/referrals", { code: "M4N8PQ" }, "ref-1");
    expect((await replay.json()).id).toBe(made.id);
    expect((await getJson("/v1/referrals")).referred_by).toEqual({
      status: "joined",
      points: null,
    });
    const again = await post("/v1/referrals", { code: "M4N8PQ" }, "ref-2");
    expect([again.status, (await again.json()).code]).toEqual([409, "community.already_referred"]);
  });

  it("refuses with the contract's codes", async () => {
    await signIn("+919800000004");
    const code = async (/** @type {string} */ c) => {
      const res = await post("/v1/referrals", { code: c }, `k-${c}`);
      return [res.status, (await res.json()).code];
    };
    expect(await code("ZZZZZZ")).toEqual([404, "community.referral_code_unknown"]);
    expect(await code("K7Q2XD")).toEqual([422, "community.referral_self"]);
    expect(await code("OLD14D")).toEqual([409, "community.referral_window_closed"]);
    skipContractGuard(1); // on purpose: no Idempotency-Key
    const noKey = await mockFetch(
      new Request("http://localhost/v1/referrals", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: "M4N8PQ" }),
      }),
    );
    expect((await noKey.json()).code).toBe("request.idempotency_key_required");
  });
});
