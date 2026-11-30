// Bag labels (M6 §3.2, §8 console: "bag label sheet, printed from the task list"). A bag's QR holds exactly the
// task's `bag_qr`, `GB1:` + the order id's 32 hex digits: the packer's start scan, the rider's collect and the
// captain's door scan all read that string (frontend/mobile `parseBagQr`, `findFlat`) and nothing else. The
// code is also printed under the QR, because the apps accept it typed. Plain JS, no React.
import QRCode from "qrcode";

/**
 * A row of GET /v1/hubs/{id}/packing-tasks (PackingTaskOut), the fields a label needs.
 * @typedef {{ id: string, seq: number, bag_qr: string, bags: number, status: "queued" | "picking" | "packed",
 *   flat_label: string | null, society: { id: string, name: string }, slot: { label: string } | null,
 *   route: { stop_seq: number } | null }} LabelTask
 * One printed label: a task with three bags makes three, all with the same QR (M6: "all with the same label").
 * @typedef {{ key: string, code: string, seq: number, bag: number, of: number, flat: string | null,
 *   society: string, slot: string | null, stop: number | null }} Label
 */

/** The shape every mobile scanner accepts (`parseBagQr`): capital `GB1:` and 32 lowercase hex digits. */
export const BAG_QR = /^GB1:[0-9a-f]{32}$/;

/**
 * The labels of a list of tasks, in queue order. A task whose `bag_qr` is not the `GB1:` shape is left out
 * and counted, since no scanner would accept its label.
 * @param {LabelTask[]} tasks
 * @returns {{ labels: Label[], skipped: number }}
 */
export function labelsFor(tasks) {
  const ok = tasks.filter((t) => BAG_QR.test(t.bag_qr)).toSorted((a, b) => a.seq - b.seq);
  return {
    skipped: tasks.length - ok.length,
    labels: ok.flatMap((t) =>
      Array.from({ length: Math.max(1, t.bags) }, (_, i) => ({
        key: `${t.id}:${i + 1}`,
        code: t.bag_qr,
        seq: t.seq,
        bag: i + 1,
        of: Math.max(1, t.bags),
        flat: t.flat_label,
        society: t.society.name,
        slot: t.slot?.label ?? null,
        stop: t.route?.stop_seq ?? null,
      })),
    ),
  };
}

/** Quiet zone around the symbol, in modules (the QR standard asks for 4). */
const QUIET = 4;

/**
 * The QR of a text as an SVG path of its dark modules, with the quiet zone included in `size`. Error
 * correction M: a label gets scuffed in a crate. Rendered by React as plain SVG, so it prints sharp.
 * @param {string} text
 * @returns {{ size: number, path: string }}
 */
export function qrPath(text) {
  const { modules } = QRCode.create(text, { errorCorrectionLevel: "M" });
  const n = modules.size;
  let path = "";
  for (let y = 0; y < n; y++) {
    // One rectangle per run of dark modules in the row keeps the path short.
    let x = 0;
    while (x < n) {
      if (!modules.get(y, x)) {
        x++;
        continue;
      }
      const start = x;
      while (x < n && modules.get(y, x)) x++;
      path += `M${start + QUIET} ${y + QUIET}h${x - start}v1h-${x - start}z`;
    }
  }
  return { size: n + 2 * QUIET, path };
}
