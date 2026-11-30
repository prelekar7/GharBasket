"use client";

import { Badge, Button, Dialog, Select, TextField, toast } from "@gharbasket/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatDate, newKey } from "@/lib/fleet.js";
import { appointCaptain, endCaptain, loadCaptains } from "./captains.js";

/** @typedef {import("./captains.js").Captain} Captain */
/** @typedef {import("./captains.js").Candidate} Candidate */

const END_REASONS = [
  { value: "stepped_down", label: "She stepped down" },
  { value: "hub_decision", label: "The hub decided" },
];

const ENDED_BECAUSE = /** @type {Record<string, string>} */ ({
  stepped_down: "stepped down",
  replaced: "replaced",
  hub_decision: "ended by the hub",
  suspended: "suspended",
});

/** @param {Captain} c */
const span = (c) => `${formatDate(c.since)} to ${c.until ? formatDate(c.until) : "now"}`;

/**
 * The captain of one society (M9 §3.2): who serves it now, who served before, and for a hub manager or admin the
 * way to appoint a verified captain of the hub or end an appointment. Without a captain the society's stop runs in
 * rider mode (M7 §3.4), so the hub wants one appointed. Reads and writes go through server actions.
 * @param {{ societyId: string, hubId: string | null }} props `hubId` is null for a society with no hub yet
 */
export function CaptainsPanel({ societyId, hubId }) {
  const [data, setData] = useState(
    /** @type {{ captains: Captain[], candidates: Candidate[] } | null} */ (null),
  );
  const [problem, setProblem] = useState("");
  const [picked, setPicked] = useState("");
  const [asking, setAsking] = useState(/** @type {"end" | "replace" | null} */ (null));
  const [reason, setReason] = useState("hub_decision");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  // One Idempotency-Key per intent: made when the question opens or the choice changes, reused if the call is retried.
  const key = useRef("");

  const reload = useCallback(async () => {
    const result = await loadCaptains(societyId, hubId);
    if (result.ok) {
      setData(result.data);
      setProblem("");
    } else setProblem(result.message);
  }, [societyId, hubId]);
  useEffect(() => {
    void reload();
  }, [reload]);

  const active = data?.captains.find((c) => c.status === "active") ?? null;
  const past = data?.captains.filter((c) => c.status === "ended") ?? [];
  const candidate = data?.candidates.find((c) => c.partner_id === picked);

  /** @param {"end" | "replace" | null} next */
  function ask(next) {
    key.current = newKey();
    setNote("");
    setAsking(next);
  }

  /** Runs one write, then reads the list again so the panel shows what the API holds. @param {() => Promise<{ ok: true } | { ok: false, message: string }>} run @param {string} done */
  async function submit(run, done) {
    setBusy(true);
    const result = await run();
    setBusy(false);
    if (result.ok) {
      key.current = "";
      setPicked("");
      toast(done);
    } else {
      toast(result.message);
    }
    await reload();
  }

  const appoint = (/** @type {boolean} */ replace) =>
    submit(
      () => appointCaptain(key.current || newKey(), societyId, picked, replace),
      `${candidate?.name ?? "She"} is now the captain`,
    );

  return (
    <section aria-label="Captain" className="flex flex-col gap-3 border-t border-line pt-3.5">
      <h3 className="text-[17px] leading-6 font-bold">Captain</h3>
      {problem && (
        <p role="alert" className="text-sm leading-5 font-semibold text-danger">
          {problem}
        </p>
      )}
      {!data && !problem && <p className="text-sm leading-5 text-fg-secondary">Loading…</p>}
      {data && (
        <>
          {active ? (
            <div className="flex flex-col gap-2 rounded-sm bg-bg px-3 py-2.5">
              <div className="flex items-center justify-between gap-2">
                <strong>{active.display_name ?? "A captain"}</strong>
                <Badge tone="primary">Active</Badge>
              </div>
              <p className="text-sm leading-5 text-fg-secondary">
                Since {formatDate(active.since)} ·{" "}
                {active.appointed_by === "auto"
                  ? "appointed when she was verified"
                  : "appointed by the hub"}
              </p>
              <Button variant="secondary" onPress={() => ask("end")} className="self-start">
                End appointment
              </Button>
            </div>
          ) : (
            <p className="rounded-sm bg-accent-soft px-3 py-2.5 text-sm leading-5">
              No captain yet, so the van’s rider hands over here and does the doors.
            </p>
          )}

          {!hubId ? (
            <p className="text-sm leading-5 text-fg-secondary">
              Give the society a hub first. A captain is appointed from the hub’s verified captains.
            </p>
          ) : data.candidates.length === 0 ? (
            <p className="text-sm leading-5 text-fg-secondary">
              No verified captain of this hub is waiting. Review applications under Partners.
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              <Select
                label={active ? "Replace her with" : "Appoint a captain"}
                placeholder="Choose a verified captain"
                description="She must live in this society. Those who applied for it come first."
                options={data.candidates.map((c) => ({
                  value: c.partner_id,
                  label: c.applied ? `${c.name} · applied here` : c.name,
                }))}
                value={picked}
                onChange={(v) => {
                  key.current = newKey();
                  setPicked(v);
                }}
              />
              <Button
                variant="primary"
                isDisabled={!picked || busy}
                onPress={() => (active ? ask("replace") : void appoint(false))}
                className="self-start"
              >
                {active ? "Replace captain" : "Appoint"}
              </Button>
            </div>
          )}

          {past.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="font-semibold">Earlier captains</span>
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-sm leading-5 text-fg-secondary">
                {past.map((c) => (
                  <li key={c.id}>
                    {c.display_name ?? "A captain"} · {span(c)}
                    {c.end_reason ? ` · ${ENDED_BECAUSE[c.end_reason] ?? c.end_reason}` : ""}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      <Dialog
        title={`End ${active?.display_name ?? "her"}’s appointment?`}
        confirmLabel="End appointment"
        cancelLabel="Keep her"
        tone="danger"
        isOpen={asking === "end"}
        onOpenChange={(open) => !open && setAsking(null)}
        onConfirm={() =>
          active &&
          void submit(
            () =>
              endCaptain(
                key.current,
                active.id,
                /** @type {"stepped_down" | "hub_decision"} */ (reason),
                note.trim(),
              ),
            "Appointment ended. The rider hands over here until a new captain is appointed.",
          )
        }
      >
        <div className="flex flex-col gap-3">
          <p>She loses her captain role at once. Families here lose her name on their card.</p>
          <Select label="Why" options={END_REASONS} value={reason} onChange={setReason} />
          <TextField
            label="Note (optional)"
            description="Up to 300 letters, kept with the appointment."
            maxLength={300}
            value={note}
            onChange={setNote}
          />
        </div>
      </Dialog>

      <Dialog
        title={`Replace ${active?.display_name ?? "the captain"} with ${candidate?.name ?? "her"}?`}
        confirmLabel="Replace captain"
        cancelLabel="Keep the current one"
        isOpen={asking === "replace"}
        onOpenChange={(open) => !open && setAsking(null)}
        onConfirm={() => void appoint(true)}
      >
        <p>
          {active?.display_name ?? "The current captain"} ends today, and {candidate?.name ?? "she"}{" "}
          starts in the same step.
        </p>
      </Dialog>
    </section>
  );
}
