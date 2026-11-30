"use client";

import { Button, Select, Sheet, TextField, toast } from "@gharbasket/ui";
import { DataTable } from "@gharbasket/ui/console";
import { useRef, useState, useTransition } from "react";
import { PageHeader, Panel } from "@/components/PageHeader.jsx";
import { Toasts } from "@/components/Toasts.jsx";
import { addNgo, createDrive } from "./actions.js";
import { DriveEditSheet, NgoEditSheet, RateSheet } from "./EditSheets.jsx";
import { canEditDrive } from "./edit.js";

/**
 * GET /v1/drives, GET /v1/point-rates and GET /v1/ngos (M9 sections 3.4 and 3.5).
 * @typedef {{ id: string, code: string, name: string, description: string | null, scope: string,
 *   codes: string[], multiplier: number, starts_on: string, ends_on: string,
 *   state: "upcoming" | "running" | "ended" | "cancelled", ngo: { id: string, name: string } | null,
 *   goal_items: number | null, progress: { pledged: number, verified: number }, version: number,
 *   texts: import("./edit.js").DriveTexts }} Drive
 * @typedef {{ code: string, label: string, unit: "kg" | "each", points: number, max_qty: number }} PointRate
 * @typedef {{ id: string, name: string, kind: string, verified: boolean, status: "active" | "paused",
 *   note: string | null, coordinator: { name: string, phone_e164: string } | null, version: number,
 *   registration_ref: string | null, accepts: ("items" | "food" | "meals")[] }} Ngo
 * @typedef {import("@/lib/types.js").Column} Column
 */

/** @type {Column[]} */
const DRIVE_COLUMNS = [
  { key: "name", label: "Drive" },
  { key: "dates", label: "Dates" },
  { key: "mult", label: "Multiplier", align: "end" },
  { key: "items", label: "Items", align: "end" },
  { key: "state", label: "State" },
];
/** @type {Column[]} */
const RATE_COLUMNS = [
  { key: "item", label: "Item" },
  { key: "unit", label: "Counted by" },
  { key: "pts", label: "Base points", align: "end" },
];
/** @type {Column[]} */
const NGO_COLUMNS = [
  { key: "name", label: "NGO" },
  { key: "contact", label: "Coordinator" },
  { key: "state", label: "State" },
];

const STATE = {
  running: { tone: /** @type {const} */ ("primary"), label: "Running" },
  upcoming: { tone: /** @type {const} */ ("accent"), label: "Starts soon" },
  ended: { tone: /** @type {const} */ ("outline"), label: "Ended" },
  cancelled: { tone: /** @type {const} */ ("outline"), label: "Cancelled" },
};

const KINDS = [
  { value: "food_bank", label: "Food bank" },
  { value: "shelter", label: "Shelter" },
  { value: "school", label: "School" },
  { value: "other", label: "Other" },
];

const SCOPES = [
  { value: "platform", label: "Everyone" },
  { value: "hub", label: "This hub only" },
];

const MULTIPLIERS = [
  { value: "1.5", label: "1.5×" },
  { value: "2", label: "2×" },
  { value: "3", label: "3×" },
];

/** "1 to 31 Oct", "10 to 30 Jun", "28 Oct to 5 Nov". @param {string} from @param {string} to */
function range(from, to) {
  const fmt = (/** @type {string} */ iso, /** @type {boolean} */ withMonth) =>
    new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", {
      day: "numeric",
      ...(withMonth ? { month: "short" } : {}),
      timeZone: "UTC",
    });
  const sameMonth = from.slice(0, 7) === to.slice(0, 7);
  return `${fmt(from, !sameMonth)} to ${fmt(to, true)}`;
}

/** @param {number} m */
const times = (m) => `${m}×`;

/**
 * @param {Drive} d
 * "31 of 200", or "31" when the drive has no goal: the items the hub has counted so far.
 */
const itemsText = (d) =>
  d.goal_items ? `${d.progress.verified} of ${d.goal_items}` : String(d.progress.verified);

/**
 * What a table link opens for editing: `#edit-<kind>-<id>`, so the name is a real link that works from the keyboard.
 * @param {"drive" | "rate" | "ngo"} kind @param {string} id
 */
const editLink = (kind, id) => `#edit-${kind}-${id}`;

/**
 * @param {{ drives: Drive[], rates: PointRate[], labels: Record<string, { hi: string, mr: string }>, ngos: Ngo[],
 *   role: string | null, hubId: string, today: string }} props
 */
export function DrivesView({ drives, rates, labels, ngos, role, hubId, today }) {
  const [driveOpen, setDriveOpen] = useState(false);
  const [ngoOpen, setNgoOpen] = useState(false);
  const [editing, setEditing] = useState(/** @type {{ kind: string, id: string } | null} */ (null));
  const isAdmin = role === "admin";

  /** Edit links change nothing in the URL; open the sheet instead. @param {import("react").MouseEvent} e */
  const intercept = (e) => {
    const link = e.target instanceof Element ? e.target.closest('a[href^="#edit-"]') : null;
    if (!link) return;
    e.preventDefault();
    const [, kind, ...id] = (link.getAttribute("href") ?? "").slice(1).split("-");
    setEditing({ kind, id: id.join("-") });
  };
  const running = drives.find((d) => d.state === "running");
  // The worked example of the footer, from the live rates: a school bag and 3 kg of clothes.
  const bag = rates.find((r) => r.code === "school_bag");
  const clothes = rates.find((r) => r.code === "clothes");
  const example =
    running && bag && clothes
      ? `With these, a school bag and 3 kg of clothes in the ${running.name} earn ${(bag.points + 3 * clothes.points) * running.multiplier} points.`
      : "";

  return (
    <>
      <PageHeader title="Drives and NGOs">
        A drive multiplies Kindness points for a while. Donations ride the van’s return leg, the hub
        checks them, and the NGO records where they went.
      </PageHeader>
      <Toasts />
      {/* biome-ignore lint/a11y/noStaticElementInteractions: delegates clicks of the edit links inside the tables */}
      <div
        className="grid items-start gap-4 min-[1100px]:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]"
        onClick={intercept}
        onKeyDown={undefined}
      >
        <div className="flex min-w-0 flex-col gap-4">
          <Panel
            title="Drives"
            aside={<Button onPress={() => setDriveOpen(true)}>New drive</Button>}
          >
            <DataTable
              dense
              caption="Donation drives"
              columns={DRIVE_COLUMNS}
              rows={drives.map((d) => ({
                id: d.id,
                name: {
                  text: d.name,
                  sub: d.description,
                  strong: true,
                  href: canEditDrive(role, d) ? editLink("drive", d.id) : undefined,
                },
                dates: range(d.starts_on, d.ends_on),
                mult: times(d.multiplier),
                items: itemsText(d),
                state: { badge: STATE[d.state] },
              }))}
              labels={{ empty: "No drives yet. Start one for the next festival." }}
            />
          </Panel>
          <Panel title="Points per item">
            <DataTable
              dense
              caption="Base points per item before the drive multiplier"
              columns={RATE_COLUMNS}
              rows={rates.map((r) => ({
                id: r.code,
                item: isAdmin
                  ? { text: r.label, strong: true, href: editLink("rate", r.code) }
                  : r.label,
                unit: r.unit === "kg" ? "per kg" : "each",
                pts: r.points,
              }))}
              footer={`The rates are provisional until the team settles points per item. ${example}`}
            />
          </Panel>
        </div>
        <Panel title="NGOs">
          <DataTable
            dense
            caption="Partner NGOs"
            columns={NGO_COLUMNS}
            rows={ngos.map((n) => ({
              id: n.id,
              name: {
                text: n.name,
                sub: n.note ?? undefined,
                strong: true,
                href: isAdmin ? editLink("ngo", n.id) : undefined,
              },
              contact: n.coordinator?.name ?? "—",
              state: {
                badge:
                  n.status === "paused"
                    ? { tone: "outline", label: "Paused" }
                    : n.verified
                      ? { tone: "primary", label: "Verified" }
                      : { tone: "outline", label: "Unverified" },
              },
            }))}
            labels={{ empty: "No NGOs yet." }}
          />
          <p className="text-sm leading-5 text-fg-secondary">
            Rhythm and Manish are identifying the two pilot NGOs. A new NGO stays unverified until
            its registration is checked; unverified NGOs can’t receive hand-offs.
          </p>
          {role === "admin" && (
            <Button block onPress={() => setNgoOpen(true)}>
              Add NGO
            </Button>
          )}
        </Panel>
      </div>
      <DriveSheet
        open={driveOpen}
        onOpenChange={setDriveOpen}
        isAdmin={role === "admin"}
        hubId={hubId}
        codes={rates.map((r) => r.code)}
      />
      <NgoSheet open={ngoOpen} onOpenChange={setNgoOpen} hubId={hubId} />
      {(() => {
        const close = () => setEditing(null);
        const drive = editing?.kind === "drive" ? drives.find((d) => d.id === editing.id) : null;
        const rate = editing?.kind === "rate" ? rates.find((r) => r.code === editing.id) : null;
        const ngo = editing?.kind === "ngo" ? ngos.find((n) => n.id === editing.id) : null;
        if (drive)
          return (
            <DriveEditSheet
              key={drive.id}
              drive={drive}
              ngos={ngos}
              today={today}
              onClose={close}
            />
          );
        if (rate)
          return (
            <RateSheet
              key={rate.code}
              rate={rate}
              labels={labels[rate.code] ?? { hi: rate.label, mr: rate.label }}
              onClose={close}
            />
          );
        return ngo ? <NgoEditSheet key={ngo.id} ngo={ngo} onClose={close} /> : null;
      })()}
    </>
  );
}

/** @param {{ open: boolean, onOpenChange: (open: boolean) => void, isAdmin: boolean, hubId: string, codes: string[] }} props */
function DriveSheet({ open, onOpenChange, isAdmin, hubId, codes }) {
  const [pending, start] = useTransition();
  const key = useRef(crypto.randomUUID());
  const [form, setForm] = useState({
    name: "",
    description: "",
    starts_on: "",
    ends_on: "",
    multiplier: "2",
    scope: "platform",
  });
  const [problem, setProblem] = useState(
    /** @type {{ message: string, fields: Record<string, string> } | null} */ (null),
  );
  /** @param {Partial<typeof form>} patch */
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const err = (/** @type {string} */ f) => problem?.fields[f];

  function submit() {
    setProblem(null);
    start(async () => {
      const res = await createDrive(
        {
          ...form,
          multiplier: Number(form.multiplier),
          // A hub manager starts drives for their own hub only.
          scope: isAdmin && form.scope === "platform" ? "platform" : "hub",
          codes,
        },
        hubId,
        key.current,
      );
      if (!res.ok) {
        setProblem({ message: res.message, fields: res.fields ?? {} });
        return;
      }
      key.current = crypto.randomUUID();
      setForm({
        name: "",
        description: "",
        starts_on: "",
        ends_on: "",
        multiplier: "2",
        scope: "platform",
      });
      onOpenChange(false);
      toast(`${form.name.trim()} created`);
    });
  }

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="New drive"
      description="Points for every donation in these dates are multiplied."
      footer={
        <>
          <Button variant="quiet" onPress={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" isDisabled={pending} onPress={submit}>
            Create drive
          </Button>
        </>
      }
    >
      <TextField
        label="Name"
        value={form.name}
        onChange={(name) => set({ name })}
        isInvalid={!!err("name")}
        errorMessage={err("name")}
        placeholder="e.g. Winter clothes drive"
      />
      <TextField
        label="What it asks for"
        value={form.description}
        onChange={(description) => set({ description })}
        placeholder="e.g. Blankets, sweaters, shoes"
      />
      <TextField
        label="Starts"
        type="date"
        value={form.starts_on}
        onChange={(starts_on) => set({ starts_on })}
        isInvalid={!!err("starts_on")}
        errorMessage={err("starts_on")}
      />
      <TextField
        label="Ends"
        type="date"
        value={form.ends_on}
        onChange={(ends_on) => set({ ends_on })}
        isInvalid={!!err("ends_on")}
        errorMessage={err("ends_on")}
      />
      <Select
        label="Points multiplier"
        options={MULTIPLIERS}
        value={form.multiplier}
        onChange={(multiplier) => set({ multiplier })}
      />
      {isAdmin && (
        <Select
          label="Who can join"
          options={SCOPES}
          value={form.scope}
          onChange={(scope) => set({ scope })}
        />
      )}
      {problem && !Object.keys(problem.fields).length && (
        <p role="alert" className="text-sm leading-5 font-semibold text-danger">
          {problem.message}
        </p>
      )}
    </Sheet>
  );
}

/** @param {{ open: boolean, onOpenChange: (open: boolean) => void, hubId: string }} props */
function NgoSheet({ open, onOpenChange, hubId }) {
  const [pending, start] = useTransition();
  const key = useRef(crypto.randomUUID());
  const [name, setName] = useState("");
  const [kind, setKind] = useState("food_bank");
  const [registration, setRegistration] = useState("");
  const [error, setError] = useState(/** @type {string | null} */ (null));

  function submit() {
    setError(null);
    start(async () => {
      const res = await addNgo({ name, kind, registration_ref: registration }, hubId, key.current);
      if (!res.ok) {
        setError(res.fields?.name ?? res.message);
        return;
      }
      key.current = crypto.randomUUID();
      onOpenChange(false);
      toast(`${name.trim()} added, not verified yet`);
      setName("");
      setRegistration("");
    });
  }

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="Add NGO"
      description="It stays unverified until its registration is checked. Its coordinator is given the role on Users and roles."
      footer={
        <>
          <Button variant="quiet" onPress={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="primary" isDisabled={pending} onPress={submit}>
            Add NGO
          </Button>
        </>
      }
    >
      <TextField
        label="NGO name"
        value={name}
        onChange={setName}
        isInvalid={!!error}
        errorMessage={error ?? undefined}
      />
      <Select label="Kind" options={KINDS} value={kind} onChange={setKind} />
      <TextField
        label="Registration number"
        value={registration}
        onChange={setRegistration}
        placeholder="e.g. DARPAN MH/2019/0123456"
      />
    </Sheet>
  );
}
