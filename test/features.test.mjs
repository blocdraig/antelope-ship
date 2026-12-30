import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { WebSocketServer } from "ws";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Serializer, ABI, Name, Bytes } from "@wharfkit/antelope";
import {
  decodeBlock,
  decodeBatch,
  FileCheckpoint,
  FileAbiStore,
  consume,
  AbiProvider,
  streamBlocks,
  getStatus,
} from "../dist/index.js";
import { synthetic } from "../bench/fixture.mjs";
const { abi } = synthetic();
const pack = (type, object) => Serializer.encode({ abi, type, object }).array;
const pos = (block_num, branch = 0) => ({
  block_num,
  block_id: (block_num + branch * 1000).toString(16).padStart(64, "0"),
});
function frame(n, branch = 0, parent = branch, lib = 1010, deltas = null) {
  return synthetic((r, txs) => {
    txs.length = 1;
    r.head = pos(1010);
    r.last_irreversible = pos(lib);
    r.this_block = pos(n, branch);
    r.prev_block = pos(n - 1, parent);
    r.deltas = deltas;
  }).frames[0];
}
const chain = "ab".repeat(32);
async function endpoint(t, fn) {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(server, "listening");
  t.after(() => {
    for (const s of server.clients) s.terminate();
    server.close();
  });
  server.on("connection", (s) => {
    s.send(JSON.stringify(abi));
    s.once("message", (msg) => {
      assert.deepEqual(msg, Buffer.of(0));
      s.send(
        pack("result", [
          "get_status_result_v0",
          {
            head: pos(1010),
            last_irreversible: pos(999),
            trace_begin_block: 10,
            trace_end_block: 1011,
            chain_state_begin_block: 20,
            chain_state_end_block: 1011,
            chain_id: chain,
          },
        ]),
      );
      s.on("message", (data) => fn(s, data));
    });
  });
  return {
    url: "ws://127.0.0.1:" + server.address().port,
    startBlock: 1000,
    endBlock: 1003,
    timeoutMs: 1000,
    retryDelayMs: 1,
    retries: 0,
  };
}
test("status, retention, chain and batched credits", async (t) => {
  const requests = [];
  const opts = await endpoint(t, (s, msg) => {
    requests.push(msg);
    if (msg[0] === 1) {
      s.send(frame(1000));
      s.send(frame(1001));
    } else s.send(frame(1002));
  });
  assert.equal((await getStatus(opts.url)).chainId, chain);
  await assert.rejects(
    streamBlocks({ ...opts, startBlock: 9 }).next(),
    /history/,
  );
  await assert.rejects(
    streamBlocks({ ...opts, chainId: "ff".repeat(32) }).next(),
    /chain ID/,
  );
  const metrics = [];
  for await (const b of streamBlocks({
    ...opts,
    window: 2,
    workers: 2,
    ackBatch: 2,
    onMetrics: (m) => metrics.push(m),
  }))
    assert.ok(b.timestamp);
  assert.equal(requests[0].readUInt32LE(9), 2);
  assert.deepEqual(requests[1], Buffer.of(2, 2, 0, 0, 0));
  assert.equal(metrics.at(-1).blocks, 3);
});
test("rollback runs before replacement, confirmations hide short forks", async (t) => {
  const opts = await endpoint(t, (s, msg) => {
    if (msg[0] !== 1) return;
    for (const b of [
      frame(1000, 0, 0, 999),
      frame(1001, 0, 0, 999),
      frame(1001, 1, 0, 999),
      frame(1002, 1, 1, 999),
      frame(1003, 1, 1, 999),
    ])
      s.send(b);
  });
  for (const confirmations of [0, 1]) {
    const seen = [];
    for await (const b of streamBlocks({
      ...opts,
      reversible: true,
      confirmations,
      window: 5,
      onRollback: (removed) => seen.push(-removed[0][0]),
    }))
      seen.push(parseInt(b.block[1], 16));
    assert.deepEqual(
      seen,
      confirmations ? [1000, 2001, 2002] : [1000, 1001, -1001, 2001, 2002],
    );
  }
});
test("checkpoint only advances after hooks and resumes via failover", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ship-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const checkpoint = new FileCheckpoint(join(dir, "cursor"));
  const bad = await endpoint(t, (s) => s.close());
  const good = await endpoint(t, (s, msg) => {
    if (msg[0] === 1)
      for (let n = msg.readUInt32LE(1); n < 1003; n++) s.send(frame(n));
  });
  const log = [];
  const opts = {
    ...bad,
    failover: [good.url],
    retries: 1,
    checkpoint,
    beforeBlock: (b) => log.push(b.block[0]),
    actions: [
      { account: "rare", name: "play", handle: () => log.push("play") },
    ],
  };
  await assert.rejects(
    consume({
      ...opts,
      afterBlock: (b) => {
        if (b.block[0] === 1001) throw Error("stop");
      },
    }),
    /stop/,
  );
  assert.equal((await checkpoint.load()).positions.at(-1)[0], 1000);
  await consume(opts);
  assert.deepEqual(log, [
    1000,
    "play",
    1001,
    "play",
    1001,
    "play",
    1002,
    "play",
  ]);
});
const def = {
  version: "eosio::abi/1.2",
  structs: [
    { name: "item", base: "", fields: [{ name: "id", type: "uint32" }] },
  ],
  actions: [{ name: "play", type: "item", ricardian_contract: "" }],
  tables: [
    {
      name: "items",
      index_type: "i64",
      key_names: [],
      key_types: [],
      type: "item",
    },
  ],
  action_results: [{ name: "play", result_type: "uint32" }],
};
test("contract deltas, trace details, serialization and ordered workers", async () => {
  const data = pack("contract_row", [
    "contract_row_v0",
    {
      code: "game",
      scope: "alice",
      payer: "bob",
      table: "items",
      primary_key: "18446744073709551615",
      value: "01000000",
    },
  ]);
  const deltas = pack("table_delta[]", [
    [
      "table_delta_v0",
      {
        name: "contract_row",
        rows: [
          { present: true, data },
          { present: false, data },
        ],
      },
    ],
  ]);
  const frames = [
    frame(1001, 0, 0, 1010, deltas),
    frame(1000, 0, 0, 1010, deltas),
  ];
  const filter = { deltas: true, details: true };
  const decoded = await decodeBatch(frames, 2, filter);
  assert.deepEqual(
    decoded,
    frames.map((f) => decodeBlock(f, filter)),
  );
  const b = decoded[0],
    tx = b.transactions[0];
  assert.equal(tx.usage.netUsage, "96");
  assert.equal(tx.ordered[1].returnValue, "abcd");
  assert.deepEqual(tx.ordered[0].authorization, [
    { actor: "alice", permission: "active" },
  ]);
  assert.equal(b.deltas[1].present, false);
  const row = b.deltas[0].row;
  assert.equal(row.primaryKey, "18446744073709551615");
  const provider = new AbiProvider({ definitions: { game: def } });
  assert.deepEqual(await provider.decodeRow(row, 1001), { id: 1 });
  assert.equal(
    await provider.encode("game", "item", { id: 1 }, 1001),
    "01000000",
  );
  assert.equal(
    await provider.decodeResult(
      { account: "game", name: "play", returnValue: "01000000" },
      1001,
    ),
    1,
  );
  assert.throws(() =>
    decodeBlock(frame(1000, 0, 0, 1010, deltas.slice(0, -1)), filter),
  );
});
test("RPC cache and ABI boundaries within a block and after rollback", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "abi-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, "versions.json");
  let calls = 0;
  const provider = new AbiProvider({
    store: await FileAbiStore.open(path),
    rpc: "https://example.invalid",
    fetch: async () => {
      calls++;
      return Response.json({ account_name: "game", abi: def });
    },
  });
  const action = { account: "game", name: "play", data: "01000000" };
  assert.deepEqual(await provider.decode(action, 99), { id: 1 });
  const next = structuredClone(def);
  next.structs[0].fields[0].name = "quantity";
  const bytes = Serializer.encode({ object: ABI.from(next) });
  const data = Buffer.concat([
    Serializer.encode({ object: Name.from("game") }).array,
    Serializer.encode({ object: Bytes.from(bytes) }).array,
  ]).toString("hex");
  await provider.observe(
    {
      account: "eosio",
      name: "setabi",
      receiver: "eosio",
      receiptReceiver: "eosio",
      data,
    },
    100,
    3,
  );
  assert.deepEqual(await provider.decode(action, 100, 3), { id: 1 });
  assert.deepEqual(await provider.decode(action, 100, 4), { quantity: 1 });
  const restored = new AbiProvider({ store: await FileAbiStore.open(path) });
  assert.deepEqual(await restored.decode(action, 101), { quantity: 1 });
  await provider.store.rollback(100);
  assert.deepEqual(await provider.decode(action, 101), { id: 1 });
  assert.equal(calls, 1);
});
test("Rust client negotiates v0, requests deltas and batches acknowledgements", async (t) => {
  let sent = 0,
    acks = 0;
  const opts = await endpoint(t, (s, msg) => {
    if (msg[0] === 1) {
      assert.equal(msg.readUInt32LE(1), 984);
      assert.equal(msg[17], 1);
    } else {
      assert.equal(msg.readUInt32LE(1), 4);
      acks++;
    }
    for (let i = 0; i < 4; i++)
      s.send(frame(984 + sent++, 0, 0, 999, Buffer.of(0)));
  });
  const { stdout } = await promisify(execFile)("cargo", [
    "run",
    "--locked",
    "--quiet",
    "-p",
    "antelope-ship",
    "--features",
    "client",
    "--example",
    "live",
    "--",
    opts.url,
  ]);
  assert.match(stdout, /blocks: 16/);
  assert.equal(acks, 3);
});

test("reconnect replays the reversible suffix and rolls back only changed blocks", async (t) => {
  const starts = [],
    seen = [];
  const opts = await endpoint(t, (s, msg) => {
    if (msg[0] !== 1) return;
    starts.push(msg.readUInt32LE(1));
    s.send(frame(1000, 0, 0, 999));
    if (starts.length === 1) {
      s.send(frame(1001, 0, 0, 999));
      s.once("message", (ack) => {
        assert.deepEqual(ack, Buffer.of(2, 2, 0, 0, 0));
        s.close();
      });
    } else {
      s.send(frame(1001, 1, 0, 999));
      s.send(frame(1002, 1, 1, 999));
    }
  });
  await consume({
    ...opts,
    retries: 1,
    reversible: true,
    window: 4,
    ackBatch: 2,
    onRollback: (removed) => seen.push(-removed[0][0]),
    onBlock: (b) => seen.push(parseInt(b.block[1], 16)),
  });
  assert.deepEqual(starts, [1000, 1000]);
  assert.deepEqual(seen, [1000, 1001, -1001, 2001, 2002]);
});

test("never roll back a committed irreversible block", async (t) => {
  const opts = await endpoint(t, (s, msg) => {
    if (msg[0] !== 1) return;
    s.send(frame(1000, 0, 0, 1000));
    s.send(frame(1000, 1, 0, 1000));
  });
  await assert.rejects(
    consume({
      ...opts,
      reversible: true,
      onRollback: () => assert.fail("rollback"),
    }),
    { code: "fork" },
  );
});

test("reject malformed stream options and failed parallel decodes", async () => {
  await assert.rejects(
    streamBlocks({
      url: "ws://localhost",
      startBlock: 1,
      window: 2,
      ackBatch: 3,
    }).next(),
    RangeError,
  );
  await assert.rejects(
    streamBlocks({
      url: "ws://localhost",
      startBlock: 1,
      reversible: true,
    }).next(),
    /onRollback/,
  );
  await assert.rejects(
    decodeBatch([frame(1000), Buffer.of(0)], 2),
    /unsupported/,
  );
});
