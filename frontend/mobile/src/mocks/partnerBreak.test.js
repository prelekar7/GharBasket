import { describe, expect, it } from "vitest";
import { skipContractGuard } from "@/test/contractGuard.js";
import { mockFetch } from "./index.js";
import { HUB_ID } from "./packer.js";

const call = (
  /** @type {string} */ method,
  /** @type {string} */ path,
  /** @type {string} */ role,
  /** @type {boolean} */ withKey = method !== "GET",
) =>
  mockFetch(
    new Request(`http://localhost${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        "x-gb-client": "web",
        "x-active-role": `${role}:${HUB_ID}`,
        ...(withKey ? { "idempotency-key": crypto.randomUUID() } : {}),
      },
    }),
  );
const signIn = (phone = "+919800001006") =>
  mockFetch(
    new Request("http://localhost/v1/auth/exchange", {
      method: "POST",
      headers: { "content-type": "application/json", "x-gb-client": "web" },
      body: JSON.stringify({ dev_phone: phone, device: { platform: "web", push_token: null } }),
    }),
  );
const mine = async (/** @type {string} */ role) =>
  (await (await call("GET", "/v1/partners/me", role)).json()).items[0];

describe("pause and resume (M8 §3.3)", () => {
  it("pauses and resumes a rider, and twice changes nothing", async () => {
    await signIn();
    const me = await mine("rider");
    expect(me).toMatchObject({ kind: "rider", status: "active", display_name: "Arjun Pawar" });
    const pause = await call("POST", `/v1/partners/${me.id}/pause`, "rider");
    expect((await pause.json()).status).toBe("paused");
    expect((await call("POST", `/v1/partners/${me.id}/pause`, "rider")).status).toBe(200);
    expect((await mine("rider")).status).toBe("paused");
    const resume = await call("POST", `/v1/partners/${me.id}/resume`, "rider");
    expect((await resume.json()).status).toBe("active");
  });

  it("shows a paused kitchen in her own partner record", async () => {
    await signIn("+919800001005");
    const me = await mine("kitchen_partner");
    expect(me.status).toBe("active");
    await call("POST", `/v1/partners/${me.id}/pause`, "kitchen_partner");
    expect((await mine("kitchen_partner")).status).toBe("paused");
  });

  it("needs an Idempotency-Key, a signed-in caller and her own partner id; a captain cannot pause", async () => {
    await signIn("+919800001007");
    const me = await mine("packer");
    skipContractGuard(1); // on purpose: no Idempotency-Key
    expect((await call("POST", `/v1/partners/${me.id}/pause`, "packer", false)).status).toBe(400);
    const other = await call("POST", `/v1/partners/${crypto.randomUUID()}/pause`, "packer");
    expect((await other.json()).code).toBe("partners.partner_not_found");
    const captain = await call("POST", `/v1/partners/${me.id}/pause`, "captain");
    expect(captain.status).toBe(409);
    expect((await captain.json()).code).toBe("partners.pause_not_allowed");
  });
});
