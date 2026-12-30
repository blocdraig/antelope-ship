import { packageLabel } from "../labels.mjs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import assert from "node:assert/strict";
import { corpus } from "../fixture.mjs";
import { adapter } from "./adapters.mjs";
import { check, engines } from "./check.mjs";

const [path, engine] = process.argv.slice(2);
const input = corpus(path);
const { abi, frames, filters, provenance } = input;
const width = 8,
  rounds = path ? 5 : 3;
const count = Math.ceil(128 / frames.length) * frames.length;
const minMs = 300;
const modes = { parse: undefined, ...filters };
const quantile = (values, p) =>
  values.toSorted((a, b) => a - b)[Math.ceil(values.length * p) - 1];

async function measure(run, accounts, n, duration = 0) {
  const times = [];
  let checksum = 0;
  const cpu = process.cpuUsage();
  const start = performance.now();
  let processed = 0;
  do {
    for (let i = 0; i < n; i += width) {
      const batch = framesForBatch(i, n);
      const begin = performance.now();
      const results = await Promise.all(
        batch.map((frame) => run(frame, accounts)),
      );
      for (const result of results)
        checksum +=
          accounts === undefined ? result : result.transactions.length;
      times.push(performance.now() - begin);
    }
    processed += n;
  } while (performance.now() - start < duration);
  const ms = performance.now() - start;
  const { user, system } = process.cpuUsage(cpu);
  return {
    processed,
    fps: (processed * 1000) / ms,
    ms,
    cpuUsPerFrame: (user + system) / processed,
    peakMiB: process.resourceUsage().maxRSS / 1024,
    p50BatchMs: quantile(times, 0.5),
    p95BatchMs: quantile(times, 0.95),
    checksum,
  };
}
function framesForBatch(i, n) {
  return Array.from(
    { length: Math.min(width, n - i) },
    (_, j) => frames[(i + j) % frames.length],
  );
}

if (engine) {
  assert(engines.includes(engine));
  const impl = await adapter(engine, abi);
  const samples = [];
  try {
    for (const accounts of Object.values(modes))
      await measure(impl.run, accounts, 32);
    for (let round = 0; round < rounds; round++) {
      const entries = Object.entries(modes);
      for (const [mode, accounts] of [
        ...entries.slice(round),
        ...entries.slice(0, round),
      ])
        samples.push({
          engine,
          mode,
          round,
          ...(await measure(impl.run, accounts, count, minMs)),
        });
    }
    console.log(JSON.stringify(samples));
  } finally {
    await impl.close?.();
  }
} else {
  const totals = await check(input);
  const report = {
    provenance,
    metadata: input.metadata,
    filters,
    totals,
    width,
    rounds,
    count,
    minMs,
    frames: frames.length,
    bytes: frames.reduce((n, f) => n + f.length, 0),
    sha256: frames.map((f) => createHash("sha256").update(f).digest("hex")),
    node: process.version,
    os: [os.platform(), os.release(), os.arch()],
    cpu: os.cpus()[0].model,
    logical: os.cpus().length,
    rust: execFileSync("rustc", ["-V"], { encoding: "utf8" }).trim(),
    samples: [],
  };
  console.log({ ...report, sha256: undefined });
  for (const name of engines) {
    const samples = JSON.parse(
      execFileSync(process.execPath, [process.argv[1], path || "", name], {
        encoding: "utf8",
      }),
    );
    report.samples.push(...samples);
    for (const sample of samples) {
      const reference = report.samples.find((s) => s.mode === sample.mode);
      assert.equal(
        sample.checksum / sample.processed,
        reference.checksum / reference.processed,
      );
    }
    console.log(
      packageLabel(name),
      ...Object.keys(modes).map(
        (mode) =>
          mode +
          " " +
          Math.round(
            quantile(
              samples.filter((s) => s.mode === mode).map((s) => s.fps),
              0.5,
            ),
          ),
      ),
    );
  }
  mkdirSync("results", { recursive: true });
  writeFileSync(
    "results/" + provenance + ".json",
    JSON.stringify(report, null, 2) + "\n",
  );
}
