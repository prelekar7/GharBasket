import { categoryOptions } from "@/lib/catalog-reads.js";
import { currentHub } from "@/lib/hub.js";
import { ProductEditView } from "../ProductEditView.jsx";

export const metadata = { title: "Add product" };

export default async function Page() {
  const [hub, categories] = await Promise.all([currentHub(), categoryOptions()]);
  return <ProductEditView product={null} price={null} categories={categories} hubName={hub.name} />;
}
