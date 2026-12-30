import test from "node:test";
import assert from "node:assert/strict";
import { createAbiDecoder } from "../dist/index.js";

function schema(type) {
  return {
    version: "eosio::abi/1.1",
    structs: [{ name: "event", base: "", fields: [{ name: "id", type }] }],
    actions: [{ name: "issue", type: "event", ricardian_contract: "" }],
  };
}
const action = { account: "game", name: "issue", data: "0100000000000000" };

test("native default uses decimal strings and isolates contracts and ABI versions", () => {
  const first = createAbiDecoder({
    game: JSON.stringify(schema("uint64")),
    other: schema("uint8"),
  });
  const second = createAbiDecoder(
    { game: schema("uint8") },
    { backend: "rust" },
  );
  assert.deepEqual(first(action), { id: "1" });
  assert.deepEqual(second({ ...action, data: "FF" }), { id: 255 });
  assert.deepEqual(first({ ...action, account: "other", data: "02" }), {
    id: 2,
  });
  assert.deepEqual(first({ ...action, data: "ff".repeat(8) }), {
    id: "18446744073709551615",
  });
  assert.throws(() => second(action), /Trailing action bytes/);
  assert.deepEqual(first(action), { id: "1" });
});
test("invalid definitions and backend options fail during setup", () => {
  assert.throws(() => createAbiDecoder({ game: "{" }), /Invalid ABI for game/);
  const duplicate = schema("uint8");
  duplicate.actions.push(duplicate.actions[0]);
  assert.throws(() => createAbiDecoder({ game: duplicate }), /Invalid ABI/);
  assert.throws(
    () => createAbiDecoder({}, { backend: "other" }),
    /Unknown ABI backend/,
  );
});
for (const backend of ["rust", "wharfkit", "auto"]) {
  test(
    backend +
      " rejects unknown actions, malformed hex, truncation and trailing bytes",
    () => {
      const decode = createAbiDecoder({ game: schema("uint64") }, { backend });
      assert.throws(() => decode({ ...action, name: "other" }), /Missing ABI/);
      assert.throws(
        () => decode({ ...action, account: "other" }),
        /Missing ABI/,
      );
      for (const data of ["1", "xx", "00 ", "00\u0000"])
        assert.throws(() => decode({ ...action, data }), /Invalid action hex/);
      assert.throws(() => decode({ ...action, data: "01" }));
      assert.throws(
        () => decode({ ...action, data: action.data + "00" }),
        /Trailing action bytes/,
      );
      assert.equal(String(decode(action).id), "1");
    },
  );
}

test("auto retries a lossless time point and returns to Rust on the next action", () => {
  const events = [];
  const def = schema("time_point");
  const decode = createAbiDecoder(
    { game: def },
    { backend: "auto", onFallback: (event) => events.push(event) },
  );
  def.structs[0].fields[0].type = "uint64";
  assert.deepEqual(decode({ ...action, data: "18fcffffffffffff" }), {
    id: "1969-12-31T23:59:59.999",
  });
  assert.equal(events.length, 1);
  const { account, name, stage, rustError } = events[0];
  assert.deepEqual(
    { account, name, stage },
    { account: "game", name: "issue", stage: "decode" },
  );
  assert.match(rustError.message, /time point/);
  assert.deepEqual(decode({ ...action, data: "0000000000000000" }), {
    id: "1970-01-01T00:00:00.000",
  });
  assert.equal(events.length, 1);
});

test("auto isolates partial ABIs, reports each success, and preserves both failures", () => {
  const partial = schema("uint64");
  delete partial.version;
  const events = [];
  const decode = createAbiDecoder(
    { game: JSON.stringify(partial), other: schema("uint64") },
    { backend: "auto", onFallback: (e) => events.push(e) },
  );
  assert.equal(decode({ ...action, account: "other" }).id, "1");
  assert.equal(events.length, 0);
  assert.equal(decode(action).id, 1);
  assert.equal(decode(action).id, 1);
  assert.deepEqual(
    events.map((e) => e.stage),
    ["setup", "setup"],
  );
  assert.throws(
    () => decode({ ...action, data: "01" }),
    (e) => {
      assert(e instanceof AggregateError);
      assert.match(e.message, /game::issue/);
      assert.equal(e.errors.length, 2);
      assert.match(e.errors[0].message, /unsupported abi version/);
      assert.match(e.errors[1].message, /Read past end/);
      return true;
    },
  );
  assert.equal(events.length, 2);
});

test("auto never accepts lossy or noncanonical fallback output", () => {
  for (const [type, data] of [
    ["bool", "02"],
    ["varuint32", "8100"],
    ["time_point", "0100000000000000"],
    ["time_point", "ffffffffffffffff"],
    ["uint64", "010000000000000000"],
    ["uint64", "xz"],
  ]) {
    for (const partial of [false, true]) {
      const def = schema(type);
      if (partial) delete def.version;
      let called = false;
      const decode = createAbiDecoder(
        { game: def },
        {
          backend: "auto",
          onFallback: () => {
            called = true;
          },
        },
      );
      assert.throws(() => decode({ ...action, data }));
      assert.equal(called, false);
    }
  }
});

test("auto rejects broken definitions and does not wrap callback errors", () => {
  const duplicate = schema("uint8");
  duplicate.actions.push(duplicate.actions[0]);
  for (const game of [duplicate, "{"])
    assert.throws(
      () => createAbiDecoder({ game }, { backend: "auto" }),
      /Invalid ABI/,
    );
  const error = new Error("observer failed");
  const partial = schema("uint64");
  delete partial.version;
  const decode = createAbiDecoder(
    { game: partial },
    {
      backend: "auto",
      onFallback: () => {
        throw error;
      },
    },
  );
  assert.throws(
    () => decode(action),
    (e) => e === error,
  );
});
