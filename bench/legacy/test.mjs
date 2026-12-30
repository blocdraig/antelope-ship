import test from "node:test";
import assert from "node:assert/strict";
import { corpus } from "../fixture.mjs";
import { check } from "./check.mjs";
const input = corpus();
test("all adapters match the synthetic contract", () => check(input));
test("replay uses the same bytes and filters", async () => {
  const { frames, abi, filters } = input;
  const { writeFileSync, unlinkSync } = await import("node:fs");
  const path = "target/replay-" + process.pid + ".json";
  writeFileSync(
    path,
    JSON.stringify({
      abi,
      filters,
      frames: frames.map((f) => f.toString("base64")),
    }),
  );
  try {
    const replay = corpus(path);
    assert.deepEqual(replay.frames, frames);
    assert.deepEqual(replay.filters, filters);
    await check(replay);
  } finally {
    unlinkSync(path);
  }
});
