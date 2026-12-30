# Rust guide

The [`antelope-ship` crate](../core/src/lib.rs) requires Rust 1.95 or newer. The default build decodes frames offline without Node.js, WebSocket or TLS dependencies. For a sibling checkout, add this dependency to your application.

```toml
[dependencies]
antelope-ship = { path = "../antelope-ship/core" }
```

Call `antelope_ship::decode(&frame, Filter::default())` for flat ordered actions grouped by transaction. The Node layer builds the tree and handles WebSocket transport.

Rust callers can load a contract with `antelope_ship::ContractAbi::from_json(&json)?` and call `abi.decode_action("transfer", &bytes)?` or `abi.decode_hex("transfer", &hex)?` on the mutable handle to get JSON text.

## Native Rust transport

Enable the `client` feature on the same dependency to use the [WebSocket client](../core/src/client.rs).

```toml
[dependencies]
antelope-ship = { path = "../antelope-ship/core", features = ["client"] }
```

`antelope_ship::client::Client` provides a blocking irreversible WebSocket reader with TLS, schema and history checks, endpoint rotation, timeouts, batching and metrics. From the repository root, run `cargo run --locked -p antelope-ship --features client --example live -- <ws-url>` for 16 recent irreversible blocks with deltas. Configure `Client::new(url)` and call `stream(start, end, previous_id, callback)` on a dedicated thread. Pass the last committed ID on resume. The callback receives a borrowed frame and metrics, and must validate and commit its work before returning success. Rust callers own checkpoint persistence. Reversible delivery and managed ABI history are currently Node features.

Use `Frame::visit_deltas` for raw delta rows, `ContractRow::parse` for contract rows and `ContractAbi::decode_table`, `decode_result` and `encode` for ABI conversion. `decode_extended` adds details and deltas to the owned representation.

## Borrowed actions for Rust indexers

`Frame::parse` reads the envelope and exposes block positions and an optional UTC timestamp in milliseconds. `visit_actions` reads traces in wire order without allocating strings or copying payloads. Names are packed `u64` values. Use `action.authorization` for raw actor/permission pairs or `action.authorizations()` to iterate over them.

```rust
use antelope_ship::{Event, Frame};

fn count_actions(bytes: &[u8], account: u64) -> std::io::Result<usize> {
    let frame = Frame::parse(bytes)?;
    let mut count = 0;
    frame.visit_actions(|_transaction_id, event| {
        if let Event::Action(action) = event {
            if action.account == account {
                count += 1;
            }
        }
        Ok(())
    })?;
    Ok(count)
}
```

The visitor requires the receipt receiver, trace receiver and action account to agree. It skips notifications, missing receipts, context-free actions, actions with exceptions or error codes, failed transactions and nested failed deferred traces. It emits `Event::EndTransaction` for each executed top-level transaction, even when no actions qualify. Use `decode` when you need notifications.

Stage changes until the entire visit succeeds. A later parse error or an exception on an executed transaction can invalidate earlier events. Returning an I/O error from the callback stops traversal immediately.

Use `Frame::parse_optional` for streams that include heartbeat results. It returns `Ok(None)` for a complete empty result. Use `visit_traces` when you already have a packed transaction trace array without a block envelope.
