import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { corpus } from "../bench/fixture.mjs";
import { checkNativePaths } from "../scripts/native.mjs";

const cwd = mkdtempSync("target/consumer-");
const { version } = createRequire(import.meta.url)("../package.json");
const registry = process.argv.includes("--registry-pack");
const target =
  process.platform +
  "-" +
  process.arch +
  (process.platform === "linux" ? "-gnu" : "");
const packages = registry
  ? `../registry/antelope-ship-${version}.tgz ../registry/blocdraig-antelope-ship-${target}-${version}.tgz`
  : `../antelope-ship-${version}.tgz`;
writeFileSync(
  resolve(cwd, "package.json"),
  JSON.stringify({ name: "ship-consumer", private: true }),
);
writeFileSync(resolve(cwd, "frame.bin"), corpus().frames[0]);
execFileSync(`npm install --no-audit --no-fund --ignore-scripts ${packages}`, {
  cwd,
  shell: true,
  stdio: "inherit",
});
const installed = resolve(cwd, "node_modules/antelope-ship");
assert.match(
  readFileSync(resolve(installed, "README.md"), "utf8"),
  /github\.com\/blocdraig\/antelope-ship\/blob\/main\/docs\/node\.md/,
);
const nativePackage = "@blocdraig/antelope-ship-" + target;
const nativeDir = registry
  ? resolve(cwd, "node_modules", nativePackage)
  : installed;
checkNativePaths(resolve(nativeDir, "ship.node"));
if (registry) {
  const manifest = JSON.parse(
    readFileSync(resolve(installed, "package.json"), "utf8"),
  );
  assert.equal(manifest.optionalDependencies[nativePackage], version);
  assert.equal(Object.keys(manifest.optionalDependencies).length, 5);
  assert.equal(existsSync(resolve(installed, "ship.node")), false);
}
assert.equal(
  JSON.parse(readFileSync(resolve(installed, "package.json"), "utf8")).license,
  "MIT",
);
assert.deepEqual(
  readFileSync(resolve(installed, "LICENSE")),
  readFileSync("LICENSE"),
);
writeFileSync(
  resolve(cwd, "consumer.ts"),
  `
import { decodeBlock, streamBlocks, createAbiDecoder } from "antelope-ship";
const block = decodeBlock(new Uint8Array(), {accounts:["test"]});
const decode = createAbiDecoder({game:"{}"}, {backend:"auto", onFallback(event) {
  const stage: "setup" | "decode" = event.stage;
  console.log(stage, event.rustError.message);
}});
decode(block.transactions[0].roots[0]);
streamBlocks({url:"ws://localhost", startBlock:1});
`,
);
execFileSync(
  process.execPath,
  [
    resolve("node_modules/typescript/bin/tsc"),
    "--ignoreConfig",
    "--noEmit",
    "--strict",
    "--module",
    "node16",
    "--target",
    "es2022",
    "consumer.ts",
  ],
  { cwd, stdio: "inherit" },
);

if (registry) {
  const hidden = resolve(cwd, "missing-addon");
  renameSync(nativeDir, hidden);
  try {
    execFileSync(
      process.execPath,
      [
        "-e",
        `
      require("node:assert/strict").throws(
        () => require("antelope-ship"), /Reinstall with optional dependencies enabled/
      );
    `,
      ],
      { cwd, stdio: "inherit" },
    );
  } finally {
    renameSync(hidden, nativeDir);
  }
}
execFileSync(
  process.execPath,
  [
    "--input-type=module",
    "-e",
    `
  import assert from "node:assert/strict";
  import { readFileSync } from "node:fs";
  import { createRequire } from "node:module";
  import { streamBlocks, decodeBlock, createAbiDecoder, decodeBatch, AbiProvider, consume } from "antelope-ship";
  const defs = {game:{version:"eosio::abi/1.1",structs:[{name:"row",base:"",fields:[{name:"id",type:"uint64"}]}],actions:[{name:"issue",type:"row",ricardian_contract:""}]}};
  const action = {account:"game",name:"issue",data:"0100000000000000"};
  assert.equal(createAbiDecoder(defs)(action).id,"1");
  assert.equal(String(createAbiDecoder(defs,{backend:"wharfkit"})(action).id),"1");
  const events = [];
  delete defs.game.version;
  const auto = createAbiDecoder(defs,{backend:"auto", onFallback:event=>events.push(event)});
  assert.equal(auto(action).id,1);
  assert.equal(events[0].stage,"setup");
  const frame = readFileSync("frame.bin");
  assert.equal(typeof streamBlocks, "function");assert.equal(typeof consume,"function");assert.equal(typeof AbiProvider,"function");assert.equal((await decodeBatch([frame]))[0].transactions.length,32);
  assert.equal(decodeBlock(frame).transactions.length, 32);
  assert.equal(createRequire(import.meta.url)("antelope-ship").countTransactions(frame), 32);
`,
  ],
  { cwd, stdio: "inherit" },
);
