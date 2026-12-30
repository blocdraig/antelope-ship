import { readFile, writeFile, rename } from "node:fs/promises";
import {
  createAbiDecoder,
  type AbiDecoderOptions,
  type Action,
  type ContractRow,
  type MaybeAsync,
} from "./index.js";
import type { ABI as AbiType } from "@wharfkit/antelope";
function wharf() {
  return require("@wharfkit/antelope") as typeof import("@wharfkit/antelope");
}
export type Definition = string | Record<string, unknown>;
export interface AbiVersion {
  account: string;
  block: number;
  ordinal: number;
  json: string | null;
  observed?: boolean;
}
export interface AbiStore {
  get(
    account: string,
    block: number,
    ordinal: number,
  ): MaybeAsync<AbiVersion | undefined>;
  put(version: AbiVersion): MaybeAsync<void>;
  rollback(fromBlock: number): MaybeAsync<void>;
  recover?(nextBlock: number): MaybeAsync<void>;
}
/** Versions become visible at the given traversal offset within a block. */
export class MemoryAbiStore implements AbiStore {
  private versions = new Map<string, AbiVersion[]>();
  snapshot() {
    return [...this.versions.values()].flat();
  }
  get(account: string, block: number, ordinal: number) {
    return this.versions
      .get(account)
      ?.find(
        (v) => v.block < block || (v.block === block && v.ordinal <= ordinal),
      );
  }
  put(v: AbiVersion) {
    const versions = this.versions.get(v.account) ?? [];
    this.versions.set(
      v.account,
      [
        v,
        ...versions.filter(
          (x) => x.block !== v.block || x.ordinal !== v.ordinal,
        ),
      ].sort((a, b) => b.block - a.block || b.ordinal - a.ordinal),
    );
  }
  recover(from: number) {
    for (const [key, list] of this.versions)
      this.versions.set(
        key,
        list.filter((v) => !v.observed || v.block < from),
      );
  }
  rollback(from: number) {
    for (const [key, list] of this.versions)
      this.versions.set(
        key,
        list.filter((v) => v.block < from),
      );
  }
}
/** Single-writer store for small ABI histories. Use a separate path per chain. */
export class FileAbiStore implements AbiStore {
  private data = new MemoryAbiStore();
  private constructor(private path: string) {}
  static async open(path: string) {
    const store = new FileAbiStore(path);
    try {
      const versions: AbiVersion[] = JSON.parse(await readFile(path, "utf8"));
      for (const version of versions) store.data.put(version);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    return store;
  }
  get(account: string, block: number, ordinal: number) {
    return this.data.get(account, block, ordinal);
  }
  private async update(change: (copy: MemoryAbiStore) => void) {
    const copy = new MemoryAbiStore();
    for (const version of this.data.snapshot()) copy.put(version);
    change(copy);
    await writeFile(this.path + ".tmp", JSON.stringify(copy.snapshot()));
    await rename(this.path + ".tmp", this.path);
    this.data = copy;
  }
  put(version: AbiVersion) {
    return this.update((copy) => copy.put(version));
  }
  recover(from: number) {
    if (this.data.snapshot().some((v) => v.observed && v.block >= from))
      return this.update((copy) => copy.recover(from));
  }
  rollback(from: number) {
    return this.update((copy) => copy.rollback(from));
  }
}
export interface AbiOptions extends AbiDecoderOptions {
  store?: AbiStore;
  definitions?: Record<string, Definition>;
  /** Explicit opt-in to current RPC definitions for missing historical versions. */
  rpc?: string;
  fetch?: typeof fetch;
}
function unpack(data: string) {
  if (!/^(?:[a-f0-9]{2})*$/i.test(data)) throw Error("Invalid ABI hex");
  return new (wharf().ABIDecoder)(Buffer.from(data, "hex"));
}
export class AbiProvider {
  readonly store: AbiStore;
  private cache = new Map<
    string,
    {
      json: string;
      decode?: ReturnType<typeof createAbiDecoder>;
      abi?: AbiType;
    }
  >();
  private initial = new Map<string, string>();
  constructor(private options: AbiOptions = {}) {
    this.store = options.store ?? new MemoryAbiStore();
    for (const [account, def] of Object.entries(options.definitions ?? {}))
      this.initial.set(
        account,
        typeof def === "string" ? def : JSON.stringify(def),
      );
  }
  async refresh(account: string) {
    if (!this.options.rpc) throw Error("Missing ABI for " + account);
    const response = await (this.options.fetch ?? fetch)(
      this.options.rpc.replace(/\/$/, "") + "/v1/chain/get_abi",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ account_name: account }),
      },
    );
    if (!response.ok) throw Error("ABI RPC failed: " + response.status);
    const body = (await response.json()) as {
      abi?: unknown;
      account_name?: string;
    };
    if (!body.abi || body.account_name !== account)
      throw Error("Missing or mismatched ABI for " + account);
    this.initial.set(account, JSON.stringify(body.abi));
  }
  private async resolve(account: string, block: number, ordinal: number) {
    const version = await this.store.get(account, block, ordinal);
    if (!version && !this.initial.has(account)) await this.refresh(account);
    const json = version ? version.json : this.initial.get(account);
    if (!json) throw Error("No active ABI for " + account);
    if (this.cache.get(account)?.json !== json)
      this.cache.set(account, { json });
    return this.cache.get(account)!;
  }
  async decode(
    action: Pick<Action, "account" | "name" | "data">,
    block: number,
    ordinal = Number.MAX_SAFE_INTEGER,
  ) {
    const v = await this.resolve(action.account, block, ordinal);
    v.decode ??= createAbiDecoder({ [action.account]: v.json }, this.options);
    return v.decode(action);
  }
  private async schema(account: string, block: number, ordinal: number) {
    const v = await this.resolve(account, block, ordinal);
    return (v.abi ??= wharf().ABI.from(v.json));
  }
  async encode(
    account: string,
    type: string,
    object: unknown,
    block: number,
    ordinal = Number.MAX_SAFE_INTEGER,
  ) {
    const abi = await this.schema(account, block, ordinal);
    return wharf().Serializer.encode({ abi, type, object }).hexString;
  }
  private read(abi: AbiType, type: string | undefined, data: string) {
    if (!type) throw Error("Missing ABI type");
    const reader = unpack(data);
    const { Serializer } = wharf();
    const value = Serializer.decode({ abi, type, data: reader });
    if (reader.canRead()) throw Error("Trailing ABI bytes");
    return Serializer.objectify(value);
  }
  async decodeRow(row: ContractRow, block: number) {
    const abi = await this.schema(row.code, block, Number.MAX_SAFE_INTEGER);
    return this.read(
      abi,
      abi.tables.find((t) => String(t.name) === row.table)?.type,
      row.value,
    );
  }
  async decodeResult(
    action: Action,
    block: number,
    ordinal = Number.MAX_SAFE_INTEGER,
  ) {
    if (action.returnValue == null) throw Error("No action return value");
    const abi = await this.schema(action.account, block, ordinal);
    return this.read(
      abi,
      abi.action_results.find((t) => String(t.name) === action.name)
        ?.result_type,
      action.returnValue,
    );
  }
  async observe(action: Action, block: number, ordinal: number) {
    if (
      action.account !== "eosio" ||
      action.name !== "setabi" ||
      action.receiver !== "eosio" ||
      action.failed ||
      action.contextFree ||
      action.receiptReceiver !== "eosio"
    )
      return;
    const { ABI, Name, Bytes, ABIDecoder } = wharf();
    const data = unpack(action.data);
    const account = Name.fromABI(data).toString();
    const bytes = Bytes.fromABI(data);
    if (data.canRead()) throw Error("Trailing setabi bytes");
    const reader = new ABIDecoder(bytes.array);
    const json = bytes.array.length
      ? JSON.stringify(ABI.fromABI(reader))
      : null;
    if (reader.canRead()) throw Error("Unsupported ABI extension");
    await this.store.put({
      account,
      block,
      ordinal: ordinal + 1,
      json,
      observed: true,
    });
  }
}
