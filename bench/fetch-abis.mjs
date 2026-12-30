import { mkdirSync, writeFileSync } from "node:fs";
const rpc = "https://wax.greymass.com/v1/chain/";
async function get(method, body = {}) {
  const res = await fetch(rpc + method, {
    method: "POST",
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw Error(method + " " + res.status);
  return res.json();
}
const { chain_id, head_block_num } = await get("get_info");
if (
  chain_id !==
  "1064487b3cd1a897ce03ae5b6a865651747e2e152090f99c1d19d44e01aea5a4"
)
  throw Error("Unexpected chain");
const definitions = {};
for (const account_name of ["eosio.token", "atomicassets"]) {
  const result = await get("get_abi", { account_name });
  if (result.account_name !== account_name || !result.abi)
    throw Error(account_name);
  definitions[account_name] = result.abi;
}
const metadata = {
  rpc,
  chain_id,
  head_block_num,
  fetched: new Date().toISOString(),
};
mkdirSync("captures", { recursive: true });
writeFileSync("captures/abis.json", JSON.stringify({ metadata, definitions }), {
  flag: "wx",
});
console.log(metadata);
