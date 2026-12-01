import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n.js";
import { ProfileActions } from "@/components/ProfileActions.jsx";
import { useSession } from "@/lib/session.js";
import en from "@/locales/en-IN.json";
import { mockFetch } from "@/mocks/index.js";
import { OPEN_DUTIES_KEY, STALE_OTP_KEY } from "@/mocks/profile.js";

// Google Play: every user can delete the account from inside the app. Partners find "Delete my
// account" with their other account actions; the server may first ask them to finish open work
// (409 identity.deletion_blocked_open_duties) or to sign in again (403 fresh_otp_required).

const navigate = vi.fn();
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  useLocation: () => ({ pathname: "/rider/earnings" }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const signOut = vi.fn(async () => {});

/** @type {import("react-dom/client").Root} */
let root;
beforeEach(async () => {
  navigate.mockClear();
  signOut.mockClear();
  await mockFetch(
    new Request("http://localhost/v1/auth/exchange", {
      method: "POST",
      headers: { "content-type": "application/json", "x-gb-client": "web" },
      body: JSON.stringify({
        dev_phone: "+919800000001",
        device: { platform: "web", push_token: null },
      }),
    }),
  );
  useSession.setState({ roles: ["rider"], signOut });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<ProfileActions />));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

/** Waits (up to 3 s) until `check` stops throwing. @param {() => void} check */
async function until(check) {
  for (let i = 0; ; i++) {
    try {
      check();
      return;
    } catch (e) {
      if (i >= 60) throw e;
      await act(() => new Promise((r) => setTimeout(r, 50)));
    }
  }
}

/** @param {string} label */
const button = (label) => {
  const found = [...document.querySelectorAll("button")].find((b) => b.textContent === label);
  if (!found) throw new Error(`no button ${label}`);
  return found;
};
const text = () => document.body.textContent ?? "";
/** @param {string} label */
const press = (label) => act(async () => button(label).click());

/** "Delete my account", then the confirmation's "Delete account". */
async function confirmDelete() {
  await press(en.profile.delete);
  await until(() => expect(text()).toContain(en.profile.deletePartnerBody));
  await press(en.profile.deleteConfirm);
}

describe("a partner deletes her account", () => {
  it("asks with the partner text, then signs this phone out", async () => {
    await confirmDelete();
    await until(() => expect(signOut).toHaveBeenCalledOnce());
    expect(navigate).toHaveBeenCalledWith({ to: "/login" });
  });

  it("lists the work she still holds and deletes nothing", async () => {
    localStorage.setItem(
      OPEN_DUTIES_KEY,
      JSON.stringify([
        { kind: "captain_bags", count: 3 },
        { kind: "rider_route", count: 1 },
      ]),
    );
    await confirmDelete();
    await until(() => expect(text()).toContain(en.profile.deleteBlocked.title));
    expect(text()).toContain(en.profile.deleteBlocked.rider_route.replace("{n}", "1"));
    expect(text()).toContain(en.profile.deleteBlocked.captain_bags.replace("{n}", "3"));
    expect(signOut).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("sends her to sign in again when her code is too old, and back here after", async () => {
    localStorage.setItem(STALE_OTP_KEY, "1");
    await confirmDelete();
    await until(() => expect(text()).toContain(en.profile.deleteReauth.title));
    await press(en.profile.deleteReauth.confirm);
    await until(() => expect(signOut).toHaveBeenCalledOnce());
    expect(navigate).toHaveBeenCalledWith({ to: "/login", search: { next: "/rider/earnings" } });
  });
});
