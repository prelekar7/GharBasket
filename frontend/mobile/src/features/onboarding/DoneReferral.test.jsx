import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n.js";
import { useOnboardingDraft } from "@/features/onboarding/draft.js";
import en from "@/locales/en-IN.json";
import { mockFetch } from "@/mocks/index.js";

// "You're all set" claims the neighbour's code kept from /join?ref= once the household exists
// (M9 §3.3), and says so; a refused code is explained and dropped.

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (/** @type {object} */ options) => ({ options }),
  redirect: (/** @type {object} */ to) => to,
  useNavigate: () => () => {},
  useLocation: () => ({ pathname: "/onboarding/done" }),
  useRouter: () => ({ history: { back: () => {} } }),
  Link: (/** @type {{ to: string, children: import("react").ReactNode }} */ { to, children }) => (
    <a href={to}>{children}</a>
  ),
}));

const { Route } = await import("@/routes/_auth/onboarding/done.jsx");
const Done = /** @type {{ options: { component: () => import("react").ReactNode } }} */ (
  /** @type {unknown} */ (Route)
).options.component;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** @type {HTMLDivElement} */
let host;
/** @type {import("react-dom/client").Root} */
let root;

beforeEach(async () => {
  await mockFetch(
    new Request("http://localhost/v1/auth/exchange", {
      method: "POST",
      headers: { "content-type": "application/json", "x-gb-client": "web" },
      body: JSON.stringify({
        dev_phone: "+919800000002",
        device: { platform: "web", push_token: null },
      }),
    }),
  );
  useOnboardingDraft.getState().reset();
  useOnboardingDraft
    .getState()
    .update({ societyId: "0199a000-0000-7000-8000-00000000b001", towerId: "b", flat: "402" });
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function render() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(host);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <Done />
      </QueryClientProvider>,
    );
  });
}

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

describe("onboarding done: the referral code from the invite", () => {
  it("claims the saved code once and drops it", async () => {
    useOnboardingDraft.getState().update({ referralCode: "M4N8PQ" });
    await render();
    await until(() => expect(host.textContent).toContain("Code applied"));
    expect(useOnboardingDraft.getState().referralCode).toBeNull();
  });

  it("explains a code that cannot be used and offers the field for another", async () => {
    useOnboardingDraft.getState().update({ referralCode: "ZZZZZZ" });
    await render();
    await until(() => expect(host.textContent).toContain(en.referral.error.unknown));
    expect(useOnboardingDraft.getState().referralCode).toBeNull();
  });
});
