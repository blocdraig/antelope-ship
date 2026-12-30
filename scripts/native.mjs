import { execFileSync } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { parse, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function sourceRoots() {
  const roots = new Set();
  function add(path) {
    const absolute = resolve(path);
    if (absolute === parse(absolute).root) return;
    roots.add(absolute);
    try {
      roots.add(realpathSync.native(absolute));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  add(homedir());
  add(process.env.CARGO_HOME || resolve(homedir(), ".cargo"));
  add(process.env.RUSTUP_HOME || resolve(homedir(), ".rustup"));
  add(fileURLToPath(new URL("../", import.meta.url)));
  return roots;
}

export function buildNative() {
  // Cargo 1.95 consumers must be able to parse the workspace manifest.
  execFileSync(
    "cargo",
    [
      "build",
      "--release",
      "--locked",
      "--config",
      'profile.release.trim-paths="object"',
    ],
    { stdio: "inherit" },
  );
}

// Look for other builders' profiles, including paths from precompiled libraries.
// Match the directory prefix alone so non-ASCII names and spaces work too.
const profilePath =
  /[\\/](?:users|documents and settings|home|root|var[\\/]folders)[\\/]/i;

export function checkNativePaths(file) {
  checkPaths(readFileSync(file), file);
}

export function checkPaths(bytes, file) {
  // A wide string can begin at either byte alignment in a binary.
  if (
    profilePath.test(bytes.toString("latin1")) ||
    profilePath.test(bytes.toString("utf16le")) ||
    profilePath.test(bytes.toString("utf16le", 1))
  ) {
    // Keep the matched path out of CI logs.
    throw Error("Possible personal path embedded in " + file);
  }
  for (const root of sourceRoots()) {
    for (const path of new Set([root, root.replaceAll("\\", "/")])) {
      for (const encoding of ["utf8", "utf16le"]) {
        if (bytes.includes(Buffer.from(path, encoding)))
          throw Error("Local build path embedded in " + file);
      }
    }
  }
}
