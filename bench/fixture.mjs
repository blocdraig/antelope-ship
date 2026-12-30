import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { Serializer } from "@wharfkit/antelope";

// Minimal wire schema. Unsupported alternatives are never emitted.
const trace =
  "action_ordinal:varuint32 creator_action_ordinal:varuint32 receipt:action_receipt? receiver:name act:action context_free:bool elapsed:int64 console:string account_ram_deltas:account_delta[] except:string? error_code:uint64?";
const structs = {
  get_status_request_v0: "",
  get_status_result_v0:
    "head:block_position last_irreversible:block_position trace_begin_block:uint32 trace_end_block:uint32 chain_state_begin_block:uint32 chain_state_end_block:uint32 chain_id:checksum256$",
  get_blocks_request_v0:
    "start_block_num:uint32 end_block_num:uint32 max_messages_in_flight:uint32 have_positions:block_position[] irreversible_only:bool fetch_block:bool fetch_traces:bool fetch_deltas:bool",
  get_blocks_ack_request_v0: "num_messages:uint32",
  row: "present:bool data:bytes",
  table_delta_v0: "name:string rows:row[]",
  contract_row_v0:
    "code:name scope:name table:name primary_key:uint64 payer:name value:bytes",
  block_position: "block_num:uint32 block_id:checksum256",
  get_blocks_result_v0:
    "head:block_position last_irreversible:block_position this_block:block_position? prev_block:block_position? block:bytes? traces:bytes? deltas:bytes?",
  permission_level: "actor:name permission:name",
  action: "account:name name:name authorization:permission_level[] data:bytes",
  account_auth_sequence: "account:name sequence:uint64",
  account_delta: "account:name delta:int64",
  action_receipt_v0:
    "receiver:name act_digest:checksum256 global_sequence:uint64 recv_sequence:uint64 auth_sequence:account_auth_sequence[] code_sequence:varuint32 abi_sequence:varuint32",
  action_trace_v0: trace,
  action_trace_v1: trace + " return_value:bytes",
  transaction_trace_v0:
    "id:checksum256 status:uint8 cpu_usage_us:uint32 net_usage_words:varuint32 elapsed:int64 net_usage:uint64 scheduled:bool action_traces:action_trace[] account_ram_delta:account_delta? except:string? error_code:uint64? failed_dtrx_trace:transaction_trace? partial:partial_transaction?",
  partial_transaction_v0:
    "expiration:time_point_sec ref_block_num:uint16 ref_block_prefix:uint32 max_net_usage_words:varuint32 max_cpu_usage_ms:uint8 delay_sec:varuint32 transaction_extensions:extension[] signatures:signature[] context_free_data:bytes[]",
  extension: "type:uint16 data:bytes",
};
const syntheticAbi = {
  version: "eosio::abi/1.1",
  types: [],
  actions: [],
  tables: [],
  structs: Object.entries(structs).map(([name, spec]) => ({
    name,
    base: "",
    fields: spec
      ? spec.split(" ").map((field) => {
          const [name, type] = field.split(":");
          return { name, type };
        })
      : [],
  })),
  variants: [
    "result",
    "action_receipt",
    "action_trace",
    "transaction_trace",
    "partial_transaction",
    "table_delta",
    "contract_row",
    "request",
  ].map((name) => ({
    name,
    types:
      name === "request"
        ? [
            "get_status_request_v0",
            "get_blocks_request_v0",
            "get_blocks_ack_request_v0",
          ]
        : name === "result"
          ? ["get_status_result_v0", "get_blocks_result_v0"]
          : Object.keys(structs).filter((key) => key.startsWith(name + "_v")),
  })),
};
const hash = (data) => createHash("sha256").update(data).digest("hex");
const position = (block_num) => ({
  block_num,
  block_id:
    block_num.toString(16).padStart(8, "0") +
    hash("block" + block_num).slice(8),
});

export function synthetic(edit) {
  const transactions = Array.from({ length: 32 }, (_, i) => {
    const account = i === 0 ? "rare" : i < 24 ? "game" : "other";
    const action_traces = [0, 1, 2, 1].map((parent, j) => {
      const act = {
        account,
        name: ["play", "issue", "log", "finish"][j],
        authorization: [{ actor: "alice", permission: "active" }],
        data: hash(i + "/" + j).repeat(j + 1),
      };
      return [
        "action_trace_v" + (j % 2),
        {
          action_ordinal: j + 1,
          creator_action_ordinal: parent,
          receiver: account,
          act,
          receipt: [
            "action_receipt_v0",
            {
              receiver: account,
              act_digest: hash(act.data),
              global_sequence: String(9007199254740993n + BigInt(i * 4 + j)),
              recv_sequence: i * 4 + j,
              auth_sequence: [{ account: "alice", sequence: i }],
              code_sequence: 1,
              abi_sequence: 1,
            },
          ],
          context_free: false,
          elapsed: 10,
          console: "",
          account_ram_deltas: [],
          except: null,
          error_code: null,
          ...(j % 2 ? { return_value: "abcd" } : {}),
        },
      ];
    });
    return [
      "transaction_trace_v0",
      {
        id: hash("tx" + i),
        status: 0,
        cpu_usage_us: 42,
        net_usage_words: 12,
        elapsed: 40,
        net_usage: 96,
        scheduled: false,
        action_traces,
        account_ram_delta: null,
        except: null,
        error_code: null,
        failed_dtrx_trace: null,
        partial: null,
      },
    ];
  });
  // Empty signed block with placeholder roots and K1 signature. No consensus validity.
  const block = Buffer.alloc(4 + 8 + 2 + 96 + 4 + 1 + 1 + 66 + 1 + 1);
  block.writeUInt32LE(1600000001);
  block.write(position(999).block_id, 14, "hex");
  const result = {
    head: position(1001),
    last_irreversible: position(990),
    this_block: position(1000),
    prev_block: position(999),
    block,
    deltas: null,
  };
  edit?.(result, transactions);
  const encode = (type, object) =>
    Serializer.encode({ abi: syntheticAbi, type, object }).array;
  result.traces = encode("transaction_trace[]", transactions);
  const frame = encode("result", ["get_blocks_result_v0", result]);
  return {
    abi: syntheticAbi,
    frames: [Buffer.from(frame)],
    provenance: "synthetic-v1",
    filters: {
      zero: [],
      sparse: ["rare"],
      dense: ["rare", "game"],
      full: null,
    },
  };
}

export function corpus(path) {
  if (!path) return synthetic();
  const { abi, frames, filters, metadata } = JSON.parse(
    readFileSync(path, "utf8"),
  );
  if (
    !frames.length ||
    !Array.isArray(filters.sparse) ||
    !Array.isArray(filters.dense)
  )
    throw Error("Expected frames and sparse/dense account lists");
  return {
    abi,
    frames: frames.map((s) => Buffer.from(s, "base64")),
    provenance: "local-replay",
    metadata,
    filters: {
      zero: [],
      sparse: filters.sparse,
      dense: filters.dense,
      full: null,
    },
  };
}
