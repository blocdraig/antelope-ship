# Antelope SHIP benchmark

The default benchmarks run offline.

> [!WARNING]
> The optional [legacy comparison package](bench/legacy/package.json) pins dependencies with known security advisories, including a critical advisory in elliptic. Use isolated environments and trusted inputs only. Keep credentials and signing keys out of benchmark processes. The SDK build and default test suite exclude these dependencies. See [Security](SECURITY.md).

## Rust 1.101.0 verification

Windows x64, Ryzen 7 9800X3D, Node 26.15.0, pnpm 12.31.0, release builds. The older sections below retain their original toolchains and measurements.

For the compiler comparison, build the same visitor example with both toolchains. Use the three 128-block WAX Mainnet captures starting at 400000000, 450000000 and 474000000 followed by the 512-block capture starting at 474257712. Feed the same hex lines to each executable with `--bench`. Four paired runs swapped order in the middle two pairs. Each run discarded one warm-up round and measured ten rounds of 20 passes. Input loading and hex conversion were outside the timer.

Both visitors delivered 71,341 primary actions per 896-block pass. Median time across 40 samples was 4.072 ms on Rust 1.99.0 and 4.087 ms on 1.101.0. The 0.35% difference was smaller than run-to-run variation. Only this visitor test compares compiler versions on the same source.

### SDK rerun on Rust 1.101.0

The commands and workloads below were repeated with the pinned compiler. Rates are median blocks/s. The filter matrix measures projected Node delivery. The worker harness uses a separate delivery loop and includes setup costs for WebSocket runs.

| Input | Zero | Sparse | Dense | Full |
|---|---:|---:|---:|---:|
| Synthetic | 67,502 | 44,153 | 7,644 | 5,935 |
| WAX Mainnet 474257712–474258223 | 87,865 | 67,449 | 10,541 | 8,362 |

All 42 worker and streaming configurations passed parity checks on the 512-block capture. In memory, four SDK workers delivered 12,896 full blocks/s. The single-threaded path delivered 9,282 full and 71,099 sparse blocks/s. Over loopback, single-threaded full delivery measured 4,778 blocks/s with window 1 and 3,651 with window 16. Four workers with window 16 measured 3,515 full blocks/s. Loopback throughput varied substantially from the historical run.

The three 128-block ABI replays matched on 5,799 transfers and 548 mint logs. Combined SDK delivery and decoding reached 10,558 blocks/s with the Rust ABI backend and 4,828 with WharfKit.

The two live 2,048-block ranges below passed all 54 action comparisons and 24 delta comparisons. Combined medians use three rounds. `@waxio/eosio-statereceiver` was measured only for actions. Timing includes network delivery and excludes database writes.

| Client | Workers | Actions | Actions and tables |
|---|---:|---:|---:|
| `antelope-ship` | 0 | 2,861 | 2,050 |
| `antelope-ship` | 4 | 2,777 | 2,059 |
| `@atomichub/antelope-ship-utils` | 0 | 309 | 229 |
| `@atomichub/antelope-ship-utils` | 4 | 691 | 458 |
| `@waxio/eosio-statereceiver` | 0 | 66 | — |

## Check a live endpoint

Run `pnpm bench:install` once to install the optional comparison tools. Then run `pnpm live ws://127.0.0.1:8080 256` from the checkout. Optionally append an expected chain ID as the third argument. The command checks the status response before reading the latest available irreversible trace range. It holds up to 128 MiB of frames in memory and saves no captures. The default is 64 blocks, with a maximum of 1,000.

The check compares full and account-filtered SDK output against `@waxio/eosio-statereceiver` and `@atomichub/antelope-ship-utils` (zero workers) on identical frames. It also checks cross-contract descendant selection against the full `@waxio/eosio-statereceiver` tree and reads the range again through the public stream with retries disabled. Head and LIB can advance between subscriptions, so those fields are compared only on identical frames.

The first 256-block samples passed at heights 474257356–474257611 on WAX Mainnet, 445366041–445366296 on WAX Testnet and 305281370–305281625 on Jungle4. A separate follow test received five newly irreversible blocks on each network. These checks cover trace delivery and raw action data. They do not test historical contract ABI resolution or measure parser throughput.

## Offline replay

To check borrowed Rust visitor output against WharfKit, set `SHIP_VISITOR_CAPTURES` to a semicolon-separated list of capture JSON paths and run `node --test test/visitor.test.mjs` with Cargo on PATH. Without captures the test uses synthetic frames. The comparison includes transaction boundaries, primary action ordering, packed names, authorizations and payloads. The Rust example serializes events for comparison, so this check does not measure visitor throughput.

Run `pnpm bench:visitor` for synthetic data or append one or more capture JSON paths for offline replay. The release Rust example reads all frames before timing. It parses the envelope and visits primary actions, passing packed names, ordinals, authorization and payload slices and transaction IDs to Rust's optimizer barrier. One warm-up and ten measured rounds each traverse the corpus 20 times. The output reports milliseconds per traversal. This excludes ABI decoding, application aggregation, Node delivery and database writes.

## Longer live reads with action and table decoding

Use a trusted WAX Mainnet SHIP URL with trace and state history for both ranges. Install the root and optional legacy packages as described below. Set `SHIP_BENCH_URL` in the environment. Run `pnpm capture:abis` only when `captures/abis.json` is absent. A freshly fetched ABI can differ from the one measured here.

```sh
pnpm bench:indexing 474000000 2048
pnpm bench:indexing 474270000 2048
node bench/legacy/indexing-summary.mjs results/indexing-474000000-2048.json results/indexing-474270000-2048.json
```

Each run opens a fresh connection from a separate client process and streams the same irreversible heights directly from the endpoint. Use `ROUNDS` to change the default of three repetitions. Each repetition rotates the starting configuration. The window is 16, with acknowledgement batches of eight for `@atomichub/antelope-ship-utils` and antelope-ship. `@waxio/eosio-statereceiver` uses its own credit policy. Tests use zero and four workers, the two most useful configurations from the shorter comparison. Workers process SHIP data. Application ABI decoding runs on the client thread.

- **Actions** includes every executed transaction with actions, notifications, nested inline actions and raw data. Decode every `eosio.token::transfer` and `atomicassets::logmint` occurrence using the existing `@waxio/eosio-statereceiver`, `@atomichub/antelope-ship-utils` and SDK ABI adapters. Normalize safe numeric 64-bit variants in the three AtomicAssets attribute arrays to decimal strings.
- **Actions + tables** adds all delta entries in wire order, including deletions. Unpack all `contract_row` records into code, numeric scope, table, primary key, payer and raw value. ABI-decode present `eosio.token::accounts` balances using the SDK's WharfKit row decoder or `@atomichub/antelope-ship-utils`'s type deserializer. Other contract values and non-contract deltas retain their raw bytes as hex. `@waxio/eosio-statereceiver` 4.0.4 disables `fetch_deltas`, so it only participates in the first workload.
- Every timed pass hashes normalized action and delta output separately. The action hash includes block and previous positions, timestamps, transaction IDs, wire order, parent ordinals, receivers, sequence numbers, raw payloads and decoded values. Head and LIB can vary between reads. Check irreversibility and block continuity independently. The summary rejects incomplete matrices, mixed ABI snapshots and mismatched results.
- Time includes opening the socket, initializing workers, delivery, conversion, ABI decoding and hashing through the last block. It excludes module loading, snapshot setup, network ABI retrieval, database writes and teardown. SDK signed-block processing extracts a timestamp while legacy clients decode more fields. This measures throughput to the same consumer output. Direct reads include network and server variation. Process CPU includes workers and peak RSS includes module initialization.

### Live indexing results on WAX Mainnet

Windows x64 10.0.26300, Ryzen 7 9800X3D, Node 26.15.0, Rust 1.99.0 release build. `@waxio/eosio-statereceiver` 4.0.4 and `@atomichub/antelope-ship-utils` 2.2.0. The ABI snapshot came from RPC head 474259452, SHA-256 `36f7a9d11b4527077a77412ee066c936613a468b041401833942de98ca6737e9`. Matching outputs establish agreement with this snapshot. They do not establish the ABI version active at every height.

| Inclusive heights | Transactions | Actions | Transfers | Mint logs | Delta entries | Contract rows | Row deletions | Balances |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 474000000–474002047 | 45,046 | 123,286 | 2,439 | 836 | 191,331 | 146,090 | 5,904 | 579 |
| 474270000–474272047 | 54,609 | 158,666 | 6,153 | 301 | 218,467 | 167,959 | 6,190 | 1,595 |

All 54 samples passed the action comparison. All 24 samples that requested deltas also agreed on delta contents. Rates are median blocks/s. Combined rates divide 4,096 by the sum of the two elapsed times in each round, then take the median. Combined CPU uses the median process time per block, RSS is the largest process peak, and gap columns report each range's median p95 delivery interval in ms.

| Client | Workers | Tables | First | Second | Combined | Min–max | CPU µs/block | MiB | Gap 1 / 2 |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|
| `@waxio/eosio-statereceiver` | 0 | no | 74 | 54 | 60 | 53–67 | 15,949 | 200 | 42.28 / 56.82 |
| `@atomichub/antelope-ship-utils` | 0 | no | 355 | 276 | 310 | 282–311 | 3,433 | 272 | 11.12 / 12.97 |
| `@atomichub/antelope-ship-utils` | 4 | no | 801 | 639 | 694 | 650–747 | 5,303 | 579 | 5.63 / 7.48 |
| `antelope-ship` | 0 | no | 2,980 | 2,983 | 2,981 | 2,892–3,135 | 225 | 100 | 1.04 / 1.22 |
| `antelope-ship` | 4 | no | 2,829 | 2,611 | 2,636 | 2,603–2,746 | 542 | 216 | 1.23 / 1.46 |
| `@atomichub/antelope-ship-utils` | 0 | yes | 268 | 209 | 235 | 215–239 | 4,570 | 337 | 11.93 / 14.7 |
| `@atomichub/antelope-ship-utils` | 4 | yes | 581 | 452 | 490 | 396–529 | 7,286 | 610 | 9.66 / 12.7 |
| `antelope-ship` | 0 | yes | 2,131 | 1,809 | 1,997 | 1,757–2,031 | 431 | 129 | 1.13 / 1.37 |
| `antelope-ship` | 4 | yes | 2,218 | 1,952 | 2,036 | 1,831–2,106 | 862 | 266 | 1.45 / 2.08 |

## Worker and streaming comparison

Use Node 22.12+ with Cargo on PATH and the optional legacy install. Only use trusted SHIP endpoints. The default run is offline. Run the capture command only if you need the input file. It requires a node that retains this range.

```sh
pnpm install --frozen-lockfile
pnpm bench:install
pnpm capture "$SHIP_URL" 512 474257712
pnpm bench:stream captures/wax-474257712-474258223.json
SHIP_BENCH_URL="$SHIP_URL" pnpm bench:stream captures/wax-474257712-474258223.json
node bench/legacy/stream-summary.mjs results/stream-474257712.json results/direct-474257712.json
```

Set `SHIP_BENCH_URL` only for direct reads. In PowerShell use `$env:SHIP_BENCH_URL = $env:SHIP_URL` for the direct run and remove the variable afterwards. `ROUNDS` defaults to three. A new capture of the same heights may have different head and LIB fields and therefore a different byte digest.

- Window 0 measures offline Node delivery in groups of 16 frames with initialized decoder pools. It includes selection, conversion and tree building. The SDK uses its internal streaming worker pool. This excludes the startup cost of the one-shot `decodeBatch` helper.
- Windows 1 and 16 use each package's WebSocket client. A separate loopback process serves the recorded ABI and binary frames in order, respecting credits. Only its status reply is synthesized. Direct mode reads the captured heights from the endpoint again. Both start the clock before opening each subscription and stop at the last delivered block. Connection setup and worker startup count. Process import and shutdown time do not.
- Window 1 tests single-threaded delivery with single-message credits. Window 16 tests zero, one, two and four workers where supported. The SDK and `@atomichub/antelope-ship-utils` acknowledge in batches of eight. `@waxio/eosio-statereceiver` uses its own queue-based credit policy. `@waxio/eosio-statereceiver`'s delivery method exposes block IDs missing from its public trace callback, so the harness subclasses it at that boundary and still calls the original method. It disables automatic reconnection on teardown. `@atomichub/antelope-ship-utils` uses a custom consumer at the connection boundary.
- Before timed repetitions, each configuration fingerprints every projected block on an untimed pass. Reports require matching hashes against the offline `@waxio/eosio-statereceiver` projection on replay or the captured SDK projection on direct reads. Direct mode checks irreversible delivery and excludes only the moving head and LIB positions from the hash. Every timed repetition checks heights, transaction counts and action counts.
- Full delivery retains notifications, transaction IDs, ordered actions, nested inline relationships, raw payloads, sequences and block metadata. Sparse replay selects the capture's sparse accounts. No contract ABI decoding, table deltas, database writes or application listeners are measured. Streaming `@waxio/eosio-statereceiver` and `@atomichub/antelope-ship-utils` also deserialize signed blocks, while the SDK extracts the timestamp. Compare time to equivalent projected output, not general parser performance.
- Each configuration runs in a separate child process, sequentially in fixed order. CPU includes worker threads. Peak RSS is a process high-water mark including the capture, warmup and both filters where applicable. The server is excluded. The p95 gap is the interval between deliveries, not a network round trip. The rate after 64 blocks helps distinguish initialization costs from sustained delivery over the remaining range.

### WAX Mainnet worker results

Blocks 474257712 through 474258223 inclusive. The capture contained 19,165,476 bytes, 14,331 delivered transactions and 51,423 actions including 35,737 inline actions. Selecting `book.alcor` retained 1,136 actions in 120 transactions. SHA-256 of concatenated frames was `9639589c0066bd678a0ccb56907365764fc66636426677517d08aeac49ffab72`.

Windows x64 10.0.26300, Ryzen 7 9800X3D, 16 logical CPUs, Node 26.15.0 and rustc 1.99.0 release build. `@waxio/eosio-statereceiver` 4.0.4 and `@atomichub/antelope-ship-utils` 2.2.0. Three runs after one parity pass per filter. Rates are median blocks/s for this historical catch-up workload.

| Client | Workers | Offline full | Offline sparse | Loopback full, window 16 | Loopback sparse, window 16 |
|---|---:|---:|---:|---:|---:|
| `@waxio/eosio-statereceiver` | 0 | 105 | 113 | 49 | 51 |
| `@atomichub/antelope-ship-utils` | 0 | 345 | 345 | 279 | 273 |
| `@atomichub/antelope-ship-utils` | 1 | 323 | 330 | 240 | 244 |
| `@atomichub/antelope-ship-utils` | 2 | 575 | 555 | 437 | 433 |
| `@atomichub/antelope-ship-utils` | 4 | 887 | 946 | 725 | 731 |
| `antelope-ship` | 0 | 8,324 | 55,424 | 5,288 | 6,773 |
| `antelope-ship` | 1 | 4,439 | 17,229 | 3,578 | 8,107 |
| `antelope-ship` | 2 | 7,754 | 23,063 | 5,869 | 9,352 |
| `antelope-ship` | 4 | 13,154 | 39,818 | 8,038 | 11,944 |

At window 1 without workers, loopback full/sparse rates were 49/55 for `@waxio/eosio-statereceiver`, 249/279 for `@atomichub/antelope-ship-utils` and 3,484/11,006 for antelope-ship.

Direct historical reads over the local network, full projection. CPU is process microseconds per block. Gap is the median of per-run p95 gaps. Peak RSS is in MiB.

| Client | Workers | Window | Blocks/s | Min–max | After 64 | CPU µs | Peak RSS | First ms | Gap ms |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `@waxio/eosio-statereceiver` | 0 | 1 | 57 | 56–57 | 59 | 17,883 | 266 | 12.10 | 42.23 |
| `@atomichub/antelope-ship-utils` | 0 | 1 | 184 | 177–188 | 187 | 3,814 | 228 | 15.88 | 10.90 |
| `antelope-ship` | 0 | 1 | 629 | 605–633 | 635 | 242 | 165 | 4.76 | 2.76 |
| `@waxio/eosio-statereceiver` | 0 | 16 | 58 | 57–58 | 59 | 17,336 | 295 | 10.11 | 41.37 |
| `@atomichub/antelope-ship-utils` | 0 | 16 | 276 | 274–285 | 279 | 3,662 | 212 | 5.54 | 10.70 |
| `@atomichub/antelope-ship-utils` | 1 | 16 | 248 | 239–253 | 258 | 4,760 | 371 | 49.31 | 9.22 |
| `@atomichub/antelope-ship-utils` | 2 | 16 | 371 | 322–420 | 396 | 5,797 | 449 | 65.18 | 7.50 |
| `@atomichub/antelope-ship-utils` | 4 | 16 | 664 | 601–716 | 746 | 6,531 | 621 | 53.49 | 6.30 |
| `antelope-ship` | 0 | 16 | 2,684 | 2,489–2,945 | 2,825 | 244 | 171 | 5.25 | 1.05 |
| `antelope-ship` | 1 | 16 | 2,230 | 2,156–2,271 | 2,461 | 367 | 212 | 21.94 | 1.02 |
| `antelope-ship` | 2 | 16 | 2,259 | 2,222–2,313 | 2,469 | 520 | 229 | 22.50 | 1.26 |
| `antelope-ship` | 4 | 16 | 2,382 | 1,995–2,675 | 2,977 | 732 | 259 | 23.79 | 1.22 |


For this endpoint and 512-block range, the SDK's highest direct median used window 16, acknowledgement batch 8 and no workers. Four workers had a higher median after the first 64 blocks but used about three times the CPU per block. The full-run ranges overlapped. Four workers led offline full delivery, while synchronous decoding led sparse offline delivery. Benchmark longer backfills with the actual consumer before choosing a permanent configuration.

## Reproduce

Use Node 22.12.0 or newer with pnpm 12.31.0 and a recent stable Rust toolchain with a native linker. Put Cargo and rustc on PATH. Use the default Cargo target directory and host target. Run from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm test
pnpm bench:install
pnpm test:legacy
pnpm bench
```

The private [legacy package](bench/legacy/package.json) has its own lockfile and is excluded from the root install. Its pinned comparison libraries pull in deprecated dependencies with known advisories. Use trusted inputs only. The optional install disables lifecycle scripts. Run it for `pnpm bench`, `pnpm bench:abi`, `pnpm live`, `pnpm test:legacy` and the seven-codec experiment. SDK-only benchmarks, capture, packaging and root tests run without it. Audit the comparison dependencies separately with `pnpm --dir bench/legacy audit`.

The first build downloads locked crates. Subsequent runs need no network with the dependencies cached. Both scripts build the release Node-API addon. The runner verifies all adapters before timing, prints median frames/s and replaces the local report in `results/synthetic-v1.json` or `results/local-replay.json`. Retain the JSON to compare runs. It includes all samples, frame hashes, corpus size, match counts, CPU model and runtime versions.

## Input and output

[Generator](bench/fixture.mjs) creates one deterministic 30,068-byte binary get_blocks_result_v0 frame with WharfKit. The minimal schema follows the [Leap state history ABI](https://github.com/AntelopeIO/leap/blob/main/libraries/state_history/abi.cpp). SHA-256 is `83db1c43a82a3755abfb7092d40e0590da608f32a9ea53a30b02e5ed765a37a1`. IDs, receipts, signature and block contents are artificial. The signed block is an empty placeholder independent of the traces. This is a wire fixture without consensus validity or real player data.

32 executed transactions each have four actions in wire order, play → issue → log and a second child finish under play. Each transaction uses one account. Action traces alternate v0/v1 with 32–128 bytes of action data and receipt sequences above 2^53. Filters select by act.account. Empty list, rare, rare plus game, and wildcard deliver 0, 4, 96 and 128 actions respectively. Match density changes without changing any input bytes.

[Adapters](bench/legacy/adapters.mjs) return current, previous, head and irreversible positions as number/ID pairs, UTC milliseconds from the block slot when available, and executed transaction IDs with matching actions. Each transaction has both an ordered list and nested roots sharing the same objects. Actions carry ordinal, creator ordinal, receiver, account, name, hex data and decimal global sequence or null. Notifications are retained. An action whose parent is filtered out becomes a root with the original creator ordinal. No contract ABI decoding, return values, authorization, table deltas, signature verification, fork handling, transport or application logic is included in the output.

## Capture WAX Mainnet blocks

Use a trusted WAX Mainnet SHIP endpoint with trace history. Replace the loopback URL with your own. The third argument fixes the first height. Omit it to take the latest irreversible range. The capture command checks the chain ID, sequence, previous IDs and irreversibility, then saves the ABI and unmodified frames under ignored `captures/`. It refuses to overwrite a capture. Reuse the existing file for byte-identical replays since the node's head and LIB positions change on recapture.

```sh
pnpm capture ws://127.0.0.1:8080 512 474257712
pnpm bench captures/wax-474257712-474258223.json
node bench/summary.mjs results/local-replay.json
```

Sparse selects the contract closest to 1/32 of executed action traces. Dense selects contracts in decreasing order of frequency until they cover at least 75%. Both choices are made before timing. The zero case uses an empty list and full uses no filter. The summary shows median rates and their range, median CPU microseconds per block, batch latency in milliseconds and the peak RSS of each engine process. The parse row counts top-level transactions. Other totals count delivered actions.

## Replay local captures

Keep authorized inputs in ignored `captures/`. Supply one JSON object with the actual handshake ABI object under `abi`, an array of base64 binary WebSocket message payloads under `frames` in arrival order, and e.g. `"filters":{"sparse":["gameone"],"dense":["gameone","gametwo"]}`. Exclude protocol headers, compression, handshake and status messages. Run `pnpm bench captures/example.json`. The sparse/dense labels are caller-selected. Check observed totals before interpreting them. Avoid sharing captures or assertion output containing private data.

Use trusted v0 block results with this_block and traces. The fixed Rust layout assumes transaction_trace_v0, action_trace_v0/v1, optional receipt v0 and optional partial_transaction_v0 with K1/R1 signatures. Nested failed deferred traces are skipped up to a depth of eight. Newer variants are unsupported. It bounds-checks reads and rejects trailing bytes but skips uninterpreted fields and does not validate arbitrary ABIs. A decode error or delivery mismatch aborts the comparison. Replay was tested with generated bytes, including a separate check against the public Leap schema.

## Measurement boundaries

- `@waxio/eosio-statereceiver` 4.0.4 uses its internal deserialize helper twice with cached eosjs types. `@atomichub/antelope-ship-utils` 2.2.0 uses deserializeEosioType with its own cached WharfKit ABI for the envelope and EOSJsDeserializer for traces, matching its connection split. Pools persist through warmup and measurement. Each frame is one trace job. Worker messaging and cloning are timed.
- **Parse** ends after envelope and trace decoding with a transaction count. `@waxio/eosio-statereceiver` and `@atomichub/antelope-ship-utils` materialize general trace objects. Rust scan walks lengths and fields and counts transactions without constructing those objects. These diagnostics represent different work.
- **Delivery** starts with the same in-memory frame and ends with the projected Node objects. `@waxio/eosio-statereceiver` and `@atomichub/antelope-ship-utils` filter after generic decoding. Rust selects while reading and returns JSON via Node-API. JSON parsing and the JS tree builders are timed. All paths use only the timestamp prefix of the signed block. This measures equivalent delivered fields, with different internal work and validation coverage.
- One fresh child process per engine, fixed engine order, 32 warmup frames per mode, then five rounds for replay or three for synthetic input with rotating mode order. Samples repeat complete corpus passes in groups of at least 128 frames until at least 300 ms. Batches of up to eight frames use Promise.all, with a barrier between batches. Only the worker configurations parallelize decoding. No process startup, fixture generation, disk I/O or parity assertions in samples.
- CPU is process user plus system time including workers. Peak RSS is the process high-water mark including warmup, imported dependencies and earlier modes. Latency is elapsed time for a batch, not per-frame service time. GC and OS scheduling remain visible. Synthetic runs reuse one small frame. Replays cycle through an in-memory corpus. Use larger mixed captures and multiple independent runs before extrapolating.

## SDK contract decoding

The SDK now uses WharfKit 4.0.2 for the JavaScript backend. Measurements below labeled 1.2.0 predate the upgrade. The seven-codec experiment still resolves its legacy baseline through `@atomichub/antelope-ship-utils`'s separate dependency.

Use `pnpm bench:sdk captures/wax-400000000-400000127.json captures/wax-450000000-450000127.json captures/wax-474000000-474000127.json` with the captures and ABI snapshot described below. This runs the public Rust and WharfKit decoder options without the experimental native DLL. All 6,347 normalized action objects matched. A separate parity check on the original 512-block range matched 433 more.

On the same Windows machine, five rotating rounds yielded these medians. Each combined pass selects actions from 384 binary frames, builds the tree and decodes transfers and mint logs. The Rust SDK includes a byte-for-byte re-encoding check because the underlying decoder accepts trailing bytes. The experimental rs_abieos timings below omit that check. See `results/sdk-abi.json` for raw samples.

| `antelope-ship` backend | Transfers/s | Mint logs/s | Combined blocks/s |
|---|---:|---:|---:|
| Rust (default) | 275,600 | 54,787 | 7,561 |
| WharfKit 1.2.0 | 87,731 | 17,166 | 3,170 |

## Earlier contract ABI experiments

The following historical SDK measurements predate the Rust default. Re-running `pnpm bench:abi` now uses the current SDK for its SDK row.

With the release build and the following captures available, only the ABI fetch requires network access. Use your own SHIP URL for missing captures. The ABI command checks the WAX Mainnet chain ID and saves current definitions from the Greymass RPC to ignored `captures/abis.json`. It refuses to overwrite an existing snapshot. Retain the same file to reproduce timings.

```sh
pnpm capture ws://127.0.0.1:8080 128 400000000
pnpm capture ws://127.0.0.1:8080 128 450000000
pnpm capture ws://127.0.0.1:8080 128 474000000
pnpm capture:abis
pnpm bench:abi captures/wax-400000000-400000127.json captures/wax-450000000-450000127.json captures/wax-474000000-474000127.json
```

Run `pnpm bench` with one capture at a time for the separate raw delivery tests. Save `results/local-replay.json` after each run. The ABI benchmark writes `results/abi.json` with frame and snapshot hashes, counts, CPU time and five samples per case. Each sample repeats complete passes for at least 300 ms. Unlike the raw benchmark, these cases share a Node process and run sequentially after validation and a warmup batch.

- **ABI alone** starts with selected hex payloads in batches of 128. The `@waxio/eosio-statereceiver` path uses cached eosjs contract types and deserializeActionData, the underlying action codec. `@atomichub/antelope-ship-utils` uses deserializeEosioType with cached WharfKit schemas. The SDK uses createAbiDecoder, which also runs WharfKit in JavaScript. All three decode on the main thread. ABI fetching, schema setup and re-encoding checks are outside timing.
- **Combined** starts with eight binary frames at a time, builds the selected account trees, then decodes just eosio.token::transfer and atomicassets::logmint in order, including notifications. `@atomichub/antelope-ship-utils` workers handle SHIP traces. Contract decoding runs on the main thread after each batch. The extra rust-eosjs diagnostic pairs SDK trace selection with the cached eosjs codec. It does not change the SDK default.
- The snapshot was fetched at RPC head 474259452. These are current schemas applied to historical payloads. All 5,799 transfers and 548 mint logs re-encoded exactly using eosjs. Seven mint logs had a safe uint64 in immutable_template_data represented as a number by WharfKit and a string by eosjs. The benchmark includes conversion to decimal strings and checks full object equality before timing. This establishes agreement on these payloads without establishing historical ABI provenance.

### Three historical WAX Mainnet ranges, 30 December 2026

Each range spans 128 consecutive irreversible blocks. The same Windows host and toolchain as the 512-block replay below ran all cases. Frame hashes matched between the raw and ABI benchmarks. Median full delivery rates in blocks/s across five rounds, before contract decoding, with the fastest tested `@atomichub/antelope-ship-utils` worker count shown.

| First height | Actions | `@waxio/eosio-statereceiver` 4.0.4 | `@atomichub/antelope-ship-utils` 2.2.0 (4 workers) | `antelope-ship` |
|---:|---:|---:|---:|---:|
| 400,000,000 | 23,080 | 52 | 365 | 4,630 |
| 450,000,000 | 13,073 | 83 | 680 | 7,482 |
| 474,000,000 | 8,059 | 116 | 931 | 9,835 |

Standalone contract decoding, median actions/s. All paths start with the same hex and return normalized objects. Snapshot SHA-256 was `36f7a9d11b4527077a77412ee066c936613a468b041401833942de98ca6737e9`.

| Cached decoder | Token transfer | AtomicAssets logmint |
|---|---:|---:|
| eosjs 22.1.0 | 347,526 | 91,025 |
| `@atomichub/antelope-ship-utils` | 103,809 | 21,900 |
| `antelope-ship` | 109,008 | 21,438 |

Combined block selection and contract decoding over all 384 frames. Five-round medians, with min and max rounded to whole blocks/s.

| Trace path and contract decoder | Blocks/s | Range | CPU µs/block |
|---|---:|---:|---:|
| `@waxio/eosio-statereceiver` + eosjs | 71 | 71–81 | 13,753 |
| `@atomichub/antelope-ship-utils` (0 workers) | 240 | 226–266 | 4,638 |
| `@atomichub/antelope-ship-utils` (4 workers) | 434 | 394–445 | 7,406 |
| `antelope-ship` + default WharfKit | 4,132 | 3,627–4,693 | 285 |
| `antelope-ship` + experimental eosjs | 10,471 | 9,199–11,331 | 112 |

The experimental pairing delivered 2.53× the default rate for this mix. The first range contributed 4,839 of the 5,799 transfers, and the second contributed 367 of the 548 mint logs. Further checks should cover more ABI types, strict trailing-byte rejection and upgrades before changing decoder defaults. No network calls or ABI lookups against a remote service are timed.

### Native ABI codecs and WharfKit dev

Same 384 frames, snapshot hash and 6,347 payloads as above. Standalone columns measure actions/s from hex to plain JS objects. Combined measures blocks/s from binary SHIP frames through the SDK's Rust account selection, tree construction, JS action-name filtering and contract decoding. This separate experiment uses synchronous whole-corpus passes for every codec. Compare within this table. All implementations cache schemas and action types. Native paths include one Node-API call per action, native JSON serialization and JS JSON.parse. No eosjs dependency is used in this experiment.

| Decoder | Transfers/s | Mint logs/s | Combined blocks/s |
|---|---:|---:|---:|
| WharfKit 1.2.0 (pinned) | 130,062 | 22,027 | 4,531 |
| WharfKit 4.0.2 (npm) | 128,722 | 23,374 | 4,602 |
| WharfKit 4.0.2 (matched build) | 130,711 | 24,940 | 4,784 |
| WharfKit dev (matched build) | 135,273 | 24,687 | 4,435 |
| C++ abieos via Rust FFI | 581,322 | 132,819 | 13,213 |
| rs_abieos 0.7.0 Rust backend | 649,408 | 144,640 | 13,372 |
| Custom Rust ABI subset | 633,768 | 159,079 | 14,084 |

Medians of ten samples from two process launches, each with one warmup pass of at least 80 ms and five measured rounds of at least 300 ms, rotating codec order. Each launch checked all outputs against the SDK after decimal-string normalization of asset IDs and uint64 template attributes. The combined medians for rs_abieos were 12,670 and 14,134 in the individual launches. The small native ranking differences are sensitive to run variation.

The custom decoder compiles the snapshot's structs, aliases, arrays and variants with only a subset of primitives. It assumes trusted schemas. It is unsuitable for arbitrary ABIs. The C++ DLL uses the sources packaged in rs_abieos 0.7.0, compiled with MSYS2 UCRT64 GCC 15.1.0 at -O3. The rs_abieos row uses the crate's default pure Rust backend. None of these dependencies ship with the SDK.

The [WharfKit dev commit](https://github.com/wharfkit/js/commit/89848e4cbba325a5872e9889f9b5fd74bd4781d1) changed arrayToHex. Matched esbuild bundles of release and dev sources produced identical hex strings. Six alternating rounds on prebuilt Bytes objects yielded 1.81M and 14.31M conversions/s respectively. The timed ABI path starts with hex already supplied by the SDK.

To repeat on Windows x64, use the three captures and ABI snapshot above, with MSYS2 UCRT64 g++ on PATH. Run from the root. The build script checks out the pinned source into ignored target/wharf if absent. The runner replaces results/codecs.json each time.

```powershell
pnpm build
pnpm bench:install
./bench/codecs/build.ps1
$ranges = @("captures/wax-400000000-400000127.json", "captures/wax-450000000-450000127.json", "captures/wax-474000000-474000127.json")
node bench/codecs/run.mjs @ranges
Copy-Item results/codecs.json results/codecs-first.json
node bench/codecs/run.mjs @ranges
node bench/codecs/hex.mjs @ranges
```

## WAX Mainnet replay, 30 December 2026

512 consecutive irreversible blocks (474257712–474258223), 19,165,476 bytes, 14,331 top-level transaction traces. All engines agreed on the projected output for every frame and filter. Full delivery returned 51,423 executed action traces including 35,737 with a creator. Sparse selected 1,136 (2.21%) for `book.alcor`. Dense selected 40,417 (78.60%) for `farmerstoken` and `farmersworld`.

Windows x64 10.0.26300, Ryzen 7 9800X3D (16 logical CPUs), Node 26.15.0, pnpm 11.9.0, rustc 1.99.0 release. Median projected Node delivery in blocks/s over five rounds. Full means all matching action rows with the fields described above. It excludes contract ABI decoding, descendant expansion, stream acknowledgements and network time.

| Engine | Zero | Sparse | Dense | Full |
|---|---:|---:|---:|---:|
| `@waxio/eosio-statereceiver` 4.0.4 | 104 | 98 | 101 | 101 |
| `@atomichub/antelope-ship-utils` 2.2.0, 0 workers | 298 | 307 | 290 | 313 |
| `@atomichub/antelope-ship-utils` 1 | 316 | 283 | 287 | 302 |
| `@atomichub/antelope-ship-utils` 2 | 569 | 575 | 573 | 573 |
| `@atomichub/antelope-ship-utils` 4 | 874 | 881 | 847 | 867 |
| `antelope-ship` | 79,042 | 63,596 | 11,934 | 8,829 |

Full delivery resource use and variation. CPU includes workers. Latency covers a batch of eight blocks. Peak RSS covers the entire process across all modes, including capture loading.

| Engine | Blocks/s range | CPU µs/block | Batch p50 ms | Batch p95 ms | Peak MiB |
|---|---:|---:|---:|---:|---:|
| `@waxio/eosio-statereceiver` | 86–106 | 9,856 | 74.31 | 139.92 | 280 |
| `@atomichub/antelope-ship-utils` 0 | 272–321 | 3,479 | 27.55 | 42.00 | 304 |
| `@atomichub/antelope-ship-utils` 1 | 266–319 | 3,815 | 29.06 | 42.27 | 358 |
| `@atomichub/antelope-ship-utils` 2 | 509–606 | 3,418 | 14.72 | 22.92 | 471 |
| `@atomichub/antelope-ship-utils` 4 | 836–891 | 3,785 | 10.08 | 14.36 | 609 |
| `antelope-ship` | 8,665–8,980 | 112 | 0.99 | 1.42 | 176 |

Four workers gave the best `@atomichub/antelope-ship-utils` delivery rates tested. The SDK delivered 10.2× its full throughput and 72.2× its sparse throughput in this sample. Sparse SDK rates varied from 26,111 to 65,043 blocks/s. The two busiest accounts dominated the capture, so repeat with other ranges before generalizing. In a separate `@waxio/eosio-statereceiver` diagnostic pass, trace decoding took 5.20 s versus 5.7 ms for envelope decoding. The slowest trace decode accounted for about 1.3% of total trace time.

## Synthetic SDK delivery run

The first run through the exported decodeBlock function used the same synthetic input, environment and three-sample method as the prototype below. Median frames/s include the Node tree construction. WebSocket delivery, descendant expansion and contract ABI decoding are outside this measurement.

| Engine | Zero | Sparse | Dense | Full |
|---|---:|---:|---:|---:|
| `@waxio/eosio-statereceiver` | 1,298 | 1,255 | 1,305 | 1,291 |
| `@atomichub/antelope-ship-utils` 0 workers | 415 | 373 | 411 | 413 |
| `@atomichub/antelope-ship-utils` 1 | 394 | 390 | 395 | 376 |
| `@atomichub/antelope-ship-utils` 2 | 603 | 589 | 604 | 596 |
| `@atomichub/antelope-ship-utils` 4 | 1,106 | 1,215 | 1,218 | 1,223 |
| Rust + Node | 62,634 | 46,841 | 9,167 | 7,228 |

## Original prototype run (before SDK extraction)

Windows x64 10.0.26300, Ryzen 7 9800X3D (16 logical CPUs), Node 26.15.0, pnpm 11.9.0, rustc 1.99.0 release. Median delivery frames/s over three samples, rounded.

| Engine | Zero | Sparse | Dense | Full |
|---|---:|---:|---:|---:|
| `@waxio/eosio-statereceiver` | 1,249 | 1,340 | 1,295 | 1,301 |
| `@atomichub/antelope-ship-utils` 0 workers | 383 | 329 | 420 | 424 |
| `@atomichub/antelope-ship-utils` 1 | 431 | 426 | 392 | 410 |
| `@atomichub/antelope-ship-utils` 2 | 712 | 706 | 671 | 602 |
| `@atomichub/antelope-ship-utils` 4 | 1,232 | 1,050 | 1,039 | 1,152 |
| Rust + Node | 56,936 | 48,288 | 10,544 | 8,605 |

Sparse delivery medians and peak RSS across the entire engine run.

| Engine | CPU µs/frame | Batch p50 ms | Batch p95 ms | Peak MiB |
|---|---:|---:|---:|---:|
| `@waxio/eosio-statereceiver` | 764 | 5.75 | 8.15 | 217 |
| `@atomichub/antelope-ship-utils` 0 | 3,047 | 25.16 | 29.31 | 198 |
| `@atomichub/antelope-ship-utils` 1 | 2,445 | 18.49 | 19.82 | 265 |
| `@atomichub/antelope-ship-utils` 2 | 2,871 | 11.25 | 12.46 | 345 |
| `@atomichub/antelope-ship-utils` 4 | 3,620 | 7.53 | 9.21 | 501 |
| Rust + Node | 21 | 0.16 | 0.18 | 138 |

Generic parse medians in frames/s were 1,346 for `@waxio/eosio-statereceiver` and 340 / 354 / 690 / 1,023 for `@atomichub/antelope-ship-utils` at 0 / 1 / 2 / 4 workers. The separate Rust count-only scan reached 130,416 frames/s.

Selective delivery merits further testing on real blocks. Rust throughput fell as more actions crossed into Node. Four workers gave the highest `@atomichub/antelope-ship-utils` throughput here with higher memory use and considerable noise (769–1,253 sparse frames/s). These measurements cannot establish production SDK performance or a generic parser speedup.
