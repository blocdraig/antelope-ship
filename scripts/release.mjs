import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { checkArchive, checkCommit } from "./privacy.mjs";

const { name, version, license, engines, dependencies } = JSON.parse(
  readFileSync("package.json"),
);
assert.equal(name, "antelope-ship");
assert.match(version, /^\d+\.\d+\.\d+$/);
const metadata = JSON.parse(
  execFileSync("cargo", [
    "metadata",
    "--locked",
    "--no-deps",
    "--format-version",
    "1",
  ]),
);
const crate = metadata.packages.find((p) => p.name === name);
assert.equal(crate.version, version, "Update both npm and Rust versions");
if (process.env.GITHUB_REF_TYPE === "tag")
  assert.equal(process.env.GITHUB_REF_NAME, "v" + version);
checkCommit();

const targets = [
  "linux-x64-gnu",
  "linux-arm64-gnu",
  "darwin-x64",
  "darwin-arm64",
  "win32-x64",
];
const platform =
  process.platform +
  "-" +
  process.arch +
  (process.platform === "linux" ? "-gnu" : "");
const nativeName = (target) => "@blocdraig/" + name + "-" + target;
const nativeFile = (target) =>
  "blocdraig-" + name + "-" + target + "-" + version + ".tgz";
const sdkFile = name + "-" + version + ".tgz";
const out = "target/registry";
mkdirSync(out, { recursive: true });
const common = {
  version,
  license,
  engines,
  repository: { type: "git", url: "git+" + crate.repository + ".git" },
  publishConfig: { access: "public" },
};
const sdk = {
  ...common,
  name,
  description: crate.description,
  main: "./index.js",
  types: "./index.d.ts",
  dependencies,
  optionalDependencies: Object.fromEntries(
    targets.map((t) => [nativeName(t), version]),
  ),
};

function pack(manifest, files, filename) {
  const dir = mkdtempSync("target/pack-");
  for (const file of [...files, "LICENSE"])
    copyFileSync(join("dist", file), join(dir, file));
  const readme =
    manifest.name === name
      ? readFileSync("dist/README.md", "utf8")
          .replace(" No registry release yet.", "")
          .replace(
            /Build from the repository root[^]*?(?=### Read the latest)/,
            "Install with `npm install antelope-ship` on Node.js 22.12 or newer. Keep optional dependencies enabled for the native addon.\n\n",
          )
      : "# " +
        manifest.name +
        "\n\nPlatform-specific binary for `antelope-ship`. Install the main package with `npm install antelope-ship`.\n";
  writeFileSync(join(dir, "README.md"), readme);
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  execFileSync(
    "npm pack ./" +
      dir +
      " --ignore-scripts --pack-destination " +
      out +
      " --loglevel=error",
    { shell: true, stdio: "inherit" },
  );
  const path = join(out, filename);
  const entries = checkArchive(path);
  assert.deepEqual(
    entries.sort(),
    [...files, "README.md", "LICENSE", "package.json"]
      .map((f) => "package/" + f)
      .sort(),
  );
  execFileSync(
    "npm publish " +
      path +
      " --access public --ignore-scripts --dry-run --loglevel=error",
    { shell: true, stdio: "inherit" },
  );
}

switch (process.argv[2]) {
  case "pack": {
    assert(targets.includes(platform), "Unsupported release host");
    if (process.platform === "linux")
      assert(
        process.report.getReport().header.glibcVersionRuntime,
        "Linux binaries require glibc",
      );
    const modules = [
      "index",
      "native",
      "parallel",
      "worker",
      "consumer",
      "abi",
      "stream",
    ];
    pack(
      sdk,
      modules.flatMap((m) => [m + ".js", m + ".d.ts"]),
      sdkFile,
    );
    pack(
      {
        ...common,
        name: nativeName(platform),
        description: "Native antelope-ship addon for " + platform,
        main: "ship.node",
        os: [process.platform],
        cpu: [process.arch],
        ...(process.platform === "linux" ? { libc: ["glibc"] } : {}),
      },
      ["ship.node"],
      nativeFile(platform),
    );
    break;
  }
  case "crate":
    checkArchive("target/package/" + name + "-" + version + ".crate");
    break;
  case "verify": {
    const expected = [...targets.map(nativeFile), sdkFile];
    assert.deepEqual(
      readdirSync(out)
        .filter((f) => f.endsWith(".tgz"))
        .sort(),
      expected.sort(),
    );
    for (const f of expected) checkArchive(join(out, f));
    break;
  }
  default:
    throw Error("Expected pack, crate or verify");
}
