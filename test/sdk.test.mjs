import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash } from "node:crypto";
import { WebSocketServer } from "ws";
import { synthetic } from "../bench/fixture.mjs";
import {
  decodeBlock,
  countTransactions,
  createAbiDecoder,
  streamBlocks,
} from "../dist/index.js";

const {
  abi,
  frames: [frame],
} = synthetic();
const handshake = JSON.stringify(abi);
function statusBytes() {
  const data = Buffer.alloc(121);
  data.writeUInt32LE(1001, 1);
  data.writeUInt32LE(1000, 37);
  for (const i of [73, 81]) {
    data.writeUInt32LE(1, i);
    data.writeUInt32LE(1002, i + 4);
  }
  return data;
}
function awaitStatus(s, ready) {
  s.send(handshake);
  s.once("message", (msg) => {
    assert.deepEqual(msg, Buffer.of(0));
    s.send(statusBytes());
    ready();
  });
}
function change(edit) {
  return synthetic(edit).frames[0];
}
test("cross-contract inline actions, ABI decoding and failed transactions", () => {
  const bytes = change((r, tx) => {
    const log = tx[0][1].action_traces[2][1];
    log.act.account = "assets";
    log.act.data = "0100000000002000";
    tx[1][1].status = 2;
    tx[1][1].failed_dtrx_trace = structuredClone(tx[0]);
  });
  assert.equal(countTransactions(bytes), 32);
  assert.equal(decodeBlock(bytes).transactions.length, 31);
  const filter = { accounts: ["rare"], names: ["play"] };
  assert.equal(decodeBlock(bytes, filter).transactions[0].ordered.length, 1);
  const tx = decodeBlock(new Uint8Array(bytes), {
    ...filter,
    descendants: true,
  }).transactions[0];
  const log = tx.roots[0].inline[0].inline[0];
  assert.equal(log.account, "assets");
  assert.equal(log, tx.ordered[2]);
  const decode = createAbiDecoder({
    assets: {
      version: "eosio::abi/1.1",
      structs: [
        {
          name: "log",
          base: "",
          fields: [{ name: "asset_id", type: "uint64" }],
        },
      ],
      actions: [{ name: "log", type: "log", ricardian_contract: "" }],
    },
  });
  assert.equal(String(decode(log).asset_id), "9007199254740993");
  assert.throws(() => decode(tx.roots[0]), /Missing ABI/);
  assert.throws(() => decode({ ...log, data: log.data + "00" }), /Trailing/);
  assert.equal(
    decodeBlock(bytes, { names: ["log"] }).transactions[0].roots[0].parent,
    2,
  );
});
test("synthetic v1 retains its original wire bytes", () => {
  assert.equal(
    createHash("sha256").update(frame).digest("hex"),
    "83db1c43a82a3755abfb7092d40e0590da608f32a9ea53a30b02e5ed765a37a1",
  );
});

test("reject unsupported, truncated and trailing input", () => {
  for (const data of [
    Buffer.of(2),
    frame.subarray(0, -2),
    Buffer.concat([frame, Buffer.of(0)]),
  ])
    assert.throws(() => decodeBlock(data), /unsupported/);
});

test("every truncated prefix fails", () => {
  for (let i = 0; i < frame.length; i++)
    assert.throws(() => countTransactions(frame.subarray(0, i)));
});

const first = change((r) => {
  r.last_irreversible = r.head;
});
const second = change((r) => {
  r.last_irreversible = r.head;
  r.prev_block = r.this_block;
  r.this_block = r.head;
});
async function server(t, handle) {
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(wss, "listening");
  t.after(() => {
    for (const socket of wss.clients) socket.terminate();
    wss.close();
  });
  wss.on("connection", (s) => {
    handle(s);
  });
  return {
    url: "ws://127.0.0.1:" + wss.address().port,
    startBlock: 1000,
    endBlock: 1002,
    retryDelayMs: 1,
    timeoutMs: 1000,
  };
}
test("v0 credit, heartbeat, consumer backpressure and finite range", async (t) => {
  const requests = [];
  const opts = await server(t, (s) => {
    awaitStatus(s, () => {
      s.on("message", (msg) => {
        requests.push(msg);
        s.send(
          [
            Buffer.concat([first.subarray(0, 73), Buffer.alloc(5)]),
            first,
            second,
          ][requests.length - 1],
        );
      });
    });
  });
  const stream = streamBlocks({ ...opts, accounts: [] });
  const block = (await stream.next()).value;
  assert.equal(block.block[0], 1000);
  assert.deepEqual(block.transactions, []);
  assert.equal(requests.length, 2);
  assert.equal(
    requests[0].toString("hex"),
    "01e8030000ea030000010000000001010100",
  );
  assert.deepEqual(requests[1], Buffer.from([2, 1, 0, 0, 0]));
  assert.equal((await stream.next()).value.block[0], 1001);
  assert.equal((await stream.next()).done, true);
  assert.equal(requests.length, 3);
});
test("reconnect at next consumed height", async (t) => {
  const starts = [];
  const opts = await server(t, (s) => {
    awaitStatus(s, () => {
      s.once("message", (msg) => {
        starts.push(msg.readUInt32LE(1));
        s.send(starts.length === 1 ? first : second);
        s.close();
      });
    });
  });
  const blocks = [];
  for await (const b of streamBlocks(opts)) blocks.push(b.block[0]);
  assert.deepEqual(blocks, [1000, 1001]);
  assert.deepEqual(starts, blocks);
});
test("do not retry gaps or reversible blocks", async (t) => {
  for (const data of [second, frame]) {
    const opts = await server(t, (s) => {
      awaitStatus(s, () => {
        s.once("message", () => s.send(data));
      });
    });
    await assert.rejects(streamBlocks(opts).next(), /Discontinuous/);
  }
});
test("abort a pending receive and reject incompatible handshakes", async (t) => {
  const controller = new AbortController();
  const opts = await server(t, () => controller.abort());
  await assert.rejects(
    streamBlocks({ ...opts, signal: controller.signal }).next(),
    { name: "AbortError" },
  );
  const bad = await server(t, (s) => s.send("{}"));
  await assert.rejects(streamBlocks(bad).next(), /Incompatible/);
});
