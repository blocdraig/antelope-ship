import { packageLabel } from "./labels.mjs";
import { readFileSync } from "node:fs";
const { samples, totals, frames, rounds } = JSON.parse(
  readFileSync(process.argv[2] ?? "results/local-replay.json", "utf8"),
);
const median = (values) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
const rows = [];
for (const engine of new Set(samples.map((s) => s.engine))) {
  const group = samples.filter((s) => s.engine === engine);
  for (const mode of Object.keys(totals)) {
    const subset = group.filter((s) => s.mode === mode);
    if (subset.length !== rounds) throw Error("Incomplete report");
    const metric = (key) => median(subset.map((s) => s[key]));
    const rates = subset.map((s) => s.fps);
    rows.push({
      engine: packageLabel(engine),
      mode,
      blocksPerSec: Math.round(metric("fps")),
      min: Math.round(Math.min(...rates)),
      max: Math.round(Math.max(...rates)),
      cpuUs: +metric("cpuUsPerFrame").toFixed(1),
      batchP50: +metric("p50BatchMs").toFixed(2),
      batchP95: +metric("p95BatchMs").toFixed(2),
      enginePeakMiB: Math.round(Math.max(...group.map((s) => s.peakMiB))),
    });
  }
}
console.log({ frames, rounds, totals });
console.table(rows);
