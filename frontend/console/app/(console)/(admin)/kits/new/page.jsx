import { apiAll } from "@/lib/api-pages.js";
import { categoriesOf } from "@/lib/catalog.js";
import { KitForm } from "../KitForm.jsx";

export const metadata = { title: "New kit" };

export default async function Page() {
  // Active recipes only: an inactive one cannot make a kit (catalog.recipe_inactive). Categories come from
  // the products, as on the catalog pages.
  const [recipes, products] = await Promise.all([
    apiAll("/v1/admin/recipes", { active: true }),
    apiAll("/v1/products"),
  ]);
  return <KitForm recipes={recipes.items} categories={categoriesOf(products.items)} />;
}
