import { createLoader, parseAsString } from "nuqs/server";
import { ApiProblem } from "@/lib/api.js";
import { apiAll } from "@/lib/api-pages.js";
import { todayIso } from "@/lib/catalog.js";
import { deliveryDates } from "@/lib/delivery-dates.js";
import { currentHub } from "@/lib/hub.js";
import { hubDays, packingDays, pickDay } from "@/lib/hub-days.js";
import { LabelsView } from "./LabelsView.jsx";

export const metadata = { title: "Bag labels" };

const loadParams = createLoader({ date: parseAsString });

/**
 * The bag labels of one day (M6 §3.2, §8): every task of the hub for the date, in queue order, as the packing
 * board reads them. A day the API will not serve (`hub_ops.date_out_of_range`) shows today instead.
 * @param {{ searchParams: Promise<import("nuqs/server").SearchParams> }} props
 */
export default async function Page({ searchParams }) {
  const hub = await currentHub();
  const days = packingDays(hubDays(3, 0), await deliveryDates(hub.id));
  /** @param {string} date */
  const read = (date) => apiAll(`/v1/hubs/${hub.id}/packing-tasks`, { date }, { limit: 200 });
  let date = pickDay((await loadParams(searchParams)).date, days);
  let tasks;
  try {
    tasks = await read(date);
  } catch (error) {
    if (!(error instanceof ApiProblem && error.code === "hub_ops.date_out_of_range")) throw error;
    date = todayIso();
    tasks = await read(date);
  }
  return <LabelsView hubName={hub.name} date={date} days={days} tasks={tasks.items} />;
}
