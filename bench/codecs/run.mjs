import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { createHash } from "node:crypto";
import { decodeBlock, createAbiDecoder } from "../../dist/index.js";
const require = createRequire(import.meta.url);
const sdkOnly = process.argv[2] === "--sdk";
const actions = { "eosio.token": "transfer", atomicassets: "logmint" };
const accounts = Object.keys(actions);
const bytes = readFileSync("captures/abis.json");
const { definitions, metadata } = JSON.parse(bytes);
function experimentalCodecs() {
  const native = require("./target/native.node");
  const types = {},
    indices = {};
  for (const account of accounts) {
    const def = definitions[account];
    types[account] = def.actions.find((a) => a.name === actions[account]).type;
    indices[account] = native.register(
      resolve("target/abieos.dll"),
      account,
      types[account],
      JSON.stringify(def),
    );
  }
  function wharf({ ABI, Serializer, ABIDecoder }) {
    const schemas = Object.fromEntries(
      accounts.map((a) => [a, ABI.from(definitions[a])]),
    );
    return ({ account, data }) => {
      const reader = new ABIDecoder(Buffer.from(data, "hex"));
      const obj = Serializer.decode({
        abi: schemas[account],
        type: types[account],
        data: reader,
      });
      if (reader.canRead(1)) throw Error("trailing bytes");
      return Serializer.objectify(obj);
    };
  }
  return {
    pinned: wharf(require("../legacy/wharfkit.cjs")),
    stable: wharf(require("@wharfkit/antelope")),
    releaseBuild: wharf(require("./target/release.cjs")),
    dev: wharf(require("./target/dev.cjs")),
    ...Object.fromEntries(
      ["cpp", "rs_abieos", "prototype"].map((key, mode) => [
        key,
        ({ account, data }) =>
          JSON.parse(native.decode(mode, indices[account], data)),
      ]),
    ),
  };
}
const reference = createAbiDecoder(definitions, { backend: "wharfkit" });
const codecs = sdkOnly
  ? { rust: createAbiDecoder(definitions), wharfkit: reference }
  : experimentalCodecs();
function normalize(obj) {
  if (typeof obj.asset_id === "number" && !Number.isSafeInteger(obj.asset_id))
    throw Error("lossy asset ID");
  if (obj.asset_id != null) obj.asset_id = String(obj.asset_id);
  for (const attr of obj.immutable_template_data ?? []) {
    const pair = attr.value;
    if (pair[0] === "uint64" && typeof pair[1] === "number") {
      if (!Number.isSafeInteger(pair[1])) throw Error("lossy variant");
      pair[1] = String(pair[1]);
    }
  }
  return obj;
}
const paths = process.argv.slice(sdkOnly ? 3 : 2);
const inputs = paths.map((p) => JSON.parse(readFileSync(p)));
const frames = inputs.flatMap((input) => {
  if (input.metadata.chain !== metadata.chain_id) throw Error("wrong chain");
  return input.frames.map((s) => Buffer.from(s, "base64"));
});
function select(frame) {
  const block = decodeBlock(frame, { accounts });
  return block.transactions.flatMap((t) =>
    t.ordered.filter((a) => actions[a.account] === a.name),
  );
}
const groups = Object.fromEntries(accounts.map((key) => [key, []]));
for (const frame of frames)
  for (const action of select(frame)) {
    groups[action.account].push(action);
    const expected = normalize(reference(action));
    for (const [key, fn] of Object.entries(codecs)) {
      const value = normalize(fn(action));
      if (!isDeepStrictEqual(value, expected))
        throw Error(
          "Mismatch " +
            key +
            " " +
            action.name +
            " " +
            Object.keys(expected).filter(
              (k) => !isDeepStrictEqual(expected[k], value[k]),
            ),
        );
    }
  }
console.log(
  "Parity",
  frames.length,
  groups["eosio.token"].length,
  groups.atomicassets.length,
);
if (!accounts.every((a) => groups[a].length)) throw Error("Missing samples");
if (process.env.CHECK_ONLY) process.exit(0);
const samples = [];
for (const [mode, items] of Object.entries({ ...groups, combined: frames })) {
  const entries = Object.entries(codecs);
  for (let round = -1; round < 5; round++) {
    const pivot = (round + 1) % entries.length;
    for (const [key, fn] of [
      ...entries.slice(pivot),
      ...entries.slice(0, pivot),
    ]) {
      const decode = (a) => normalize(fn(a));
      const run =
        mode === "combined" ? (frame) => select(frame).map(decode) : decode;
      let processed = 0,
        returned = 0;
      const cpu = process.cpuUsage(),
        start = performance.now();
      do {
        const result = items.map(run);
        returned +=
          mode === "combined"
            ? result.reduce((n, a) => n + a.length, 0)
            : result.length;
        processed += items.length;
      } while (performance.now() - start < (round < 0 ? 80 : 300));
      const ms = performance.now() - start,
        usage = process.cpuUsage(cpu);
      const n =
        mode === "combined"
          ? accounts.reduce((sum, a) => sum + groups[a].length, 0)
          : items.length;
      if (returned !== n * (processed / items.length)) throw Error("count");
      if (round >= 0)
        samples.push({
          key,
          mode,
          round,
          processed,
          returned,
          ms,
          rate: (1000 * processed) / ms,
          cpuUs: (usage.user + usage.system) / processed,
        });
    }
  }
  for (const [key] of entries)
    console.log(
      mode,
      key,
      samples
        .filter((s) => s.mode === mode && s.key === key)
        .map((s) => Math.round(s.rate))
        .sort((a, b) => a - b),
    );
}
const hash = (b) => createHash("sha256").update(b).digest("hex");
mkdirSync("results", { recursive: true });
writeFileSync(
  sdkOnly ? "results/sdk-abi.json" : "results/codecs.json",
  JSON.stringify(
    {
      node: process.version,
      metadata,
      abiHash: hash(bytes),
      frames: frames.map(hash),
      ranges: inputs.map((i) => i.metadata),
      samples,
    },
    null,
    2,
  ),
);
