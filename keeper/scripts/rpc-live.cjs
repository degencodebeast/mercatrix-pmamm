#!/usr/bin/env node
"use strict";
// Live check of the /api/rpc handler on localhost. Run: node --env-file=.env scripts/rpc-live.cjs
// Needs RPC_URL (devnet) and a key: RPC_KEY, or HELIUS_API_KEY / ORBITFLARE_LICENSE_KEY by host.
// Prints statuses and pass/fail only: never a key, a URL or a response body.
const http = require("http");
const { createRpcHandler } = require("../src/server/rpc.cjs");
const { scanText } = require("../src/secretscan.cjs");

const MARKET = "4eD56pGnyN4o12R6LkFaTKF5xUbxtDQBEweKq8djxeuW";
const env = { RPC_URL: process.env.RPC_URL || "", RPC_KEY: process.env.RPC_KEY || "" };
if (!env.RPC_KEY) {
  const helius = /helius/i.test(env.RPC_URL);
  env.RPC_KEY = (helius ? process.env.HELIUS_API_KEY : process.env.ORBITFLARE_LICENSE_KEY) || "";
}
const keys = [env.RPC_KEY, process.env.HELIUS_API_KEY, process.env.ORBITFLARE_LICENSE_KEY].filter(Boolean);

async function main() {
  const server = http.createServer(createRpcHandler({ env }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/api/rpc`;
  const call = async (method, params = []) => {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const text = await r.text();
    const hdrs = JSON.stringify([...r.headers]);
    const leaked = keys.some((k) => scanText(text, k, k).length || scanText(hdrs, k, k).length) || scanText(text, "", "").length > 0 || scanText(hdrs, "", "").length > 0;
    let json = null; try { json = JSON.parse(text); } catch {}
    return { method, status: r.status, fallback: r.headers.get("x-rpc-fallback") === "1", json, leaked };
  };
  const results = [
    await call("getSlot"),
    await call("getAccountInfo", [MARKET, { encoding: "base64" }]),
    await call("getProgramAccounts", [MARKET]),
  ];
  server.close();
  const [slot, acct, gpa] = results;
  const pass = slot.status === 200 && typeof slot.json?.result === "number"
    && acct.status === 200 && acct.json?.result?.value?.data
    && gpa.status === 403 && results.every((r) => !r.leaked);
  for (const r of results) console.log(`${r.method.padEnd(20)} status ${r.status}  fallback ${r.fallback ? "yes" : "no"}  key/host leak ${r.leaked ? "YES" : "no"}`);
  console.log(pass ? "PASS" : "FAIL");
  process.exit(pass ? 0 : 1);
}
main().catch(() => { console.log("FAIL (harness error)"); process.exit(1); });
