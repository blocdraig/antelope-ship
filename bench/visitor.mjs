import { execFileSync } from "node:child_process";
import { corpus } from "./fixture.mjs";

const paths = process.argv.slice(2);
const frames = (paths.length ? paths : [undefined]).flatMap(
  (path) => corpus(path).frames,
);
console.log(paths.length ? "Local replay" : "Synthetic");
execFileSync(
  "cargo",
  [
    "run",
    "--release",
    "--locked",
    "-p",
    "antelope-ship",
    "--example",
    "visitor",
    "--",
    "--bench",
  ],
  {
    input: frames.map((frame) => frame.toString("hex")).join("\n") + "\n",
    stdio: ["pipe", "inherit", "inherit"],
  },
);
