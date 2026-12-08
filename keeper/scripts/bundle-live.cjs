#!/usr/bin/env node
"use strict";
// First check for the browser bundle: a fresh burner in headless Chromium gets SOL from /api/sponsor and mUSDC
// from the pm-AMM devnet faucet, reads a pool and does one small swap through /api/rpc. Devnet only.
const http = require("http");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Readable } = require("stream");
const { chromium } = require("playwright");
const { Connection, Keypair, PublicKey } = require("@solana/web3.js");
const { AnchorProvider } = require("@anchor-lang/core");
const { PmAmmClient } = require("@pm-amm/sdk");
const { i80f48ToNumber } = require("@pm-amm/sdk/math");

const FAUCET = "https://pm-amm-devnet.vercel.app/api/faucet";
const PROGRAM_ID = "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y";
const USDC_MINT = "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ";
const SPONSOR_FILE = path.join(os.homedir(), ".config", "solana", "pmamm-sponsor-devnet.json");
const SWAP_RAW = 1_000_000;
const DASHBOARD = path.resolve(__dirname, "..", "..", "dashboard");

process.env.SPONSOR_SECRET_KEY = fs.readFileSync(SPONSOR_FILE, "utf8");
if (!process.env.RPC_KEY) process.env.RPC_KEY = (/helius/i.test(process.env.RPC_URL || "") ? process.env.HELIUS_API_KEY : process.env.ORBITFLARE_LICENSE_KEY) || "";
process.env.VERCEL = "1";

const methods = [];
const wrapRpc = (handler) => async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const buf = Buffer.concat(chunks);
  try { const j = JSON.parse(buf.toString()); for (const c of Array.isArray(j) ? j : [j]) methods.push(c.method); } catch {}
  const replay = Readable.from([buf]);
  replay.method = req.method;
  replay.headers = { ...req.headers, "x-real-ip": "127.0.0.1" };
  return handler(replay, res);
};

async function findOpenMarket() {
  const wallet = { publicKey: Keypair.generate().publicKey, signTransaction: async (t) => t, signAllTransactions: async (t) => t };
  const conn = new Connection("https://api.devnet.solana.com", "confirmed");
  const client = PmAmmClient.fromProvider(new AnchorProvider(conn, wallet, {}), new PublicKey(PROGRAM_ID), new PublicKey(USDC_MINT));
  const now = Math.floor(Date.now() / 1000);
  const all = await client.fetchAllMarkets();
  const open = all.filter((m) => !m.account.resolved && m.account.winningSide === 0 && m.account.endTs.toNumber() > now + 240 && i80f48ToNumber(m.account.lZero) > 0);
  open.sort((a, b) => b.account.endTs.toNumber() - a.account.endTs.toNumber());
  for (const m of open.slice(0, 15)) {
    const need = Math.max(i80f48ToNumber(m.account.reserveYes), i80f48ToNumber(m.account.reserveNo)) / 1e6;
    try {
      const have = (await conn.getTokenAccountBalance(m.account.vault)).value.uiAmount;
      if (have >= need * 0.9 && need >= 5) return m.publicKey.toBase58();
    } catch {}
  }
  return null;
}

function staticHandler(req, res) {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/__blank") { res.setHeader("content-type", "text/html"); return res.end("<!doctype html><title>b</title>"); }
  const file = path.join(DASHBOARD, path.normalize(url.pathname));
  if (!file.startsWith(DASHBOARD) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.statusCode = 404; return res.end("not found"); }
  res.setHeader("content-type", file.endsWith(".js") || file.endsWith(".mjs") ? "text/javascript" : "application/octet-stream");
  res.end(fs.readFileSync(file));
}

async function inPage({ market, faucet, swapRaw }) {
  const out = { steps: [] };
  try { await flow(); } catch (e) { out.steps.push({ name: "error", error: String(e.message).slice(0, 1500), logs: e.logs ? e.logs.slice(-12) : undefined }); }
  return out;

  async function flow() {
  const M = window.Mercatrix;
  const step = (name, data) => out.steps.push({ name, ...data });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const post = async (url, body) => { const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); let j = {}; try { j = await r.json(); } catch {} return { status: r.status, ...j }; };

  localStorage.clear();
  const kp = M.loadOrCreateBurner(localStorage);
  const conn = M.createConnection(location.origin);
  const pubkey = kp.publicKey.toBase58();
  step("burner", { pubkey, hasProcess: typeof process !== "undefined" });

  const sp = await post("/api/sponsor", { pubkey });
  step("sponsor", { status: sp.status, signature: sp.signature, error: sp.error });
  for (let i = 0; i < 20 && (await conn.getBalance(kp.publicKey)) < 40_000_000; i++) await sleep(1000);
  step("sol", { lamports: await conn.getBalance(kp.publicKey) });

  let fc;
  try { fc = await post(faucet, { wallet: pubkey }); } catch (e) { step("faucet-error", { error: String(e.message) }); return; }
  step("faucet", { status: fc.status, signature: fc.signature, error: fc.error });
  if (!fc.signature) return;
  for (let i = 0; i < 30; i++) {
    const st = (await conn.getSignatureStatuses([fc.signature])).value[0];
    if (st && !st.err && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) break;
    await sleep(1000);
  }
  const ata = M.splToken.getAssociatedTokenAddressSync(new M.web3.PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ"), kp.publicKey);
  step("usdc", { ui: (await conn.getTokenAccountBalance(ata)).value.uiAmount });

  const provider = new M.anchor.AnchorProvider(conn, M.burnerWallet(kp), { commitment: "confirmed" });
  const client = M.sdk.PmAmmClient.fromProvider(provider, new M.web3.PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y"), new M.web3.PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ"));
  if (!market) {
    const created = await client.send.createMarket({ name: "mercatrix b1 check", durationSecs: 900, initialPriceBps: 4500, depositUsdc: 20 });
    market = created.marketPda;
    step("createMarket", { market, signature: created.signature, sol: await conn.getBalance(kp.publicKey) });
  }
  const pk = new M.web3.PublicKey(market);
  const m = await client.fetchMarket(pk);
  const n = M.sdkMath.i80f48ToNumber;
  const pool = { reserveYes: n(m.reserveYes), reserveNo: n(m.reserveNo), lZero: n(m.lZero), endTs: m.endTs.toNumber(), lastAccrualTs: m.lastAccrualTs.toNumber(), resolved: m.resolved, winningSide: m.winningSide };
  const now = Math.floor(Date.now() / 1000);
  const q = M.curve.quoteSwap(pool, "usdcToYes", swapRaw, now);
  const minOut = Math.floor(q.out * 0.99);
  step("pool", { market, price: M.curve.price(pool), quoteOut: q.out, minOut });

  const res = await client.send.swap(pk, "usdcToYes", swapRaw, minOut);
  const signature = typeof res === "string" ? res : res?.signature;
  const st = (await conn.getSignatureStatuses([signature])).value[0];
  step("swap", { signature, confirmation: st?.confirmationStatus, err: st?.err ?? null });
  const after = await client.fetchMarket(pk);
  step("price-after", { price: M.curve.price({ ...pool, reserveYes: n(after.reserveYes), reserveNo: n(after.reserveNo), lZero: n(after.lZero), lastAccrualTs: after.lastAccrualTs.toNumber() }) });
  }
}

async function main() {
  const market = await findOpenMarket();
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, "http://x").pathname;
    if (p === "/api/rpc") return wrapRpc(require("../../dashboard/api/rpc.js"))(req, res);
    if (p === "/api/sponsor") return require("../../dashboard/api/sponsor.js")(req, res);
    if (p === "/api/scan") return require("../../dashboard/api/scan.js")(req, res);
    staticHandler(req, res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const hosts = new Set();
  page.on("request", (r) => hosts.add(new URL(r.url()).host === new URL(origin).host ? "local" : new URL(r.url()).host));
  page.on("websocket", (w) => hosts.add(`ws:${new URL(w.url()).host}`));
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
  await page.goto(`${origin}/__blank`);
  await page.addScriptTag({ url: `${origin}/js/keeper.bundle.js` });
  let out;
  try {
    out = await page.evaluate(inPage, { market, faucet: FAUCET, swapRaw: SWAP_RAW });
  } catch (e) {
    out = { steps: [{ name: "page-error", error: String(e.message).slice(0, 400) }] };
  }
  await browser.close();
  server.close();
  for (const s of out.steps) console.log(JSON.stringify(s));
  const counts = {};
  for (const m of methods) counts[m] = (counts[m] || 0) + 1;
  const { ALLOWED } = require("../src/server/rpc.cjs");
  const outside = Object.keys(counts).filter((m) => !ALLOWED.has(m));
  console.log("rpc methods:", JSON.stringify(counts));
  console.log("hosts contacted:", [...hosts].join(", "));
  if (errors.length) console.log("page errors:", JSON.stringify(errors));
  const swap = out.steps.find((s) => s.name === "swap");
  const pass = Boolean(swap && swap.signature && !swap.err && /^(confirmed|finalized)$/.test(swap.confirmation || "")) && outside.length === 0;
  console.log(pass ? "PASS" : "FAIL");
  process.exit(pass ? 0 : 1);
}
main().catch((e) => { console.log("FAIL (harness error)", String(e.message).slice(0, 300)); process.exit(1); });
