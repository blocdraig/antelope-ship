import { DecoderPool } from "./parallel.js";
import { on } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import {
  decodeBlock,
  type Filter,
  type Block,
  type Position,
} from "./index.js";

const wire: {
  handshake(json: string, deltas: boolean): void;
  status(
    data: Buffer,
    start: number,
    chain: string | undefined,
    deltas: boolean,
  ): string;
} = require("./native.js");
export interface Status {
  head: Position;
  lib: Position;
  traceBegin: number;
  traceEnd: number;
  stateBegin: number;
  stateEnd: number;
  chainId: string | null;
}
export type MaybeAsync<T> = T | Promise<T>;
export interface Metrics {
  endpoint: number;
  blocks: number;
  bytes: number;
  reconnects: number;
  lag: number;
  elapsedMs: number;
  blocksPerSecond: number;
}
export interface Checkpoint {
  chainId?: string;
  positions: Position[];
  irreversible: number;
}
export interface StreamOptions extends Filter {
  url: string;
  failover?: readonly string[];
  startBlock: number;
  endBlock?: number;
  signal?: AbortSignal;
  retries?: number;
  retryDelayMs?: number;
  timeoutMs?: number;
  chainId?: string;
  window?: number;
  workers?: number;
  ackBatch?: number;
  reversible?: boolean;
  confirmations?: number;
  resume?: Checkpoint;
  onRollback?: (removed: Position[]) => MaybeAsync<void>;
  onMetrics?: (metrics: Metrics) => void;
  onRetry?: (error: ShipError, attempt: number) => void;
  onStatus?: (status: Status) => void;
}
export class ShipError extends Error {
  constructor(
    readonly code: "transport" | "protocol" | "history" | "fork",
    message: string,
    cause?: unknown,
  ) {
    super(message, { cause });
    this.name = "ShipError";
  }
}

function request(start: number, end: number, opts: StreamOptions) {
  const bytes = Buffer.alloc(18);
  bytes[0] = 1;
  bytes.writeUInt32LE(start, 1);
  bytes.writeUInt32LE(end, 5);
  bytes.writeUInt32LE(opts.window ?? 1, 9);
  bytes.set([0, opts.reversible ? 0 : 1, 1, 1, opts.deltas ? 1 : 0], 13);
  return bytes;
}
function heartbeat(data: Buffer) {
  return (
    data.length === 78 &&
    data[0] === 1 &&
    data.subarray(73).every((v) => v === 0)
  );
}
function connection(url: string, timeout: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const socket = new WebSocket(url, {
    handshakeTimeout: timeout,
    perMessageDeflate: false,
  });
  socket.on("error", () => {});
  const messages = on(socket, "message", { close: ["close"], signal });
  const abort = () => socket.terminate();
  signal?.addEventListener("abort", abort, { once: true });
  let pool: DecoderPool | undefined;
  const decoded = new WeakMap<Buffer, Promise<Block>>();
  function parallel(count: number, filter: Filter) {
    pool = new DecoderPool(count, filter);
    socket.on("message", (data) => {
      if (Buffer.isBuffer(data) && !heartbeat(data)) {
        const result = pool!.decode(data);
        result.catch(() => {}); // The iterator observes errors in arrival order.
        decoded.set(data, result);
      }
    });
  }
  async function receive(): Promise<Buffer> {
    const timer = setTimeout(abort, timeout);
    try {
      const event = await messages.next();
      if (event.done) throw Error("WebSocket closed");
      return event.value[0];
    } catch (cause) {
      signal?.throwIfAborted();
      throw new ShipError("transport", "SHIP receive failed", cause);
    } finally {
      clearTimeout(timer);
    }
  }
  function send(data: Buffer) {
    if (socket.readyState !== WebSocket.OPEN)
      throw new ShipError("transport", "SHIP disconnected before send");
    socket.send(data);
  }
  async function status(
    start: number,
    chain?: string,
    deltas = false,
  ): Promise<Status> {
    const hello = await receive();
    try {
      wire.handshake(hello.toString(), deltas);
    } catch (e) {
      throw new ShipError("protocol", "Incompatible SHIP v0 handshake", e);
    }
    send(Buffer.of(0));
    const bytes = await receive();
    try {
      return JSON.parse(wire.status(bytes, start, chain, deltas));
    } catch (e) {
      throw new ShipError("history", String(e), e);
    }
  }
  return {
    parallel,
    decoded,
    send,
    receive,
    status,
    async close() {
      signal?.removeEventListener("abort", abort);
      socket.terminate();
      await messages.return?.();
      await pool?.close();
    },
  };
}
export async function getStatus(
  url: string,
  signal?: AbortSignal,
  timeoutMs = 30000,
) {
  const c = connection(url, timeoutMs, signal);
  try {
    return await c.status(0);
  } finally {
    await c.close();
  }
}
function same(a: Position | null | undefined, b: Position | null | undefined) {
  return a?.[0] === b?.[0] && a?.[1] === b?.[1];
}
function check(value: number, min: number, max = 0xffffffff) {
  if (!Number.isInteger(value) || value < min || value > max)
    throw RangeError("Invalid SHIP range or stream setting");
}

/** Positions include the latest irreversible anchor and the reversible suffix. */
export function advanceCheckpoint(state: Checkpoint, b: Block): Checkpoint {
  const irreversible = Math.max(
    state.irreversible,
    Math.min(b.lib[0], b.block[0]),
  );
  return {
    ...state,
    irreversible,
    positions: [
      ...state.positions.filter(
        (p) => p[0] >= irreversible && p[0] < b.block[0],
      ),
      b.block,
    ],
  };
}

export async function* streamBlocks(
  options: StreamOptions,
): AsyncGenerator<Block> {
  const {
    startBlock,
    endBlock = 0xffffffff,
    window = 1,
    ackBatch = 1,
    signal,
    retries = 3,
    retryDelayMs = 500,
    timeoutMs = 30000,
    confirmations = 0,
    reversible = false,
  } = options;
  check(startBlock, 1);
  check(endBlock, startBlock + 1);
  check(window, 1);
  check(options.workers ?? 0, 0, 64);
  check(ackBatch, 1, window);
  check(timeoutMs, 1, 2147483647);
  check(retries, 0);
  check(retryDelayMs, 0, 2147483647);
  check(confirmations, 0, 10000);
  if (
    confirmations &&
    endBlock !== 0xffffffff &&
    endBlock + confirmations > 0xffffffff
  )
    throw RangeError("Confirmation range overflows uint32");
  if (reversible && !options.onRollback)
    throw Error("Reversible delivery requires onRollback");
  if (confirmations && !reversible)
    throw Error("Confirmations require reversible mode");
  const urls = [options.url, ...(options.failover ?? [])];
  let state: Checkpoint = options.resume ?? { irreversible: 0, positions: [] };
  if (
    state.positions.some(
      ([n, id], i) =>
        !Number.isSafeInteger(n) ||
        n < 0 ||
        n >= 0xffffffff ||
        !/^[0-9a-f]{64}$/.test(id) ||
        (i > 0 && n !== state.positions[i - 1][0] + 1),
    )
  )
    throw new ShipError("history", "Invalid checkpoint positions");
  if (
    options.chainId &&
    state.chainId &&
    options.chainId.toLowerCase() !== state.chainId.toLowerCase()
  )
    throw new ShipError("history", "Checkpoint chain mismatch");
  let chain = options.chainId ?? state.chainId;
  let next = state.positions.length
    ? state.positions.at(-1)![0] + 1
    : startBlock;
  if (
    next < startBlock ||
    (!reversible && state.positions.some((p) => p[0] > state.irreversible))
  )
    throw Error("Incompatible checkpoint");
  let failures = 0,
    endpoint = 0,
    blocks = 0,
    bytes = 0,
    reconnects = 0;
  const began = performance.now();
  while (next < endBlock) {
    const from = reversible
      ? (state.positions.find(
          (p) => p[0] >= startBlock && p[0] > state.irreversible,
        )?.[0] ?? next)
      : next;
    const c = connection(urls[endpoint], timeoutMs, signal);
    try {
      const status = await c.status(from, chain, options.deltas);
      chain = status.chainId ?? chain;
      options.onStatus?.(status);
      if (options.workers)
        c.parallel(Math.min(window, options.workers), options);
      c.send(
        request(from, Math.min(0xffffffff, endBlock + confirmations), options),
      );
      let credits = 0;
      const pending: Block[] = [];
      while (next < endBlock) {
        const data = await c.receive();
        bytes += data.length;
        if (!heartbeat(data)) {
          let b: Block;
          try {
            b = await (c.decoded.get(data) ?? decodeBlock(data, options));
          } catch (e) {
            throw new ShipError("protocol", "Invalid SHIP frame", e);
          }
          const n = b.block[0];
          if (b.timestamp === null || (!reversible && b.lib[0] < n))
            throw new ShipError(
              "protocol",
              "Discontinuous or reversible SHIP block at " + n,
            );
          const known = state.positions.find((p) => p[0] === n);
          if (!reversible || !same(known, b.block)) {
            if (reversible) {
              while (pending.length && pending.at(-1)!.block[0] >= n)
                pending.pop();
              if (n < next) {
                const parent = state.positions.find((p) => p[0] === n - 1);
                if (
                  n < startBlock ||
                  !known ||
                  n <= state.irreversible ||
                  !parent ||
                  !same(parent, b.previous)
                )
                  throw new ShipError("fork", "Fork outside retained history");
                const removed = state.positions.filter((p) => p[0] >= n);
                await options.onRollback!(removed.reverse());
                state = {
                  ...state,
                  positions: state.positions.filter((p) => p[0] < n),
                };
                next = n;
              }
            }
            if (
              reversible &&
              state.positions.length > 10000 &&
              b.lib[0] <= state.irreversible
            )
              throw new ShipError(
                "fork",
                "Reversible history exceeded safety bound",
              );
            if (n < startBlock)
              throw new ShipError("fork", "Outside requested range");
            const previous = pending.at(-1)?.block ?? state.positions.at(-1);
            if (
              n !== next + pending.length ||
              (previous && !same(previous, b.previous))
            )
              throw new ShipError("fork", "Discontinuous SHIP block at " + n);
            pending.push(b);
            while (
              pending.length &&
              (pending.length > confirmations ||
                pending[0].block[0] <= b.lib[0])
            ) {
              const ready = pending.shift()!;
              if (reversible && !state.positions.length && ready.previous)
                state = { ...state, positions: [ready.previous] };
              yield ready;
              signal?.throwIfAborted();
              state = advanceCheckpoint(state, ready);
              next++;
              blocks++;
              failures = 0;
              const elapsedMs = performance.now() - began;
              options.onMetrics?.({
                endpoint,
                blocks,
                bytes,
                reconnects,
                lag: b.head[0] - ready.block[0],
                elapsedMs,
                blocksPerSecond: (blocks * 1000) / elapsedMs,
              });
              if (next === endBlock) return;
            }
          }
        }
        if (++credits === ackBatch) {
          const ack = Buffer.alloc(5);
          ack[0] = 2;
          ack.writeUInt32LE(credits, 1);
          c.send(ack);
          credits = 0;
        }
      }
    } catch (e) {
      if (
        !(e instanceof ShipError) ||
        !(
          e.code === "transport" ||
          (e.code === "history" && urls.length > 1)
        ) ||
        failures >= retries
      )
        throw e;
      failures++;
      reconnects++;
      endpoint = (endpoint + 1) % urls.length;
      options.onRetry?.(e, failures);
    } finally {
      await c.close();
    }
    await delay(
      Math.min(30000, retryDelayMs * 2 ** Math.min(failures - 1, 12)),
      undefined,
      { signal },
    );
  }
}
