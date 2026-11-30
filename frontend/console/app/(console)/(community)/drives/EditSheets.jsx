"use client";

import { Button, Checkbox, Select, Sheet, Switch, TextField, toast } from "@gharbasket/ui";
import { useState, useTransition } from "react";
import { saveNgo, saveRate } from "./actions.js";
import { ngoPatch, rateBody } from "./edit.js";

/**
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
