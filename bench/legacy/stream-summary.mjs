import { packageLabel } from "../labels.mjs";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

for (const file of process.argv.slice(2)) {
  const { samples, rounds, metadata, transport, acks } = JSON.parse(
    readFileSync(file, "utf8"),
  );
  const groups = Map.groupBy(samples, (s) =>
    [s.engine, s.workers, s.window, s.mode].join("/"),
  );
  const direct = transport === "direct";
  assert.equal(groups.size, direct ? 12 : 42, "Incomplete measurement matrix");
  const rows = [];
  for (const [config, group] of groups) {
    assert.equal(group.length, rounds);
    const median = (key) =>
      group.map((s) => s[key]).sort((a, b) => a - b)[
        Math.floor((rounds - 1) / 2)
      ];
    const { window, engine, workers } = group[0];
    const measured = acks.find(
      ({ key }) => key.join("/") === [engine, workers, window].join("/"),
    );
    if (window && !direct)
      assert(
        Object.keys(measured.ackCounts).length ||
          metadata.endBlock - metadata.startBlock <= window,
      );
    rows.push({
      config: packageLabel(config),
      blocksSec: Math.round(median("fps")),
      min: Math.round(Math.min(...group.map((s) => s.fps))),
      max: Math.round(Math.max(...group.map((s) => s.fps))),
      after64: Math.round(median("steadyFps")) || "-",
      cpuUs: Math.round(median("cpuUs")),
      peakMiB: Math.round(Math.max(...group.map((s) => s.peakMiB))),
      firstMs: window ? +median("firstMs").toFixed(2) : "-",
      p95GapMs: window ? +median("p95GapMs").toFixed(2) : "-",
    });
  }
  console.log(
    file,
    metadata.startBlock,
    metadata.endBlock - 1,
    rounds,
    "rounds",
  );
  console.table(rows);
}
