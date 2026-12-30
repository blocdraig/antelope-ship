import { capture } from "../capture.mjs";
import { isDeepStrictEqual } from "node:util";
import { adapter } from "./adapters.mjs";
import { decodeBlock, streamBlocks } from "../../dist/index.js";

const [url, size = "64", expectedChain] = process.argv.slice(2);
const count = Number(size);
if (!url || !Number.isInteger(count) || count < 1 || count > 1000)
  throw Error("Usage: pnpm live <ws-url> [1-1000 blocks] [chain-id]");

function equal(actual, expected, context) {
  if (!isDeepStrictEqual(actual, expected))
    throw Error("Mismatch at " + context);
}

const { abi, frames, chain, startBlock, endBlock, bytes } = await capture(
  url,
  count,
  expectedChain,
);
const waxDecoder = await adapter("wax", abi);
const atomic = await adapter("atomic-0", abi);
const totals = {
  blocks: 0,
  transactions: 0,
  actions: 0,
  inline: 0,
  nested: 0,
  selected: 0,
  extraDescendants: 0,
};
try {
  for await (const block of streamBlocks({
    url,
    startBlock,
    endBlock,
    retries: 0,
  })) {
    const height = block.block[0];
    const frame = frames[totals.blocks];
    const reference = await waxDecoder.run(frame, null);
    equal(
      await atomic.run(frame, null),
      reference,
      height + " @atomichub/antelope-ship-utils",
    );
    equal(decodeBlock(frame), reference, height + " SDK");
    // The two subscriptions can observe different heads and LIBs.
    equal(
      { ...block, head: reference.head, lib: reference.lib },
      reference,
      height + " stream",
    );
    const actions = reference.transactions.flatMap((tx) => tx.ordered);
    const candidate =
      actions.find((a) =>
        a.inline.some((child) => child.account !== a.account),
      ) ??
      actions.find((a) => a.inline.length) ??
      actions.at(-1);
    const accounts = candidate ? [candidate.account] : [];
    const filtered = await waxDecoder.run(frame, accounts);
    equal(decodeBlock(frame, { accounts }), filtered, height + " filter");
    equal(
      await atomic.run(frame, accounts),
      filtered,
      height + " @atomichub/antelope-ship-utils filter",
    );
    for (const tx of filtered.transactions)
      totals.selected += tx.ordered.length;
    const expanded = decodeBlock(frame, { accounts, descendants: true });
    const expected = [];
    for (const tx of reference.transactions) {
      const keep = new Set();
      const pending = tx.ordered.filter((a) => accounts.includes(a.account));
      while (pending.length) {
        const action = pending.pop();
        if (keep.has(action)) continue;
        keep.add(action);
        pending.push(...action.inline);
        if (!accounts.includes(action.account)) totals.extraDescendants++;
      }
      if (keep.size)
        expected.push({
          id: tx.id,
          ordered: tx.ordered.filter((a) => keep.has(a)),
        });
    }
    equal(
      expanded.transactions.map(({ id, ordered }) => ({ id, ordered })),
      expected,
      height + " descendants",
    );
    totals.blocks++;
    totals.transactions += block.transactions.length;
    for (const tx of block.transactions) {
      totals.actions += tx.ordered.length;
      for (const a of tx.ordered) {
        if (a.parent) totals.inline++;
        if (a.parent && a.inline.length) totals.nested += a.inline.length;
      }
    }
  }
  equal(totals.blocks, count, "block count");
  console.log(
    JSON.stringify({ chain, startBlock, endBlock, bytes, ...totals }),
  );
} finally {
  await atomic.close();
}
