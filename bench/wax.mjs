import { mkdirSync, writeFileSync } from "node:fs";
import { capture } from "./capture.mjs";
import { decodeBlock } from "../dist/index.js";
const [url, size = "512", first] = process.argv.slice(2);
const count = Number(size),
  start = first === undefined ? undefined : Number(first);
if (
  !url ||
  !Number.isInteger(count) ||
  count < 1 ||
  count > 1000 ||
  (start !== undefined && (!Number.isInteger(start) || start < 1))
)
  throw Error("Usage: pnpm capture <ws-url> [1-1000 blocks] [first height]");
const chainId =
  "1064487b3cd1a897ce03ae5b6a865651747e2e152090f99c1d19d44e01aea5a4";
const { abi, frames, chain, startBlock, endBlock, bytes } = await capture(
  url,
  count,
  chainId,
  start,
);
const frequencies = new Map();
let previous,
  total = 0,
  inline = 0;
for (const [index, frame] of frames.entries()) {
  const block = decodeBlock(frame);
  if (
    block.block[0] !== startBlock + index ||
    block.lib[0] < block.block[0] ||
    (previous && block.previous?.[1] !== previous)
  )
    throw Error("Unexpected block at index " + index);
  previous = block.block[1];
  for (const tx of block.transactions)
    for (const action of tx.ordered) {
      frequencies.set(
        action.account,
        (frequencies.get(action.account) ?? 0) + 1,
      );
      total++;
      if (action.parent) inline++;
    }
}
const ranked = [...frequencies].sort((a, b) => b[1] - a[1]);
if (!total) throw Error("No actions");
const target = total / 32;
const sparse = [
  ranked.reduce((a, b) =>
    Math.abs(a[1] - target) <= Math.abs(b[1] - target) ? a : b,
  )[0],
];
const dense = [];
let matches = 0;
for (const [account, n] of ranked) {
  dense.push(account);
  matches += n;
  if (matches >= total * 0.75) break;
}
const metadata = { chain, startBlock, endBlock, bytes, inline, total };
const filters = { sparse, dense };
mkdirSync("captures", { recursive: true });
const path = "captures/wax-" + startBlock + "-" + (endBlock - 1) + ".json";
writeFileSync(
  path,
  JSON.stringify({
    metadata,
    filters,
    abi,
    frames: frames.map((f) => f.toString("base64")),
  }),
  { flag: "wx" },
);
console.log({ path, metadata, filters });
