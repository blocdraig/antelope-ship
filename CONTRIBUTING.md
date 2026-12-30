# Contributing

Use the toolchain in the [source build guide](docs/node.md). Run these checks from the repository root.

```sh
pnpm install --frozen-lockfile
cargo fmt --all --check
cargo clippy --locked --workspace --all-targets --all-features -- -D warnings
pnpm test
pnpm bundle
node test/package.mjs
```

`pnpm test` builds the addon, runs the full Rust workspace and runs the Node.js tests. The Rust transport tests use local WebSocket peers. No blockchain service or credentials are required.

To reproduce the minimum Rust version checks, run the following commands. Use the pinned toolchain for native addon builds.

```sh
rustup toolchain install 1.95.0 --profile minimal
cargo +1.95.0 test --locked -p antelope-ship
cargo +1.95.0 test --locked --workspace --all-features
```

## Pull requests

- Explain the behavior change and include a regression test. Cover malformed inputs and transaction ordering when changing the decoder.
- For performance work, use the [benchmark guide](BENCHMARKS.md). Report the hardware, input range, output checks and measured stages.
- Keep captures, endpoint credentials, local paths and compiled artifacts out of Git. Prefer small synthetic fixtures.
- Keep the SDK and optional benchmark lockfiles separate. Review automated dependency updates against the compatibility matrix. Record user-facing changes under Unreleased in the [changelog](CHANGELOG.md).

For vulnerabilities, follow the [security policy](SECURITY.md).

Maintainers can run `pnpm release:check` for local dry runs. See the [release guide](docs/releasing.md) for the first release, privacy checks and trusted publishing.
