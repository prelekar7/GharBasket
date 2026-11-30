import assert from "node:assert/strict";
import { test } from "node:test";
import { BAG_QR, labelsFor, qrPath } from "./bag-labels.js";

const ORDER = "0199a000-0000-7000-8000-0000000000ab";
const QR = `GB1:${ORDER.replaceAll("-", "")}`;

/** @param {number} seq @param {Record<string, unknown>} [rest] */
const task = (seq, rest = {}) => ({
  id: `t${seq}`,
  seq,
  bag_qr: QR,
  bags: 1,
  status: /** @type {const} */ ("queued"),
  flat_label: "B wing, B-402",
  society: { id: "s1", name: "Sunrise Towers" },
  slot: { label: "7 to 9 am" },
  route: null,
  ...rest,
});

test("the QR text is the task's bag_qr, the string every mobile scanner reads", () => {
  // the same rule as frontend/mobile/src/features/logistics/bagQr.js (`GB1:` + 32 hex digits, M6 §3.2)
  assert.match(QR, BAG_QR);
  assert.equal(QR.length, 36);
  const { labels } = labelsFor([task(1)]);
  assert.equal(labels[0].code, QR);
  assert.doesNotMatch("GB1:nope", BAG_QR);
  assert.doesNotMatch(QR.toUpperCase(), BAG_QR);
  assert.doesNotMatch(`GB1A:${ORDER.replaceAll("-", "")}`, BAG_QR);
});

test("labels follow the queue, one per bag, and tasks with a bad code are counted out", () => {
  const { labels, skipped } = labelsFor([
    task(3, { bags: 2, route: { stop_seq: 5 } }),
    task(1, { flat_label: null, slot: null }),
    task(2, { bag_qr: "B-214" }),
  ]);
  assert.equal(skipped, 1);
  assert.deepEqual(
    labels.map((l) => [l.seq, l.bag, l.of]),
    [
      [1, 1, 1],
      [3, 1, 2],
      [3, 2, 2],
    ],
  );
  assert.equal(labels[0].flat, null);
  assert.equal(labels[1].stop, 5);
  assert.equal(new Set(labels.map((l) => l.key)).size, 3);
});

test("the QR is a valid-size symbol with a four-module quiet zone and the three finder squares", () => {
  const { size, path } = qrPath(QR);
  // a QR version v is 17 + 4v modules wide, plus the quiet zone on both sides
  assert.equal((size - 8 - 17) % 4, 0);
  assert.ok(size - 8 >= 21 && size - 8 <= 41);
  /** @type {boolean[][]} */
  const grid = Array.from({ length: size }, () => Array(size).fill(false));
  for (const [, x, y, w] of path.matchAll(/M(\d+) (\d+)h(\d+)v1h-\d+z/g))
    for (let i = 0; i < Number(w); i++) grid[Number(y)][Number(x) + i] = true;
  // nothing in the quiet zone
  for (let i = 0; i < size; i++)
    for (const j of [0, 1, 2, 3, size - 4, size - 3, size - 2, size - 1]) {
      assert.equal(grid[j][i], false);
      assert.equal(grid[i][j], false);
    }
  // a finder square: dark 7x7 ring, light ring, dark 3x3 centre
  /** @param {number} top @param {number} left */
  const finder = (top, left) => {
    for (let dy = 0; dy < 7; dy++)
      for (let dx = 0; dx < 7; dx++) {
        const ring = dy === 0 || dy === 6 || dx === 0 || dx === 6;
        const centre = dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4;
        assert.equal(grid[top + dy][left + dx], ring || centre, `${top},${left} ${dy},${dx}`);
      }
  };
  finder(4, 4);
  finder(4, size - 4 - 7);
  finder(size - 4 - 7, 4);
});

test("the same text always makes the same picture", () => {
  assert.deepEqual(qrPath(QR), qrPath(QR));
  assert.notEqual(qrPath(QR).path, qrPath(`GB1:${"1".repeat(32)}`).path);
});
