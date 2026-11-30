import { notFound } from "next/navigation";
import { ApiProblem, apiGet } from "@/lib/api.js";
import { todayIso } from "@/lib/catalog.js";
import { currentHub } from "@/lib/hub.js";
import { PriceListView } from "./PriceListView.jsx";

export const metadata = { title: "Price list" };

/** @param {{ params: Promise<{ id: string }> }} props */
export default async function Page({ params }) {
  const { id } = await params;
  const hub = await currentHub();
  try {
    const list = await apiGet(`/v1/hubs/${hub.id}/price-lists/${encodeURIComponent(id)}`);
    return <PriceListView hubName={hub.name} list={list} today={todayIso()} />;
  } catch (e) {
    if (e instanceof ApiProblem && (e.status === 404 || e.status === 422)) notFound();
    throw e;
  }
}
