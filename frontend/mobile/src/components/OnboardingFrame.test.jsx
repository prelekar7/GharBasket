import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n.js";
import { OnboardingFrame } from "@/components/OnboardingFrame.jsx";
import { useOnboardingDraft } from "@/features/onboarding/draft.js";
import { nextSearch } from "@/lib/search.js";
import { useSession } from "@/lib/session.js";
import en from "@/locales/en-IN.json";
import { mockFetch } from "@/mocks/index.js";
import { STALE_OTP_KEY } from "@/mocks/profile.js";

// Google Play: every user can delete the account from inside the app. A person who signed in but
// never finished sign-up has no household, so the route guards always send her back to
// onboarding: every onboarding screen therefore carries "Delete my account" (M1 §3.5).

const navigate = vi.fn();
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  useLocation: () => ({ pathname: "/onboarding/family" }),
  useRouter: () => ({ history: { back: () => {} } }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const signOut = vi.fn(async () => {});

/** @type {HTMLDivElement} */
let host;
/** @type {import("react-dom/client").Root} */
let root;
beforeEach(async () => {
  navigate.mockClear();
  signOut.mockClear();
  localStorage.removeItem(STALE_OTP_KEY);
  await mockFetch(
    new Request("http://localhost/v1/auth/exchange", {
      method: "POST",
      headers: { "content-type": "application/json", "x-gb-client": "web" },
      // A new phone number: no household, as someone who has not finished onboarding.
      body: JSON.stringify({
        dev_phone: "+919800000555",
        device: { platform: "web", push_token: null },
      }),
    }),
  );
  useSession.setState({ roles: ["customer"], activeRole: "customer", signOut });
  useOnboardingDraft.getState().reset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

/** @param {{ back?: boolean }} [props] */
const render = (props) =>
  act(async () =>
    root.render(
      <OnboardingFrame footer={<button type="button">Continue</button>} {...props}>
        <h1>Family</h1>
      </OnboardingFrame>,
    ),
  );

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
const button = (label) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === label);
const text = () => document.body.textContent ?? "";
/** @param {string} label */
const press = (label) =>
  act(async () => {
    const found = button(label);
    if (!found) throw new Error(`no button ${label}`);
    found.click();
  });

describe("someone who has not finished sign-up deletes her account", () => {
  it("finds the entry on the onboarding screen, below the main action", async () => {
    await render();
    const labels = [...document.querySelectorAll("button")].map((b) => b.textContent);
    expect(labels.indexOf(en.profile.delete)).toBeGreaterThan(labels.indexOf("Continue"));
  });

  it("asks with the sign-up text, then signs this phone out and goes to login", async () => {
    await render();
    await press(en.profile.delete);
    await until(() => expect(text()).toContain(en.profile.deleteOnboardingBody));
    // The same confirmation as everywhere else, with the 30 days to change her mind.
    expect(text()).toContain(en.profile.deleteTitle);
    expect(text()).toContain("30 days");
    await press(en.profile.deleteConfirm);
    await until(() => expect(signOut).toHaveBeenCalledOnce());
    expect(navigate).toHaveBeenCalledWith({ to: "/login" });
  });

  it("keeps the account when she cancels", async () => {
    await render();
    await press(en.profile.delete);
    await until(() => expect(text()).toContain(en.profile.deleteOnboardingBody));
    await press(en.profile.keep);
    await until(() => expect(text()).not.toContain(en.profile.deleteOnboardingBody));
    expect(signOut).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("signs in again after an old code and comes back to the same screen", async () => {
    localStorage.setItem(STALE_OTP_KEY, "1");
    await render();
    await press(en.profile.delete);
    await until(() => expect(text()).toContain(en.profile.deleteOnboardingBody));
    await press(en.profile.deleteConfirm);
    await until(() => expect(text()).toContain(en.profile.deleteReauth.title));
    expect(signOut).not.toHaveBeenCalled();
    await press(en.profile.deleteReauth.confirm);
    await until(() => expect(signOut).toHaveBeenCalledOnce());
    const search = { next: "/onboarding/family" };
    expect(navigate).toHaveBeenCalledWith({ to: "/login", search });
    // The login screen accepts that path, so the sign-in does not drop her anywhere else.
    expect(nextSearch(search)).toEqual(search);
  });

  it("is not offered on the last screen, nor while Profile edits a saved household", async () => {
    await render({ back: false });
    expect(button(en.profile.delete)).toBeUndefined();
    useOnboardingDraft.setState({ editing: { id: "h", version: 1 } });
    await render();
    expect(button(en.profile.delete)).toBeUndefined();
  });
});
