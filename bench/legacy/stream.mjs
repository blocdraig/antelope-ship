import { packageLabel } from "../labels.mjs";
import assert from "node:assert/strict";
import { fork, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import { WebSocketServer } from "ws";
import { deliverStream } from "./delivery.mjs";
import { decodeBlock } from "../../dist/index.js";
import { DecoderPool } from "../../dist/parallel.js";
import { adapter } from "./adapters.mjs";
import { corpus } from "../fixture.mjs";

const [path, replayUrl, config] = process.argv.slice(2);
const live = process.env.SHIP_BENCH_URL;
const url = live || replayUrl;
assert(path, "Supply a contiguous WAX Mainnet capture");
const { frames, abi, metadata, filters } = corpus(path);
const { startBlock, endBlock, chain } = metadata;
assert.equal(
  chain,
  "1064487b3cd1a897ce03ae5b6a865651747e2e152090f99c1d19d44e01aea5a4",
);
assert.equal(endBlock - startBlock, frames.length);
const rounds = Number(process.env.ROUNDS ?? 3);
assert(Number.isInteger(rounds) && rounds > 0);
const hash = (x) => createHash("sha256").update(x).digest("hex");
const quantile = (xs, p = 0.5) =>
  xs.toSorted((a, b) => a - b)[Math.ceil(xs.length * p) - 1];
const plans = [
  ["wax", 0],
  ...[0, 1, 2, 4].flatMap((w) => [
    ["atomic", w],
    ["sdk", w],
  ]),
];
const windows = live ? [1, 16] : [0, 1, 16];
const modes = live ? ["full"] : ["full", "sparse"];

function fingerprint(block) {
  // Independent subscriptions can report different heads and LIBs.
  if (live) {
    assert(block.lib[0] >= block.block[0]);
    assert(block.head[0] >= block.lib[0]);
    return hash(JSON.stringify({ ...block, head: null, lib: null }));
  }
  return hash(JSON.stringify(block));
}

async function run([engine, workers, window]) {
  const impl = window
    ? null
    : engine !== "sdk"
      ? await adapter(engine === "wax" ? "wax" : "atomic-" + workers, abi)
      : null;
  const samples = [];
  try {
    for (const mode of modes) {
      const accounts = filters[mode];
      // Keep the same fixed filter for the lifetime of a worker pool.
      const decoder =
        !window && workers && engine === "sdk"
          ? new DecoderPool(workers, { accounts: accounts ?? undefined })
          : null;
      try {
        for (let round = -1; round < rounds; round++) {
          const fingerprints = [],
            gaps = [];
          let count = 0,
            actions = 0,
            transactions = 0;
          const cpu = process.cpuUsage();
          const start = performance.now();
          let last = start,
            first,
            at64;
          function emit(b) {
            assert.equal(b.block[0], startBlock + count++);
            transactions += b.transactions.length;
            for (const t of b.transactions) actions += t.ordered.length;
            if (round < 0) fingerprints.push(fingerprint(b));
            const now = performance.now();
            if (count === 64) at64 = now;
            if (first === undefined) first = now - start;
            else gaps.push(now - last);
            last = now;
          }
          if (window)
            await deliverStream(
              {
                engine,
                workers,
                window,
                accounts,
                url,
                startBlock,
                endBlock,
                chain,
              },
              emit,
            );
          else
            for (let i = 0; i < frames.length; i += 16) {
              const results = await Promise.all(
                frames
                  .slice(i, i + 16)
                  .map((f) =>
                    impl
                      ? impl.run(f, accounts)
                      : decoder
                        ? decoder.decode(f)
                        : decodeBlock(f, { accounts: accounts ?? undefined }),
                  ),
              );
              for (const b of results) emit(b);
            }
          const { user, system } = process.cpuUsage(cpu);
          assert.equal(count, frames.length);
          if (round < 0) {
            process.send({ mode, fingerprints, actions, transactions });
            continue;
          }
          samples.push({
            engine,
            workers,
            window,
            mode,
            round,
            actions,
            transactions,
            ms: last - start,
            fps: (count * 1000) / (last - start),
            cpuUs: (user + system) / count,
            peakMiB: process.resourceUsage().maxRSS / 1024,
            firstMs: first,
            steadyFps:
              count > 64 ? ((count - 64) * 1000) / (last - at64) : undefined,
            p95GapMs: window ? quantile(gaps, 0.95) : undefined,
          });
        }
      } finally {
        await decoder?.close();
      }
    }
  } finally {
    await impl?.close?.();
  }
  return samples;
}

async function main() {
  const server = new WebSocketServer({
    host: "127.0.0.1",
    port: 0,
    perMessageDeflate: false,
  });
  await once(server, "listening");
  const endpoint = "ws://127.0.0.1:" + server.address().port;
  const status = Buffer.alloc(121);
  frames[0].copy(status, 1, 1, 73);
  status.writeUInt32LE(startBlock, 73);
  status.writeUInt32LE(endBlock, 77);
  Buffer.from(chain, "hex").copy(status, 89);
  let expectedWindow, ackCounts;
  server.on("connection", (s) => {
    let i = 0,
      credit = 0;
    s.send(JSON.stringify(abi));
    s.on("message", (buf) => {
      if (buf[0] === 0) return s.send(status);
      if (buf[0] === 1) {
        assert.equal(buf.readUInt32LE(1), startBlock);
        assert.equal(buf.readUInt32LE(5), endBlock);
        assert.equal(buf.readUInt32LE(9), expectedWindow);
        assert.deepEqual([...buf.subarray(13)], [0, 1, 1, 1, 0]);
        credit = expectedWindow;
      } else {
        assert.equal(buf[0], 2);
        const n = buf.readUInt32LE(1);
        ackCounts[n] = (ackCounts[n] ?? 0) + 1;
        credit += n;
      }
      while (credit > 0 && i < frames.length) {
        s.send(frames[i++]);
        credit--;
      }
    });
  });
  const report = {
    transport: live ? "direct" : "replay",
    versions: { wax: "4.0.4", atomic: "2.2.0" },
    metadata,
    filters,
    rounds,
    sha256: hash(Buffer.concat(frames)),
    node: process.version,
    os: [os.platform(), os.release(), os.arch()],
    cpu: os.cpus()[0].model,
    logical: os.cpus().length,
    rust: execFileSync("rustc", ["-V"], { encoding: "utf8" }).trim(),
    samples: [],
    acks: [],
  };
  const references = {};
  if (live) {
    let actions = 0,
      transactions = 0;
    const fingerprints = frames.map((frame) => {
      const block = decodeBlock(frame);
      transactions += block.transactions.length;
      for (const t of block.transactions) actions += t.ordered.length;
      return fingerprint(block);
    });
    references.full = { fingerprints, actions, transactions };
  }
  mkdirSync("results", { recursive: true });
  try {
    for (const w of windows)
      for (const [engine, workers] of plans) {
        if (w === 1 && workers) continue;
        expectedWindow = w;
        ackCounts = {};
        const key = [engine, workers, w];
        const child = fork(
          process.argv[1],
          [path, endpoint, JSON.stringify(key)],
          { timeout: 300000 },
        );
        let samples;
        const checks = [];
        child.on("message", (m) => {
          if (m.samples) samples = m.samples;
          else checks.push(m);
        });
        const [code] = await once(child, "close");
        assert.equal(code, 0, key.join("/"));
        assert.equal(checks.length, modes.length);
        for (const check of checks) {
          const ref = (references[check.mode] ??= check);
          check.fingerprints.forEach((digest, i) =>
            assert.equal(
              digest,
              ref.fingerprints[i],
              key + " " + check.mode + " at " + (startBlock + i),
            ),
          );
          for (const s of samples.filter((s) => s.mode === check.mode)) {
            assert.equal(s.actions, ref.actions);
            assert.equal(s.transactions, ref.transactions);
          }
        }
        report.samples.push(...samples);
        report.acks.push({ key, ackCounts });
        writeFileSync(
          "results/" + (live ? "direct-" : "stream-") + startBlock + ".json",
          JSON.stringify(report, null, 2),
        );
        console.log(
          packageLabel(key.join("/")),
          ...modes.map((m) =>
            Math.round(
              quantile(samples.filter((s) => s.mode === m).map((s) => s.fps)),
            ),
          ),
        );
      }
  } finally {
    for (const s of server.clients) s.terminate();
    server.close();
  }
}
if (config) {
  const samples = await run(JSON.parse(config));
  process.send({ samples }, () => process.exit(0));
} else await main();
