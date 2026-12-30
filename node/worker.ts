import { parentPort, workerData } from "node:worker_threads";
import { decodeBlock } from "./index.js";
parentPort?.on("message", (bytes) =>
  parentPort!.postMessage(decodeBlock(bytes, workerData)),
);
