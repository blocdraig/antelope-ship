import wharfkit from "./wharfkit.cjs";
import { readFileSync } from "node:fs";

import { Serialize } from "eosjs";
import { deserializeEosioType } from "@atomichub/antelope-ship-utils";
import { typesFor } from "./adapters.mjs";

import { createAbiDecoder } from "../../dist/index.js";

const snapshot = readFileSync("captures/abis.json");
const { metadata, definitions } = JSON.parse(snapshot);
const targets = { "eosio.token": "transfer", atomicassets: "logmint" };
const accounts = Object.keys(targets);
const contracts = {},
  schemas = {};
for (const account of accounts) {
  const abi = definitions[account],
    types = typesFor(abi);
  contracts[account] = {
    types,
    actions: new Map(
      abi.actions.map(({ name, type }) => [
        name,
        Serialize.getType(types, type),
      ]),
    ),
  };
  schemas[account] = wharfkit.ABI.from(abi);
}
const encoder = new TextEncoder(),
  decoder = new TextDecoder("utf8", { fatal: true });
const decoders = {
  wax: ({ account, name, data }) =>
    Serialize.deserializeActionData(
      contracts[account],
      account,
      name,
      data,
      encoder,
      decoder,
    ),
  atomic: ({ account, name, data }) =>
    deserializeEosioType(
      schemas[account].getActionType(name),
      data,
      schemas[account],
    ),
  sdk: createAbiDecoder(definitions),
};
// WharfKit can return small 64-bit integers as numbers in any of the three
// AtomicAssets attribute lists. Normalize them before parity checks and timing.
function normalize(value) {
  for (const { value: variant } of [
    ...(value.immutable_template_data ?? []),
    ...(value.immutable_data ?? []),
    ...(value.mutable_data ?? []),
  ]) {
    if (
      ["int64", "uint64"].includes(variant[0]) &&
      typeof variant[1] === "number"
    ) {
      if (!Number.isSafeInteger(variant[1])) throw Error("Lossy 64-bit integer");
      variant[1] = String(variant[1]);
    }
  }
  return value;
}
const timed = Object.fromEntries(
  Object.entries(decoders).map(([key, fn]) => [
    key,
    (action) => normalize(fn(action)),
  ]),
);
export {
  snapshot,
  metadata,
  definitions,
  targets,
  accounts,
  contracts,
  schemas,
  encoder,
  decoder,
  decoders,
  normalize,
  timed,
};
