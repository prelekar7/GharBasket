import { notFound } from "next/navigation";
import { ApiProblem, apiGet } from "@/lib/api.js";
import { categoryOptions, hubPrice } from "@/lib/catalog-reads.js";
import { currentHub } from "@/lib/hub.js";
import { ProductEditView } from "../ProductEditView.jsx";

/**
 * @param {{ params: Promise<{ id: string }> }} props
 * @returns {Promise<import("next").Metadata>}
 */
export async function generateMetadata({ params }) {
  const { id } = await params;
  return { title: `Product ${id}` };
}

/** @param {{ params: Promise<{ id: string }> }} props */
export default async function Page({ params }) {
  const { id } = await params;
  const hub = await currentHub();
  try {
    // AdminProduct: every spelling, `active` and the `version` a change sends back as If-Match.
    const [product, categories, price] = await Promise.all([
      /** @type {Promise<import("@/lib/catalog.js").ProductRecord>} */ (
        apiGet(`/v1/admin/products/${encodeURIComponent(id)}`)
      ),
      categoryOptions(),
      hubPrice(id, hub.id),
    ]);
    return (
      <ProductEditView product={product} price={price} categories={categories} hubName={hub.name} />
    );
  } catch (e) {
    if (e instanceof ApiProblem && e.status === 404) notFound();
    throw e;
  }
}
