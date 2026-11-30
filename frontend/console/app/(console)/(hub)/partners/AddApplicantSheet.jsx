"use client";

import { Button, Select, Sheet, TextField, toast } from "@gharbasket/ui";
import { useRef, useState, useTransition } from "react";
import { newKey } from "@/lib/fleet.js";
import { createApplication } from "./actions.js";

const ROLES = [
  { value: "rider", label: "Rider" },
  { value: "packer", label: "Packer" },
];

const BLANK = { kind: "", name: "", phone: "" };

/**
 * Adds a rider or packer who has no household: the hub manager types the phone the person signed in to the app with
 * and the name families see (M8 §3.1, `POST /v1/hubs/{id}/partner-applications`). The person then uploads documents and
 * takes training from the app.
 * @param {{ onCreated: (id: string) => void }} props `onCreated` gets the new application's id
 */
export function AddApplicantSheet({ onCreated }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState(BLANK);
  const [errors, setErrors] = useState(/** @type {Record<string, string>} */ ({}));
  const [failure, setFailure] = useState("");
  const [pending, start] = useTransition();
  // One Idempotency-Key per attempt: a retry of the same values reuses it, other values get a new one.
  const attempt = useRef({ body: "", key: "" });

  /** @param {keyof typeof BLANK} field */
  const set = (field) => (/** @type {string} */ value) => {
    setForm((f) => ({ ...f, [field]: value }));
    setErrors(({ [field]: _gone, ...rest }) => rest);
  };

  function submit() {
    const digits = form.phone.replace(/\s/g, "");
    const name = form.name.trim();
    /** @type {Record<string, string>} */
    const local = {};
    if (!form.kind) local.kind = "Pick a role";
    if (name.length < 2 || name.length > 40) local.name = "Use 2 to 40 characters";
    if (!/^[6-9]\d{9}$/.test(digits)) local.phone = "Enter a 10-digit mobile number";
    setErrors(local);
    setFailure("");
    if (Object.keys(local).length) return;
    const input = {
      kind: /** @type {"rider" | "packer"} */ (form.kind),
      phone_e164: `+91${digits}`,
      display_name: name,
    };
    const body = JSON.stringify(input);
    if (attempt.current.body !== body) attempt.current = { body, key: newKey() };
    start(async () => {
      const r = await createApplication(attempt.current.key, input).catch(() => ({
        ok: /** @type {const} */ (false),
        fields: {},
        message: "That did not go through. Check your connection and try again.",
      }));
      if (!r.ok) {
        setErrors(r.fields);
        setFailure(r.message);
        return;
      }
      toast(`${name} added. They finish documents and training in the app.`);
      setOpen(false);
      setForm(BLANK);
      onCreated(r.id);
    });
  }

  return (
    <Sheet
      title="Add a rider or packer"
      description="For people without a household. They must have signed in to the GharBasket app once with this number."
      open={open}
      onOpenChange={setOpen}
      trigger={<Button>Add a rider or packer</Button>}
      footer={
        <>
          <Button onPress={() => setOpen(false)}>Cancel</Button>
          <Button variant="primary" isDisabled={pending} onPress={submit}>
            Add applicant
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Select
          label="Role"
          placeholder="Pick a role"
          options={ROLES}
          value={form.kind}
          onChange={set("kind")}
          error={errors.kind}
        />
        <TextField
          label="Name families see"
          description="2 to 40 characters, for example “Ravi”"
          value={form.name}
          onChange={set("name")}
          isInvalid={!!errors.name}
          errorMessage={errors.name}
        />
        <TextField
          label="Mobile number"
          prefix="+91"
          inputMode="numeric"
          value={form.phone}
          onChange={set("phone")}
          isInvalid={!!errors.phone}
          errorMessage={errors.phone}
        />
        {failure && (
          <p role="alert" className="text-sm leading-5 text-danger">
            {failure}
          </p>
        )}
      </div>
    </Sheet>
  );
}
