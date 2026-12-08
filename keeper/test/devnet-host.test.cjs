"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { isDevnetHttps } = require("../src/server/_lib/devnet-host.cjs");
const { loadCfg } = require("../src/server/_lib/upstream.cjs");

const HOSTS = [
  "devnet.helius-rpc.com", "devnet.rpc.orbitflare.com", "api.devnet.solana.com", "mainnet.devnet.evil.test",
  "rpc.helius.xyz", "api.mainnet-beta.solana.com", "solana-devnet.g.alchemy.com",
];

test("devnet-host and upstream loadCfg agree on every host", () => {
  for (const host of HOSTS) {
    const url = `https://${host}/`;
    let accepted = true;
    try { loadCfg({ RPC_URL: url }); } catch { accepted = false; }
    assert.equal(isDevnetHttps(url), accepted, host);
  }
  assert.equal(isDevnetHttps("http://api.devnet.solana.com"), false);
  assert.throws(() => loadCfg({ RPC_URL: "http://api.devnet.solana.com" }));
});
