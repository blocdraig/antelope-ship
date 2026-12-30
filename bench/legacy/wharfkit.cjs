// Load the same WharfKit instance as @atomichub/antelope-ship-utils for ABI identity and the legacy baseline.
const { createRequire } = require("node:module");
module.exports = createRequire(
  require.resolve("@atomichub/antelope-ship-utils"),
)("@wharfkit/antelope");
