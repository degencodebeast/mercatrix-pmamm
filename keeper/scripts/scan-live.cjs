#!/usr/bin/env node
"use strict";
// Live check of /api/scan: node --env-file=.env scripts/scan-live.cjs   (npm run live:scan)
// Runs the handler locally against devnet through RPC_URL + RPC_KEY (or the key mapped by host, as rpc-live does).
// Pass: first call within 20 s, counts.markets > 1000, one or more flagged rows, a valid body, a second call within
// 60 s served from the cache, no key or host in any response. Prints counts, timing and the top 5 flagged rows.
// Never prints a key or a URL.
const http = require("http");
const { createScanHandler } = require("../src/server/scan.cjs");
const { validateScan } = require("../src/scanner.cjs");
const { scanText } = require("../src/secretscan.cjs");

const env = { RPC_URL: process.env.RPC_URL || "", RPC_KEY: process.env.RPC_KEY || "" };
if (!env.RPC_KEY) {
  const helius = /helius/i.test(env.RPC_URL);
  env.RPC_KEY = (helius ? process.env.HELIUS_API_KEY : process.env.ORBITFLARE_LICENSE_KEY) || "";
}
const keys = [env.RPC_KEY, process.env.HELIUS_API_KEY, process.env.ORBITFLARE_LICENSE_KEY].filter(Boolean);
const pct = (m) => `${(m.value * 100).toFixed(1)}%`;

async function main() {
  const server = http.createServer(createScanHandler({ env }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/api/scan`;
  const get = async () => {
    const t0 = Date.now();
    const r = await fetch(url);
    const text = await r.text();
    const hdrs = JSON.stringify([...r.headers]);
    const leaked = [text, hdrs].some((t) => keys.some((k) => scanText(t, k, k).length) || scanText(t, "", "").length > 0);
    let body = null; try { body = JSON.parse(text); } catch {}
    return { status: r.status, ms: Date.now() - t0, cache: r.headers.get("x-scan-cache"), cc: r.headers.get("cache-control"), body, leaked, bytes: text.length };
  };
  const a = await get();
  const b = await get();
  server.close();

  const c = a.body && a.body.counts;
  console.log(`rpc: ${env.RPC_URL ? "configured upstream, public devnet as fallback" : "public devnet only"}`);
  console.log(`call 1: status ${a.status}  ${a.ms} ms  cache ${a.cache}  ${a.bytes} bytes  cache-control ${a.cc}`);
  console.log(`call 2: status ${b.status}  ${b.ms} ms  cache ${b.cache}`);
  if (c) {
    console.log(`counts: ${JSON.stringify(c)}`);
    console.log(`feed: sourcesAgree ${a.body.feed.sourcesAgree}  stale ${a.body.feed.stale}  ${a.body.feed.spot.map((s) => `${s.asset} ${s.source} ${s.price} (${s.ageS} s)`).join("; ")}`);
    console.log("top 5 flagged rows (name | pool | fair | u | gap | left):");
    for (const r of a.body.rows.slice(0, 5)) console.log(`  ${r.name} | ${pct(r.poolPrice)} | ${pct(r.fair)} | ${pct(r.u)} | ${(r.gap.value * 100).toFixed(1)} pts | ${r.secondsLeft} s${r.tradable ? "" : " (not tradable)"}`);
  }
  const problems = a.body ? validateScan(a.body) : ["no body"];
  const checks = {
    "first call within 20 s": a.status === 200 && a.ms <= 20_000,
    "counts.markets > 1000": !!c && c.markets > 1000,
    "at least one flagged row": !!c && c.flagged >= 1,
    "body validates (section 14)": problems.length === 0,
    "second call served from cache": b.status === 200 && b.cache === "hit",
    "no key or host in any response": !a.leaked && !b.leaked,
  };
  for (const [k, ok] of Object.entries(checks)) console.log(`${ok ? "ok  " : "FAIL"} ${k}`);
  const pass = Object.values(checks).every(Boolean);
  console.log(pass ? "PASS" : "FAIL");
  process.exit(pass ? 0 : 1);
}
main().catch(() => { console.log("FAIL (harness error)"); process.exit(1); });
