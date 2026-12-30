import { Worker } from "node:worker_threads";
import type { Filter, Block } from "./index.js";

interface Job {
  frame: Uint8Array;
  resolve: (block: Block) => void;
  reject: (reason: unknown) => void;
}

/** One active frame per worker. The caller bounds queued frames by SHIP credit. */
export class DecoderPool {
  private workers: Worker[] = [];
  private idle: Worker[] = [];
  private active = new Map<Worker, Job>();
  private queue: Job[] = [];
  private failure?: Error;
  constructor(
    count: number,
    { accounts, names, descendants, details, deltas }: Filter,
  ) {
    if (!Number.isInteger(count) || count < 1 || count > 64)
      throw RangeError("Expected 1–64 workers");
    try {
      for (let n = 0; n < count; n++) {
        const w = new Worker(require.resolve("./worker.js"), {
          workerData: { accounts, names, descendants, details, deltas },
        });
        this.workers.push(w);
        this.idle.push(w);
        w.on("message", (block: Block) => {
          this.active.get(w)?.resolve(block);
          this.active.delete(w);
          this.idle.push(w);
          this.dispatch();
        });
        w.on("error", (e) =>
          this.fail(e instanceof Error ? e : Error(String(e))),
        );
        w.on("exit", () => this.fail(Error("Decoder stopped")));
      }
    } catch (e) {
      void this.close();
      throw e;
    }
  }
  private fail(error: Error) {
    this.failure ??= error;
    for (const job of this.active.values()) job.reject(this.failure);
    for (const job of this.queue) job.reject(this.failure);
    this.queue = [];
    this.active.clear();
  }
  private dispatch() {
    while (this.queue.length && this.idle.length) {
      const w = this.idle.pop()!,
        job = this.queue.shift()!;
      this.active.set(w, job);
      w.postMessage(job.frame);
    }
  }
  decode(frame: Uint8Array) {
    return new Promise<Block>((resolve, reject) => {
      if (this.failure) return reject(this.failure);
      this.queue.push({ frame, resolve, reject });
      this.dispatch();
    });
  }
  async close() {
    this.fail(Error("Decoder pool closed"));
    await Promise.all(this.workers.map((w) => w.terminate()));
  }
}
export async function decodeBatch(
  frames: readonly Uint8Array[],
  workers = 2,
  filter: Filter = {},
): Promise<Block[]> {
  if (!frames.length) return [];
  const pool = new DecoderPool(Math.min(workers, frames.length), filter);
  try {
    return await Promise.all(frames.map((f) => pool.decode(f)));
  } finally {
    await pool.close();
  }
}
