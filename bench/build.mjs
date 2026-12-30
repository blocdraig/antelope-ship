import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { buildNative, checkNativePaths } from "../scripts/native.mjs";
buildNative();
const lib = {
  win32: "antelope_ship_node.dll",
  linux: "libantelope_ship_node.so",
  darwin: "libantelope_ship_node.dylib",
}[process.platform];
const binary = "target/release/" + lib;
checkNativePaths(binary);
copyFileSync(binary, "dist/ship.node");
// The archive contains the SDK, while the guides live in the source repository.
const readme = readFileSync("README.md", "utf8").replace(
  /\]\(((?:docs\/)?[\w.-]+\.md)\)/g,
  "](https://github.com/blocdraig/antelope-ship/blob/main/$1)",
);
writeFileSync("dist/README.md", readme);
copyFileSync("LICENSE", "dist/LICENSE");
const { name, version, license, engines, dependencies } = JSON.parse(
  readFileSync("package.json", "utf8"),
);
writeFileSync(
  "dist/package.json",
  JSON.stringify(
    {
      name,
      version,
      license,
      private: true,
      engines,
      dependencies,
      os: [process.platform],
      cpu: [process.arch],
      main: "./index.js",
      types: "./index.d.ts",
      files: ["*.js", "*.d.ts", "ship.node"],
    },
    null,
    2,
  ),
);
