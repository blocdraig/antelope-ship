import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { decodeBlock } from "../../dist/index.js";
const require = createRequire(import.meta.url);
const source = process.argv
  .slice(2)
  .flatMap((path) => JSON.parse(readFileSync(path)).frames);
const payloads = [];
for (const frame of source) {
  const { transactions } = decodeBlock(Buffer.from(frame, "base64"), {
    accounts: ["atomicassets", "eosio.token"],
  });
  for (const tx of transactions)
    for (const a of tx.ordered) {
      if (
        (a.account === "atomicassets" && a.name === "logmint") ||
        (a.account === "eosio.token" && a.name === "transfer")
      )
        payloads.push(Buffer.from(a.data, "hex"));
    }
}
if (!payloads.length) throw Error("Missing payloads");
const builds = ["release", "dev"].map((key) => {
  const { Bytes } = require("./target/" + key + ".cjs");
  const values = payloads.map((p) => Bytes.from(Uint8Array.from(p)));
  values.forEach((v, i) => {
    if (v.hexString !== payloads[i].toString("hex"))
      throw Error("Hex mismatch");
  });
  return { key, values };
});
const samples = [];
for (let round = -1; round < 6; round++) {
  for (const { key, values } of builds.reverse()) {
    const start = performance.now();
    let count = 0,
      chars = 0;
    do {
      for (const value of values) chars += value.hexString.length;
      count += values.length;
    } while (performance.now() - start < 300);
    if (round >= 0)
      samples.push({
        key,
        round,
        count,
        chars,
        rate: Math.round((count * 1000) / (performance.now() - start)),
      });
  }
}
console.log(samples.map((s) => [s.key, s.rate]));
writeFileSync("results/wharf-hex.json", JSON.stringify(samples, null, 2));
