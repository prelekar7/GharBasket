"use client";

import { Button, Sheet, TextField, toast } from "@gharbasket/ui";
import { DataTable } from "@gharbasket/ui/console";
import { useState, useTransition } from "react";
import { Panel } from "@/components/PageHeader.jsx";
import { formatDate, rupees } from "@/lib/fleet.js";
import { cardRows, KIND_ORDER, KINDS, ratesToSave, rupeeText } from "@/lib/rate-card.js";
import { saveRates } from "./actions.js";

/** @type {import("@/lib/types.js").Column[]} */
const COLUMNS = [
  { key: "kind", label: "Partner" },
  { key: "rate", label: "Earns", align: "end" },
  { key: "basis", label: "For" },
  { key: "next", label: "Scheduled change" },
];

/**
 * The hub's partner rate card (M8 §3.6): what each kind earns, and what is scheduled to change. An admin can set a new rate
 * from a date; everyone else reads it.
 * @param {{ rates: import("@/lib/rate-card.js").Rate[], hubId: string, today: string, canEdit: boolean }} props
 */
export function RateCard({ rates, hubId, today, canEdit }) {
  const rows = cardRows(rates, today);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(/** @type {Record<string, string>} */ ({}));
  const [validFrom, setValidFrom] = useState(today);
  const [errors, setErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const [pending, start] = useTransition();

  function openSheet() {
    setTyped(
      Object.fromEntries(rows.map((r) => [r.kind, rupeeText(r.current?.amount_paise ?? 0)])),
    );
    setValidFrom(today);
    setErrors({});
    setOpen(true);
  }

  function submit() {
    const { rates: changed, errors: found } = ratesToSave(
      rows,
      /** @type {Record<import("@/lib/rate-card.js").Kind, string>} */ (typed),
      validFrom,
      today,
    );
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    start(async () => {
      const res = await saveRates(hubId, changed);
      if (!res.ok) return setErrors({ form: res.message });
      setOpen(false);
      toast(
        validFrom === today
          ? "New rates are in force from today"
          : `New rates start on ${formatDate(validFrom)}`,
      );
    });
  }

  return (
    <>
      <Panel
        title="Rate card"
        aside={
          canEdit && (
            <Button variant="secondary" onPress={openSheet}>
              Change rates
            </Button>
          )
        }
      >
        <DataTable
          dense
          caption="What each kind of partner earns at this hub"
          columns={COLUMNS}
          rows={rows.map((r) => ({
            id: r.kind,
            kind: { text: KINDS[r.kind].label, strong: true },
            rate: r.current ? rupees(r.current.amount_paise) : "—",
            basis: KINDS[r.kind].per,
            next:
              r.scheduled
                .map((s) => `${rupees(s.amount_paise)} from ${formatDate(s.valid_from)}`)
                .join(", ") || "None",
          }))}
          footer="A rate applies to work delivered on or after its start date. Only an admin can change the card; every change is logged."
        />
      </Panel>
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title="Change partner rates"
        description="Set the new amounts in rupees. Rates you leave as they are stay untouched."
        footer={
          <>
            <Button variant="quiet" onPress={() => setOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" isDisabled={pending} onPress={submit}>
              Save rates
            </Button>
          </>
        }
      >
        {KIND_ORDER.map((kind) => (
          <TextField
            key={kind}
            label={`${KINDS[kind].label}, ${KINDS[kind].per}`}
            prefix="₹"
            inputMode="decimal"
            value={typed[kind] ?? ""}
            onChange={(v) => setTyped((t) => ({ ...t, [kind]: v }))}
            isInvalid={!!errors[kind]}
            errorMessage={errors[kind]}
          />
        ))}
        <TextField
          label="Starts on"
          type="date"
          value={validFrom}
          onChange={setValidFrom}
          isInvalid={!!errors.valid_from}
          errorMessage={errors.valid_from}
        />
        {errors.form && (
          <p role="alert" className="text-sm leading-5 font-semibold text-danger">
            {errors.form}
          </p>
        )}
      </Sheet>
    </>
  );
}
