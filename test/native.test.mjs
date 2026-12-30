import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkNativePaths } from "../scripts/native.mjs";
import { checkContents } from "../scripts/privacy.mjs";

test("release checks redact email matches in text and unaligned binary data", () => {
  const address = ["example+release", "example.invalid"].join("@");
  for (const encoding of ["utf8", "utf16le"]) {
    for (const offset of [0, 1]) {
      const bytes = Buffer.concat([
        Buffer.alloc(offset),
        Buffer.from(address, encoding),
      ]);
      assert.throws(() => checkContents(bytes, "fixture"), {
        message: "Possible email address in fixture",
      });
    }
  }
  checkContents(
    Buffer.from("@blocdraig/antelope-ship-linux-x64-gnu"),
    "fixture",
  );
});

test("binary checks reject foreign profile paths without logging them", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ship-paths-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "sample.node");
  for (const path of [
    "D:\\USERS\\Example Name\\source.rs",
    "C:/Documents and Settings/Example/project",
    "/Users/Example/.cargo/lib.rs",
    "/home/Exämple/src",
    "/root/.rustup/toolchains",
    "/private/var/folders/xx/tmp/build",
  ]) {
    for (const encoding of ["utf8", "utf16le"]) {
      for (const offset of [2, 3]) {
        writeFileSync(
          file,
          Buffer.concat([Buffer.alloc(offset), Buffer.from(path, encoding)]),
        );
        assert.throws(() => checkNativePaths(file), {
          message: "Possible personal path embedded in " + file,
        });
      }
    }
  }
  writeFileSync(file, join(process.cwd(), "src", "lib.rs"));
  assert.throws(() => checkNativePaths(file), /path embedded in/);
  writeFileSync(file, "src/lib.rs crate-1.0.0/src/lib.rs");
  checkNativePaths(file);
});
