import { apiGet } from "@/lib/api.js";
import { getRole } from "@/lib/auth.js";
import { currentHub } from "@/lib/hub.js";
import { istDate } from "@/lib/payout-weeks.js";
import { DrivesView } from "./DrivesView.jsx";

export const metadata = { title: "Drives and NGOs" };

/**
 * The names of the point rates in Hindi and Marathi, by code. `GET /v1/point-rates` answers in one language (the
 * request's), but changing a rate sends all three, so the editor needs the others to keep them as they are.
 * @returns {Promise<Record<string, { hi: string, mr: string }>>}
 */
async function otherLabels() {
  const [hi, mr] = await Promise.all(
    ["hi", "mr"].map((lang) => apiGet("/v1/point-rates", { headers: { "accept-language": lang } })),
  );
  const names = (/** @type {{ items: { code: string, label: string }[] }} */ list) =>
    Object.fromEntries(list.items.map((r) => [r.code, r.label]));
  const h = names(hi);
  const m = names(mr);
  return Object.fromEntries(Object.keys(h).map((code) => [code, { hi: h[code], mr: m[code] }]));
}

/**
 * Each live drive's name and description in all three languages, by id. `GET /v1/drives` answers in the request's language,
 * so each language is asked for on its own. Only the people who may edit drives (admin, hub manager) need them.
 * @returns {Promise<Record<string, import("./edit.js").DriveTexts>>}
 */
async function driveTexts() {
  const [en, hi, mr] = await Promise.all(
    ["en", "hi", "mr"].map((lang) =>
      apiGet("/v1/drives", { headers: { "accept-language": lang } }),
    ),
  );
  const by = (
    /** @type {{ items: { id: string, name: string, description: string | null }[] }} */ list,
  ) => new Map(list.items.map((d) => [d.id, d]));
  const h = by(hi);
  const m = by(mr);
  return Object.fromEntries(
    en.items.map((/** @type {{ id: string, name: string, description: string | null }} */ d) => {
      const texts = {
        en: d.description,
        hi: h.get(d.id)?.description,
        mr: m.get(d.id)?.description,
      };
      return [
        d.id,
        {
          name: { en: d.name, hi: h.get(d.id)?.name ?? d.name, mr: m.get(d.id)?.name ?? d.name },
          description:
            d.description === null && !texts.hi && !texts.mr
              ? null
              : { en: texts.en ?? "", hi: texts.hi ?? "", mr: texts.mr ?? "" },
        },
      ];
    }),
  );
}

/** M9 drives and NGOs: the drives that multiply Kindness points, the base points per item, the partner NGOs. */
export default async function Page() {
  const [hub, role] = await Promise.all([currentHub(), getRole()]);
  // GET /v1/drives gives running and upcoming drives; the other states are asked for one at a time.
  const editor = role === "admin" || role === "hub_manager";
  const [drives, ended, cancelled, rates, ngos, labels, texts] = await Promise.all([
    apiGet("/v1/drives"),
    apiGet("/v1/drives", { searchParams: { state: "ended" } }),
    apiGet("/v1/drives", { searchParams: { state: "cancelled" } }),
    apiGet("/v1/point-rates"),
    // An admin sees every NGO; a hub manager the ones serving their hub.
    apiGet("/v1/ngos", { searchParams: { hub_id: role === "admin" ? undefined : hub.id } }),
    role === "admin" ? otherLabels() : Promise.resolve({}),
    editor ? driveTexts() : Promise.resolve({}),
  ]);
  const today = istDate(Date.now()); // after the cookies are read, as cacheComponents requires
  return (
    <DrivesView
      drives={[...drives.items, ...ended.items, ...cancelled.items].map(
        (/** @type {import("./DrivesView.jsx").Drive} */ d) => ({
          ...d,
          texts: /** @type {Record<string, import("./edit.js").DriveTexts>} */ (texts)[d.id] ?? {
            name: { en: d.name, hi: d.name, mr: d.name },
            description: null,
          },
        }),
      )}
      rates={rates.items}
      labels={labels}
      ngos={ngos.items}
      role={role}
      hubId={hub.id}
      today={today}
    />
  );
}
