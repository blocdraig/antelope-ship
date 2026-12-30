# antelope-ship

Decode Antelope SHIP v0 frames, visit ordered actions and table changes, and
decode contract data using a supplied ABI. The default build works offline.
Enable the `client` feature for blocking WebSocket streaming with TLS.

```toml
[dependencies]
antelope-ship = { version = "0.1", features = ["client"] }
```

See the [Rust guide](https://github.com/blocdraig/antelope-ship/blob/main/docs/rust.md)
for decoding, checkpointing and transport examples. Requires Rust 1.95 or newer.
Use trusted endpoints. The decoder does not verify consensus or signatures.

MIT licensed.
