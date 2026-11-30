"use client";

import { Badge, Button, Dialog, toast } from "@gharbasket/ui";
import { DataTable } from "@gharbasket/ui/console";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { CheckIcon } from "@/components/icons.jsx";
import { LinkButton } from "@/components/LinkButton.jsx";
import { formatDay } from "@/lib/catalog.js";
import { paiseToRupees, readEdits } from "@/lib/priceList.js";
import { deletePriceList, savePriceList } from "./actions.js";

/**
 * GET /v1/hubs/{id}/price-lists/{list} (PriceListDetail): the list with its lines.
 * @typedef {{ id: string, valid_from: string, version: number, editable: boolean, items_count: number,
 *   published_by: { id: string, name: string | null } | null,
 *   items: { product_id: string, slug: string, name: string, step: { qty: number, unit: string, label: string },
 *     price_paise: number, mrp_paise: number | null }[] }} PriceList
 */

const READ_COLUMNS = [
  { key: "product", label: "Product", sortable: true },
  { key: "step", label: "Step" },
  { key: "price", label: "Price", sortable: true, align: /** @type {const} */ ("end") },
  { key: "mrp", label: "MRP", sortable: true, align: /** @type {const} */ ("end") },
];

const input =
  "min-h-10 w-28 rounded-sm border border-line-strong bg-surface px-2.5 text-right text-base tabular-nums text-fg focus-within:shadow-focus outline-none";

/** @param {PriceList} list */
const toRows = (list) =>
  Object.fromEntries(
    list.items.map((i) => [
      i.product_id,
      {
        price: paiseToRupees(i.price_paise),
        mrp: i.mrp_paise == null ? "" : paiseToRupees(i.mrp_paise),
      },
    ]),
  );

/**
 * One price list (M2 §3.3): its lines, and for a list that starts today or later the prices to change
 * (every line is replaced on save); for a list that starts after today also Delete. A list that has
 * started is locked, so it is only read.
 * @param {{ hubName: string, list: PriceList, today: string }} props
 */
export function PriceListView({ hubName, list: first, today }) {
  const router = useRouter();
  const [list, setList] = useState(first);
  const [rows, setRows] = useState(() => toRows(first));
  const [problems, setProblems] = useState(
    /** @type {Record<string, { price?: string, mrp?: string }>} */ ({}),
  );
  const [failure, setFailure] = useState(
    /** @type {{ message: string, details: string[], productIds: string[] } | null} */ (null),
  );
  const [deleting, setDeleting] = useState(false);
  const [pending, start] = useTransition();

  const deletable = list.valid_from > today;
  const dirty = JSON.stringify(rows) !== JSON.stringify(toRows(list));
  const when =
    list.valid_from > today
      ? `Starts ${formatDay(list.valid_from, true)}`
      : list.valid_from === today
        ? "Starts today"
        : `Started ${formatDay(list.valid_from, true)}`;

  /** @param {string} id @param {"price" | "mrp"} field @param {string} value */
  function set(id, field, value) {
    setRows((r) => ({ ...r, [id]: { ...r[id], [field]: value } }));
    setProblems(({ [id]: _, ...rest }) => rest);
  }

  function save() {
    const read = readEdits(
      list.items.map((i) => ({ product_id: i.product_id, ...rows[i.product_id] })),
    );
    setProblems(read.problems);
    setFailure(null);
    if (Object.keys(read.problems).length) return;
    start(async () => {
      const r = await savePriceList(list.id, list.version, read.items).catch(() => ({
        ok: /** @type {const} */ (false),
        message: "That did not go through. Check your connection and try again.",
        details: /** @type {string[]} */ ([]),
        productIds: /** @type {string[]} */ ([]),
      }));
      if (!r.ok) {
        setFailure(r);
        return;
      }
      setList(r.list);
      setRows(toRows(r.list));
      toast("Prices saved");
      router.refresh();
    });
  }

  function remove() {
    start(async () => {
      const r = await deletePriceList(list.id).catch(() => null);
      if (!r?.ok) {
        setFailure(
          r ?? {
            message: "That did not go through. Check your connection and try again.",
            details: [],
            productIds: [],
          },
        );
        return;
      }
      toast(`Price list for ${formatDay(list.valid_from)} deleted`);
      router.push("/prices?tab=scheduled");
    });
  }

  return (
    <>
      <nav aria-label="Breadcrumb" className="text-sm leading-5 text-fg-secondary">
        <Link href="/prices" className="rounded-xs text-link underline focus-visible:shadow-focus">
          Prices
        </Link>{" "}
        › {formatDay(list.valid_from, true)}
      </nav>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-col gap-0.5">
          <h1 className="flex flex-wrap items-center gap-2 font-display text-[28px] leading-[34px] font-semibold">
            Price list · {hubName}
            <Badge tone={list.editable ? "accent" : "neutral"}>
              {list.editable ? "Can be edited" : "Locked"}
            </Badge>
          </h1>
          <p className="text-sm leading-5 text-fg-secondary">
            {when} · {list.items_count} products · published by{" "}
            {list.published_by?.name ?? "unknown"} · version {list.version}
          </p>
        </div>
        {list.editable && (
          <div className="flex flex-wrap gap-2">
            {deletable && (
              <Button variant="danger" onPress={() => setDeleting(true)} isDisabled={pending}>
                Delete list
              </Button>
            )}
            <LinkButton href="/prices" variant="quiet">
              Back
            </LinkButton>
            <Button variant="primary" onPress={save} isDisabled={pending || !dirty}>
              <CheckIcon />
              Save prices
            </Button>
          </div>
        )}
      </div>

      {failure && (
        <section
          role="alert"
          className="flex flex-col gap-1 rounded-md border border-danger bg-danger-soft px-3.5 py-3"
        >
          <p className="font-semibold">{failure.message}</p>
          {failure.productIds.length > 0 && (
            <p>
              {failure.productIds
                .map((id) => list.items.find((i) => i.product_id === id)?.name ?? id)
                .join(", ")}
            </p>
          )}
          {failure.details.map((d) => (
            <p key={d}>{d}</p>
          ))}
        </section>
      )}

      {list.editable ? (
        <div className="overflow-x-auto rounded-md border border-line">
          <table className="w-full border-collapse text-left text-[15px]">
            <caption className="sr-only">Prices in this list, in rupees per step</caption>
            <thead>
              <tr className="border-b border-line-strong text-fg-secondary">
                <th className="px-3 py-2 font-semibold">Product</th>
                <th className="px-3 py-2 font-semibold">Step</th>
                <th className="px-3 py-2 text-right font-semibold">Price (₹)</th>
                <th className="px-3 py-2 text-right font-semibold">MRP (₹)</th>
              </tr>
            </thead>
            <tbody>
              {list.items.map((i) => {
                const row = rows[i.product_id];
                const problem = problems[i.product_id];
                const named = failure?.productIds.includes(i.product_id);
                return (
                  <tr
                    key={i.product_id}
                    className={`border-b border-line last:border-b-0 ${problem || named ? "bg-danger-soft" : ""}`}
                  >
                    <td className="px-3 py-1.5 font-semibold">{i.name}</td>
                    <td className="px-3 py-1.5">{i.step.label}</td>
                    <td className="px-3 py-1.5 text-right">
                      <input
                        className={input}
                        inputMode="decimal"
                        aria-label={`Price of ${i.name}`}
                        aria-invalid={!!problem?.price}
                        value={row.price}
                        onChange={(e) => set(i.product_id, "price", e.target.value)}
                      />
                      {problem?.price && (
                        <p role="alert" className="text-sm text-danger">
                          {problem.price}
                        </p>
                      )}
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      <input
                        className={input}
                        inputMode="decimal"
                        aria-label={`MRP of ${i.name}`}
                        aria-invalid={!!problem?.mrp}
                        placeholder="none"
                        value={row.mrp}
                        onChange={(e) => set(i.product_id, "mrp", e.target.value)}
                      />
                      {problem?.mrp && (
                        <p role="alert" className="text-sm text-danger">
                          {problem.mrp}
                        </p>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <DataTable
          caption="Prices in this list"
          columns={READ_COLUMNS}
          rows={list.items.map((i) => ({
            id: i.product_id,
            product: { text: i.name, strong: true },
            step: i.step.label,
            price: { money: i.price_paise },
            mrp: i.mrp_paise != null ? { money: i.mrp_paise } : "—",
          }))}
          defaultSort={{ key: "product", dir: "asc" }}
        />
      )}

      <p className="max-w-[760px] text-sm leading-5 text-fg-secondary">
        {list.valid_from < today
          ? "A list that has started never changes: orders and boxes were priced from it. Publish a new list to change prices."
          : list.valid_from === today
            ? "Saving changes the prices read from now on; lines already on a box or an order keep their price. This list is in use, so it cannot be deleted."
            : "Saving replaces every line of this list. To add or remove products, delete the list and publish it again."}
      </p>

      <Dialog
        title={`Delete the list for ${formatDay(list.valid_from)}?`}
        confirmLabel="Delete list"
        cancelLabel="Keep it"
        tone="danger"
        isOpen={deleting}
        onOpenChange={setDeleting}
        onConfirm={remove}
      >
        {hubName} keeps the prices it has now. This list is removed and cannot be brought back.
      </Dialog>
    </>
  );
}
