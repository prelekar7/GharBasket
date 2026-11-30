"use client";

import { Button, Checkbox, EmptyState, Select } from "@gharbasket/ui";
import Link from "next/link";
import { parseAsBoolean, parseAsString, useQueryState } from "nuqs";
import { useMemo } from "react";
import { labelsFor, qrPath } from "@/lib/bag-labels.js";
import { plural } from "@/lib/format.js";
import { dayLabel } from "@/lib/when.js";

/** @typedef {import("@/lib/bag-labels.js").LabelTask} LabelTask */
/** @typedef {import("@/lib/bag-labels.js").Label} Label */

/**
 * A4 with 8 mm margins holds 3 columns of 63.5 mm and 7 rows of 38 mm: 21 labels a sheet (the common
 * address-label size). `@page` is set here only, so no other console page changes its margins.
 */
const SHEET_CSS = "@page { size: A4; margin: 8mm; } @media print { body { background: #fff; } }";

/**
 * The bag label sheet (M6 §8: printed from the task list; a thermal printer comes at the pilot). One label per
 * bag: the QR the packer, rider and captain scan, the code under it for typing, the flat and society, the
 * delivery slot and the place in the queue. Pick the day and society, then Print (the browser's print
 * dialog; the console around the sheet is left out of the print).
 * @param {{ hubName: string, date: string, days: string[], tasks: (LabelTask & { society: { id: string } })[] }} props
 */
export function LabelsView({ hubName, date, days, tasks }) {
  const [, setDate] = useQueryState("date", parseAsString.withOptions({ shallow: false }));
  const [society, setSociety] = useQueryState("society", parseAsString.withDefault("all"));
  const [unpacked, setUnpacked] = useQueryState("unpacked", parseAsBoolean.withDefault(false));

  const societies = [...new Map(tasks.map((t) => [t.society.id, t.society.name]))].toSorted(
    (a, b) => a[1].localeCompare(b[1]),
  );
  const picked = tasks.filter(
    (t) => (society === "all" || t.society.id === society) && (!unpacked || t.status !== "packed"),
  );
  const { labels, skipped } = labelsFor(picked);
  const sheets = Math.ceil(labels.length / 21);

  return (
    <div className="flex flex-col gap-4">
      <style>{SHEET_CSS}</style>
      <div data-no-print className="flex flex-col gap-4">
        <nav aria-label="Breadcrumb" className="text-sm leading-5 text-fg-secondary">
          <Link
            href={`/packing?date=${date}`}
            className="rounded-xs text-link underline focus-visible:shadow-focus"
          >
            Packing
          </Link>{" "}
          › Bag labels
        </nav>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-0.5">
            <h1 className="m-0 font-display text-[28px] leading-[34px] font-semibold">
              Bag labels · {dayLabel(date)}
            </h1>
            <p className="m-0 max-w-[64ch] text-sm leading-5 text-fg-secondary">
              One label for each bag of {hubName}, in queue order. Print on A4 sticker sheets, 21 to
              a sheet (63.5 × 38 mm). The QR is what packers, riders and captains scan; the code
              under it can be typed.
            </p>
          </div>
          <Button variant="primary" isDisabled={labels.length === 0} onPress={() => window.print()}>
            Print {plural(labels.length, "label")}
          </Button>
        </div>
        <search className="flex flex-wrap items-end gap-3">
          <div className="w-[200px]">
            <Select
              label="Delivery date"
              options={days.map((d) => ({ value: d, label: dayLabel(d) }))}
              value={date}
              onChange={(v) => setDate(v)}
            />
          </div>
          <div className="w-[220px]">
            <Select
              label="Society"
              options={[
                { value: "all", label: "All societies" },
                ...societies.map(([id, name]) => ({ value: id, label: name })),
              ]}
              value={society}
              onChange={(v) => setSociety(v === "all" ? null : v)}
            />
          </div>
          <div className="pb-3">
            <Checkbox
              label="Only bags not packed yet"
              isSelected={unpacked}
              onChange={(v) => setUnpacked(v || null)}
            />
          </div>
        </search>
        {skipped > 0 && (
          <p role="alert" className="rounded-md border border-danger bg-danger-soft px-3.5 py-3">
            {plural(skipped, "bag")} left out: the order has no valid bag code, so a scanner could
            not read its label.
          </p>
        )}
        {labels.length > 0 && (
          <p className="m-0 text-sm leading-5 text-fg-secondary">
            {plural(labels.length, "label")} on {plural(sheets, "sheet")}. In the print dialog
            choose A4, 100% scale and no headers or footers.
          </p>
        )}
      </div>

      {labels.length === 0 ? (
        <div data-no-print className="rounded-md border border-line">
          <EmptyState
            title="No bags to label"
            body="Bags are built from the orders locked at the cut-off. Build them on the Packing page, or pick another day or society."
          />
        </div>
      ) : (
        <ol
          aria-label="Bag labels"
          className="m-0 grid w-[190.5mm] list-none grid-cols-[repeat(3,63.5mm)] justify-start gap-0 p-0"
        >
          {labels.map((l) => (
            <li key={l.key} className="m-0 break-inside-avoid p-0">
              <BagLabelCard label={l} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/**
 * One 63.5 × 38 mm label. Black on white whatever the theme, since a scanner needs the contrast.
 * @param {{ label: Label }} props
 */
function BagLabelCard({ label: l }) {
  const { size, path } = useMemo(() => qrPath(l.code), [l.code]);
  return (
    <div className="box-border flex h-[38mm] w-[63.5mm] gap-[2mm] overflow-hidden border border-dashed border-neutral-400 bg-white p-[2mm] text-black print:border-neutral-300">
      <div className="flex w-[28mm] shrink-0 flex-col items-center gap-[0.5mm]">
        <svg
          viewBox={`0 0 ${size} ${size}`}
          role="img"
          aria-label={`QR code ${l.code}`}
          shapeRendering="crispEdges"
          className="size-[28mm]"
        >
          <rect width={size} height={size} fill="#fff" />
          <path d={path} fill="#000" />
        </svg>
        <span className="font-mono text-[5.5pt] leading-none break-all tabular-nums">{l.code}</span>
      </div>
      <div className="flex min-w-0 flex-1 flex-col justify-between">
        <div className="flex flex-col">
          <span className="text-[7pt] leading-tight font-bold tracking-wide uppercase">
            #{l.seq}
            {l.of > 1 ? ` · Bag ${l.bag} of ${l.of}` : ""}
            {l.stop != null ? ` · Stop ${l.stop}` : ""}
          </span>
          <span className="font-display text-[15pt] leading-tight font-bold break-words">
            {l.flat ?? "No address"}
          </span>
          <span className="text-[8pt] leading-tight font-semibold">{l.society}</span>
        </div>
        {l.slot && <span className="text-[7.5pt] leading-tight">{l.slot}</span>}
      </div>
    </div>
  );
}
