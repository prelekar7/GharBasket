import { afterEach, describe, expect, it, vi } from "vitest";

/** @type {((position?: object, error?: { code?: string }) => void) | null} */
let callback = null;
const addWatcher = vi.fn(async (/** @type {object} */ _options, cb) => {
  callback = cb;
  return "watcher-1";
});
const removeWatcher = vi.fn(async () => {});
const openSettings = vi.fn(async () => {});
const checkPermissions = vi.fn(async () => ({ location: "prompt" }));
const requestPermissions = vi.fn(async (/** @type {object} */ _options) => ({
  location: "granted",
}));
const registerPlugin = vi.fn(() => ({
  addWatcher,
  removeWatcher,
  openSettings,
  checkPermissions,
  requestPermissions,
}));
vi.mock("@capacitor/core", () => ({ registerPlugin }));

/** Loads the wrapper with env.js reporting a native or a web build. @param {boolean} native */
async function load(native) {
  vi.resetModules();
  vi.doMock("@/lib/env.js", () => ({ NATIVE: native, MOCK: false, API_BASE: "" }));
  return import("./backgroundLocation.js");
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  callback = null;
  addWatcher.mockClear();
  removeWatcher.mockClear();
  openSettings.mockClear();
  checkPermissions.mockClear();
  requestPermissions.mockClear();
  registerPlugin.mockClear();
  vi.doUnmock("@/lib/env.js");
});

describe("startTracking in the Android app", () => {
  it("adds a background watcher with a notification and maps the location to a ping", async () => {
    const { startTracking } = await load(true);
    await import("@/i18n.js");
    await flush(); // i18next finishes its start-up
    const onPing = vi.fn();
    startTracking({ onPing });
    await flush();
    expect(registerPlugin).toHaveBeenCalledWith("BackgroundGeolocation");
    expect(addWatcher).toHaveBeenCalledOnce();
    expect(addWatcher.mock.calls[0][0]).toEqual({
      backgroundTitle: "Delivering for GharBasket",
      backgroundMessage: "Sharing your location while the route is in progress",
      requestPermissions: false, // Android asks only after the disclosure (Play)
      stale: false,
      distanceFilter: 10,
    });
    callback?.({
      latitude: 19.03,
      longitude: 73.07,
      accuracy: 12.6,
      speed: 4.2,
      bearing: 90.4,
      time: Date.parse("2026-11-01T06:00:00Z"),
    });
    callback?.({
      latitude: 19.04,
      longitude: 73.08,
      accuracy: 8,
      speed: null,
      bearing: null,
      time: null,
    });
    expect(onPing).toHaveBeenNthCalledWith(1, {
      at: "2026-11-01T06:00:00.000Z",
      lat: 19.03,
      lng: 73.07,
      accuracy_m: 13,
      speed_mps: 4.2,
      heading: 90,
    });
    expect(onPing.mock.calls[1][0]).toMatchObject({
      accuracy_m: 8,
      speed_mps: null,
      heading: null,
    });
  });

  it("removes the watcher when stopped, and stops listening", async () => {
    const { startTracking } = await load(true);
    const onPing = vi.fn();
    const stop = startTracking({ onPing });
    await flush();
    stop();
    await flush();
    expect(removeWatcher).toHaveBeenCalledWith({ id: "watcher-1" });
    callback?.({ latitude: 19, longitude: 73, accuracy: 5, speed: null, bearing: null, time: 1 });
    expect(onPing).not.toHaveBeenCalled();
  });

  it("removes the watcher even when stopped before the plugin has started", async () => {
    const { startTracking } = await load(true);
    startTracking({ onPing: vi.fn() })();
    await flush();
    expect(removeWatcher).toHaveBeenCalledWith({ id: "watcher-1" });
  });

  it("reports a refused permission as denied, any other error as failed", async () => {
    const { startTracking } = await load(true);
    const onError = vi.fn();
    startTracking({ onPing: vi.fn(), onError });
    await flush();
    callback?.(undefined, { code: "NOT_AUTHORIZED" });
    callback?.(undefined, { code: "OTHER" });
    expect(onError.mock.calls).toEqual([[{ kind: "denied" }], [{ kind: "failed" }]]);
  });

  it("reports a plugin that cannot start as failed", async () => {
    addWatcher.mockRejectedValueOnce(new Error("no service"));
    const { startTracking } = await load(true);
    const onError = vi.fn();
    startTracking({ onPing: vi.fn(), onError });
    await flush();
    expect(onError).toHaveBeenCalledWith({ kind: "failed" });
  });

  it("opens the app settings", async () => {
    const { openLocationSettings } = await load(true);
    await openLocationSettings();
    expect(openSettings).toHaveBeenCalledOnce();
  });
});

describe("the location permission (asked only after the disclosure)", () => {
  it("checks without asking, mapping Capacitor's states to three", async () => {
    const { locationPermission } = await load(true);
    /** @type {[string, string][]} */
    const cases = [
      ["granted", "granted"],
      ["prompt", "prompt"],
      ["prompt-with-rationale", "prompt"],
      ["denied", "denied"],
    ];
    for (const [state, expected] of cases) {
      checkPermissions.mockResolvedValueOnce({ location: state });
      expect(await locationPermission()).toBe(expected);
    }
    expect(requestPermissions).not.toHaveBeenCalled();
    expect(addWatcher).not.toHaveBeenCalled();
  });

  it("counts a check that fails as not granted", async () => {
    checkPermissions.mockRejectedValueOnce(new Error("bridge"));
    const { locationPermission } = await load(true);
    expect(await locationPermission()).toBe("prompt");
  });

  it("asks Android for the plugin's location alias", async () => {
    const { requestLocationPermission } = await load(true);
    expect(await requestLocationPermission()).toBe("granted");
    expect(requestPermissions).toHaveBeenCalledWith({ permissions: ["location"] });
    requestPermissions.mockResolvedValueOnce({ location: "denied" });
    expect(await requestLocationPermission()).toBe("denied");
    requestPermissions.mockRejectedValueOnce(new Error("bridge"));
    expect(await requestLocationPermission()).toBe("denied");
  });

  it("on the web is granted at once and never touches the plugin", async () => {
    const { locationPermission, requestLocationPermission } = await load(false);
    expect(await locationPermission()).toBe("granted");
    expect(await requestLocationPermission()).toBe("granted");
    expect(registerPlugin).not.toHaveBeenCalled();
  });
});

describe("toPing (the API's PingIn bounds)", () => {
  const raw = { time: 0, lat: 19, lng: 73, accuracy: 9, speed: 3, heading: 90 };
  it("rounds a bearing just under 360 to 0, never 360", async () => {
    const { toPing } = await load(false);
    expect(toPing({ ...raw, heading: 359.6 })?.heading).toBe(0);
    expect(toPing({ ...raw, heading: 359.4 })?.heading).toBe(359);
  });

  it("sends unknown or impossible speed and bearing as null", async () => {
    const { toPing } = await load(false);
    expect(toPing({ ...raw, speed: -1, heading: -1 })).toMatchObject({
      speed_mps: null,
      heading: null,
    });
    expect(toPing({ ...raw, speed: 150, heading: Number.NaN })).toMatchObject({
      speed_mps: null,
      heading: null,
    });
  });

  it("drops a ping without a usable position or accuracy", async () => {
    const { toPing } = await load(false);
    expect(toPing({ ...raw, accuracy: 10_000.6 })).toBeNull();
    expect(toPing({ ...raw, accuracy: Number.NaN })).toBeNull();
    expect(toPing({ ...raw, lat: 91 })).toBeNull();
    expect(toPing({ ...raw, lng: Number.POSITIVE_INFINITY })).toBeNull();
    expect(toPing({ ...raw, accuracy: 10_000 })?.accuracy_m).toBe(10_000);
  });
});

describe("startTracking on the web", () => {
  it("uses navigator.geolocation and never touches the plugin", async () => {
    /** @type {{ fix: ((p: object) => void) | null }} */
    const watcher = { fix: null };
    const watchPosition = vi.fn((cb) => {
      watcher.fix = cb;
      return 7;
    });
    const clearWatch = vi.fn();
    vi.stubGlobal("navigator", { geolocation: { watchPosition, clearWatch } });
    try {
      const { startTracking, openLocationSettings } = await load(false);
      const onPing = vi.fn();
      const stop = startTracking({ onPing });
      watcher.fix?.({
        timestamp: Date.parse("2026-11-01T06:00:00Z"),
        coords: { latitude: 19, longitude: 73, accuracy: 9.4, speed: null, heading: Number.NaN },
      });
      expect(onPing).toHaveBeenCalledWith({
        at: "2026-11-01T06:00:00.000Z",
        lat: 19,
        lng: 73,
        accuracy_m: 9,
        speed_mps: null,
        heading: null,
      });
      stop();
      expect(clearWatch).toHaveBeenCalledWith(7);
      await openLocationSettings();
      expect(registerPlugin).not.toHaveBeenCalled();
      expect(openSettings).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
