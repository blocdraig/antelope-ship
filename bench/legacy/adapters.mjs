import { createRequire } from "node:module";
import {
  EOSJsDeserializer,
  deserializeEosioType,
} from "@atomichub/antelope-ship-utils";
import wax from "@waxio/eosio-statereceiver/src/deserialize.js";
import { Serialize } from "eosjs";
import wharfkit from "./wharfkit.cjs";
export const typesFor = (abi) =>
  Serialize.getTypesFromAbi(Serialize.createInitialTypes(), abi);
const require = createRequire(import.meta.url);

const hex = (data) =>
  typeof data === "string"
    ? data.toLowerCase()
    : Buffer.from(data).toString("hex");
const bytes = (data) =>
  typeof data === "string" ? Buffer.from(data, "hex") : data;
const position = (p) => p && [p.block_num, hex(p.block_id)];

function project([r, transactions], accounts) {
  const rows = [];
  for (const [, tx] of transactions) {
    if (tx.status !== 0) continue;
    const actions = [];
    for (const [, a] of tx.action_traces) {
      const { account, name, data } = a.act;
      if (accounts && !accounts.includes(account)) continue;
      actions.push([
        a.action_ordinal,
        a.creator_action_ordinal,
        a.receiver,
        account,
        name,
        hex(data),
        a.receipt ? String(a.receipt[1].global_sequence) : null,
      ]);
    }
    if (actions.length) rows.push([hex(tx.id), actions]);
  }
  return [
    position(r.this_block),
    position(r.prev_block),
    position(r.head),
    position(r.last_irreversible),
    r.block ? Buffer.from(bytes(r.block)).readUInt32LE() : null,
    rows,
  ];
}

// Preserve wire order as well as parentage. Keep an unmatched parent's ordinal.
function deliver([block, previous, head, lib, slot, rows]) {
  const transactions = rows.map(([id, actions]) => {
    const ordered = actions.map(
      ([ordinal, parent, receiver, account, name, data, sequence]) => ({
        ordinal,
        parent,
        receiver,
        account,
        name,
        data,
        sequence,
        inline: [],
      }),
    );
    const byOrdinal = new Map(ordered.map((a) => [a.ordinal, a]));
    const roots = [];
    for (const action of ordered)
      (byOrdinal.get(action.parent)?.inline ?? roots).push(action);
    return { id, ordered, roots };
  });
  return {
    block,
    previous,
    head,
    lib,
    timestamp: slot == null ? null : 946684800000 + slot * 500,
    transactions,
  };
}

function unpack([tag, r]) {
  if (tag !== "get_blocks_result_v0" || !r.this_block || !r.traces)
    throw Error("Expected v0 block with traces");
  return r;
}

// The streaming clients already unpacked the signed block.
export function projectStream(result, accounts) {
  const projection = project(
    [{ ...result, block: null }, result.traces],
    accounts,
  );
  const stamp = result.block.timestamp;
  const ms =
    typeof stamp === "number"
      ? 946684800000 + stamp * 500
      : Date.parse(stamp.endsWith("Z") ? stamp : stamp + "Z");
  projection[4] = (ms - 946684800000) / 500;
  return deliver(projection);
}

export async function adapter(engine, abi) {
  if (engine === "rust") {
    const { countTransactions, decodeBlock } = require("../../dist/index.js");
    return {
      run: (frame, accounts) =>
        accounts === undefined
          ? countTransactions(frame)
          : decodeBlock(frame, { accounts: accounts ?? undefined }),
    };
  }
  let parse, close;
  if (engine === "wax") {
    const types = typesFor(abi);
    parse = (frame) => {
      const r = unpack(wax.deserialize(types, "result", frame));
      return [r, wax.deserialize(types, "transaction_trace[]", r.traces)];
    };
  } else {
    const schema = wharfkit.ABI.from(abi);
    const pool = new EOSJsDeserializer({
      threads: Number(engine.split("-")[1]),
    });
    await pool.init(abi);
    close = () => pool.terminate();
    parse = async (frame) => {
      const r = unpack(deserializeEosioType("result", frame, schema));
      const [result] = await pool.deserialize([
        { type: "transaction_trace[]", data: r.traces },
      ]);
      if (!result.success) throw Error(result.message);
      return [r, result.data];
    };
  }
  return {
    close,
    run: async (frame, accounts) => {
      const decoded = await parse(frame);
      return accounts === undefined
        ? decoded[1].length
        : deliver(project(decoded, accounts));
    },
  };
}
