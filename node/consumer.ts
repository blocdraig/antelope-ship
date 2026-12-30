import { readFile, writeFile, rename } from "node:fs/promises";
import {
  advanceCheckpoint,
  streamBlocks,
  type Checkpoint,
  type StreamOptions,
  type Block,
  type Action,
  type Transaction,
  type Delta,
  type MaybeAsync,
  type AbiProvider,
} from "./index.js";

export interface CheckpointStore {
  load(): MaybeAsync<Checkpoint | undefined>;
  save(state: Checkpoint): MaybeAsync<void>;
}
/** Single writer. Use a database-backed store for transactional side effects. */
export class FileCheckpoint implements CheckpointStore {
  constructor(readonly path: string) {}
  async load(): Promise<Checkpoint | undefined> {
    try {
      return JSON.parse(await readFile(this.path, "utf8"));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
      throw e;
    }
  }
  async save(state: Checkpoint) {
    await writeFile(this.path + ".tmp", JSON.stringify(state));
    await rename(this.path + ".tmp", this.path);
  }
}
type Hook = (block: Block) => MaybeAsync<void>;
export interface ConsumerOptions extends StreamOptions {
  checkpoint?: CheckpointStore;
  abi?: AbiProvider;
  beforeBlock?: Hook;
  onBlock?: Hook;
  afterBlock?: Hook;
  actions?: readonly {
    account?: string;
    name?: string;
    handle: (
      action: Action,
      tx: Transaction,
      block: Block,
      offset: number,
    ) => MaybeAsync<void>;
  }[];
  tables?: readonly {
    code?: string;
    table?: string;
    handle: (delta: Delta, block: Block) => MaybeAsync<void>;
  }[];
}
export async function consume(options: ConsumerOptions) {
  const { checkpoint, abi } = options;
  if (abi && (options.accounts || options.names))
    throw Error("Use listener filters to retain setabi actions");
  let state: Checkpoint = (await checkpoint?.load()) ??
    options.resume ?? { positions: [], irreversible: 0 };

  let recovered = false;
  for await (const block of streamBlocks({
    ...options,
    resume: state,
    details: !!abi || options.details,
    deltas: !!options.tables?.length || options.deltas,
    onStatus(status) {
      state = { ...state, chainId: status.chainId ?? undefined };
      options.onStatus?.(status);
    },
    onRollback:
      options.onRollback &&
      (async (removed) => {
        await options.onRollback!(removed);
        const from = removed.at(-1)![0];
        await abi?.store.rollback(from);
        state = {
          ...state,
          positions: state.positions.filter((p) => p[0] < from),
        };
        await checkpoint?.save(state);
      }),
  })) {
    if (!recovered) {
      await abi?.store.recover?.(block.block[0]);
      recovered = true;
    }
    await options.beforeBlock?.(block);
    let offset = 0;
    for (const tx of block.transactions)
      for (const action of tx.ordered) {
        for (const listener of options.actions ?? []) {
          if (
            (listener.account === undefined ||
              listener.account === action.account) &&
            (listener.name === undefined || listener.name === action.name)
          )
            await listener.handle(action, tx, block, offset);
        }
        if (abi) await abi.observe(action, block.block[0], offset);
        offset++;
      }
    for (const delta of block.deltas ?? [])
      for (const listener of options.tables ?? []) {
        if (
          (listener.code === undefined || listener.code === delta.row?.code) &&
          (listener.table === undefined || listener.table === delta.row?.table)
        )
          await listener.handle(delta, block);
      }
    await options.onBlock?.(block);
    await options.afterBlock?.(block);
    if (options.reversible && !state.positions.length && block.previous)
      state = { ...state, positions: [block.previous] };
    state = advanceCheckpoint(state, block);
    await checkpoint?.save(state);
  }
}
