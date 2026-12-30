import assert from "node:assert/strict";
import { adapter } from "./adapters.mjs";

export const engines = [
  "wax",
  "atomic-0",
  "atomic-1",
  "atomic-2",
  "atomic-4",
  "rust",
];
export async function check(input) {
  const { abi, frames, filters, provenance } = input;
  const wax = await adapter("wax", abi);
  const totals = {};
  const other = [];
  try {
    for (const engine of engines.slice(1))
      other.push(await adapter(engine, abi));
    for (const frame of frames) {
      for (const [mode, accounts] of Object.entries({
        parse: undefined,
        ...filters,
      })) {
        const expected = await wax.run(frame, accounts);
        for (const impl of other)
          assert.deepStrictEqual(await impl.run(frame, accounts), expected);
        const n =
          mode === "parse"
            ? expected
            : expected.transactions.reduce((s, t) => s + t.ordered.length, 0);
        totals[mode] = (totals[mode] ?? 0) + n;
        if (provenance === "synthetic-v1" && mode === "full") {
          assert.equal(expected.timestamp, 1746684800500);
          assert.deepEqual(
            [
              expected.block,
              expected.previous,
              expected.head,
              expected.lib,
            ].map((p) => p[0]),
            [1000, 999, 1001, 990],
          );
          const tx = expected.transactions[0];
          assert.equal(
            new Set(expected.transactions.map((t) => t.id)).size,
            32,
          );
          assert.deepEqual(
            tx.ordered.map((a) => a.name),
            ["play", "issue", "log", "finish"],
          );
          assert.equal(tx.roots[0].inline[0].inline[0], tx.ordered[2]);
          assert.equal(tx.roots[0].inline[1], tx.ordered[3]);
          assert.equal(tx.ordered[0].sequence, "9007199254740993");
        }
      }
    }
    if (provenance === "synthetic-v1")
      assert.deepEqual(totals, {
        parse: 32,
        zero: 0,
        sparse: 4,
        dense: 96,
        full: 128,
      });
    return totals;
  } finally {
    await Promise.all(other.map((a) => a.close?.()));
  }
}
