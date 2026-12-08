#!/usr/bin/env node
"use strict";
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { createSponsorHandler } = require("../src/server/sponsor.cjs");
const { FALLBACK_URL, loadCfg, upstream, post } = require("../src/server/_lib/upstream.cjs");
const { b58encode, b58decode, ataAddress, MUSDC_MINT } = require("../src/server/_lib/solana.cjs");

const SPONSOR_FILE = path.join(os.homedir(), ".config", "solana", "pmamm-sponsor-devnet.json");
const env = { RPC_URL: process.env.RPC_URL || "", RPC_KEY: process.env.RPC_KEY || "", SPONSOR_SECRET_KEY: fs.readFileSync(SPONSOR_FILE, "utf8") };
if (!env.RPC_KEY) env.RPC_KEY = (/helius/i.test(env.RPC_URL) ? process.env.HELIUS_API_KEY : process.env.ORBITFLARE_LICENSE_KEY) || "";

const up = upstream(loadCfg(env));

async function main() {
  const { privateKey } = crypto.generateKeyPairSync("ed25519");
  const burner = b58encode(Buffer.from(privateKey.export({ format: "jwk" }).x, "base64url"));
  const server = http.createServer(createSponsorHandler({ env }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/api/sponsor`;
  const ask = async () => {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ pubkey: burner }) });
    let j = {}; try { j = JSON.parse(await r.text()); } catch {}
    return { status: r.status, signature: j.signature, musdc: j.musdc, error: j.error };
  };
  const first = await ask();
  const rpc = async (method, params) => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
    const r = await post(fetch, up ? up.url : FALLBACK_URL, up ? up.headers : { "content-type": "application/json" }, body, 8000);
    try { return JSON.parse(r.text).result; } catch { return null; }
  };
  const burnerAta = b58encode(ataAddress(b58decode(burner), b58decode(MUSDC_MINT)));
  let lamports = null, units = null;
  for (let i = 0; i < 15 && !(lamports === 50_000_000 && units === 10_000_000); i++) {
    lamports = (await rpc("getBalance", [burner, { commitment: "confirmed" }]))?.value ?? null;
    const t = await rpc("getTokenAccountBalance", [burnerAta, { commitment: "confirmed" }]);
    units = t ? Number(t.value.amount) : null;
    if (!(lamports === 50_000_000 && units === 10_000_000)) await new Promise((r2) => setTimeout(r2, 1000));
  }
  const second = await ask();
  server.close();
  const pass = first.status === 200 && typeof first.signature === "string" && lamports === 50_000_000 && units === 10_000_000 && first.musdc === 10 && second.status === 409 && !second.signature;
  console.log(`first   status ${first.status}  signature ${first.signature || "none"}${first.error ? `  error ${first.error}` : ""}`);
  console.log(`balance ${lamports === null ? "unknown" : lamports / 1e9} SOL`);
  console.log(`mUSDC   ${units === null ? "unknown" : units / 1e6} (response musdc ${first.musdc})`);
  console.log(`second  status ${second.status}  ${second.error || "no error"}`);
  console.log(pass ? "PASS" : "FAIL");
  process.exit(pass ? 0 : 1);
}
main().catch(() => { console.log("FAIL (harness error)"); process.exit(1); });
