// Keep the IDs in saved reports stable across display name changes.
const packages = {
  wax: "@waxio/eosio-statereceiver",
  atomic: "@atomichub/antelope-ship-utils",
  sdk: "antelope-ship",
  rust: "antelope-ship",
  "rust-eosjs": "antelope-ship + eosjs",
};

export function packageLabel(key) {
  const [id, ...settings] = key.split("/");
  const workers = /^atomic-(\d+)$/.exec(id);
  const name = workers
    ? packages.atomic + " (workers=" + workers[1] + ")"
    : (packages[id] ?? id);
  return [name, ...settings].join(" / ");
}
