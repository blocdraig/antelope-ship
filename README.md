# antelope-ship

Read Antelope State History Plugin (SHIP) blocks from a WebSocket or replay saved frames. The Rust core and Node.js bindings expose transaction IDs, ordered actions, inline traces and table changes.

**Early development · SHIP v0 · MIT**

Tested on WAX Mainnet, WAX Testnet and Jungle4.

## Rust

Install from [crates.io](https://crates.io/crates/antelope-ship) with Rust 1.95 or newer. Omit `--features client` for offline decoding.

```sh
cargo add antelope-ship --features client
```

## Node.js quick start

Install from [npm](https://www.npmjs.com/package/antelope-ship) with Node.js 22.12 or newer. Keep optional dependencies enabled for the native addon.

```sh
npm install antelope-ship
```

See the [Node.js guide](docs/node.md) for supported platforms and source builds.

### Read the latest irreversible block

Set `SHIP_URL` to a SHIP WebSocket endpoint with block and trace history. Run this example as an ES module.

```js
import { getStatus, streamBlocks } from "antelope-ship";

const url = process.env.SHIP_URL;
const {
  lib: [height],
} = await getStatus(url);

for await (const block of streamBlocks({
  url,
  startBlock: height,
  endBlock: height + 1,
})) {
  for (const tx of block.transactions) {
    console.log(block.block[0], tx.id, tx.ordered.length);
  }
}
```

Omit `endBlock` to keep following the chain. Save your checkpoint after processing each block, including those with no matches.

## Guides

- [Node.js and TypeScript](docs/node.md) — filters, workers, ABI decoding, checkpoints and rollback
- [Rust](docs/rust.md) — borrowed actions, offline decoding and the optional `client` feature
- [Compatibility](docs/compatibility.md) · [Benchmarks](BENCHMARKS.md)
- [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [License](LICENSE)
