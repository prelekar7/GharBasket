import { notFound } from "next/navigation";
import { ApiProblem, apiGet } from "@/lib/api.js";
import { getRole } from "@/lib/auth.js";
import { canWriteKits } from "@/lib/kits.js";
import { KitDetail } from "../KitDetail.jsx";

/**
 * @param {{ params: Promise<{ id: string }> }} props
 * @returns {Promise<import("next").Metadata>}
 */
export async function generateMetadata({ params }) {
  const { id } = await params;
  return { title: `Kit ${id}` };
}

/** @param {{ params: Promise<{ id: string }> }} props */
export default async function Page({ params }) {
  const { id } = await params;
  try {
    const [role, kit] = await Promise.all([
      getRole(),
      apiGet(`/v1/admin/kits/${encodeURIComponent(id)}`),
    ]);
    return <KitDetail kit={kit} canWrite={canWriteKits(role ?? undefined)} />;
  } catch (e) {
    if (e instanceof ApiProblem && e.status === 404) notFound();
    throw e;
  }
}
