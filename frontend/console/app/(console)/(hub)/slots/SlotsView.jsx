"use client";

import {
  Button,
  EmptyState,
  ProgressBar,
  Select,
  Sheet,
  Switch,
  TextField,
  toast,
} from "@gharbasket/ui";
import { parseAsString, useQueryState } from "nuqs";
import { useRef, useState, useTransition } from "react";
import { PageHead } from "@/components/ops/PageHead.jsx";
import { dayLabel, hhmm } from "@/lib/when.js";
import { changeSlot, createSlot } from "./actions.js";

/** One slot of GET /v1/slots (contract SlotOut): `kind` is "box" or "tiffin" (with its `meal`), times are "HH:MM:SS". @typedef {{ id: string, hub_id: string, label: string, kind: "box" | "tiffin", meal: "lunch" | "dinner" | null, start: string, end: string, capacity: number, booked: number, available: number }} SlotRow */

const KINDS = [
  { value: "box", label: "Boxes" },
  { value: "tiffin", label: "Tiffins and add-ons" },
];

const MEALS = [
  { value: "lunch", label: "Lunch" },
  { value: "dinner", label: "Dinner" },
];

/** @param {SlotRow["kind"]} kind */
const kindLabel = (kind) => KINDS.find((k) => k.value === kind)?.label ?? kind;
/** "Tiffins and add-ons · Lunch". @param {SlotRow} s */
const forLabel = (s) =>
  [kindLabel(s.kind), MEALS.find((m) => m.value === s.meal)?.label].filter(Boolean).join(" · ");

/**
 * @param {number} booked
 * @param {number} cap
 * @returns {"primary" | "accent" | "danger"}
 */
const toneOf = (booked, cap) =>
  booked >= cap ? "danger" : booked / cap > 0.8 ? "accent" : "primary";

/** Puts a switched-off slot back on (the Undo of switching it off). @param {string} id */
async function switchOn(id) {
  const r = await changeSlot(id, { active: true });
  toast(r.ok ? `${r.label} is offered again` : r.message);
}

/**
 * Slot form inside the sheet. It owns its fields, so each time the sheet opens it starts fresh. A new slot
 * takes a name, kind, times and capacity; an existing one shows its times read-only and changes only its
 * capacity and whether it is offered (the API does not edit times: add a new slot instead).
 * @param {{ hubId: string, slot: SlotRow | null, onDone: () => void }} props
 */
function SlotForm({ hubId, slot, onDone }) {
  const [label, setLabel] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [capacity, setCapacity] = useState(slot ? String(slot.capacity) : "");
  const [kind, setKind] = useState(/** @type {SlotRow["kind"]} */ ("box"));
  const [meal, setMeal] = useState(/** @type {"lunch" | "dinner"} */ ("lunch"));
  const [active, setActive] = useState(true);
  const [errors, setErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const [pending, startTransition] = useTransition();
  const key = useRef(crypto.randomUUID());

  /** @param {import("react").FormEvent} e */
  function submit(e) {
    e.preventDefault();
    const cap = /^\d+$/.test(capacity.trim()) ? Number(capacity.trim()) : 0;
    startTransition(async () => {
      if (slot) {
        // Only what changed: a slot left on is not sent `active`, one switched off is.
        const change = {
          ...(cap !== slot.capacity ? { capacity: cap } : {}),
          ...(active ? {} : { active: false }),
        };
        if (Object.keys(change).length === 0) return onDone();
        const r = await changeSlot(slot.id, change);
        if (!r.ok) {
          setErrors(r.fields);
          if (Object.keys(r.fields).length === 0) toast(r.message);
          return;
        }
        // A switched-off slot leaves the list (GET /v1/slots lists the active ones), so Undo is the way back on.
        if (active) toast(`Saved ${r.label}`);
        else
          toast(`${r.label} switched off`, {
            action: { label: "Undo", onClick: () => void switchOn(slot.id) },
          });
        return onDone();
      }
      const r = await createSlot(
        {
          hubId,
          label: label.trim(),
          kind,
          meal: kind === "tiffin" ? meal : null,
          start: start.trim(),
          end: end.trim(),
          capacity: cap,
        },
        key.current,
      );
      if (r.ok) {
        toast(`Saved ${r.label}`);
        onDone();
      } else {
        setErrors(r.fields);
        if (Object.keys(r.fields).length === 0) toast(r.message);
      }
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
      {!slot && (
        <TextField
          label="Name"
          value={label}
          onChange={setLabel}
          placeholder="Morning 7-9"
          description="Shown to customers. Each slot of a hub needs its own name."
          isInvalid={!!errors.label}
          errorMessage={errors.label}
        />
      )}
      {slot ? (
        <p className="text-sm leading-5 text-fg-secondary">
          {hhmm(slot.start)} to {hhmm(slot.end)} · times can’t be changed. To use other times, add a
          new slot and switch this one off.
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          <TextField
            label="Starts"
            value={start}
            onChange={setStart}
            placeholder="08:00"
            isInvalid={!!errors.start}
            errorMessage={errors.start}
          />
          <TextField
            label="Ends"
            value={end}
            onChange={setEnd}
            placeholder="10:00"
            isInvalid={!!errors.end}
            errorMessage={errors.end}
          />
        </div>
      )}
      {!slot && (
        <Select
          label="For"
          options={KINDS}
          value={kind}
          onChange={(v) => setKind(/** @type {SlotRow["kind"]} */ (v))}
        />
      )}
      {!slot && kind === "tiffin" && (
        <Select
          label="Meal"
          description="Tiffins go out in the slot of their meal."
          options={MEALS}
          value={meal}
          onChange={(v) => setMeal(/** @type {"lunch" | "dinner"} */ (v))}
          error={errors.meal}
        />
      )}
      <TextField
        label="Orders per day"
        inputMode="numeric"
        value={capacity}
        onChange={setCapacity}
        description="Lowering it never cancels orders already booked."
        isInvalid={!!errors.capacity}
        errorMessage={errors.capacity}
      />
      {slot && (
        <Switch
          label="Offer this slot"
          description="Switched off, customers can’t pick it and it can’t be given to a society."
          isSelected={active}
          onChange={setActive}
        />
      )}
      <Button type="submit" variant="primary" size="lg" block isDisabled={pending}>
        Save slot
      </Button>
    </form>
  );
}

/**
 * Delivery slots: capacity per slot, with that day's bookings.
 * @param {{ hubId: string, date: string, dates: string[], slots: SlotRow[] }} props
 */
export function SlotsView({ hubId, date, dates, slots }) {
  const [, startTransition] = useTransition();
  const [, setDate] = useQueryState(
    "date",
    parseAsString.withOptions({ shallow: false, startTransition }),
  );
  // null: closed, "new": adding, else the slot being edited
  const [editing, setEditing] = useState(/** @type {SlotRow | "new" | null} */ (null));

  return (
    <>
      <PageHead
        title="Delivery slots · Kharghar hub"
        action={
          <Button variant="primary" onPress={() => setEditing("new")}>
            <svg
              aria-hidden
              viewBox="0 0 20 20"
              className="size-5"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <path d="M10 4v12M4 10h12" />
            </svg>
            Add slot
          </Button>
        }
      >
        How many orders each slot can take. When a slot is full, customers can’t book it and the app
        offers the next one.
      </PageHead>

      <div className="w-[220px]">
        <Select
          label="Show bookings for"
          options={dates.map((d) => ({ value: d, label: dayLabel(d) }))}
          value={date}
          onChange={setDate}
        />
      </div>

      {slots.length === 0 ? (
        <EmptyState
          title="No slots yet"
          body="Add a slot so customers can book a delivery window."
          action="Add slot"
          onAction={() => setEditing("new")}
        />
      ) : (
        <div className="relative overflow-x-auto rounded-md border border-line">
          <table className="w-full min-w-[640px] border-collapse text-sm leading-5">
            <caption className="sr-only">Delivery slots and their bookings</caption>
            <thead>
              <tr className="text-left text-fg-secondary">
                <th scope="col" className="border-b border-line-strong px-3 py-2.5 font-semibold">
                  Slot
                </th>
                <th scope="col" className="border-b border-line-strong px-3 py-2.5 font-semibold">
                  For
                </th>
                <th
                  scope="col"
                  className="w-2/5 border-b border-line-strong px-3 py-2.5 font-semibold"
                >
                  Booked · {dayLabel(date)}
                </th>
                <th scope="col" className="border-b border-line-strong px-3 py-2.5">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {slots.map((s) => (
                <tr key={s.id} className="border-b border-line last:border-b-0">
                  <td className="px-3 py-3 font-semibold">{s.label}</td>
                  <td className="px-3 py-3">
                    {forLabel(s)}
                    <span className="block text-fg-secondary">
                      {hhmm(s.start)} to {hhmm(s.end)}
                    </span>
                  </td>
                  <td className="px-3 py-3">
                    <ProgressBar
                      label={s.label}
                      value={s.booked}
                      max={s.capacity}
                      tone={toneOf(s.booked, s.capacity)}
                      valueLabel={`${s.booked} of ${s.capacity}${s.booked >= s.capacity ? " · full" : ""}`}
                    />
                  </td>
                  <td className="px-3 py-3 text-right">
                    <Button variant="quiet" onPress={() => setEditing(s)}>
                      Edit<span className="sr-only"> {s.label}</span>
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Sheet
        title={editing && editing !== "new" ? `Edit ${editing.label}` : "Add a slot"}
        description={
          editing && editing !== "new"
            ? `${kindLabel(editing.kind)} go out in this slot.`
            : "Pick the window and how many orders it can take."
        }
        open={editing !== null}
        onOpenChange={(o) => !o && setEditing(null)}
      >
        {editing !== null && (
          <SlotForm
            key={editing === "new" ? "new" : editing.id}
            hubId={hubId}
            slot={editing === "new" ? null : editing}
            onDone={() => setEditing(null)}
          />
        )}
      </Sheet>
    </>
  );
}
