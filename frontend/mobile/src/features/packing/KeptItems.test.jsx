import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/i18n.js";
import { setActiveRoleHeader } from "@/lib/api.js";
import { useSession } from "@/lib/session.js";
import en from "@/locales/en-IN.json";
import { mockFetch } from "@/mocks/index.js";
import { HUB_ID } from "@/mocks/packer.js";
import { ReturnedBag } from "./ReturnedBag.jsx";

// M6 §3.5 / ADR-0027 §2: a kept item rides on a box as its own line, and the packer says "Kept item:
// from the shelf" where it is picked; a bag back after a second miss is scanned in the packer app.
// Both screens run against the mock API.

const where = vi.hoisted(() => ({ bag: /** @type {string | undefined} */ (undefined) }));
vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (/** @type {object} */ options) => ({
    options,
    useSearch: () => ({ bag: where.bag }),
  }),
  redirect: (/** @type {object} */ to) => to,
  useNavigate: () => () => {},
  useLocation: () => ({ pathname: "/packer/pick" }),
  Outlet: () => null,
}));

/** @param {unknown} route */
const componentOf = (route) =>
  /** @type {{ options: { component: () => import("react").ReactNode } }} */ (route).options
    .component;
const Pick = componentOf((await import("@/routes/_auth/packer/pick.jsx")).Route);

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** @type {HTMLDivElement} */
let host;
/** @type {import("react-dom/client").Root | undefined} */
let root;

/** @param {string} path @param {object} [body] */
const api = async (path, body) =>
  (
    await mockFetch(
      new Request(`http://localhost${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          "content-type": "application/json",
          "x-gb-client": "web",
          "x-active-role": `packer:${HUB_ID}`,
        },
        body: body && JSON.stringify(body),
      }),
    )
  ).json();

beforeEach(async () => {
  await api("/v1/auth/exchange", {
    dev_phone: "+919800001007",
    device: { platform: "web", push_token: null },
  });
  setActiveRoleHeader(`packer:${HUB_ID}`);
  useSession.setState({
    grants: [{ role: "packer", scope_type: "hub", scope_id: HUB_ID, status: "verified" }],
  });
  const tasks = (await api(`/v1/hubs/${HUB_ID}/packing-tasks?limit=200`)).items;
  where.bag = tasks.find((/** @type {any} */ t) => t.seq === 8).bag_qr;
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  host.remove();
  setActiveRoleHeader(null);
});

/** @param {import("react").ReactNode} node */
async function render(node) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(host);
  await act(async () => {
    root?.render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
  });
}

/** Waits (up to 3 s) until `check` holds. @param {() => boolean} check */
async function until(check) {
  for (let i = 0; i < 60 && !check(); i++) await act(() => new Promise((r) => setTimeout(r, 50)));
  expect(check()).toBe(true);
}
const text = () => document.body.textContent ?? "";
const button = (/** @type {string} */ label) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const press = (/** @type {Element | undefined} */ el) =>
  act(async () => {
    el?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
/** @param {string} value */
const type = (value) =>
  act(async () => {
    const input = /** @type {HTMLInputElement} */ (document.querySelector("input"));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("the pick screen shows a kept item", () => {
  it("says Kept item: from the shelf on the carried line, and only there", async () => {
    await render(<Pick />);
    const showAll = () =>
      [...document.querySelectorAll("button")].find((b) =>
        /^Show all \d+ lines$/.test(b.textContent ?? ""),
      );
    await until(() => !!showAll());
    await press(showAll());
    await until(() => text().includes("Kept item: from the shelf"));
    expect(text().match(/Kept item: from the shelf/g)).toHaveLength(1);
    expect(text()).toMatch(/Kept item: from the shelf, \w wing, /);
  });
});

describe("Returned bag in the packer app", () => {
  it("records a returned bag from its typed code and says what to shelve", async () => {
    const tasks = (await api(`/v1/hubs/${HUB_ID}/packing-tasks?limit=200`)).items;
    const returned = tasks.find((/** @type {any} */ t) => t.seq === 21);
    await render(<ReturnedBag />);
    await press(button(en.packer.returned.open));
    await until(() => !!button(en.packer.returned.manual));
    await press(button(en.packer.returned.manual));
    await until(() => !!document.querySelector("input"));
    await type(returned.bag_qr);
    await press(button(en.packer.returned.use));
    await until(() => text().includes("Toor dal"));
    expect(text()).toContain("1 item kept on the shelf");
    expect(text()).toContain(returned.flat_label);
  });

  it("says why a bag is refused: not back yet, and not a bag label", async () => {
    const tasks = (await api(`/v1/hubs/${HUB_ID}/packing-tasks?limit=200`)).items;
    const notBack = tasks.find((/** @type {any} */ t) => t.seq === 20);
    await render(<ReturnedBag />);
    await press(button(en.packer.returned.open));
    await until(() => !!button(en.packer.returned.manual));
    await press(button(en.packer.returned.manual));
    await until(() => !!document.querySelector("input"));
    await type("B-214");
    await press(button(en.packer.returned.use));
    await until(() => text().includes(en.packer.returned.notBag));
    await type(notBack.bag_qr);
    await press(button(en.packer.returned.use));
    await until(() => text().includes(en.packer.returned.notBack));
  });
});
