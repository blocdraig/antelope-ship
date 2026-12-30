import { execFileSync } from "node:child_process";
import { checkPaths } from "./native.mjs";

const email = /[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,}/i;

export function checkContents(bytes, label) {
  checkPaths(bytes, label);
  for (const [encoding, start] of [
    ["latin1", 0],
    ["utf16le", 0],
    ["utf16le", 1],
  ]) {
    if (email.test(bytes.toString(encoding, start)))
      throw Error("Possible email address in " + label);
  }
}

export function checkCommit() {
  const identities = execFileSync("git", ["log", "-1", "--format=%ae%n%ce"], {
    encoding: "utf8",
  })
    .trim()
    .split(/\r?\n/);
  if (
    identities.length !== 2 ||
    identities.some((id) => !/^[^@\s]+@users\.noreply\.github\.com$/i.test(id))
  )
    throw Error(
      "Release author and committer must use GitHub noreply addresses",
    );
}

export function checkArchive(file) {
  const tar = (...args) =>
    execFileSync("tar", args, { maxBuffer: 32 * 1024 * 1024 });
  const entries = tar("-tf", file).toString().trim().split(/\r?\n/);
  for (const entry of entries) {
    if (
      !/^[\w./-]+$/.test(entry) ||
      entry.startsWith("/") ||
      entry.split("/").includes("..")
    )
      throw Error("Unexpected archive path");
    checkContents(tar("-xOf", file, entry), file);
  }
  console.log("Privacy checks passed for", file);
  return entries;
}
