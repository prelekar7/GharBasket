"use client";

import { Badge, EmptyState, Select } from "@gharbasket/ui";
import { KpiTile } from "@gharbasket/ui/console";
import { parseAsString, useQueryState } from "nuqs";
import { useTransition } from "react";
import { PageHeader, Panel } from "@/components/PageHeader.jsx";
import { emptiesText, STATUS, tileTexts } from "./pickups.js";

/** @type {Record<string, string>} */
const STOP = {
  pending: "Not reached yet",
  arrived: "At the society",
  handed_over: "Delivered",
  skipped: "Skipped",
};

/** @param {{ status: import("./pickups.js").PickupStatus }} props */
function StatusBadge({ status }) {
  return <Badge tone={STATUS[status].tone}>{STATUS[status].label}</Badge>;
}

/**
 * A donation or a bag in a stop's list: what it is, whose flat it is (hub staff see flats), and its status.
 * @param {{ title: string, flat: string | null, status: import("./pickups.js").PickupStatus }} props
 */
function Line({ title, flat, status }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 border-t border-line py-2 first:border-t-0">
      <span className="flex min-w-0 flex-col">
        <span>{title}</span>
        <span className="text-sm text-fg-secondary">{flat ?? "Flat not known"}</span>
      </span>
      <StatusBadge status={status} />
    </li>
  );
}

/**
 * The hub's return-leg pickups for one day: the tally and, stop by stop, what the rider took back.
 * @param {{ date: string, days: { value: string, label: string }[], pickups: import("./pickups.js").HubPickups }} props
 */
export function PickupsView({ date, days, pickups }) {
  const [pending, startTransition] = useTransition();
  const [, setDate] = useQueryState(
    "date",
    parseAsString.withOptions({ shallow: false, startTransition, clearOnDefault: false }),
  );
  const tiles = tileTexts(pickups.totals);
  return (
    <>
      <PageHeader
        title="Pickups"
        aside={
          <Select
            label="Day"
            value={date}
            onChange={(v) => setDate(v)}
            options={days.map((d) => ({ value: d.value, label: d.label }))}
          />
        }
      >
        What the vans bring back from the societies on the return leg: empty crates, donations for
        the hub to verify, and bags a captain kept after two missed deliveries. The rider reports
        each one at the stop; the hub counts them in when the van is back.
      </PageHeader>

      <div
        className={`flex flex-col gap-4 transition-opacity motion-reduce:transition-none ${pending ? "opacity-60" : ""}`}
        aria-busy={pending}
      >
        <div className="grid grid-cols-1 gap-3 min-[600px]:grid-cols-3">
          <KpiTile
            label="Empty crates collected"
            value={tiles.empties.value}
            hint={tiles.empties.hint}
          />
          <KpiTile
            label="Donations collected"
            value={tiles.donations.value}
            hint={tiles.donations.hint}
          />
          <KpiTile label="Bags collected" value={tiles.bags.value} hint={tiles.bags.hint} />
        </div>

        {pickups.items.length === 0 ? (
          <div className="rounded-md bg-surface p-4">
            <EmptyState
              title="No pickups for this day"
              body="Pickups are listed once the day’s routes have started. Pick another day, or check the routes."
            />
          </div>
        ) : (
          pickups.items.map((s) => (
            <Panel
              key={s.stop_id}
              title={`${s.vehicle.label} · stop ${s.seq} · ${s.society.name ?? "Society"}`}
              aside={<Badge tone="outline">{STOP[s.stop_status] ?? s.stop_status}</Badge>}
            >
              <p className="text-sm text-fg-secondary">Empty crates: {emptiesText(s)}</p>
              {s.pickups.donations.length + s.pickups.bags.length === 0 ? (
                <p className="text-sm text-fg-secondary">No donations or bags at this stop.</p>
              ) : (
                <ul className="m-0 flex list-none flex-col p-0">
                  {s.pickups.donations.map((d) => (
                    <Line
                      key={d.donation_id}
                      title={`Donation: ${d.items ?? "items not listed"}`}
                      flat={d.flat_label}
                      status={d.status}
                    />
                  ))}
                  {s.pickups.bags.map((b) => (
                    <Line key={b.order_id} title="Kept bag" flat={b.flat_label} status={b.status} />
                  ))}
                </ul>
              )}
            </Panel>
          ))
        )}
      </div>
    </>
  );
}
