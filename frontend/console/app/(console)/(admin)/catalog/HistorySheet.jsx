"use client";

import { Button, Sheet, Skeleton } from "@gharbasket/ui";
import { useState } from "react";
import { actionLabel, changeLines } from "@/lib/history.js";
import { loadProductHistory } from "./actions.js";

/** @typedef {import("@/lib/history.js").HistoryEntry} HistoryEntry */

const when = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "Asia/Kolkata",
});

/**
 * The History drawer of a product (M2 §3.3): who changed what and when, newest first, read from the audit
 * log when it opens (and again each time, so a save made meanwhile shows).
 * @param {{ productId: string, productName: string }} props
 */
export function HistorySheet({ productId, productName }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState(
    /** @type {{ items: HistoryEntry[] } | { message: string } | null} */ (null),
  );

  /** @param {boolean} next */
  async function change(next) {
    setOpen(next);
    if (!next) return;
    setState(null);
    setState(
      await loadProductHistory(productId)
        .then((r) => (r.ok ? { items: r.items } : { message: r.message }))
        .catch(() => ({ message: "That did not load. Check your connection and try again." })),
    );
  }

  return (
    <>
      <Button onPress={() => change(true)}>History</Button>
      <Sheet
        title="History"
        description={`Every change to ${productName}, newest first.`}
        open={open}
        onOpenChange={change}
        footer={<Button onPress={() => setOpen(false)}>Close</Button>}
      >
        {state === null ? (
          <Skeleton className="h-24 w-full" />
        ) : "message" in state ? (
          <p role="alert" className="text-sm leading-5 text-danger">
            {state.message}
          </p>
        ) : state.items.length === 0 ? (
          <p className="text-sm leading-5 text-fg-secondary">Nothing has been changed yet.</p>
        ) : (
          <ol className="flex flex-col gap-3">
            {state.items.map((e) => (
              <li
                key={`${e.at}-${e.action}`}
                className="flex flex-col gap-1 border-b border-line pb-3"
              >
                <p className="text-sm leading-5">
                  <strong>{actionLabel(e.action)}</strong> by {e.by?.name ?? "the system"} ·{" "}
                  <time dateTime={e.at} className="text-fg-secondary">
                    {when.format(new Date(e.at))}
                  </time>
                </p>
                <ul className="flex flex-col gap-0.5 text-sm leading-5">
                  {changeLines(e).map((l) => (
                    <li key={l.field}>
                      <span className="text-fg-secondary">{l.field}:</span>{" "}
                      {l.from !== null && (
                        <>
                          <s>{l.from}</s> →{" "}
                        </>
                      )}
                      <strong>{l.to}</strong>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        )}
      </Sheet>
    </>
  );
}
