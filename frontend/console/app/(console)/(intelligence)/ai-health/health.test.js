import assert from "node:assert/strict";
import { test } from "node:test";
import { getResponse } from "../../../../mocks/contract.js";
import { KHARGHAR_HUB_ID, TALOJA_HUB_ID } from "../../../../mocks/hubs.js";
import { intelHandlers } from "../../../../mocks/intel.js";
import {
  hubWape,
  inSource,
  mlCard,
  modelRows,
  percentText,
  predictionSeries,
  tiles,
} from "./health.js";

/** @param {string | null} role */
const get = async (role) =>
  /** @type {Response} */ (
    await getResponse(
      intelHandlers,
      new Request("http://mock.gharbasket.local/v1/analytics/ai-health", {
        headers: role ? { "x-gb-role": role } : {},
      }),
    )
  );

test("the mock is admin only and never cached", async () => {
  assert.equal((await get(null)).status, 401);
  const denied = await get("hub_manager");
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).code, "auth.forbidden");
  const ok = await get("admin");
  assert.equal(ok.headers.get("cache-control"), "no-store");
  const body = await ok.json();
  assert.deepEqual(Object.keys(body).sort(), [
    "generated_at",
    "ml_service",
    "models",
    "predictions",
    "window_days",
  ]);
  assert.deepEqual(Object.keys(body.models[0]).sort(), ["drift", "hubs", "metrics", "model_name"]);
});

test("the simulator is `synthetic`; the pilot is `pilot` and `live`, never `mixed`", () => {
  assert.equal(inSource("simulator", "synthetic"), true);
  assert.equal(inSource("simulator", "pilot"), false);
  assert.equal(inSource("pilot", "live"), true);
  assert.equal(inSource("pilot", "mixed"), false);
});

test("tiles for one hub: WAPE against its backtest, drifted days, acceptance, fallback share", async () => {
  const health = await (await get("admin")).json();
  const t = tiles(health, "simulator", KHARGHAR_HUB_ID);
  assert.equal(t.wape, 0.142);
  assert.equal(t.wape_change_pts, 1.1);
  assert.deepEqual([t.drifted_days, t.scored_days], [0, 7]);
  assert.equal(t.acceptance, 0.91);
  assert.equal(percentText(t.fallback_share ?? 0), "1.4%");
  const taloja = tiles(health, "simulator", TALOJA_HUB_ID);
  assert.equal(taloja.wape_change_pts, 14);
  assert.equal(tiles(health, "pilot", KHARGHAR_HUB_ID).wape, null);
});

test("the models table has a row per model with numbers of the source; the pilot has none", async () => {
  const health = await (await get("admin")).json();
  const rows = modelRows(health, "simulator", KHARGHAR_HUB_ID);
  assert.deepEqual(
    rows.map((r) => r.key),
    ["forecast_lightgbm", "ranker_lightgbm", "planner_ml", "planner_fallback"],
  );
  assert.equal(rows[0].metric, "wape 14.2% (live)");
  assert.equal(rows[0].state, "healthy");
  assert.equal(modelRows(health, "simulator", TALOJA_HUB_ID)[0].state, "degraded");
  assert.deepEqual(modelRows(health, "pilot", KHARGHAR_HUB_ID), []);
});

test("chart series: answers per kind and WAPE per hub", async () => {
  const health = await (await get("admin")).json();
  const answers = predictionSeries(health);
  assert.deepEqual(answers.labels[0], "Weekly plan");
  assert.deepEqual([answers.ml[0], answers.fallback[0]], [412, 9]);
  const wape = hubWape(health, "simulator", { [KHARGHAR_HUB_ID]: "Kharghar hub" });
  assert.equal(wape.labels[0], "Kharghar hub");
  assert.deepEqual(wape.realised, [14.2, 31]);
  assert.deepEqual(wape.backtest, [13.1, 17]);
});

test("the ML service card names the status in words and lists what is served", async () => {
  const health = await (await get("admin")).json();
  const up = mlCard(health.ml_service);
  assert.equal(up.label, "Up");
  assert.deepEqual(up.served[0], { name: "Forecast lightgbm", version: "v12" });
  assert.equal(up.sync?.failing, false);
  const down = mlCard({ status: "down", served: [], registry_sync: null, checked_at: "x" });
  assert.equal(down.label, "Down");
  assert.equal(down.tone, "danger");
  assert.equal(down.sync, null);
  assert.equal(
    mlCard({ status: "not_configured", served: [], registry_sync: null, checked_at: "x" }).label,
    "Not configured",
  );
});

test("a registry sync failure is flagged only while it is newer than the last success", () => {
  const base = { status: /** @type {const} */ ("up"), served: [], checked_at: "x" };
  const sync = (/** @type {string | null} */ ok, /** @type {string | null} */ failed) => ({
    last_success_at: ok,
    last_failure_at: failed,
    last_error: failed ? "R2 refused the key" : null,
  });
  const failing = (/** @type {string | null} */ ok, /** @type {string | null} */ failed) =>
    mlCard({ ...base, registry_sync: sync(ok, failed) }).sync?.failing;
  assert.equal(failing("2026-10-06T10:00:00+05:30", "2026-10-06T10:30:00+05:30"), true);
  assert.equal(failing("2026-10-06T10:30:00+05:30", "2026-10-06T10:00:00+05:30"), false);
  assert.equal(failing(null, "2026-10-06T10:00:00+05:30"), true);
  assert.equal(failing(null, null), false);
});
