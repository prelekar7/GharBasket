"use client";

import { Button, Checkbox, Dialog, Select, Sheet, Switch, TextField, toast } from "@gharbasket/ui";
import { useState, useTransition } from "react";
import { saveDrive, saveNgo, saveRate } from "./actions.js";
import { drivePatch, ngoPatch, rateBody } from "./edit.js";

/**
 * @typedef {import("./DrivesView.jsx").Drive} Drive
 * @typedef {import("./DrivesView.jsx").PointRate} PointRate
 * @typedef {import("./DrivesView.jsx").Ngo} Ngo
 */

const KINDS = [
  { value: "food_bank", label: "Food bank" },
  { value: "shelter", label: "Shelter" },
  { value: "school", label: "School" },
  { value: "other", label: "Other" },
];
const STATUS = [
  { value: "active", label: "Active" },
  { value: "paused", label: "Paused: no offers or hand-offs" },
];
const ACCEPTS = [
  { value: "items", label: "Donated items" },
  { value: "food", label: "Surplus food" },
  { value: "meals", label: "Donated meals" },
];
const LANG_NAMES = /** @type {const} */ ([
  ["en", "English"],
  ["hi", "Hindi"],
  ["mr", "Marathi"],
]);
const MULTIPLIERS = ["1", "1.5", "2", "2.5", "3"].map((v) => ({ value: v, label: `${v}×` }));

/** A message under the form's fields when the API refused without naming one. @param {{ text?: string }} props */
function FormError({ text }) {
  return text ? (
    <p role="alert" className="text-sm leading-5 font-semibold text-danger">
      {text}
    </p>
  ) : null;
}

/** Cancel and save, the footer of every edit sheet. @param {{ pending: boolean, onCancel: () => void, onSave: () => void, extra?: import("react").ReactNode }} props */
function Footer({ pending, onCancel, onSave, extra }) {
  return (
    <>
      {extra}
      <Button variant="quiet" onPress={onCancel}>
        Cancel
      </Button>
      <Button variant="primary" isDisabled={pending} onPress={onSave}>
        Save
      </Button>
    </>
  );
}

/**
 * Change the points of one item category (admin). It applies to donations verified from now on. The name is kept in
 * three languages, so all three are shown and sent.
 * @param {{ rate: PointRate, labels: { hi: string, mr: string }, onClose: () => void }} props
 */
export function RateSheet({ rate, labels, onClose }) {
  const [form, setForm] = useState({
    points: String(rate.points),
    max_qty: String(rate.max_qty),
    label: { en: rate.label, hi: labels.hi, mr: labels.mr },
  });
  const [errors, setErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const [pending, start] = useTransition();
  const label = (/** @type {"en" | "hi" | "mr"} */ lang, /** @type {string} */ name) => ({
    label: name,
    value: form.label[lang],
    onChange: (/** @type {string} */ v) =>
      setForm((f) => ({ ...f, label: { ...f.label, [lang]: v } })),
    isInvalid: !!errors[`label_${lang}`],
    errorMessage: errors[`label_${lang}`],
  });

  function submit() {
    const { body, errors: found } = rateBody(form, rate.unit);
    setErrors(found);
    if (!body) return;
    start(async () => {
      const res = await saveRate(rate.code, body);
      if (!res.ok) return setErrors({ ...res.fields, form: res.message });
      toast(`${form.label.en.trim()} now earns ${body.points} points`);
      onClose();
    });
  }

  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Points for ${rate.label.toLowerCase()}`}
      description="Applies to donations verified from now on; donations already counted keep their points."
      footer={<Footer pending={pending} onCancel={onClose} onSave={submit} />}
    >
      <TextField
        label={`Points ${rate.unit === "kg" ? "per kg" : "per piece"}`}
        inputMode="numeric"
        value={form.points}
        onChange={(points) => setForm((f) => ({ ...f, points }))}
        isInvalid={!!errors.points}
        errorMessage={errors.points}
      />
      <TextField
        label={`Most one donation may declare (${rate.unit === "kg" ? "kg" : "pieces"})`}
        inputMode="decimal"
        value={form.max_qty}
        onChange={(max_qty) => setForm((f) => ({ ...f, max_qty }))}
        isInvalid={!!errors.max_qty}
        errorMessage={errors.max_qty}
      />
      <TextField {...label("en", "Name in English")} />
      <TextField {...label("hi", "Name in Hindi")} />
      <TextField {...label("mr", "Name in Marathi")} />
      <FormError text={errors.form} />
    </Sheet>
  );
}

/**
 * Change an NGO (admin). Only what changed is sent; the version the page read goes back as If-Match. Its coordinator is a
 * role granted on Users and roles, so it is not edited here.
 * @param {{ ngo: Ngo, onClose: () => void }} props
 */
export function NgoEditSheet({ ngo, onClose }) {
  const [form, setForm] = useState({
    name: ngo.name,
    kind: ngo.kind,
    registration_ref: ngo.registration_ref ?? "",
    note: ngo.note ?? "",
    status: ngo.status,
    verified: ngo.verified,
    accepts: ngo.accepts,
  });
  const [errors, setErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const [pending, start] = useTransition();

  function submit() {
    const { patch, errors: found } = ngoPatch(ngo, form);
    setErrors(found);
    if (!patch) return;
    if (Object.keys(patch).length === 0) return onClose();
    start(async () => {
      const res = await saveNgo(ngo.id, ngo.version, patch);
      if (!res.ok) return setErrors({ ...res.fields, form: res.message });
      toast(`${form.name.trim()} saved`);
      onClose();
    });
  }

  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Edit ${ngo.name}`}
      description="An NGO that is unverified or paused gets no offers and takes no hand-offs."
      footer={<Footer pending={pending} onCancel={onClose} onSave={submit} />}
    >
      <TextField
        label="NGO name"
        value={form.name}
        onChange={(name) => setForm((f) => ({ ...f, name }))}
        isInvalid={!!errors.name}
        errorMessage={errors.name}
      />
      <Select
        label="Kind"
        options={KINDS}
        value={form.kind}
        onChange={(kind) => setForm((f) => ({ ...f, kind }))}
      />
      <TextField
        label="Registration number"
        value={form.registration_ref}
        onChange={(registration_ref) => setForm((f) => ({ ...f, registration_ref }))}
        isInvalid={!!errors.registration_ref}
        errorMessage={errors.registration_ref}
      />
      <TextField
        label="Note"
        value={form.note}
        onChange={(note) => setForm((f) => ({ ...f, note }))}
        isInvalid={!!errors.note}
        errorMessage={errors.note}
      />
      <Select
        label="Status"
        options={STATUS}
        value={form.status}
        onChange={(status) =>
          setForm((f) => ({ ...f, status: /** @type {"active" | "paused"} */ (status) }))
        }
      />
      <Switch
        label="Registration checked"
        description="Verified NGOs can receive hand-offs."
        isSelected={form.verified}
        onChange={(verified) => setForm((f) => ({ ...f, verified }))}
      />
      {ACCEPTS.map((a) => (
        <Checkbox
          key={a.value}
          label={a.label}
          isSelected={form.accepts.includes(/** @type {never} */ (a.value))}
          onChange={(on) =>
            setForm((f) => ({
              ...f,
              accepts: /** @type {never[]} */ (
                on ? [...f.accepts, a.value] : f.accepts.filter((x) => x !== a.value)
              ),
            }))
          }
        />
      ))}
      <FormError text={errors.accepts ?? errors.form} />
    </Sheet>
  );
}

/**
 * Change or cancel a drive. A running drive can only be extended; an upcoming one can move. Cancelling asks first and keeps
 * the multiplier for donations already scheduled. The name and description are kept in three languages, so all three are shown
 * and sent together.
 * @param {{ drive: Drive, ngos: Ngo[], today: string, onClose: () => void }} props
 */
export function DriveEditSheet({ drive, ngos, today, onClose }) {
  const [form, setForm] = useState({
    starts_on: drive.starts_on,
    ends_on: drive.ends_on,
    multiplier: String(drive.multiplier),
    goal_items: drive.goal_items == null ? "" : String(drive.goal_items),
    ngo_id: drive.ngo?.id ?? "",
    name: { ...drive.texts.name },
    description: { en: "", hi: "", mr: "", ...drive.texts.description },
  });
  const [errors, setErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const [confirm, setConfirm] = useState(false);
  const [pending, start] = useTransition();
  const running = drive.state === "running";
  // The NGOs that can take this drive's items; the one it already has stays in the list so the choice shows.
  const takers = ngos.filter(
    (n) =>
      n.id === drive.ngo?.id ||
      (n.status === "active" && n.verified && n.accepts.includes("items")),
  );

  /** @param {Record<string, unknown>} patch @param {string} done */
  function send(patch, done) {
    start(async () => {
      const res = await saveDrive(drive.id, drive.version, patch);
      if (!res.ok) return setErrors({ ...res.fields, form: res.message });
      toast(done);
      onClose();
    });
  }

  function submit() {
    const { patch, errors: found } = drivePatch(drive, form, today);
    setErrors(found);
    if (!patch) return;
    if (Object.keys(patch).length === 0) return onClose();
    send(patch, `${drive.name} saved`);
  }

  return (
    <>
      <Sheet
        open
        onOpenChange={(o) => !o && onClose()}
        title={`Edit ${drive.name}`}
        description={
          running
            ? "This drive is running, so its dates can only be extended."
            : "This drive has not started, so its dates can still move."
        }
        footer={
          <Footer
            pending={pending}
            onCancel={onClose}
            onSave={submit}
            extra={
              <Button variant="danger" isDisabled={pending} onPress={() => setConfirm(true)}>
                Cancel drive
              </Button>
            }
          />
        }
      >
        {LANG_NAMES.map(([lang, label]) => (
          <TextField
            key={`name-${lang}`}
            label={`Name in ${label}`}
            value={form.name[lang]}
            onChange={(v) => setForm((f) => ({ ...f, name: { ...f.name, [lang]: v } }))}
            isInvalid={!!errors[`name_${lang}`]}
            errorMessage={errors[`name_${lang}`]}
          />
        ))}
        {LANG_NAMES.map(([lang, label]) => (
          <TextField
            key={`description-${lang}`}
            label={`What it asks for, in ${label}`}
            description={
              lang === "en" ? "Optional. Leave all three empty for no description." : undefined
            }
            value={form.description[lang]}
            onChange={(v) =>
              setForm((f) => ({ ...f, description: { ...f.description, [lang]: v } }))
            }
            isInvalid={!!errors[`description_${lang}`]}
            errorMessage={errors[`description_${lang}`]}
          />
        ))}
        <TextField
          label="Starts"
          type="date"
          value={form.starts_on}
          isDisabled={running}
          onChange={(starts_on) => setForm((f) => ({ ...f, starts_on }))}
          isInvalid={!!errors.starts_on}
          errorMessage={errors.starts_on}
        />
        <TextField
          label="Ends"
          type="date"
          value={form.ends_on}
          onChange={(ends_on) => setForm((f) => ({ ...f, ends_on }))}
          isInvalid={!!errors.ends_on}
          errorMessage={errors.ends_on}
        />
        <Select
          label="Points multiplier"
          options={
            MULTIPLIERS.some((m) => m.value === form.multiplier)
              ? MULTIPLIERS
              : [...MULTIPLIERS, { value: form.multiplier, label: `${form.multiplier}×` }]
          }
          value={form.multiplier}
          onChange={(multiplier) => setForm((f) => ({ ...f, multiplier }))}
          error={errors.multiplier}
        />
        <TextField
          label="Goal, in items"
          description="Leave empty for no goal. Kilograms count as one item each."
          inputMode="numeric"
          value={form.goal_items}
          onChange={(goal_items) => setForm((f) => ({ ...f, goal_items }))}
          isInvalid={!!errors.goal_items}
          errorMessage={errors.goal_items}
        />
        <Select
          label="Items go to"
          options={[
            { value: "", label: "Not decided yet" },
            ...takers.map((n) => ({ value: n.id, label: n.name })),
          ]}
          value={form.ngo_id}
          onChange={(ngo_id) => setForm((f) => ({ ...f, ngo_id }))}
        />
        <FormError text={errors.form} />
      </Sheet>
      <Dialog
        isOpen={confirm}
        onOpenChange={setConfirm}
        title={`Cancel ${drive.name}?`}
        confirmLabel="Cancel this drive"
        cancelLabel="Keep it"
        tone="danger"
        onConfirm={() => send({ state: "cancelled" }, `${drive.name} cancelled`)}
      >
        Donations already scheduled keep the multiplier. No new donation will count towards it. This
        can’t be undone.
      </Dialog>
    </>
  );
}
