import { packageLabel } from "../labels.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const files = process.argv.slice(2);
assert(files.length, "Supply results/indexing-<start>-<count>.json");
const reports = files.map((path) => JSON.parse(readFileSync(path, "utf8")));
const key = (s) =>
  [s.engine, s.workers, s.deltas ? "actions+tables" : "actions"].join("/");
const median = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  return (
    (sorted[Math.floor((sorted.length - 1) / 2)] +
      sorted[Math.floor(sorted.length / 2)]) /
    2
  );
};
const expected = Array.from(
  ["sdk/0", "sdk/4", "atomic/0", "atomic/4", "wax/0"],
  (name) => [
    name + "/actions",
    ...(name === "wax/0" ? [] : [name + "/actions+tables"]),
  ],
).flat();
const first = reports[0];
let blocks = 0;
const times = new Map(
  expected.map((name) => [name, Array(first.rounds).fill(0)]),
);
for (const r of reports) {
  assert.equal(r.abiHash, first.abiHash);
  assert.equal(r.rounds, first.rounds);
  assert.equal(r.window, first.window);
  assert.equal(
    r.samples.length,
    expected.length * r.rounds,
    "Incomplete report",
  );
  const delta = r.samples.find((s) => s.deltas);
  const groups = Map.groupBy(r.samples, key);
  assert.deepEqual([...groups.keys()].sort(), [...expected].sort());
  blocks += r.endBlock - r.startBlock;
  console.log(r.startBlock, r.endBlock - 1, delta.totals);
  const rows = [];
  for (const [name, group] of groups) {
    assert.equal(group.length, r.rounds);
    assert.equal(new Set(group.map((s) => s.round)).size, r.rounds);
    for (const s of group) {
      assert.equal(s.actionHash, r.samples[0].actionHash);
      assert.equal(s.deltaHash, s.deltas ? delta.deltaHash : null);
      assert.deepEqual(s.totals, s.deltas ? delta.totals : r.samples[0].totals);
      assert.equal(s.totals.blocks, r.endBlock - r.startBlock);
      times.get(name)[s.round] += s.ms;
    }
    const metric = (k) => median(group.map((s) => s[k]));
    rows.push({
      name: packageLabel(name),
      blocksSec: Math.round(metric("fps")),
      min: Math.round(Math.min(...group.map((s) => s.fps))),
      max: Math.round(Math.max(...group.map((s) => s.fps))),
      cpuUsPerBlock: Math.round(metric("cpuUs")),
      peakMiB: Math.round(Math.max(...group.map((s) => s.peakMiB))),
      firstMs: +metric("firstMs").toFixed(2),
      p95GapMs: +metric("p95Ms").toFixed(2),
    });
  }
  console.table(rows);
}
if (reports.length > 1)
  console.table(
    [...times].map(([name, values]) => ({
      name: packageLabel(name),
      blocks,
      medianBlocksSec: Math.round(
        median(values.map((ms) => (blocks * 1000) / ms)),
      ),
    })),
  );
