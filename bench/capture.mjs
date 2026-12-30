import { on } from "node:events";
import { isDeepStrictEqual } from "node:util";
import WebSocket from "ws";
import { ABI, Serializer } from "@wharfkit/antelope";
function equal(actual, expected, context) {
  if (!isDeepStrictEqual(actual, expected))
    throw Error("Mismatch at " + context);
}

// Use the endpoint ABI and WharfKit independently of the SDK client.
export async function capture(url, count, expectedChain, firstBlock) {
  const socket = new WebSocket(url, { handshakeTimeout: 10000 });
  socket.on("error", () => {});
  const messages = on(socket, "message", { close: ["close"] });
  async function receive() {
    const timer = setTimeout(() => socket.terminate(), 15000);
    try {
      const event = await messages.next();
      if (event.done) throw Error("Disconnected during live check");
      return event.value[0];
    } finally {
      clearTimeout(timer);
    }
  }
  try {
    const abi = JSON.parse(await receive());
    const schema = ABI.from(abi);
    const send = (name, params) =>
      socket.send(
        Serializer.encode({
          abi: schema,
          type: "request",
          object: [name, params],
        }).array,
      );
    send("get_status_request_v0", {});
    const [tag, status] = Serializer.objectify(
      Serializer.decode({ abi: schema, type: "result", data: await receive() }),
    );
    equal(tag, "get_status_result_v0", "status variant");
    const chain = status.chain_id?.toLowerCase();
    if (expectedChain) equal(chain, expectedChain.toLowerCase(), "chain ID");
    const availableEnd = Math.min(
      status.last_irreversible.block_num + 1,
      status.trace_end_block,
    );
    const endBlock =
      firstBlock === undefined ? availableEnd : firstBlock + count;
    if (endBlock > availableEnd) throw Error("Range not yet irreversible");
    const startBlock = endBlock - count;
    if (startBlock < Math.max(1, status.trace_begin_block))
      throw Error("Insufficient trace history");
    send("get_blocks_request_v0", {
      start_block_num: startBlock,
      end_block_num: endBlock,
      max_messages_in_flight: 1,
      have_positions: [],
      irreversible_only: true,
      fetch_block: true,
      fetch_traces: true,
      fetch_deltas: false,
    });
    const frames = [];
    let bytes = 0;
    while (frames.length < count) {
      const frame = await receive();
      bytes += frame.length;
      if (bytes > 128 * 1024 * 1024)
        throw Error("Sample exceeds 128 MiB, reduce block count");
      frames.push(frame);
      if (frames.length < count)
        send("get_blocks_ack_request_v0", { num_messages: 1 });
    }
    return { abi, frames, chain, startBlock, endBlock, bytes };
  } finally {
    socket.terminate();
    await messages.return();
  }
}
