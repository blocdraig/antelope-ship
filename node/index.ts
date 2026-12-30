export * from "./stream.js";
export * from "./abi.js";
export * from "./consumer.js";
export {decodeBatch} from "./parallel.js";

export type Position = [number: number, id: string];
export interface Action {
  ordinal: number;
  parent: number;
  receiver: string;
  account: string;
  name: string;
  data: string;
  sequence: string | null;
  inline: Action[];
  authorization?: { actor: string; permission: string }[];
  receiptReceiver?: string | null;
  failed?: boolean;
  contextFree?: boolean;
  elapsedUs?: string;
  console?: string;
  returnValue?: string | null;
  ramDeltas?: [account: string, delta: string][];
}
export interface Transaction {
  id: string;
  ordered: Action[];
  roots: Action[];
  usage?: {
    cpuUsageUs: number;
    netUsageWords: number;
    elapsedUs: string;
    netUsage: string;
    scheduled: boolean;
  };
}
export interface Block {
  block: Position;
  previous: Position | null;
  head: Position;
  lib: Position;
  /** UTC milliseconds, absent if the signed block was omitted. */
  timestamp: number | null;
  transactions: Transaction[];
  deltas?: Delta[];
}
export interface ContractRow {
  code: string;
  scope: string;
  table: string;
  primaryKey: string;
  payer: string;
  value: string;
}
export interface Delta {
  name: string;
  present: boolean;
  row?: ContractRow;
  data?: string;
}
export interface Filter {
  details?: boolean;
  deltas?: boolean;
  accounts?: readonly string[];
  names?: readonly string[];
  /** Retain inline descendants even if they use another contract or action. */
  descendants?: boolean;
}
const native: {
  NativeAbi: new (json: string) => {
    decode(name: string, data: string): string;
  };
  select(
    frame: Buffer,
    accounts: readonly string[] | undefined,
    names: readonly string[] | undefined,
    descendants: boolean,
    details: boolean,
    deltas: boolean,
  ): string;
  scan(frame: Buffer): number;
} = require("./ship.node");

export function countTransactions(frame: Uint8Array): number {
  return native.scan(Buffer.isBuffer(frame) ? frame : Buffer.from(frame));
}

export function decodeBlock(frame: Uint8Array, filter: Filter = {}): Block {
  const block: Block = JSON.parse(
    native.select(
      Buffer.isBuffer(frame) ? frame : Buffer.from(frame),
      filter.accounts,
      filter.names,
      filter.descendants ?? false,
      filter.details ?? false,
      filter.deltas ?? false,
    ),
  );
  for (const tx of block.transactions) {
    tx.roots = [];
    const byOrdinal = new Map<number, Action>();
    for (const action of tx.ordered) {
      if (byOrdinal.has(action.ordinal))
        throw Error("Duplicate action ordinal");
      action.inline = [];
      byOrdinal.set(action.ordinal, action);
    }
    for (const action of tx.ordered)
      (byOrdinal.get(action.parent)?.inline ?? tx.roots).push(action);
  }
  return block;
}

export interface AbiFallbackEvent {
  account: string;
  name: string;
  stage: "setup" | "decode";
  rustError: Error;
}

export interface AbiDecoderOptions {
  /** Defaults to the pure Rust backend. */
  backend?: "rust" | "wharfkit" | "auto";
  /** Called synchronously after each verified fallback in auto mode. */
  onFallback?: (event: AbiFallbackEvent) => void;
}

type Definitions = Record<string, string | Record<string, unknown>>;
type DecodeAction = (
  action: Pick<Action, "account" | "name" | "data">,
) => unknown;

// rs_abieos 0.7.0 exposes these compatibility failures as text. Fail closed
// on new diagnostics, malformed input and native integrity check failures.
function compatibleSetupError(error: unknown): error is Error {
  return (
    error instanceof Error &&
    (error.message === "Failed to set ABI: unsupported abi version" ||
      error.message.startsWith("Failed to set ABI: unknown type "))
  );
}

/** Decode on demand with caller-provided contract ABIs valid at this block. */
export function createAbiDecoder(
  definitions: Definitions,
  { backend = "rust", onFallback }: AbiDecoderOptions = {},
): DecodeAction {
  if (backend !== "rust" && backend !== "auto" && backend !== "wharfkit")
    throw Error("Unknown ABI backend");

  const contracts = new Map<string, DecodeAction>();
  for (const [account, def] of Object.entries(definitions)) {
    if (backend === "wharfkit") {
      contracts.set(account, wharfkitDecoder(def, false));
      continue;
    }
    // Snapshot even object definitions so a lazy fallback uses the same ABI.
    const json = typeof def === "string" ? def : JSON.stringify(def);
    let fallback: DecodeAction | undefined;
    function retry(
      action: Parameters<DecodeAction>[0],
      stage: AbiFallbackEvent["stage"],
      rustError: Error,
    ) {
      let result: unknown;
      try {
        fallback ??= wharfkitDecoder(json, true);
        result = fallback(action);
      } catch (wharfError) {
        throw new AggregateError(
          [rustError, wharfError],
          "Both ABI decoders failed for " + account + "::" + action.name,
          { cause: rustError },
        );
      }
      onFallback?.({ account, name: action.name, stage, rustError });
      return result;
    }

    let abi: InstanceType<typeof native.NativeAbi>;
    try {
      abi = new native.NativeAbi(json);
    } catch (cause) {
      if (backend !== "auto" || !compatibleSetupError(cause))
        throw Error("Invalid ABI for " + account, { cause });
      contracts.set(account, (action) => retry(action, "setup", cause));
      continue;
    }
    contracts.set(account, (action) => {
      try {
        return JSON.parse(abi.decode(action.name, action.data));
      } catch (cause) {
        if (
          backend === "auto" &&
          cause instanceof Error &&
          cause.message ===
            "Failed to serialize JSON to binary: Expected time point"
        )
          return retry(action, "decode", cause);
        throw Error(
          account +
            "::" +
            action.name +
            " - " +
            (cause instanceof Error ? cause.message : String(cause)),
          { cause },
        );
      }
    });
  }
  return (action) => {
    const decode = contracts.get(action.account);
    if (!decode)
      throw Error("Missing ABI for " + action.account + "::" + action.name);
    return decode(action);
  };
}

function wharfkitDecoder(
  def: Definitions[string],
  verify: boolean,
): DecodeAction {
  const { ABI, ABIDecoder, Serializer } =
    require("@wharfkit/antelope") as typeof import("@wharfkit/antelope");
  const abi = ABI.from(def);
  return (action) => {
    const type = abi.getActionType(action.name);
    if (!type)
      throw Error("Missing ABI for " + action.account + "::" + action.name);
    if (action.data.length % 2 || /[^a-fA-F0-9]/.test(action.data))
      throw Error("Invalid action hex");
    const bytes = Buffer.from(action.data, "hex");
    const data = new ABIDecoder(bytes);
    const value = Serializer.decode({ data, abi, type });
    if (data.canRead(1)) throw Error("Trailing action bytes");
    const object = Serializer.objectify(value);
    // Verify the plain JS result, not the richer internal WharfKit wrappers.
    if (verify && !bytes.equals(Serializer.encode({ abi, type, object }).array))
      throw Error("WharfKit result does not round-trip through ABI");
    return object;
  };
}
