# Changelog

## Unreleased

- Enabled Cargo path sanitization in the native build scripts and retained independent binary path checks.
- Pinned Rust 1.101.0 for development and benchmarks. Added a CI check for Rust 1.95.0, the minimum supported by the core and client.

- Added a Rust SHIP v0 decoder with borrowed action visitors, transaction metadata, table deltas and contract ABI conversion.
- Added a blocking Rust WebSocket client with endpoint rotation, batched acknowledgements and continuity checks.
- Added Node.js and TypeScript bindings for streaming, worker-based replay, filtering, nested actions, checkpoints and reversible delivery.
- Added Rust ABI decoding with an optional WharfKit fallback and historical ABI tracking in Node.js.
- Added offline fixtures, live comparison tools and native package path checks.
