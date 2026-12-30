# Compatibility

## Wire format

Both clients negotiate SHIP v0 using the server's ABI. They check the required field layouts and variant positions before reading blocks. The [wire definitions](../core/src/v0.txt) list the supported structures.

| Data                                | Supported formats                                            |
| ----------------------------------- | ------------------------------------------------------------ |
| Status, blocks and acknowledgements | v0 requests and results                                      |
| Transactions                        | `transaction_trace_v0` and `partial_transaction_v0`          |
| Actions                             | `action_trace_v0`, `action_trace_v1` and `action_receipt_v0` |
| Table changes                       | `table_delta_v0` and `contract_row_v0`                       |

Use a trusted endpoint with trace and block history for the requested range. Delta reads also require state history. Unsupported layouts and discontinuous streams can stop delivery. The SDK does not verify consensus or signatures. Supply the expected chain ID when connecting to a specific network.

Live v0 checks have covered WAX Mainnet, WAX Testnet and Jungle4. Other Antelope chains need a compatible SHIP endpoint. Use the contract ABI that was active at the block you are decoding.

## Runtime support

- Node.js requires 22.12 or newer. The native addon must match the target OS, architecture and runtime environment. Build a separate archive for each target.
- Development and native addon builds use Rust 1.101.0. The Rust crate requires Rust 1.95 or newer. CI also tests the workspace on Rust 1.95.0. The core can decode offline without Node.js. The optional `client` feature streams irreversible blocks. Reversible delivery with rollback handling and managed ABI history are available in Node.js.
- The Rust primary action visitor excludes notifications. Use the owned decoder when receiver-specific traces matter.

The project is pre-1.0. APIs and checkpoint formats can change. Pin a revision, read the [changelog](../CHANGELOG.md) and test replay and recovery before upgrading.
