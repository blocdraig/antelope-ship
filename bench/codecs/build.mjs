import { buildSync } from "esbuild";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { buildNative, checkNativePaths } from "../../scripts/native.mjs";
const rev = "89848e4cbba325a5872e9889f9b5fd74bd4781d1";
const repo = "../../target/wharf";
if (
  execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim() !== rev
)
  throw Error("Unexpected WharfKit dev commit");
mkdirSync("target", { recursive: true });
for (const [key, path] of Object.entries({
  release: "node_modules/@wharfkit/antelope",
  dev: repo + "/packages/antelope",
})) {
  buildSync({
    entryPoints: [path + "/src/index.ts"],
    tsconfigRaw: {
      compilerOptions: {
        experimentalDecorators: true,
        useDefineForClassFields: false,
      },
    },
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    outfile: "target/" + key + ".cjs",
    nodePaths: [resolve("node_modules")],
  });
}
buildNative();
checkNativePaths("../../target/abieos.dll");
checkNativePaths("target/release/codec_bench.dll");
copyFileSync("target/release/codec_bench.dll", "target/native.node");
