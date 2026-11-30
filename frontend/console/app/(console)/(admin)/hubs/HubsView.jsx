"use client";

import { Badge, Button, EmptyState, Sheet, TextField, toast } from "@gharbasket/ui";
import { DataTable, PolygonEditor } from "@gharbasket/ui/console";
import { parseAsString, useQueryState } from "nuqs";
import { useRef, useState, useTransition } from "react";
import { KV, PageHead, Panel } from "@/components/admin/Page.jsx";
import { polygonOf, ringOf } from "@/lib/admin/geo.js";
import { formatRupees } from "@/lib/money.js";
import "@/lib/maps.js";
import { createHub, saveServiceArea } from "./actions.js";

/** @typedef {import("@/lib/admin/types.js").AdminHub} AdminHub */
/** @typedef {import("@/lib/admin/types.js").Society} Society */

const TONE = /** @type {const} */ ({
  live: "primary",
  unlocking: "accent",
  prospect: "outline",
  paused: "neutral",
});
const LABEL = { live: "Live", unlocking: "Unlocking", prospect: "Prospect", paused: "Paused" };
const COLUMNS = [
  { key: "s", label: "Society" },
  { key: "st", label: "Status" },
];

/** "A", "A and B", "A, B and C". @param {string[]} names */
const listOf = (names) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;

/**
 * Hubs and their service areas: pick a hub, see its facts, draw or move its service area on the
 * map, and see the societies inside it.
 * The hubs are the real `GET /v1/hubs/{hub_id}` (HubOut) and the societies the real
 * `GET /v1/admin/societies` (M9 §3.9), grouped by their hub's id.
 * @param {{ hubs: AdminHub[], societies: (Society & { hub_id: string | null })[] | null, currentId: string }} props
 */
export function HubsView({ hubs, societies, currentId }) {
  const [param, setParam] = useQueryState("hub", parseAsString.withOptions({ history: "replace" }));
  const [adding, setAdding] = useState(false);
  const hub = hubs.find((h) => h.id === param) ?? hubs.find((h) => h.id === currentId) ?? hubs[0];
  const [tool, setTool] = useState(/** @type {"draw" | "edit"} */ ("edit"));

  const head = (
    <PageHead title="Hubs" action={<Button onPress={() => setAdding(true)}>Add hub</Button>}>
      Each hub is a franchise fulfilment centre with a service area. A society inside the area can
      be served once it unlocks.
    </PageHead>
  );

  if (!hub) {
    return (
      <>
        {head}
        <EmptyState title="No hubs yet" body="Add the first hub, then draw its service area." />
        <AddHub open={adding} onOpenChange={setAdding} onCreated={(id) => void setParam(id)} />
      </>
    );
  }

  const areas = hubs
    .filter((h) => h.service_area)
    .map((h) => ({
      id: h.id,
      label: `${h.name} · service area`,
      status: /** @type {"live" | "prospect"} */ (h.status === "active" ? "live" : "prospect"),
      coordinates: ringOf(h.service_area),
    }));
  const mine = (societies ?? []).filter((s) => s.hub_id === hub.id);
  const outside = (societies ?? []).filter((s) => s.hub_id === null);
  const rows = mine.map((s) => ({
    id: s.id,
    s: { text: s.name, sub: s.area, strong: true },
    st: { badge: { tone: TONE[s.status], label: LABEL[s.status] } },
  }));

  /** @param {import("@/lib/admin/geo.js").LngLat[] | null} ring */
  async function save(ring) {
    const before = hub.service_area;
    const result = await saveServiceArea(hub.id, ring ? polygonOf(ring) : null, hub.version);
    if (!result.ok) {
      toast(result.message);
      return;
    }
    toast(ring ? "Service area saved" : "Service area deleted", {
      // The save moved the hub to a new version; the undo must send that one in If-Match.
      action: {
        label: "Undo",
        onClick: () => void saveServiceArea(hub.id, before, result.data.version),
      },
    });
  }

  return (
    <>
      {head}
      {hubs.length > 1 && (
        <fieldset className="m-0 flex min-w-0 flex-wrap gap-2 border-0 p-0">
          <legend className="sr-only">Hubs</legend>
          {hubs.map((h) => (
            <Button
              key={h.id}
              variant={h.id === hub.id ? "primary" : "secondary"}
              aria-pressed={h.id === hub.id}
              onPress={() => void setParam(h.id)}
            >
              {h.name}
            </Button>
          ))}
        </fieldset>
      )}

      <div className="grid items-start gap-4 min-[1100px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-2">
          <PolygonEditor
            areas={areas}
            selected={hub.id}
            tool={hub.service_area ? tool : "draw"}
            onTool={setTool}
            height={560}
            labels={{
              draw: "Draw area",
              edit: "Move points",
              remove: "Delete area",
              save: "Save service area",
              newArea: "New service area",
            }}
            onSave={(_, ring) => void save(ring)}
            onRemove={() => {
              if (hub.service_area) void save(null);
              else toast("There is no service area to delete yet.");
            }}
          />
          {!hub.service_area && (
            <p role="status" className="rounded-sm bg-accent-soft px-3 py-2.5 text-sm leading-5">
              {hub.name} has no service area yet. Draw it on the map and save, so we know which
              societies it can serve.
            </p>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <Panel label={`${hub.name} details`}>
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-[17px] leading-6 font-bold">{hub.name}</h2>
              {hub.status === "paused" && <Badge tone="accent">Paused</Badge>}
            </div>
            <div>
              <KV k="Address">{hub.address}</KV>
              <KV k="Day timings">
                Receiving {hub.timings.receiving} · packing {hub.timings.packing} · dispatch{" "}
                {hub.timings.dispatch} · surplus {hub.timings.surplus}
              </KV>
              <KV k="Buying buffer">{hub.procurement_buffer_pct}% over the plan</KV>
              <KV k="Fee per box before a society is live">
                {formatRupees(hub.pre_live_box_fee_paise)}
              </KV>
            </div>
          </Panel>

          <Panel label="Societies in this area">
            <h2 className="text-[17px] leading-6 font-bold">Societies in this area</h2>
            {societies === null ? (
              <p className="text-sm leading-5 text-fg-secondary">
                Which societies a hub serves is not available yet.
              </p>
            ) : rows.length === 0 ? (
              <p className="text-sm leading-5 text-fg-secondary">
                No societies on this hub yet. Add one in Societies and choose this hub.
              </p>
            ) : (
              <DataTable
                columns={COLUMNS}
                rows={rows}
                dense
                caption={`Societies served by ${hub.name}`}
              />
            )}
            {outside.length > 0 && (
              <p className="text-sm leading-5 text-fg-secondary">
                {listOf(outside.map((s) => `${s.name} (${s.area})`))}{" "}
                {outside.length === 1 ? "is" : "are"} outside every hub's area, so{" "}
                {outside.length === 1 ? "it has" : "they have"} no hub yet.
              </p>
            )}
          </Panel>
        </div>
      </div>

      <AddHub open={adding} onOpenChange={setAdding} onCreated={(id) => void setParam(id)} />
    </>
  );
}

/** A hub slug from its name: "Panvel hub" becomes "panvel". @param {string} name */
const slugOf = (name) =>
  name
    .toLowerCase()
    .replace(/\bhub\b/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

/** A decimal degree in [min, max], or null. @param {string} text @param {number} min @param {number} max */
function degrees(text, min, max) {
  const t = text.trim();
  const n = /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : Number.NaN;
  return n >= min && n <= max ? n : null;
}

/**
 * The "Add hub" sheet: name, slug, address and where the hub is (HubIn: `slug` and `location` are required). The new
 * hub has no service area until one is drawn.
 * @param {{ open: boolean, onOpenChange: (open: boolean) => void, onCreated: (id: string) => void }} props
 */
function AddHub({ open, onOpenChange, onCreated }) {
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [slug, setSlug] = useState("");
  /** While true, the slug follows the name; typing in the slug field stops that. */
  const [slugFollows, setSlugFollows] = useState(true);
  const [lat, setLat] = useState("");
  const [lng, setLng] = useState("");
  const [fields, setFields] = useState(/** @type {Record<string, string>} */ ({}));
  const [problem, setProblem] = useState("");
  const [busy, run] = useTransition();
  const intent = useRef({ sig: "", key: "" });

  function add() {
    /** @type {Record<string, string>} */
    const errors = {};
    const at = { lat: degrees(lat, 6, 37), lng: degrees(lng, 68, 98) };
    if (name.trim().length < 3) errors.name = "Enter the hub's name, at least 3 characters";
    if (!/^[a-z0-9-]{3,40}$/.test(slug))
      errors.slug = "3 to 40 lowercase letters, digits or hyphens";
    if (!address.trim()) errors.address = "Enter the hub's address";
    if (at.lat === null) errors.lat = "A latitude in India, from 6 to 37";
    if (at.lng === null) errors.lng = "A longitude in India, from 68 to 98";
    setFields(errors);
    if (Object.keys(errors).length > 0 || at.lat === null || at.lng === null) return;
    setProblem("");
    const input = {
      name: name.trim(),
      slug,
      address: address.trim(),
      location: { lat: at.lat, lng: at.lng },
    };
    const sig = JSON.stringify(input);
    if (intent.current.sig !== sig) intent.current = { sig, key: crypto.randomUUID() };
    run(async () => {
      const result = await createHub(intent.current.key, input);
      if (!result.ok) {
        setFields(result.fields);
        setProblem(result.message);
        return;
      }
      intent.current = { sig: "", key: "" };
      toast(`${name.trim()} added`);
      setName("");
      setAddress("");
      setSlug("");
      setSlugFollows(true);
      setLat("");
      setLng("");
      onOpenChange(false);
      onCreated(result.data.id);
    });
  }

  return (
    <Sheet
      title="Add a hub"
      description="Draw its service area on the map once it is added."
      open={open}
      onOpenChange={onOpenChange}
      footer={
        <>
          <Button onPress={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" isDisabled={busy} onPress={add}>
            Add hub
          </Button>
        </>
      }
    >
      <TextField
        label="Hub name"
        placeholder="Panvel hub"
        value={name}
        onChange={(v) => {
          setName(v);
          if (slugFollows) setSlug(slugOf(v));
        }}
        isInvalid={!!fields.name}
        errorMessage={fields.name}
        className="max-w-none"
      />
      <TextField
        label="Slug"
        description="Its short name in links and exports. It never changes."
        value={slug}
        onChange={(v) => {
          setSlugFollows(false);
          setSlug(v);
        }}
        isInvalid={!!fields.slug}
        errorMessage={fields.slug}
        className="max-w-none"
      />
      <TextField
        label="Address"
        value={address}
        onChange={setAddress}
        isInvalid={!!fields.address}
        errorMessage={fields.address}
        className="max-w-none"
      />
      <div className="grid grid-cols-2 gap-3">
        <TextField
          label="Latitude"
          inputMode="decimal"
          placeholder="19.0330"
          value={lat}
          onChange={setLat}
          isInvalid={!!fields.lat}
          errorMessage={fields.lat}
        />
        <TextField
          label="Longitude"
          inputMode="decimal"
          placeholder="73.0297"
          value={lng}
          onChange={setLng}
          isInvalid={!!fields.lng}
          errorMessage={fields.lng}
        />
      </div>
      <p className="text-sm leading-5 text-fg-secondary">
        Where the hub building is. Copy it from a map app: a long press on the place shows both
        numbers.
      </p>
      {problem && (
        <p role="alert" className="text-sm leading-5 font-semibold text-danger">
          {problem}
        </p>
      )}
    </Sheet>
  );
}
