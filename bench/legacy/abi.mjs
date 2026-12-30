import { packageLabel } from "../labels.mjs";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { Serialize } from "eosjs";
import { adapter } from "./adapters.mjs";
import { corpus } from "../fixture.mjs";
import { decodeBlock } from "../../dist/index.js";

import {
  snapshot,
  metadata,
  targets,
  accounts,
  contracts,
  encoder,
  decoder,
  decoders,
  normalize,
  timed,
} from "./contracts.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const paths = process.argv.slice(2);
if (!paths.length) throw Error("Supply capture paths");
const inputs = paths.map(corpus);
const frames = inputs.flatMap((input) => input.frames);
const abi = inputs[0].abi;
const ranges = [];
const groups = Object.fromEntries(accounts.map((a) => [a, []]));
function selected(block) {
  return block.transactions.flatMap((tx) =>
    tx.ordered.filter((a) => targets[a.account] === a.name),
  );
}
for (const input of inputs) {
  if (
    input.metadata.chain !== metadata.chain_id ||
    !isDeepStrictEqual(abi, input.abi)
  )
    throw Error("Chain or SHIP ABI mismatch");
  const counts = Object.fromEntries(accounts.map((a) => [a, 0]));
  const representationDifferences = { atomic: 0, sdk: 0 };
  for (const frame of input.frames) {
    for (const action of selected(decodeBlock(frame, { accounts }))) {
      counts[action.account]++;
      groups[action.account].push(action);
      let reference;
      for (const [engine, decode] of Object.entries(decoders)) {
        const value = decode(action);
        if (engine === "wax") reference = value;
        else if (!isDeepStrictEqual(reference, value))
          representationDifferences[engine]++;
        if (!isDeepStrictEqual(reference, normalize(value)))
          throw Error("Decoded action mismatch " + engine);
        const roundtrip = Serialize.serializeActionData(
          contracts[action.account],
          action.account,
          action.name,
          value,
          encoder,
          decoder,
        );
        if (roundtrip.toLowerCase() !== action.data)
          throw Error(
            "ABI round trip mismatch " +
              engine +
              " " +
              action.account +
              "::" +
              action.name,
          );
      }
    }
  }
  ranges.push({ ...input.metadata, counts, representationDifferences });
  console.log(input.metadata.startBlock, counts, {
    [packageLabel("atomic")]: representationDifferences.atomic,
    [packageLabel("sdk")]: representationDifferences.sdk,
  });
}
if (process.env.CHECK_ONLY) process.exit(0);
const samples = [];
async function measure(engine, mode, items, run) {
  const width = mode === "combined" ? 8 : 128;
  const batches = [];
  for (let i = 0; i < items.length; i += width)
    batches.push(items.slice(i, i + width));
  if (!batches.length) throw Error("No samples for " + mode);
  await run(batches[0]);
  for (let round = 0; round < 5; round++) {
    let processed = 0,
      returned = 0;
    const cpu = process.cpuUsage(),
      start = performance.now();
    do {
      for (const batch of batches) returned += (await run(batch)).length;
      processed += items.length;
    } while (performance.now() - start < 300);
    const ms = performance.now() - start,
      usage = process.cpuUsage(cpu);
    const expected =
      mode === "combined"
        ? Object.values(groups).reduce((s, g) => s + g.length, 0)
        : items.length;
    if (returned !== expected * (processed / items.length))
      throw Error("Result count mismatch");
    samples.push({
      engine,
      mode,
      round,
      processed,
      returned,
      ms,
      rate: (processed * 1000) / ms,
      cpuUs: (usage.user + usage.system) / processed,
    });
  }
  console.log(
    packageLabel(engine),
    mode,
    Math.round(
      samples
        .slice(-5)
        .map((s) => s.rate)
        .sort((a, b) => a - b)[2],
    ),
  );
}
for (const [account, items] of Object.entries(groups))
  for (const [engine, decode] of Object.entries(timed))
    await measure(engine, account, items, (batch) => batch.map(decode));

for (const [engine, decode] of Object.entries({
  wax: timed.wax,
  "atomic-0": timed.atomic,
  "atomic-4": timed.atomic,
  rust: timed.sdk,
  "rust-eosjs": timed.wax,
})) {
  const impl = await adapter(engine === "rust-eosjs" ? "rust" : engine, abi);
  try {
    for (const frame of frames) {
      const block = await impl.run(frame, accounts);
      if (!isDeepStrictEqual(block, decodeBlock(frame, { accounts })))
        throw Error("Block mismatch " + engine);
    }
    await measure(engine, "combined", frames, async (batch) => {
      const blocks = await Promise.all(batch.map((f) => impl.run(f, accounts)));
      return blocks.flatMap(selected).map(decode);
    });
  } finally {
    await impl.close?.();
  }
}
mkdirSync("results", { recursive: true });
writeFileSync(
  "results/abi.json",
  JSON.stringify(
    {
      metadata,
      targets,
      ranges,
      node: process.version,
      snapshotHash: hash(snapshot),
      frames: frames.map(hash),
      samples,
    },
    null,
    2,
  ),
);
