import { getPickups } from "./data.js";
import { PickupsView } from "./PickupsView.jsx";

export const metadata = { title: "Pickups" };

/** @param {{ searchParams: Promise<{ date?: string }> }} props */
export default async function Page({ searchParams }) {
  const { date } = await searchParams;
  return <PickupsView {...(await getPickups(date))} />;
}
