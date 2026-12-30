import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { ABI, Name, Serializer } from "@wharfkit/antelope";
import { corpus, synthetic } from "../bench/fixture.mjs";

const packed = (name) => Name.from(name).value.toString();

function expected(abi, data) {
  const decode = (type, bytes) =>
    Serializer.objectify(Serializer.decode({ abi, type, data: bytes }));
  const [, block] = decode("result", data);
  const events = [];
  for (const [, tx] of decode("transaction_trace[]", block.traces)) {
    if (tx.status !== 0) continue;
    for (const [, a] of tx.action_traces) {
      const receipt = a.receipt?.[1];
      if (
        a.context_free ||
        a.except != null ||
        a.error_code != null ||
        receipt?.receiver !== a.receiver ||
        a.receiver !== a.act.account
      )
        continue;
      events.push([
        tx.id,
        a.action_ordinal,
        a.creator_action_ordinal,
        packed(a.receiver),
        packed(a.act.account),
        packed(a.act.name),
        String(receipt.global_sequence),
        a.act.authorization.map(({ actor, permission }) => [
          packed(actor),
          packed(permission),
        ]),
        a.act.data,
      ]);
    }
    events.push([tx.id]);
  }
  const time =
    block.block == null
      ? null
      : 946684800000 + Buffer.from(block.block, "hex").readUInt32LE() * 500;
  return [block.this_block.block_num, block.this_block.block_id, time, events];
}

function run(frames) {
  return execFileSync(
    "cargo",
    [
      "run",
      "--quiet",
      "--locked",
      "-p",
      "antelope-ship",
      "--example",
      "visitor",
    ],
    {
      input: frames.map((f) => f.toString("hex")).join("\n") + "\n",
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    },
  )
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
}

test("borrowed primary actions and transaction boundaries match WharfKit", () => {
  const { abi, frames } = synthetic((block, txs) => {
    block.block = null;
    txs.length = 4;
    const actions = txs.map(([, tx]) => tx.action_traces.map(([, a]) => a));
    actions[0][0].receipt = null;
    actions[0][1].receipt[1].receiver = "other";
    actions[0][2].receiver = actions[0][2].receipt[1].receiver = "other";
    actions[0][3].context_free = true;
    actions[1][0].except = "";
    actions[1][1].error_code = "0";
    actions[1][2].act.authorization.push({ actor: "bob", permission: "owner" });
    actions[1][3].act.authorization = [];
    txs[2][1].status = 2;
    txs[1][1].failed_dtrx_trace = txs.pop();
  });
  const [actual] = run(frames);
  assert.equal(actual[3].length, 4);
  assert.deepEqual(actual, expected(ABI.from(abi), frames[0]));
});

test("visitor rejects inconsistent executed transactions", () => {
  const { frames } = synthetic((_, txs) => {
    txs[0][1].except = "failure";
  });
  assert.throws(() => run(frames), /invalid or unsupported SHIP/);
});

for (const path of (process.env.SHIP_VISITOR_CAPTURES ?? "")
  .split(";")
  .filter(Boolean)) {
  test("visitor replay " + path, () => {
    const { abi, frames } = corpus(path);
    const schema = ABI.from(abi);
    let actions = 0;
    for (let i = 0; i < frames.length; i += 16) {
      const batch = frames.slice(i, i + 16);
      const results = run(batch);
      assert.equal(results.length, batch.length);
      for (const [j, result] of results.entries()) {
        assert.deepEqual(result, expected(schema, batch[j]));
        actions += result[3].filter((e) => e.length > 1).length;
      }
    }
    console.log(frames.length, "frames,", actions, "primary actions");
  });
}
