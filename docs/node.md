# Node.js and TypeScript guide

## Registry packages

The npm distribution uses a single install command, `npm install antelope-ship`. Keep optional dependencies enabled. npm selects one exact-version native package under `@blocdraig` for Windows x64, macOS x64 or ARM64, or Linux x64 or ARM64 with glibc. The Linux builds use Ubuntu 22.04. No install script downloads or compiles code. For musl or another unsupported target, build from source with a compatible Rust toolchain.

## Build and install locally

Use Node 22.12.0 or newer, pnpm 12.31.0, npm and rustup with a native linker. The CommonJS entry point for WharfKit 4.0.2 loads ESM dependencies synchronously. Put Cargo and rustc on PATH. Run from the repository root with Cargo's default target directory. Rustup selects the version in [rust-toolchain.toml](../rust-toolchain.toml).

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm bundle
```

Node requires the native `ship.node` addon at runtime. Keep generated binaries out of Git. The SDK and codec benchmark build scripts pass [`trim-paths = "object"`](https://doc.rust-lang.org/cargo/reference/profiles.html#trim-paths) to Cargo for release builds. A direct `cargo build --release` omits this setting. Cargo sanitizes paths embedded in binaries while keeping local diagnostic paths readable. A separate scanner rejects known build directories and common Windows, macOS and Linux profile paths in the addon. CI repeats the check on the installed addon. This heuristic can flag unrelated matching strings and miss custom directories. Share the archive only, since local build intermediates can contain machine-specific paths.

Install the resulting archive in a consumer project on the same OS, architecture and compatible runtime environment. The archive includes the compiled addon and TypeScript declarations. Consumers do not need Rust or pnpm.

```sh
npm install /path/to/antelope-ship/target/antelope-ship-0.1.0.tgz
```

Use pnpm for development and commit only pnpm-lock.yaml for Node dependencies. The root and generated npm packages are marked private. Registry distribution still needs tested platform binaries and a release process.

## Stream matching actions

```ts
import { streamBlocks } from "antelope-ship";

for await (const block of streamBlocks({
  url: "ws://127.0.0.1:8080",
  startBlock: 1000,
  endBlock: 1100,
  accounts: ["game"],
  names: ["play"],
  descendants: true,
})) {
  for (const tx of block.transactions) {
    for (const action of tx.roots) {
      console.log(block.block[0], block.timestamp, tx.id, action.inline);
    }
  }
  // Persist your checkpoint here, after processing even an empty block.
}
```

The endpoint must serve the [SHIP v0 wire format](https://github.com/AntelopeIO/leap/blob/main/libraries/state_history/abi.cpp) with block and trace history available. Start is inclusive and end is exclusive. Omit end to follow the chain. The client checks the v0 schema, requests status and checks retained history. By default it requests one irreversible block at a time. It grants new credit as the consumer advances. Breaking the loop closes the socket. Pass an AbortSignal as `signal` to cancel a pending read.

A disconnect resumes at the next consumed height in irreversible mode. Defaults are three consecutive retries, an initial 500 ms delay with exponential backoff capped at 30 s, and a 30 s receive timeout (`retries`, `retryDelayMs`, `timeoutMs`). Gaps, mismatched previous IDs and decoding failures stop delivery. Set `chainId` to the expected hex ID to verify the first connection. The client pins the first reported chain ID across reconnects.

### Streaming and recovery

`getStatus(url)` reports head, LIB, chain ID and retained trace and state ranges. Use `window` to increase messages in flight and `ackBatch` to acknowledge multiple messages together. Both default to 1. Keep the batch at or below the window. Larger windows and worker counts consume more memory. Worker threads are opt-in and preserve input order. Use `decodeBatch(frames, workers, filter)` for finite parallel replay.

```ts
import {
  consume,
  FileCheckpoint,
  AbiProvider,
  FileAbiStore,
} from "antelope-ship";

const abi = new AbiProvider({
  store: await FileAbiStore.open("versions.json"),
  definitions: { game: initialGameAbi },
  backend: "auto",
});
await consume({
  url,
  chainId,
  startBlock,
  failover: [backupUrl],
  window: 16,
  ackBatch: 8,
  workers: 2,
  checkpoint: new FileCheckpoint("progress.json"),
  abi,
  actions: [
    {
      account: "game",
      name: "play",
      async handle(action, tx, block, offset) {
        if (
          action.receiver !== action.account ||
          action.failed ||
          action.contextFree ||
          action.receiptReceiver !== action.receiver
        )
          return;
        const decoded = await abi.decode(action, block.block[0], offset);
        console.log(tx.id, action.ordinal, decoded);
      },
    },
  ],
  tables: [
    {
      code: "game",
      table: "items",
      async handle(delta, block) {
        if (delta.row && delta.present)
          console.log(await abi.decodeRow(delta.row, block.block[0]));
      },
    },
  ],
  onMetrics(m) {
    console.log(m.blocksPerSecond, m.lag, m.reconnects);
  },
});
```

Supply your own endpoint URLs, expected chain ID, starting height and initial ABI. The consumer awaits `beforeBlock`, matching action listeners in wire order, table listeners, `onBlock` and `afterBlock` before saving progress. A thrown hook stops the loop. Delivery is at least once. Use idempotent writes or implement `CheckpointStore` with the same transaction as your application writes. File stores use a temporary file and rename, assume a single writer and need separate paths per stream and chain. ABI and checkpoint files are separate writes.

`onStatus` runs after negotiation and `onRetry` reports retryable failures. `ShipError.code` distinguishes transport, history, protocol and fork errors. Endpoint rotation uses `failover` on disconnect or unavailable history. Verify all endpoints serve the same chain.

Reversible Node streams require `reversible: true` and an awaited `onRollback(removed)` that undoes application effects for displaced positions in newest-first order. A positive `confirmations` buffers blocks until enough successors arrive or the block becomes irreversible. A finite range may read additional successors for confirmation. Reconnecting replays the reversible suffix and suppresses unchanged positions. Forks without a retained parent stop delivery. A stalled LIB bounds reversible history at about 10,000 positions. Reaching the end of a finite range stops monitoring subsequent forks.

### Extended decoding

Pass `details: true` to `decodeBlock` or `streamBlocks` for authorization pairs, receipt receiver, failure and context flags, elapsed time, console, RAM deltas, return bytes and transaction resource usage. Pass `deltas: true` to request and decode table changes. Contract rows expose code, numeric scope, table, primary key, payer and hex value. Other deltas carry their raw hex data. Check `present` for deletions. Missing requested delta data is an error.

With an ABI provider, use listener filters so the consumer can observe successful primary `eosio::setabi` actions. Changes take effect at the next traversal offset within that block. Pass the listener offset to `decode` or `decodeResult`. Omitting it selects the latest known definition at that height. `decodeRow` uses the end-of-block definition. `encode(account, type, object, block)` returns hex. Rows, results and serialization use WharfKit. Action decoding accepts the backend options below.

Seed historical definitions yourself. An optional `rpc` URL explicitly enables fetching and caching the current ABI when a definition is missing. A current ABI can be wrong for old data. Use `refresh(account)` to refresh this fallback. Use `MemoryAbiStore` for ephemeral history or implement `AbiStore` for large datasets. File storage rewrites the history on updates. Rollbacks truncate versions from the replaced height. Custom stores should implement recovery of uncommitted observed versions.

## Decode offline

```ts
import { decodeBlock, createAbiDecoder } from "antelope-ship";
import { readFileSync } from "node:fs";

const block = decodeBlock(readFileSync("block.bin"), { accounts: ["game"] });
const decode = createAbiDecoder({ game: readFileSync("game.abi", "utf8") });
for (const tx of block.transactions) {
  for (const action of tx.ordered) console.log(tx.id, decode(action));
}
```

- Input is a binary get_blocks_result_v0 payload with this_block and traces. Exclude WebSocket headers. Positions are [height, lowercase hex ID]. Timestamp is UTC milliseconds or null without a signed block.
- Account and action-name lists intersect. An omitted list allows all values and an empty list matches none. Notifications retain their receiver. By default, a matched action whose parent was filtered out becomes a root. Enable descendants to retain later inline children across contracts. The stream must place creators before their descendants.
- Ordered and nested views share action objects. Data stays hex until explicitly decoded. Sequence is a decimal string or null.
- Only executed top-level transactions with selected actions appear. `countTransactions(frame)` counts all top-level traces without building objects. The decoder supports transaction_trace_v0 and action_trace_v0/v1, skips failed deferred traces to depth eight and accepts K1, R1 and WebAuthn partial transaction signatures. It skips deltas by default and does not verify consensus or signatures. Use trusted endpoints and captures.

## Contract decoding

`createAbiDecoder(definitions)` defaults to the pure Rust backend of `rs_abieos` 0.7.0. It accepts ABI objects or JSON strings, caches one native handle per contract and returns plain JavaScript values. Reuse the decoder while those definitions apply. Create a separate decoder for each historical ABI version. No network lookup or C++ build is required.

The Rust decoder returns 64-bit integers as decimal strings, even when small. It rejects unknown actions, malformed hex and payloads that do not re-encode byte for byte, including trailing bytes. This strict check can also reject noncanonical encodings or values that lose precision in JSON. Use trusted schema definitions.

Use `backend: "auto"` to opt into a verified WharfKit fallback. Rust remains the default. To always use the previous JavaScript decoder, select `backend: "wharfkit"`. WharfKit may return safe integers as numbers, including on fallback.

```ts
const decode = createAbiDecoder(definitions, {
  backend: "auto",
  onFallback({ account, name, stage, rustError }) {
    console.warn(account, name, stage, rustError.message);
  },
});
```

Auto mode tries Rust independently for each contract. An unsupported ABI version or unknown type at setup enables lazy WharfKit decoding for that contract. A Rust time-point serialization failure retries just that action. Other errors, including failed native byte comparisons, are propagated directly. This is a contract decoder option and still requires the native addon.

WharfKit must consume the entire payload and reproduce the original bytes from the plain JavaScript result. If the retry fails, an `AggregateError` contains the Rust error first and the WharfKit error second. The optional synchronous callback runs once per successful fallback with stage `"setup"` or `"decode"`. Callback errors propagate to the caller. A matching byte sequence cannot prove that a historical ABI is correct.
