# antelope-ship

Read Antelope State History Plugin (SHIP) blocks from a WebSocket or replay saved frames. The Rust core and Node.js bindings expose transaction IDs, ordered actions, inline traces and table changes.

**Early development · SHIP v0 · MIT**

Tested on WAX Mainnet, WAX Testnet and Jungle4. No registry release yet.

## Node.js quick start

Build from the repository root with Node.js 22.12+, pnpm 12.31.0, npm and rustup. The checkout pins Rust 1.101.0.

```sh
pnpm install --frozen-lockfile
pnpm bundle
```

In your application, run `npm install /path/to/antelope-ship/target/antelope-ship-0.1.0.tgz`. The archive includes a native addon for the build platform.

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
