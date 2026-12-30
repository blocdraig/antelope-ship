import { packageLabel } from "../labels.mjs";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import { deserializeEosioType } from "@atomichub/antelope-ship-utils";
import { AbiProvider, getStatus } from "../../dist/index.js";
import { deliverStream } from "./delivery.mjs";
import {
  metadata,
  definitions,
  snapshot,
  schemas,
  targets,
  timed,
} from "./contracts.mjs";
import wharfkit from "./wharfkit.cjs";

const url = process.env.SHIP_BENCH_URL;
assert(url, "Set SHIP_BENCH_URL");
const chain = metadata.chain_id;
assert.equal(
  chain,
  "1064487b3cd1a897ce03ae5b6a865651747e2e152090f99c1d19d44e01aea5a4",
);
const [first, size, child] = process.argv.slice(2);
const startBlock = Number(first),
  count = Number(size),
  endBlock = startBlock + count;
const rounds = Number(process.env.ROUNDS ?? 3);
assert(
  Number.isInteger(startBlock) &&
    startBlock > 0 &&
    Number.isInteger(count) &&
    count > 0 &&
    Number.isInteger(rounds) &&
    rounds > 0,
);
const window = 16;
const plans = [
  ["sdk", 0],
  ["sdk", 4],
  ["atomic", 0],
  ["atomic", 4],
  ["wax", 0],
];
const table = "accounts",
  token = "eosio.token";
const rowType = definitions[token].tables.find((t) => t.name === table).type;
const hex = (v) =>
  typeof v === "string" ? v.toLowerCase() : Buffer.from(v).toString("hex");
function flatten(deltas) {
  const flat = [];
  for (const [tag, d] of deltas) {
    assert.equal(tag, "table_delta_v0");
    for (const { present, data } of d.rows) {
      if (d.name !== "contract_row") {
        flat.push({ name: d.name, present: !!present, data: hex(data) });
        continue;
      }
      const [kind, r] = data;
      assert.equal(kind, "contract_row_v0");
      flat.push({
        name: d.name,
        present: !!present,
        row: {
          code: r.code,
          scope: wharfkit.Name.from(r.scope).value.toString(),
          table: r.table,
          primaryKey: String(r.primary_key),
          payer: r.payer,
          value: hex(r.value),
        },
      });
    }
  }
  return flat;
}
async function measure([engine, workers, deltas]) {
  const provider = new AbiProvider({ definitions });
  const actions = createHash("sha256"),
    changes = createHash("sha256");
  const totals = {
    blocks: 0,
    transactions: 0,
    actions: 0,
    transfers: 0,
    mints: 0,
    deltas: 0,
    rows: 0,
    removed: 0,
    balances: 0,
  };
  const gaps = [];
  let last, firstMs, previous;
  const cpu = process.cpuUsage(),
    begin = performance.now();
  await deliverStream(
    { engine, workers, window, url, startBlock, endBlock, chain, deltas },
    async (b, raw) => {
      assert.equal(b.block[0], startBlock + totals.blocks++);
      assert(b.lib[0] >= b.block[0] && b.head[0] >= b.lib[0]);
      if (previous) assert.equal(b.previous[1], previous);
      previous = b.block[1];
      totals.transactions += b.transactions.length;
      for (const tx of b.transactions) {
        totals.actions += tx.ordered.length;
        for (const a of tx.ordered) {
          if (targets[a.account] !== a.name) continue;
          a.decoded = timed[engine](a);
          if (a.account === token) totals.transfers++;
          else totals.mints++;
        }
      }
      // Ordered actions include parent ordinals; hash each action once.
      actions.update(
        JSON.stringify([
          b.block,
          b.previous,
          b.timestamp,
          b.transactions.map((t) => [
            t.id,
            t.ordered.map((a) => [
              a.ordinal,
              a.parent,
              a.receiver,
              a.account,
              a.name,
              a.sequence,
              a.data,
              a.decoded,
            ]),
          ]),
        ]),
      );
      if (deltas) {
        const rows = engine === "sdk" ? b.deltas : flatten(raw);
        totals.deltas += rows.length;
        for (const d of rows) {
          if (!d.row) continue;
          totals.rows++;
          if (!d.present) {
            totals.removed++;
            continue;
          }
          if (d.row.code !== token || d.row.table !== table) continue;
          d.balance =
            engine === "sdk"
              ? await provider.decodeRow(d.row, b.block[0])
              : deserializeEosioType(rowType, d.row.value, schemas[token]);
          totals.balances++;
        }
        changes.update(JSON.stringify([b.block, rows]));
      }
      const now = performance.now();
      if (last) gaps.push(now - last);
      else firstMs = now - begin;
      last = now;
    },
  );
  const usage = process.cpuUsage(cpu);
  assert.equal(totals.blocks, count);
  return {
    engine,
    workers,
    deltas,
    totals,
    actionHash: actions.digest("hex"),
    deltaHash: deltas ? changes.digest("hex") : null,
    ms: last - begin,
    fps: (count * 1000) / (last - begin),
    cpuUs: (usage.user + usage.system) / count,
    peakMiB: process.resourceUsage().maxRSS / 1024,
    firstMs,
    p95Ms: gaps.sort((a, b) => a - b)[Math.ceil(0.95 * gaps.length) - 1],
  };
}
if (child) {
  const sample = await measure(JSON.parse(child));
  process.send(sample, () => process.exit(0));
} else {
  const status = await getStatus(url);
  assert.equal(status.chainId, chain);
  assert(
    startBlock >= Math.max(status.traceBegin, status.stateBegin) &&
      endBlock <= Math.min(status.traceEnd, status.stateEnd, status.lib[0] + 1),
  );
  mkdirSync("results", { recursive: true });
  const report = {
    startBlock,
    endBlock,
    window,
    rounds,
    metadata,
    abiHash: createHash("sha256").update(snapshot).digest("hex"),
    cpu: os.cpus()[0].model,
    node: process.version,
    os: [os.platform(), os.release(), os.arch()],
    samples: [],
  };
  const matrix = [
    ...plans.map((p) => [...p, false]),
    ...plans.slice(0, -1).map((p) => [...p, true]),
  ];
  for (let round = 0; round < rounds; round++) {
    for (const plan of [...matrix.slice(round), ...matrix.slice(0, round)]) {
      const job = fork(process.argv[1], [first, size, JSON.stringify(plan)], {
        timeout: 300000,
      });
      let sample;
      job.once("message", (s) => (sample = s));
      const [exit] = await once(job, "close");
      assert.equal(exit, 0, packageLabel(plan.join("/")));
      const ref = report.samples[0];
      if (ref)
        assert.equal(
          sample.actionHash,
          ref.actionHash,
          packageLabel(plan.join("/")) + " action mismatch",
        );
      const rows = report.samples.find((s) => s.deltas);
      if (rows && sample.deltas)
        assert.equal(
          sample.deltaHash,
          rows.deltaHash,
          packageLabel(plan.join("/")) + " delta mismatch",
        );
      report.samples.push({ ...sample, round });
      writeFileSync(
        "results/indexing-" + first + "-" + size + ".json",
        JSON.stringify(report, null, 2),
      );
      console.log(
        round,
        packageLabel(plan.join("/")),
        Math.round(sample.fps),
        sample.totals.balances,
      );
    }
  }
}
