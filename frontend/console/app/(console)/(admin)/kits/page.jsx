import { apiAll } from "@/lib/api-pages.js";
import { getRole } from "@/lib/auth.js";
import { canWriteKits } from "@/lib/kits.js";
import { KitsView } from "./KitsView.jsx";

export const metadata = { title: "Kits" };

export default async function Page() {
  // Kits are products of kind `kit` (M2 §3.6), listed by the admin product list, active or not.
  const [role, { items, truncated }] = await Promise.all([
    getRole(),
    apiAll("/v1/admin/products", { kind: "kit" }),
  ]);
  return <KitsView kits={items} truncated={truncated} canAdd={canWriteKits(role ?? undefined)} />;
}
