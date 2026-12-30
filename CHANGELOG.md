# Changelog

## Unreleased

## [0.1.1](https://github.com/blocdraig/antelope-ship/releases/tag/v0.1.1) — 2026-12-30

- Switched npm and crates.io releases to GitHub Actions trusted publishing.
- Updated installation instructions. The Rust and Node.js APIs are unchanged.

## [0.1.0](https://github.com/blocdraig/antelope-ship/releases/tag/v0.1.0) — 2026-12-30

- Prepared the npm SDK with platform-specific optional binaries and a release workflow that scans npm and Cargo archives for personal paths and email addresses.

- Enabled Cargo path sanitization in the native build scripts and retained independent binary path checks.
- Pinned Rust 1.101.0 for development and benchmarks. Added a CI check for Rust 1.95.0, the minimum supported by the core and client.

- Added a Rust SHIP v0 decoder with borrowed action visitors, transaction metadata, table deltas and contract ABI conversion.
- Added a blocking WebSocket client under the optional `client` feature of `antelope-ship`. Replace the separate client dependency with this feature and import `antelope_ship::client::Client`.
- Added Node.js and TypeScript bindings for streaming, worker-based replay, filtering, nested actions, checkpoints and reversible delivery.
- Added Rust ABI decoding with an optional WharfKit fallback and historical ABI tracking in Node.js.
- Added offline fixtures, live comparison tools and native package path checks.
