"use client";

import { EmptyState } from "@gharbasket/ui";
import { DataTable } from "@gharbasket/ui/console";
import Link from "next/link";
import { PlusIcon } from "@/components/icons.jsx";
import { LinkButton } from "@/components/LinkButton.jsx";
import { LinkScope } from "@/components/LinkScope.jsx";
import { formatShelfLife } from "@/lib/catalog.js";
import { plural } from "@/lib/format.js";

const COLUMNS = [
  { key: "kit", label: "Kit", sortable: true },
  { key: "category", label: "Category", sortable: true },
  { key: "shelf", label: "Shelf life" },
  { key: "status", label: "Status", sortable: true },
];

/**
 * The kits list (M2 §3.6): every cut-vegetable kit made from a recipe. A kit goes on sale once it is
 * active and priced on a hub's price list.
 * @param {{ kits: { id: string, slug: string, names: { en: string, hi: string, mr: string },
 *   category: { name: string }, shelf_life_h: number | null, active?: boolean }[], truncated: boolean,
 *   canAdd: boolean }} props
 */
export function KitsView({ kits, truncated, canAdd }) {
  const rows = kits.map((k) => ({
    id: k.id,
    kit: { text: k.names.en, href: `/kits/${k.id}`, sub: `${k.names.hi} · ${k.names.mr}` },
    category: k.category.name,
    shelf: k.shelf_life_h == null ? "—" : formatShelfLife(k.shelf_life_h),
    status: k.active
      ? { badge: { tone: "primary", label: "Active" } }
      : { badge: { tone: "outline", label: "Not active" } },
  }));

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h1 className="font-display text-[28px] leading-[34px] font-semibold">Kits</h1>
          <p className="text-sm leading-5 text-fg-secondary">
            Cut-vegetable kits made from recipes. Their lines come from the recipe, so they stay
            consistent with it. A kit goes on sale once it is active and priced on a hub's{" "}
            <Link href="/prices" className="text-link underline">
              price list
            </Link>
            .
          </p>
        </div>
        {canAdd && (
          <LinkButton href="/kits/new" variant="primary">
            <PlusIcon />
            New kit from a recipe
          </LinkButton>
        )}
      </div>

      {rows.length === 0 ? (
        <div className="rounded-md border border-line">
          <EmptyState
            title="No kits yet"
            body="Make the first kit from a recipe: pick the recipe and how many people it serves."
          />
        </div>
      ) : (
        <LinkScope>
          <DataTable
            caption="Kits"
            columns={COLUMNS}
            rows={rows}
            defaultSort={{ key: "kit", dir: "asc" }}
            footer={`${plural(rows.length, "kit")}${truncated ? ", the first ones only" : ""} · sorted by English name`}
          />
        </LinkScope>
      )}
    </>
  );
}
