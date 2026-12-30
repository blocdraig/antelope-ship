import { StateReceiver } from "@waxio/eosio-statereceiver";
import {
  EOSJsDeserializer,
  StateHistoryConnection,
} from "@atomichub/antelope-ship-utils";
import { streamBlocks } from "../../dist/index.js";
import { projectStream } from "./adapters.mjs";
const ackBatch = (w) => (w === 16 ? 8 : 1);
export async function deliverStream(
  {
    engine,
    workers,
    window,
    accounts,
    url,
    startBlock,
    endBlock,
    chain,
    deltas = false,
  },
  emit,
) {
  if (engine === "sdk") {
    for await (const b of streamBlocks({
      url,
      startBlock,
      endBlock,
      chainId: chain,
      window,
      ackBatch: ackBatch(window),
      workers,
      deltas,
      accounts: accounts ?? undefined,
      retries: 0,
    }))
      await emit(b);
    return;
  }
  let stop;
  try {
    await new Promise((resolve, reject) => {
      const accept = async (r) => {
        try {
          await emit(projectStream(r, accounts), r.deltas);
          if (r.this_block.block_num === endBlock - 1) resolve();
        } catch (e) {
          reject(e);
        }
      };
      if (engine === "wax") {
        // Intercept at the normal delivery boundary as processTrace omits block IDs.
        class Receiver extends StateReceiver {
          async deliverDeserializedBlock(r) {
            await accept(r);
            await super.deliverDeserializedBlock(r);
          }
        }
        const client = new Receiver({
          socketAddresses: [url],
          startBlock,
          endBlock,
          maxQueueSize: window,
          eosApi: {},
          onError: reject,
          logger: { info() {}, debug() {}, warn() {}, error: reject },
        });
        client.registerTraceHandler({ processTrace() {} });
        stop = () => {
          client.connection.onClose = () => {};
          client.stop();
        };
        client.start();
      } else {
        const client = new StateHistoryConnection({
          endpoint: url,
          connectionOptions: { min_block_confirmation: ackBatch(window) },
          deserializer: new EOSJsDeserializer({ threads: workers }),
        });
        client.on("error", reject);
        stop = () => client.stopProcessing();
        client
          .startProcessing({
            getRequestBlockConfig: () => ({
              start_block_num: startBlock,
              end_block_num: endBlock,
              max_messages_in_flight: window,
              irreversible_only: true,
              fetch_block: true,
              fetch_traces: true,
              fetch_deltas: deltas,
              have_positions: [],
            }),
            getRequiredDeltas: () => (deltas ? ["contract_row"] : []),
            consume: accept,
          })
          .catch(reject);
      }
    });
  } finally {
    stop?.();
  }
}
