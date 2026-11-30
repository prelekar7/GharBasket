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

/** M9 drives and NGOs: the drives that multiply Kindness points, the base points per item, the partner NGOs. */
export default async function Page() {
  const [hub, role] = await Promise.all([currentHub(), getRole()]);
  // GET /v1/drives gives running and upcoming drives; the other states are asked for one at a time.
  const [drives, ended, cancelled, rates, ngos, labels] = await Promise.all([
    apiGet("/v1/drives"),
    apiGet("/v1/drives", { searchParams: { state: "ended" } }),
    apiGet("/v1/drives", { searchParams: { state: "cancelled" } }),
    apiGet("/v1/point-rates"),
    // An admin sees every NGO; a hub manager the ones serving their hub.
    apiGet("/v1/ngos", { searchParams: { hub_id: role === "admin" ? undefined : hub.id } }),
    role === "admin" ? otherLabels() : Promise.resolve({}),
  ]);
  const today = istDate(Date.now()); // after the cookies are read, as cacheComponents requires
  return (
    <DrivesView
      drives={[...drives.items, ...ended.items, ...cancelled.items]}
      rates={rates.items}
      labels={labels}
      ngos={ngos.items}
      role={role}
      hubId={hub.id}
      today={today}
    />
  );
}
