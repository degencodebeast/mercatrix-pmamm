#!/usr/bin/env node
"use strict";
// One-off: save a few real pm-AMM Market accounts (public devnet data) as test fixtures.
// Usage: node scripts/record-market-fixtures.cjs <pda> [<pda> ...]   (public devnet RPC, no key)
const fs = require("fs");
const path = require("path");

const OUT = path.join(__dirname, "..", "test", "fixtures", "market-accounts.json");

async function main() {
  const pdas = process.argv.slice(2);
  if (pdas.length === 0) throw new Error("give at least one market PDA");
  const r = await fetch("https://api.devnet.solana.com", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts", params: [pdas, { encoding: "base64" }] }),
  });
  const j = await r.json();
  const accounts = j.result.value.map((v, i) => {
    if (!v) throw new Error(`account ${pdas[i]} not found`);
    return { pda: pdas[i], owner: v.owner, dataBase64: v.data[0] };
  });
  fs.writeFileSync(OUT, JSON.stringify({ recordedAt: new Date().toISOString(), accounts }, null, 1) + "\n");
  console.log(`wrote ${accounts.length} accounts to ${path.relative(process.cwd(), OUT)}`);
}
main().catch((e) => { console.error(e.message); process.exit(1); });
