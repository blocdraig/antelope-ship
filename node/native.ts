// Local bundles carry the addon directly. Registry installs use an exact-version
// optional dependency selected by npm for this operating system and CPU.
const { optionalDependencies } = require("./package.json");
let addon = "./ship.node";
if (optionalDependencies) {
  const { platform, arch } = process;
  const target =
    platform === "linux"
      ? `linux-${arch}-${hasGlibc() ? "gnu" : "musl"}`
      : `${platform}-${arch}`;
  addon = `@blocdraig/antelope-ship-${target}`;
  if (!Object.hasOwn(optionalDependencies, addon))
    throw new Error(
      `No antelope-ship binary for ${target}. Build from source.`,
    );
  try {
    require.resolve(addon);
  } catch (cause) {
    throw new Error(
      `Missing ${addon}. Reinstall with optional dependencies enabled.`,
      { cause },
    );
  }
}
export = require(addon);

function hasGlibc() {
  const report = process.report.getReport() as {
    header: { glibcVersionRuntime?: string };
  };
  return Boolean(report.header.glibcVersionRuntime);
}
