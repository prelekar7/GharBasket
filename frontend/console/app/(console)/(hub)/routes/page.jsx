import { getRoutes } from "./data.js";
import { RoutesView } from "./RoutesView.jsx";

export const metadata = { title: "Routes" };

/** @param {{ searchParams: Promise<{ day?: string, kind?: string }> }} props */
export default async function Page({ searchParams }) {
  const { day, kind } = await searchParams;
  const data = await getRoutes(
    day === "tomorrow" ? "tomorrow" : "today",
    kind === "tiffin" ? "tiffin" : "box",
  );
  return <RoutesView {...data} />;
}
