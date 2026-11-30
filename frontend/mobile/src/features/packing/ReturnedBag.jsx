import { Button, Sheet, TextField } from "@gharbasket/ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ScanField } from "@/components/ScanField.jsx";
import { ApiError } from "@/lib/api.js";
import { parseScan } from "@/lib/scan.js";
import { useReturnedBag } from "./queries.js";

/**
 * "Returned bag": a bag came back after a second miss, and the packer scans its label (M6 §3.5,
 * ADR-0027 §2). The household's non-perishables go on the shelf as kept items, the rest is
 * offered at 12:30; the answer says how many, so she knows what to shelve and for which flat.
 */
export function ReturnedBag() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="quiet" block onPress={() => setOpen(true)}>
        {t("packer.returned.open")}
      </Button>
      <Sheet open={open} onOpenChange={setOpen} title={t("packer.returned.title")}>
        {open && <Scan onDone={() => setOpen(false)} />}
      </Sheet>
    </>
  );
}

/** What each refusal means to the packer; the `code` decides, never the server's text. */
const MESSAGES = /** @type {Record<string, string>} */ ({
  "hub_ops.bag_unknown": "packer.returned.unknown",
  "hub_ops.bag_not_returned": "packer.returned.notBack",
  "auth.forbidden": "packer.returned.forbidden",
});

/** @param {{ onDone: () => void }} props */
function Scan({ onDone }) {
  const { t } = useTranslation();
  const record = useReturnedBag();
  const [typing, setTyping] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState("");

  /** @param {string} raw */
  const send = (raw) => {
    const scanned = parseScan(raw);
    if (scanned?.kind !== "bag") return setError(t("packer.returned.notBag"));
    setError("");
    record.mutate(scanned.value, {
      onSuccess: () => {
        setTyping(false);
        setValue("");
      },
      onError: (e) =>
        setError(
          t(
            (e instanceof ApiError && MESSAGES[e.code ?? ""]) ||
              (e instanceof ApiError ? "packer.returned.failed" : "packer.returned.offline"),
          ),
        ),
    });
  };

  const bag = record.data;
  if (bag) {
    const where = [bag.flat_label, bag.society.name].filter(Boolean).join(" · ");
    return (
      <div className="flex flex-col gap-3">
        <p role="status" className="m-0 font-semibold">
          {bag.kept.length > 0
            ? t("packer.returned.kept", { n: bag.kept.length, where })
            : t("packer.returned.nothingKept", { where })}
        </p>
        {bag.kept.length > 0 && (
          <ul className="m-0 flex list-none flex-col p-0">
            {bag.kept.map((k) => (
              <li
                key={k.id}
                className="flex items-center justify-between gap-3 border-b border-line py-2.5"
              >
                <strong>{k.name}</strong>
                <span className="text-[15px] leading-[22px] text-fg-secondary">
                  {k.qty === 1 ? k.step.label : `${k.qty} × ${k.step.label}`}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="m-0 text-[15px] leading-[22px] text-fg-secondary">
          {bag.kept.length > 0 && bag.flat_label
            ? t("packer.returned.shelve", { n: bag.kept.length, flat: bag.flat_label })
            : ""}
          {bag.lots.length > 0 ? ` ${t("packer.returned.rest", { n: bag.lots.length })}` : ""}
        </p>
        <div className="grid grid-cols-2 gap-2">
          <Button variant="secondary" size="lg" block onPress={() => record.reset()}>
            {t("packer.returned.another")}
          </Button>
          <Button variant="primary" size="lg" block onPress={onDone}>
            {t("packer.returned.done")}
          </Button>
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-[15px] leading-[22px] text-fg-secondary">
        {t("packer.returned.lead")}
      </p>
      <ScanField
        label={t("packer.returned.scan")}
        manualLabel={t("packer.returned.manual")}
        state={error ? "error" : "idle"}
        errorLabel={error}
        onCode={send}
        onManual={() => setTyping(true)}
      />
      {typing && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (value.trim()) send(value);
          }}
        >
          <TextField
            label={t("packer.returned.codeLabel")}
            description={t("packer.returned.codeHint")}
            value={value}
            onChange={setValue}
            autoFocus
            autoComplete="off"
          />
          <Button
            variant="primary"
            size="lg"
            block
            type="submit"
            isDisabled={!value.trim()}
            isPending={record.isPending}
          >
            {t("packer.returned.use")}
          </Button>
        </form>
      )}
    </div>
  );
}
