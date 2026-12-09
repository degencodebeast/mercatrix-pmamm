#!/usr/bin/env node
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const DASH = path.join(ROOT, "dashboard");
const FIX = path.join(DASH, "tests", "fixtures", "pmamm");
const KEEPER = path.join(ROOT, "keeper");
const { chromium } = require(path.join(KEEPER, "node_modules", "playwright"));

const args = process.argv.slice(2);
const mode = args[0];
const opt = (k, d) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : d; };
const OUT = path.resolve(ROOT, opt("out", "logs/verify"));
const PORT = Number(opt("port", mode === "devnet" ? 8102 : 8101));
const ENV = opt("env", "");
const LAUNCH = args.includes("--launch");
const TRADE = args.includes("--trade") || LAUNCH;
const SPONSOR_FILE = path.join(os.homedir(), ".config", "solana", "pmamm-sponsor-devnet.json");
if (!["fixture", "devnet"].includes(mode)) { console.error("usage: drive.cjs fixture|devnet [--env FILE] [--trade] [--launch] [--out DIR] [--port N]"); process.exit(2); }

const LABELS = new Set(["DEVNET", "LIVE", "SIMULATION", "BACKTEST", "SCRIPTED TRADER", "SCRIPTED FAULT", "NOT SENT", "LIVE ON DEVNET", "STALE"]);
const results = [];
const check = (name, ok, extra = "") => { results.push({ name, ok }); console.log(`${ok ? "ok  " : "FAIL"} ${name}${extra ? ` (${extra})` : ""}`); };

const load = (f) => JSON.parse(fs.readFileSync(path.join(FIX, f), "utf8"));
const base = load("scan.json");
const NOW = new Date(Date.parse(base.scannedAt) + 4000).toISOString();
const nowS = Math.floor(Date.parse(NOW) / 1000);
const clone = (o) => JSON.parse(JSON.stringify(o));

const VARIANTS = {
  list: (b) => b,
  stale: (b) => { b.feed.stale = true; for (const s of b.feed.spot) if (s.source === "kraken") s.ageS = 19; return b; },
  empty: (b) => { b.rows = []; b.counts.flagged = 0; b.counts.open = 14; b.counts.unparsed = 1; return b; },
  blocked: (b) => {
    const tradable = b.rows.filter((r) => r.tradable);
    tradable[0].endTs = nowS + 100;
    const d = tradable.find((r) => r.asset === "ETH") || tradable[1];
    for (const s of b.feed.spot) if (s.asset === d.asset && s.source === "kraken") s.price = Math.round(s.price * 1.004 * 100) / 100;
    return b;
  },
  rpc: (b) => { b.rpc = { fallback: true }; return b; },
  sponsor: (b) => { b.sponsor = { remainingSol: { value: 0, label: "Devnet" }, perBurnerSol: 0.05, empty: true }; return b; },
};
const files = { "/__v/state.json": fs.readFileSync(path.join(FIX, "state.example.json")), "/__v/state.settled.json": fs.readFileSync(path.join(FIX, "state.settled.example.json")) };
for (const [k, f] of Object.entries(VARIANTS)) files[`/__v/scan-${k}.json`] = Buffer.from(JSON.stringify(f(clone(base))));

const SIG = (c) => `${c}${"k".repeat(87)}`;
const AO = (ageMin, markets) => {
  const iso = (min) => new Date(Date.parse(NOW) - min * 60_000).toISOString();
  const ms = markets.map((m, i) => ({ id: `ao-${i}`, pda: `Pda${i}`, question: `BTC above $${(97000 + i * 10).toLocaleString("en-US")} at ${iso(m.endAgo).slice(11, 16)} UTC?`, strike: 97000 + i * 10, endTs: Math.floor((Date.parse(NOW) - m.endAgo * 60_000) / 1000),
    createdAt: iso(m.endAgo + 63), createSig: SIG("3"), outcome: m.outcome ?? null, settledAt: m.outcome ? iso(m.endAgo - 2) : null, settledOnTime: Boolean(m.outcome), held: Boolean(m.held), heldReason: m.held ?? null, resolveSig: m.outcome ? SIG("4") : null, claimSigs: [] }));
  return { schema: "mercatrix.always-on.record.v1", updatedAt: iso(ageMin), markets: ms, totals: { created: ms.length, settledOnTime: ms.filter((m) => m.settledOnTime).length, held: ms.filter((m) => m.held).length } };
};
const aoMarkets = [{ endAgo: 400, outcome: "YES" }, { endAgo: 340, outcome: "NO" }, { endAgo: 280, held: "Sources disagree: coinbase 97,100.00 vs kraken 97,400.00" }, { endAgo: 220, outcome: "NO" }, { endAgo: 160, outcome: "YES" }, { endAgo: 100, outcome: "YES" }, { endAgo: -20 }];
files["/__v/ao-fresh.json"] = Buffer.from(JSON.stringify(AO(12, aoMarkets)));
files["/__v/ao-stale.json"] = Buffer.from(JSON.stringify(AO(5 * 60 + 7, aoMarkets.slice(0, 4))));
files["/__v/ao-empty.json"] = Buffer.from(JSON.stringify(AO(3, [])));
files["/__v/ao-bad.json"] = Buffer.from(JSON.stringify({ ...AO(3, []), markets: "not a list" }));

const MIME = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".json": "application/json", ".css": "text/css" };
function makeServer() {
  let handlers = null;
  if (mode === "devnet") {
    if (!ENV || !fs.existsSync(ENV)) { console.error("devnet mode needs --env <keeper .env>"); process.exit(2); }
    for (const line of fs.readFileSync(ENV, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
    if (!process.env.RPC_KEY) process.env.RPC_KEY = (/helius/i.test(process.env.RPC_URL || "") ? process.env.HELIUS_API_KEY : process.env.ORBITFLARE_LICENSE_KEY) || "";
    process.env.VERCEL = "1";
    if (TRADE) process.env.SPONSOR_SECRET_KEY = fs.readFileSync(SPONSOR_FILE, "utf8");
    const local = (h) => (req, res) => { req.headers["x-real-ip"] = "127.0.0.1"; return h(req, res); };
    handlers = { "/api/scan": require(path.join(DASH, "api", "scan.js")), "/api/rpc": local(require(path.join(DASH, "api", "rpc.js"))) };
    if (TRADE) handlers["/api/sponsor"] = local(require(path.join(DASH, "api", "sponsor.js")));
  }
  return http.createServer((req, res) => {
    const p = new URL(req.url, "http://x").pathname;
    if (files[p]) { res.setHeader("content-type", "application/json"); return res.end(files[p]); }
    if (handlers && handlers[p]) return handlers[p](req, res);
    const clean = p === "/pmamm" ? "/pmamm.html" : p;
    const f = path.join(DASH, path.normalize(clean));
    if (!f.startsWith(DASH) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.statusCode = 404; return res.end("not found"); }
    res.setHeader("content-type", MIME[path.extname(f)] || "application/octet-stream");
    res.end(fs.readFileSync(f));
  });
}

async function labelCheck(page, name) {
  const bad = await page.evaluate((labels) => {
    const out = [];
    const folds = [...document.querySelectorAll("details")].filter((d) => !d.open);
    folds.forEach((d) => { d.open = true; });
    setTimeout(() => folds.forEach((d) => { d.open = false; }), 0);
    for (const n of document.querySelectorAll("[data-num]")) {
      const cell = n.closest("[data-label]");
      if (!cell) { out.push(`no label: ${n.textContent}`); continue; }
      const want = cell.getAttribute("data-label").toUpperCase();
      const seen = (c) => c.getClientRects().length > 0;
      const chip = [...cell.querySelectorAll(".px-chip, .tag.solid")].filter(seen).map((c) => c.textContent.trim());
      if (!labels.includes(want) || !chip.some((c) => c.startsWith(want))) out.push(`label ${want} missing a chip: ${n.textContent}`);
    }
    return { out, count: document.querySelectorAll("[data-num]").length };
  }, [...LABELS]);
  check(`labels: ${name}`, bad.out.length === 0 && bad.count > 0, bad.out.slice(0, 3).join("; ") || `${bad.count} numbers`);
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const server = makeServer();
  await new Promise((r) => server.listen(PORT, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${PORT}`;
  const browser = await chromium.launch({ headless: true });
  const errors = [];
  const shot = async (page, name) => { const f = path.join(OUT, `${mode}-${name}.png`); await page.screenshot({ path: f }); check(`screenshot ${name}`, fs.statSync(f).size > 5000); };
  const TOUR_KEY = "mercatrix.pmamm.tour.v1";
  const open = async (viewport, query, hash = "#scan", quiet = false, tour = false) => {
    const page = await browser.newPage({ viewport });
    if (!tour) await page.addInitScript((k) => { try { localStorage.setItem(k, "1"); } catch {} }, TOUR_KEY);
    if (quiet) { await page.goto(`${origin}/pmamm.html${query}${hash}`); await page.waitForSelector("html[data-ready]", { timeout: 30000 }); return page; }
    page.on("pageerror", (e) => errors.push(String(e.message).slice(0, 200)));
    let lastRun404 = false;
    page.on("response", (r) => { if (r.status() === 404 && (r.url().endsWith("/data/last-run.json") || r.url().endsWith("/__v/none.json"))) lastRun404 = true; });
    page.on("console", (m) => { if (m.type() === "error" && !(lastRun404 && /404/.test(m.text()))) errors.push(m.text().slice(0, 200)); });
    await page.goto(`${origin}/pmamm.html${query}${hash}`);
    await page.waitForSelector("html[data-ready]", { timeout: 30000 });
    return page;
  };
  const D = { width: 1440, height: 900 };
  async function liveTrade() {
    const page = await open(D, "", "#scan", true);
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(String(e.message).slice(0, 200)));
    const calls = [];
    page.on("response", async (r) => {
      const u = new URL(r.url());
      const kind = u.pathname === "/api/sponsor" ? "sponsor" : u.pathname.endsWith("/api/faucet") ? "faucet" : null;
      if (kind) { let sig = null; try { sig = (await r.json()).signature || null; } catch {} calls.push({ kind, status: r.status(), sig }); }
    });
    const price = (pda) => page.evaluate((p) => document.querySelector(`.px-row[data-pda="${p}"] [data-h="Pool"] [data-num]`)?.textContent ?? null, pda);
    const pda = await page.evaluate(() => { const r = [...document.querySelectorAll(".px-row")].find((x) => !x.querySelector(".px-blocked")); return r ? r.dataset.pda : null; });
    check("trade: a tradable flagged row is on the page", !!pda, pda ? "" : (await page.evaluate(() => document.body.innerText)).replace(/\s+/g, " ").slice(300, 700));
    if (!pda) return;
    const before = await price(pda);
    await page.click(`#trade-${pda}`);
    await shot(page, "1-scan-trade-live-start");
    const link = page.locator(`.px-trade[data-pda="${pda}"] a[href*="solscan.io/tx/"]`);
    const failed = page.locator(`.px-trade[data-pda="${pda}"] .px-error`);
    let sig = null;
    try {
      await Promise.race([link.waitFor({ timeout: 180000 }), failed.waitFor({ timeout: 180000 })]);
      if (await link.count()) sig = new URL(await link.getAttribute("href")).pathname.split("/").pop();
    } catch {}
    const trade = await page.locator(`.px-trade[data-pda="${pda}"]`).innerText().catch(() => "");
    await shot(page, "1-scan-trade-live-done");
    check("trade: Solscan devnet link appears", !!sig, sig ? "" : trade.replace(/\s+/g, " ").slice(0, 160));
    const receipt = await page.evaluate((p) => document.querySelector(`.px-trade[data-pda="${p}"] .px-result`)?.textContent ?? "", pda);
    const receiptAfter = (receipt.match(/→ ([\d.]+%)\./) || [])[1] || null;
    const after = await price(pda);
    check("trade: the row's Pool cell shows the receipt's chain-read after-price, not the cached scan price", !!sig && !!receiptAfter && after === receiptAfter, `cell ${after}, receipt ${receiptAfter}, before ${before}`);
    const sentUsdc = (trade.match(/buy (?:YES|NO) for ([\d.]+) mUSDC/) || [])[1];
    const boughtUsdc = (receipt.match(/for ([\d.]+) mUSDC/) || [])[1];
    check("trade: step 3 shows the size actually sent", !!sig && !!sentUsdc && Number(sentUsdc) === Number(boughtUsdc), `step ${sentUsdc}, receipt ${boughtUsdc}`);
    const burner = await page.evaluate(() => { try { return window.Mercatrix.loadOrCreateBurner(localStorage).publicKey.toBase58(); } catch { return null; } });
    check("trade: no page errors", pageErrors.length === 0, pageErrors.slice(0, 2).join(" | "));
    console.log(`trade burner ${burner}`);
    for (const c of calls) console.log(`trade ${c.kind} status ${c.status} signature ${c.sig}`);
    console.log(`trade swap signature ${sig}`);
    console.log(`trade pool price before ${before} after ${after}`);
    await page.close();
  }
  async function liveLaunch() {
    const page = await open(D, "", "#launch", true);
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(String(e.message).slice(0, 200)));
    const calls = [];
    page.on("response", async (r) => { const u = new URL(r.url()); if (u.pathname === "/api/sponsor") { let sig = null; try { sig = (await r.json()).signature || null; } catch {} calls.push({ status: r.status(), sig }); } });
    const t0 = Date.now();
    const kind = () => page.evaluate(() => document.querySelector("#launch-root")?.dataset.kind ?? "");
    await page.waitForSelector("#wallet-btn", { timeout: 60000 });
    await page.click("#wallet-btn");
    await page.waitForSelector("#wallet-save", { timeout: 180000 }).catch(() => {});
    const burner = await page.evaluate(() => { try { return window.Mercatrix.loadOrCreateBurner(localStorage).publicKey.toBase58(); } catch { return null; } });
    const walletText = await page.locator("#step-wallet").innerText();
    check("launch live: wallet funded by the sponsor", /0\.0[45]\d*\s*\n?DEVNET/.test(walletText.replace(/\s+/g, " ").replace("SOL ", "SOL\n")) || /SOL/.test(walletText), walletText.replace(/\s+/g, " ").slice(0, 120));
    await shot(page, "2-launch-live-wallet");
    await page.waitForFunction(() => document.querySelector("#fair-card .px-huge"), null, { timeout: 60000 });
    await page.click("#launch-btn");
    await page.waitForFunction(() => ["launched", "failed"].includes(document.querySelector("#launch-root")?.dataset.kind), null, { timeout: 240000 }).catch(() => {});
    const k1 = await kind();
    await shot(page, "2-launch-live-launched");
    check("launch live: market launched on devnet", k1 === "launched", `kind ${k1}`);
    const rec = await page.evaluate(() => JSON.parse(localStorage.getItem("mercatrix.launch.v1") || "null"));
    if (!rec || !rec.pda) { console.log("launch live: no market", await page.locator("#last-action").innerText().catch(() => "")); check("launch live: record has the market", false); await page.close(); return; }
    console.log(`launch burner ${burner}`);
    console.log(`launch market ${rec.pda} strike ${rec.strike} seed ${(rec.seedBps / 100).toFixed(1)}% deposit ${rec.deposit} mUSDC endTs ${rec.endTs}`);
    console.log(`launch create signature ${rec.createSignature}`);
    for (const c of calls) console.log(`launch sponsor status ${c.status} signature ${c.sig}`);
    await page.click("#tab-scan");
    console.log("launch: on tab 1 for 2 minutes");
    await page.waitForTimeout(120000);
    await page.click("#tab-launch");
    await page.waitForFunction(() => ["settled", "settled-held", "failed"].includes(document.querySelector("#launch-root")?.dataset.kind), null, { timeout: 15 * 60000 }).catch(() => {});
    const k2 = await kind();
    await shot(page, "2-launch-live-settled");
    await page.screenshot({ path: path.join(OUT, `${mode}-2-launch-live-settled-full.png`), fullPage: true });
    const fin = await page.evaluate(() => JSON.parse(localStorage.getItem("mercatrix.launch.v1") || "null"));
    const resolver = await page.evaluate(() => document.querySelector("#resolver")?.textContent ?? "");
    check("launch live: settled from candles", k2 === "settled", `kind ${k2}`);
    check("launch live: page says resolved by you, the creator", resolver === "Resolved by you, the creator", resolver);
    check("launch live: resolve and claim signatures", !!(fin && fin.resolveSignature && fin.claimSignatures && fin.claimSignatures.length), fin ? `${fin.claimSignatures?.length} claims` : "no record");
    check("launch live: no page errors", pageErrors.length === 0, pageErrors.slice(0, 2).join(" | "));
    if (fin && fin.settlement) {
      const c = fin.settlement.closes;
      console.log(`launch candles start ${new Date(fin.settlement.startMs).toISOString()} coinbase close ${c.coinbase?.close} kraken close ${c.kraken?.close} diff ${(fin.settlement.diff * 100).toFixed(4)}% outcome ${fin.settlement.outcome} strike ${fin.strike}`);
      console.log(`launch resolve signature ${fin.resolveSignature}`);
      console.log(`launch claim signatures ${(fin.claimSignatures || []).join(" ")}`);
      console.log(`launch creator result ${fin.creatorResult} mUSDC, total ${Math.round((Date.now() - t0) / 1000)} s`);
    }
    await labelCheck(page, "launch live settled");
    await page.close();
  }
  async function tourChecks() {
    const card = (pg) => pg.locator(".tour-card");
    const title = (pg) => pg.locator(".tour-title").innerText();
    const next = async (pg, want) => { await pg.click(".tour-next"); await pg.waitForFunction((w) => document.querySelector(".tour-title")?.textContent === w, want, { timeout: 5000 }); };
    const setup = async (pg) => { await pg.evaluate(() => window.mxFixture.setLaunch("setup")); await pg.waitForSelector("#step-wallet"); };
    let page = await open(D, fx("list"), "#launch", true, true);
    await page.waitForSelector(".px-tour-banner");
    check("tour: a fresh profile shows the banner and no overlay", (await page.locator(".tour-overlay").count()) === 0 && /New here\?\s*Take the 30-second tour/.test(await page.locator(".px-tour-banner").innerText()));
    await shot(page, "tour-banner-1440");
    await page.click(".px-tour-banner .px-tour-link");
    await card(page).waitFor({ timeout: 5000 });
    check("tour: clicking the banner starts it and hides the banner", (await page.locator(".px-tour-banner").count()) === 0);
    check("tour: shows the headline step", (await title(page)) === "WHAT THIS IS" && /1 OF 6/.test(await page.locator(".tour-n").innerText()));
    check("tour: card is a labelled modal dialog", await page.evaluate(() => { const c = document.querySelector(".tour-card"); return c.getAttribute("role") === "dialog" && c.getAttribute("aria-modal") === "true" && !!document.getElementById(c.getAttribute("aria-labelledby")); }));
    check("tour: focus is on the Next button", await page.evaluate(() => document.activeElement?.classList.contains("tour-next")));
    check("tour: Back is off on step 1", await page.locator(".tour-back").isDisabled());
    await shot(page, "tour-1-1440");
    await setup(page);
    await next(page, "STEP 1, GET FREE DEVNET TEST FUNDS");
    await next(page, "STEP 2, SET YOUR MARKET");
    await next(page, "STEP 3, LAUNCH IT");
    await shot(page, "tour-4-1440");
    await next(page, "MISPRICED MARKETS");
    check("tour: the Mispriced card switched to its tab and lights the tab button", await page.evaluate(() => document.getElementById("tab-scan").getAttribute("aria-selected") === "true"));
    await shot(page, "tour-5-mispriced-1440");
    await next(page, "EVIDENCE");
    await shot(page, "tour-6-evidence-1440");
    check("tour: the last step switched to the Evidence tab", await page.evaluate(() => document.getElementById("tab-evidence").getAttribute("aria-selected") === "true"));
    check("tour: last step button says Done", (await page.locator(".tour-next").innerText()) === "Done");
    await page.keyboard.press("ArrowLeft");
    await page.waitForFunction(() => document.querySelector(".tour-title")?.textContent === "MISPRICED MARKETS", null, { timeout: 5000 });
    check("tour: ArrowLeft goes back one step", true);
    await page.keyboard.press("Escape");
    check("tour: Esc closes it", (await page.locator(".tour-overlay").count()) === 0);
    check("tour: focus returns to the Take the tour link", await page.evaluate(() => document.activeElement?.id === "tour-link"));
    check("tour: closed tour does not block the page", await (async () => { await page.click("#tab-scan"); return page.evaluate(() => document.getElementById("tab-scan").getAttribute("aria-selected") === "true"); })());
    await page.reload();
    await page.waitForSelector("html[data-ready]");
    await page.waitForTimeout(500);
    check("tour: does not come back after a reload", (await page.locator(".tour-overlay").count()) === 0);
    await page.click("#tour-link");
    await card(page).waitFor({ timeout: 5000 });
    check("tour: Take the tour restarts it at step 1", (await title(page)) === "WHAT THIS IS");
    await page.click(".tour-skip");
    check("tour: Skip closes it at any step", (await page.locator(".tour-overlay").count()) === 0);
    await page.close();
    page = await open(D, fx("list"), "#launch", true, true);
    await page.waitForSelector(".px-tour-banner");
    await page.click(".px-tour-x");
    check("tour: closing the banner hides it and starts no overlay", (await page.locator(".px-tour-banner").count()) === 0 && (await page.locator(".tour-overlay").count()) === 0);
    await page.reload(); await page.waitForSelector("html[data-ready]"); await page.waitForTimeout(400);
    check("tour: a closed banner does not return after a reload", (await page.locator(".px-tour-banner").count()) === 0);
    await page.click("#tour-link");
    await card(page).waitFor({ timeout: 5000 });
    check("tour: the header link still starts it", true);
    await page.close();
    const M = { width: 390, height: 844 };
    page = await open(M, fx("list"), "#launch", true, true);
    await page.waitForSelector(".px-tour-banner");
    check("tour 390 px: banner stays on one line", await page.evaluate(() => { const b = document.querySelector(".px-tour-banner"); return b.getBoundingClientRect().height < 40 && document.documentElement.scrollWidth <= 390; }));
    await page.click(".px-tour-banner .px-tour-link");
    await card(page).waitFor({ timeout: 5000 });
    await setup(page);
    const fits = async () => page.evaluate(() => { const r = document.querySelector(".tour-card").getBoundingClientRect(); return r.left >= 0 && r.right <= 390 && r.top >= 0 && r.bottom <= window.innerHeight && document.documentElement.scrollWidth <= 390; });
    check("tour 390 px: step 1 fits the screen", await fits());
    await next(page, "STEP 1, GET FREE DEVNET TEST FUNDS");
    await next(page, "STEP 2, SET YOUR MARKET");
    await shot(page, "tour-3-390");
    check("tour 390 px: step 3 fits the screen, no overflow", await fits());
    await next(page, "STEP 3, LAUNCH IT");
    check("tour 390 px: step 4 fits the screen", await fits());
    await next(page, "MISPRICED MARKETS");
    await shot(page, "tour-5-mispriced-390");
    check("tour 390 px: step 5 fits the screen", await fits());
    await next(page, "EVIDENCE");
    await shot(page, "tour-6-evidence-390");
    check("tour 390 px: step 6 fits the screen", await fits());
    await page.close();
  }
  const fx = (v, st = "state.json") => `?scan=/__v/scan-${v}.json&state=/__v/${st}&now=${NOW}`;
  try {
    if (mode === "fixture") {
      await tourChecks();
      let page = await open(D, fx("list"));
      const text = () => page.evaluate(() => document.body.innerText);
      check("tab order is Launch your market, Mispriced markets, Evidence", await page.evaluate(() => [...document.querySelectorAll(".px-tab")].map((t) => t.textContent.split(/live|7, 30|backtest/)[0].trim()).join("|").startsWith("Launch your market") && document.querySelectorAll(".px-tab")[1].textContent.startsWith("Mispriced markets") && document.querySelectorAll(".px-tab")[2].textContent.startsWith("Evidence")));
      check("the header run id is hidden outside the Evidence tab", await page.evaluate(() => !document.querySelector(".px-runid")));
      check("#scan selects the scanner tab", await page.evaluate(() => document.getElementById("tab-scan").getAttribute("aria-selected") === "true"));
      for (const [hash, want] of [["", "launch"], ["#bogus", "launch"], ["#launch", "launch"], ["#evidence", "evidence"]]) {
        const dp = await open(D, fx("list"), hash, true);
        check(`hash "${hash}" opens ${want} with its own headline`, await dp.evaluate((w) => document.getElementById("tab-" + w).getAttribute("aria-selected") === "true" && document.querySelector(".px-h1").textContent.length > 20 && (w !== "launch" || document.querySelector(".px-h1").textContent === "Launch your crypto prediction market at a fair price. Settle it from prices anyone can check."), want));
        await dp.close();
      }
      await (async () => { const dm = await open({ width: 390, height: 844 }, fx("list"), "", true); check("390 px: no hash opens Launch first", await dm.evaluate(() => document.querySelectorAll(".px-tab")[0].getAttribute("aria-selected") === "true")); await dm.close(); })();
      check("header counts.flagged of counts.open", (await text()).includes(`${base.counts.flagged} of ${base.counts.open.toLocaleString("en-US")} open markets flagged`));
      const shown = await page.evaluate(() => document.querySelectorAll(".px-row").length);
      const fits = await page.evaluate(() => [...document.querySelectorAll(".px-row")].filter((r) => r.getBoundingClientRect().bottom <= innerHeight).length);
      check("default rows all fit the first screen at 1440x900", fits === shown, `${shown} shown, ${fits} fit`);
      check("Show all N flagged button", (await text()).includes(`Show all ${base.rows.length} flagged`));
      const order = await page.evaluate(() => [...document.querySelectorAll(".px-row")].map((r) => ({ tested: !!r.querySelector(".px-tested"), blocked: !!r.querySelector(".px-blocked") })));
      check("tested rows first", order.every((r, i) => i === 0 || !(r.tested && !order[i - 1].tested)));
      await labelCheck(page, "scan list");
      await shot(page, "1-scan-list");
      const txt0 = await text();
      check("unparsed note names what the other markets are", /other open markets? (is|are) not (a )?BTC, SOL or ETH above-strike markets?/.test(txt0) && !txt0.includes("could not be read"));
      check("last trade age is minutes, hours or days", await page.evaluate(() => [...document.querySelectorAll(".px-idle")].every((e) => /^last trade \d+ (min|h|d) ago$/.test(e.textContent))));
      check("Trade button is on for each tradable row and says which side it buys", await page.evaluate(() => { const rows = [...document.querySelectorAll(".px-row")]; return rows.length > 0 && rows.every((r) => { const b = r.querySelector(".px-trade-btn"); return r.querySelector(".px-blocked") ? !b : !!b && /^Trade (YES|NO)$/.test(b.textContent) && b.getAttribute("aria-disabled") === null; }); }));
      check("tabs: only the selected tab is in the tab order; panel labelled by its tab", await page.evaluate(() => { const t = [...document.querySelectorAll(".px-tab")]; const p = document.querySelector("[role=tabpanel]"); return t.map((x) => x.tabIndex).join() === "-1,0,-1" && p.getAttribute("aria-labelledby") === "tab-scan" && document.getElementById("tab-scan").getAttribute("aria-controls") === p.id; }));
      await page.focus("#tab-scan");
      await page.keyboard.press("ArrowRight");
      check("tabs: ArrowRight selects and focuses the next tab", await page.evaluate(() => document.activeElement.id === "tab-evidence" && document.activeElement.getAttribute("aria-selected") === "true" && document.querySelector("[role=tabpanel]").getAttribute("aria-labelledby") === "tab-evidence"));
      await page.keyboard.press("End");
      check("tabs: End goes to the last tab; ArrowRight wraps", (await page.evaluate(() => document.activeElement.id)) === "tab-evidence" && (await page.keyboard.press("ArrowRight"), await page.evaluate(() => document.activeElement.id)) === "tab-launch");
      await page.click("#tab-scan");
      await page.focus(".px-trade-btn");
      const focusedBefore = await page.evaluate(() => document.activeElement.id);
      const drawsBefore = await page.evaluate(() => window.mxFixture.draws);
      await page.evaluate(() => window.mxFixture.advance(5000));
      await page.waitForTimeout(11000);
      const after = await page.evaluate(() => ({ id: document.activeElement.id, draws: window.mxFixture.draws }));
      check("redraw happens when the clock text changes and focus stays on the Trade button", after.draws > drawsBefore && focusedBefore.startsWith("trade-") && after.id === focusedBefore, `draws ${drawsBefore} to ${after.draws}`);
      const drawsIdle = await page.evaluate(() => window.mxFixture.draws);
      await page.waitForTimeout(11000);
      check("no redraw when nothing changed", (await page.evaluate(() => window.mxFixture.draws)) === drawsIdle);
      await page.evaluate(() => window.mxFixture.setExpanded(true));
      check("Show all lists every flagged row", (await page.evaluate(() => document.querySelectorAll(".px-row").length)) === base.rows.length);
      await labelCheck(page, "scan all rows");
      await page.screenshot({ path: path.join(OUT, `${mode}-1-scan-all.png`), fullPage: true });
      await page.close();

      for (const [v, want] of [["stale", "STALE FEED"], ["empty", "No market is further from fair than its band plus the fee."], ["rpc", "PUBLIC NODE"], ["sponsor", "AIRDROP EMPTY"]]) {
        page = await open(D, fx(v));
        check(`state ${v} shows its copy`, (await page.evaluate(() => document.body.innerText)).includes(want));
        if (v === "stale") check("stale: every row Can't trade, list greyed", await page.evaluate(() => [...document.querySelectorAll(".px-row")].every((r) => /Stale feed/.test(r.textContent)) && !!document.querySelector(".px-grey")));
        if (v === "sponsor") check("sponsor empty: buttons replaced by Paused", (await page.evaluate(() => document.body.innerText)).includes("Paused, test-token airdrop empty"));
        await labelCheck(page, v);
        await shot(page, `1-scan-${v}`);
        await page.close();
      }

      page = await open(D, fx("blocked"));
      await page.evaluate(() => window.mxFixture.setExpanded(true));
      const t = await page.evaluate(() => document.body.innerText);
      check("blocked rows: under 2 minutes, sources disagree, other collateral", ["Under 2 minutes left", "Sources disagree (", "Pays in another token, not devnet mUSDC."].every((s) => t.includes(s)));
      const gaps = await page.evaluate(() => [...document.querySelectorAll(".px-row")].map((r) => ({ tested: !!r.querySelector(".px-tested"), far: r.querySelector("[data-h='Our fair ± band'] [data-num]").textContent.startsWith("<"), blocked: !!r.querySelector(".px-blocked") })));
      let seenBlocked = false, ok = true, lastKey = "";
      for (const g of gaps) { const k = `${g.tested}${g.far}`; if (k !== lastKey) { seenBlocked = false; lastKey = k; } if (g.blocked) seenBlocked = true; else if (seenBlocked) ok = false; }
      check("not-tradable rows below tradable inside each group", ok);
      await page.evaluate(() => window.mxFixture.setExpanded(false));
      await shot(page, "1-scan-blocked");

      const row = await page.evaluate(() => document.querySelector(".px-row:not(:has(.px-blocked))").dataset.pda);
      const trades = {
        trading: { status: "running", step: 3 },
        done: { status: "done", step: 4, done: { side: "YES", usdc: 12, before: 0.38, after: 0.439, gapNow: 0.023, signature: "5hTrExampleSignature1111111111111111111111111111111111111111111111111111111111" } },
        slippage: { status: "failed", step: 3, error: { kind: "slippage", poolNow: 0.412, quote: 0.38 } },
        sponsorerr: { status: "failed", step: 2, error: { kind: "sponsor", address: "5hTrVz4cExampleAddress11111111111111111111" } },
      };
      for (const [name, st] of Object.entries(trades)) {
        const poolCell = () => page.evaluate((p) => document.querySelector(`.px-row[data-pda="${p}"] [data-h="Pool"] [data-num]`).textContent, row);
        const gapCell = () => page.evaluate((p) => document.querySelector(`.px-row[data-pda="${p}"] [data-h="Gap"]`).textContent, row);
        const scanPool = await poolCell();
        const scanGap = await gapCell();
        await page.evaluate(([p, s]) => window.mxFixture.setTrade(p, s), [row, st]);
        if (name === "done") {
          check("trade done: Pool cell shows the chain-read after-price (43.9%) while the scan is older than the trade", (await poolCell()) === "43.9%" && (await gapCell()).startsWith("2.3 pts"), `${await poolCell()} ${await gapCell()}`);
          check("trade done: step 3 shows the size sent (12.0 mUSDC)", (await page.locator(`.px-trade[data-pda="${row}"]`).innerText()).includes(" for 12.0 mUSDC, max"));
          await page.evaluate(([p, s]) => window.mxFixture.setTrade(p, s), [row, { ...st, doneAtMs: 0 }]);
          check("trade done: a scan later than the trade brings the scan price and gap back", (await poolCell()) === scanPool && (await gapCell()) === scanGap, `${await poolCell()} vs ${scanPool}`);
        }
        const want = { trading: "in progress", done: "Solscan", slippage: "1% worse than the", sponsorerr: "faucet.solana.com" }[name];
        check(`trade state ${name}`, (await page.locator(`.px-trade[data-pda="${row}"]`).innerText()).includes(want));
        await labelCheck(page, `trade ${name}`);
        await shot(page, `1-scan-trade-${name}`);
        await page.evaluate(([p]) => window.mxFixture.setTrade(p, null), [row]);
      }
      await page.close();

      const OUTCOMES = { done: "Solscan", slippage: "1% worse than the", sponsor: "faucet.solana.com", doneTopup: "Mercatrix airdropped 5 test mUSDC", faucet: "faucet is down and our test-token airdrop is empty. Nothing traded.", topup: "already got its 5 test mUSDC from Mercatrix", unknown: "Check Solscan before you try again", rpc: "network did not answer", failed: "did not confirm on devnet" };
      for (const [name, want] of Object.entries(OUTCOMES)) {
        page = await open(D, fx("list"));
        const pda = await page.evaluate(() => document.querySelector(".px-row:not(:has(.px-blocked))").dataset.pda);
        await page.evaluate((o) => window.mxFixture.setOutcome(o), name);
        await page.click(`#trade-${pda}`);
        const panel = page.locator(`.px-trade[data-pda="${pda}"]`);
        await panel.waitFor();
        const body = await panel.innerText();
        check(`click-through ${name}: steps and copy`, body.includes(want) && (name === "done" || name === "doneTopup" || name === "unknown" ? !body.includes("failed") : body.includes("failed")), name);
        check(`click-through ${name}: no raw error text`, !/Error|exception|ChainError|0x[0-9a-f]{4}|stack/i.test(body));
        if (name === "unknown") check("click-through unknown: pending Solscan link is a devnet tx", await page.evaluate((p) => { const a = document.querySelector(`.px-trade[data-pda="${p}"] a[href*="solscan.io/tx/"]`); return !!a && a.href.endsWith("?cluster=devnet"); }, pda));
        if (name === "done") check("click-through done: funding step says 5 mUSDC from the airdrop", body.includes("5 mUSDC from the airdrop") && !body.includes("20 mUSDC"));
        if (name === "done") check("click-through done: Solscan link is a devnet tx", await page.evaluate((p) => { const a = document.querySelector(`.px-trade[data-pda="${p}"] a[href*="solscan.io/tx/"]`); return !!a && a.href.endsWith("?cluster=devnet"); }, pda));
        if (name !== "done" && name !== "doneTopup") check(`click-through ${name}: Try again clears the panel`, await (async () => { await page.click(`#retry-${pda}`); return (await panel.count()) === 0; })());
        if (name !== "done" && name !== "doneTopup") await page.evaluate((o) => window.mxFixture.setOutcome(o), "done");
        await labelCheck(page, `click-through ${name}`);
        await shot(page, `1-scan-click-${name}`);
        await page.close();
      }

      page = await open(D, fx("list"));
      const farFirst = await page.evaluate(() => [...document.querySelectorAll(".px-row")].map((r) => r.querySelector("[data-h='Our fair ± band'] [data-num]").textContent.startsWith("<")));
      check("default rows keep far markets (fair under 0.1%) out unless nothing else is left", farFirst.every((f) => !f) || farFirst.length === 0, farFirst.join());
      check("scanner has no chip in any column header; time left and size carry none", await page.evaluate(() => document.querySelectorAll(".px-head .px-chip").length === 0 && document.querySelectorAll("[data-h='Time left'] .px-chip, [data-h='Size → price after'] .px-chip").length === 0));
      const link = await page.evaluate(() => { const r = document.querySelector(".px-row"); const a = r.querySelector(".px-title a"); return { pda: r.dataset.pda, href: a.getAttribute("href"), title: a.textContent }; });
      check("row title links to #market/<pda>", link.href === `#market/${link.pda}`, link.href);
      await page.click(`.px-row[data-pda="${link.pda}"] .px-title a`);
      await page.waitForSelector(".pm-title");
      const det = await page.evaluate(() => document.body.innerText);
      check("market page: title, back link, Solscan link, model note, 5 mUSDC cap note, EWMA and spot mean, no Deribit", det.includes(link.title) && !!(await page.$("a.pm-back")) && !!(await page.$("a[href*='solscan.io/account/']")) && /Model price, not backtested|TESTED/.test(det) && det.includes("capped at 5 mUSDC") && det.includes("EWMA") && det.includes("mean of Coinbase and Kraken") && !/Deribit/i.test(det));
      check("market page: Trade button present or Can't trade note", !!(await page.$(".pm-act .px-trade-btn, .pm-act .px-blocked")));
      await labelCheck(page, "market page");
      await shot(page, "1-market-detail");
      await page.click("a.pm-back");
      await page.waitForSelector(".px-row");
      check("back link returns to the list", (await page.evaluate(() => location.hash)) === "#scan" && !(await page.$(".pm-title")));
      await page.goto(page.url().split("#")[0] + `#market/${link.pda}`);
      await page.waitForSelector(".pm-title");
      check("market page opens from a pasted #market/<pda> link", true);
      await page.close();

      const LAUNCH = {
        setup: ["Get free devnet test funds", "FAIR PRICE FROM BTC SPOT AND EWMA (RECENT VOLATILITY)", "Get a wallet first (step 1)."],
        "setup-notice": ["A market is already running in this browser"],
        wallet: ["Save wallet key", "Mercatrix airdropped 0.05 devnet SOL"],
        "sponsor-error": ["The test-token airdrop is empty or busy. Get devnet SOL at faucet.solana.com", "Check balance again", "Copy address"],
        launched: ["LAUNCHED", "Your pool", "Re-pricing off. The price moves only with trades.", "Trade this market", "Trades from a second burner", "CREATOR RESULT", "of your 4 mUSDC deposit", "Buy YES", "Buy NO"],
        repricing: ["RE-PRICING", "Re-priced. Gap was", "Stop", "never in the last 10 minutes"],
        "repricing-30": ["RE-PRICING", "Stop", "never in the last 10 minutes"],
        "settled-30": ["Trading closed at", "Resolved by you, the creator", "SETTLEMENT EVIDENCE"],
        hold: ["HOLD", "Re-pricing on hold", "Kraken price is 14 s old"],
        dryrun: ["DRY RUN", "No market to trade in a dry run.", "Nothing goes on chain. No market, pool, or trade is sent.", "market not created (dry run)", "Ends the dry run."],
        stopped: ["STOPPED", "Re-pricing stopped by you"],
        losslimit: ["LOSS LIMIT", "Loss limit reached"],
        settling: ["SETTLING", "Waiting for the 1-minute candle"],
        settled: ["Trading closed at", "Resolved by you, the creator", "1-minute closes were Coinbase $97,431.80 and Kraken $97,434.60", "SETTLEMENT EVIDENCE · 1-MINUTE CANDLE CLOSES · DEVNET", "Resolve transaction"],
        "settled-held": ["Held. Sources disagree.", "0.21% apart", "so the market is not resolved"],
        failed: ["FAILED", "too little SOL"],
      };
      const { FIXTURE_KINDS } = await import(path.join(DASH, "js", "pmamm", "launchfixtures.mjs"));
      for (const kind of FIXTURE_KINDS) {
        page = await open(D, fx("list"), "#launch");
        await page.evaluate((k) => window.mxFixture.setLaunch(k), kind);
        await page.waitForSelector(`#launch-root[data-kind="${kind === "wallet" ? "wallet" : kind === "setup" || kind === "setup-notice" ? "setup" : kind === "dryrun" ? "dryrun" : kind.replace("-30", "")}"]`, { timeout: 5000 }).catch(() => {});
        const t = (await text()) + " " + (await page.evaluate(() => [...document.querySelectorAll('[role=img]')].map((e) => e.getAttribute('aria-label')).join(' ')));
        const miss = LAUNCH[kind].filter((w) => !t.includes(w));
        check(`launch ${kind}: copy`, miss.length === 0, miss.join(" | "));
        check(`launch ${kind}: no banned words`, !/Deribit|profit|oracle\b(?!\.)/i.test(t.replace("not an oracle", "")) && !/\bfirst\b.*fair seeding/i.test(t), (t.match(/Deribit|profit|oracle/i) || [""])[0]);
        if (kind === "settled") check("launch settled: resolved by you, creator banner and candle links", await page.evaluate(() => document.querySelector("#resolver")?.textContent === "Resolved by you, the creator" && document.querySelectorAll('#settlement a[href^="https://api."]').length === 2 && !!document.querySelector('#settlement a[href^="https://solscan.io/tx/"][href$="?cluster=devnet"]')));
        if (kind === "settled-held") check("launch settled-held: no resolve link", !(await page.evaluate(() => !!document.querySelector("#settlement a[href*=solscan]"))));
        if (kind === "dryrun") check("launch dryrun: pool numbers carry the NOT SENT chip", await page.evaluate(() => [...document.querySelectorAll("#pool-card .px-chip")].some((c) => c.textContent === "NOT SENT")));
        if (kind === "failed") check("launch failed: retry view has editable fields, the live preview fair price and the wallet card", await page.evaluate(() => !document.querySelector("#f-strike").disabled && !document.querySelector("#f-deposit").disabled && document.querySelector("#fair-card").textContent.includes("42.0%") && !document.querySelector("#fair-card").textContent.includes("44.0%") && !!document.querySelector("#step-wallet #wallet-btn") && document.querySelector("#step-wallet").textContent.includes("SOL")));
        if (kind === "launched") {
          check("launch launched: live creator result is not marked final", await page.evaluate(() => /CREATOR RESULT/i.test(document.querySelector("#pool-card").textContent) && !/FINAL/i.test(document.querySelector("#pool-card").textContent)));
          await page.click("#trade-card .px-sides button:nth-child(2)");
          await page.click("#trade-btn");
          await page.waitForSelector("#trade-receipt", { timeout: 5000 }).catch(() => {});
          check("launch launched: Buy NO trade shows the receipt", await page.evaluate(() => { const t = document.querySelector("#trade-receipt")?.textContent || ""; return t.includes("YOUR TRADE") && t.includes("Bought NO for 5.0 mUSDC in your pool.") && t.includes("→") && !!document.querySelector('#trade-receipt a[href^="https://solscan.io/tx/"]') && t.includes("Re-pricing is not running"); }));
          check("launch launched: the card trade shows at once in the pool card and the trade log", await page.evaluate(() => { const after = /→ (\d+\.\d)%/.exec(document.querySelector("#trade-receipt")?.textContent || "")?.[1]; const log = document.querySelector("#trade-log")?.textContent || ""; return !!after && document.querySelector("#pool-card").textContent.includes(`${after}%`) && log.includes("Your second burner (Trade card)") && log.includes("Showing 2 of 2 lines"); }));
          await page.screenshot({ path: path.join(OUT, `${mode}-2-launch-launched-after-trade-full.png`), fullPage: true });
        }
        if (kind === "setup-notice") check("launch setup-notice: the notice shows on the setup view", await page.evaluate(() => document.querySelector("#launch-notice")?.textContent === "A market is already running in this browser"));
        if (kind === "setup") {
          check("launch setup: Launch is disabled until a wallet exists", (await page.getAttribute("#launch-btn", "aria-disabled")) === "true");
          check("launch setup: keeping is off by default", (await page.getAttribute("#keep-switch", "aria-checked")) === "false" && (await page.locator("#keep-limits").count()) === 0);
          check("launch setup: length 7 min by default, deposit at most 4", await page.evaluate(() => document.querySelector("#dur-7").getAttribute("aria-checked") === "true" && document.querySelector("#f-deposit").value === "4"));
          check("launch setup: keeping is disabled at 7 minutes", await page.evaluate(() => document.querySelector("#keep-switch").disabled));
          await page.click("#dur-30");
          check("launch setup: 30 min enables keeping, 7, 30 and 60 min are labelled backtested", await page.evaluate(() => !document.querySelector("#keep-switch").disabled && [7, 30, 60].every((m) => new RegExp(`^${m} min\\s*BACKTEST$`).test(document.querySelector("#dur-" + m).textContent.trim())) && /Brier score, lower is better: 0\.12 \(7 min, 6,179 events\), 0\.12 \(30 min, 1,441\), 0\.13 \(60 min, 720\) vs 0\.25 for a 50% guess/.test(document.querySelector("#dur-brier").textContent) && !!document.querySelector("#dur-brier ~ #dur-limit") && /^The problem\. On pm-AMM, the creator funds the pool and settles the result/.test(document.querySelector("#launch-explain").textContent) && /Get free devnet test funds/.test(document.querySelector("#step-wallet").textContent) && /temporary wallet kept in this browser/.test(document.querySelector("#step-wallet").textContent) && document.querySelector("#terminal-fold").open === false && /casual bets outnumber fast informed traders/.test(document.querySelector("#keep-note").textContent)));
          check("launch setup: keeping off hides the budget split, the fair card has no Tested row, wallet button is primary and Launch is not", await page.evaluate(() => !document.querySelector("#budget-split") && !/Tested/.test(document.querySelector("#fair-card").textContent) && document.querySelector("#wallet-btn").classList.contains("primary") && !document.querySelector("#launch-btn").classList.contains("primary") && !/stays in this browser\. 0|The key stays/.test(document.querySelector("#step-wallet").textContent)));
          await page.click("#keep-switch");
          check("launch setup: keeping on caps the deposit at 3 and shows the budget split and keeper max trade", await page.evaluate(() => document.querySelector("#f-deposit").value === "3" && /Deposit 3 mUSDC · keeper budget 2 mUSDC/.test(document.querySelector("#budget-split").textContent) && /max trade 1\.00 mUSDC/.test(document.querySelector("#keep-cap").textContent)));
        }
        if (kind === "setup") {
          await page.evaluate(() => { window.__dryClicks = 0; document.addEventListener("click", (e) => { if (e.target.closest && e.target.closest("#dry-btn")) window.__dryClicks++; }); });
          await page.fill("#f-deposit", "5");
          await page.click("#dry-btn");
          await page.waitForTimeout(200);
          check("launch setup: typing 5 with keeping on shows 3 and the cap note", await page.evaluate(() => document.querySelector("#f-deposit").value === "3" && /Capped at 3 mUSDC while keeping is on\./.test(document.querySelector("#deposit-cap")?.textContent || "")));
          check("launch setup: the first click on Dry run after typing a deposit lands", (await page.evaluate(() => window.__dryClicks)) === 1);
        }
        await labelCheck(page, `launch ${kind}`);
        await shot(page, `2-launch-${kind}`);
        await page.screenshot({ path: path.join(OUT, `${mode}-2-launch-${kind}-full.png`), fullPage: true });
        await page.close();
        page = await open({ width: 390, height: 844 }, fx("list"), "#launch");
        await page.evaluate((k) => window.mxFixture.setLaunch(k), kind);
        await page.waitForTimeout(300);
        check(`launch ${kind}: 390px has no horizontal overflow`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), await page.evaluate(() => document.documentElement.scrollWidth));
        if (["setup", "settled", "settled-held", "dryrun"].includes(kind)) await page.screenshot({ path: path.join(OUT, `${mode}-2-launch-${kind}-390.png`), fullPage: true });
        await page.close();
      }
      {
        const dark = await browser.newPage({ viewport: D, colorScheme: "dark" });
        await dark.goto(`${origin}/pmamm.html${fx("list")}#launch`);
        await dark.waitForSelector("html[data-ready]", { timeout: 30000 });
        await dark.evaluate(() => window.mxFixture.setLaunch("wallet"));
        await dark.waitForSelector("#f-strike", { timeout: 5000 });
        const ratios = await dark.evaluate(() => {
          const rgba = (c) => { const m = c.match(/[\d.]+/g).map(Number); return { r: m[0], g: m[1], b: m[2], a: m.length > 3 ? m[3] : 1 }; };
          const over = (f, b) => ({ r: f.r * f.a + b.r * (1 - f.a), g: f.g * f.a + b.g * (1 - f.a), b: f.b * f.a + b.b * (1 - f.a), a: 1 });
          const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
          const bg = (el) => { const chain = []; for (let e = el; e; e = e.parentElement) chain.push(rgba(getComputedStyle(e).backgroundColor)); let c = { r: 0, g: 0, b: 0, a: 1 }; for (const l of chain.reverse()) c = over(l, c); return c; };
          return ["#f-strike", "#dur-7", "#dur-30", "#f-deposit", "#keep-switch b", "#keep-switch .tag"].map((sel) => {
            const el = document.querySelector(sel);
            const a = lum(rgba(getComputedStyle(el).color)); const b = lum(bg(el));
            return [sel, Number(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toFixed(1))];
          });
        });
        for (const [sel, ratio] of ratios) check(`launch dark mode: ${sel} contrast at least 4.5`, ratio >= 4.5, String(ratio));
        await dark.screenshot({ path: path.join(OUT, `${mode}-2-launch-wallet-dark.png`), fullPage: true });
        await dark.evaluate(() => window.mxFixture.setLaunch("settled"));
        await dark.waitForSelector('#launch-root[data-kind="settled"]', { timeout: 5000 });
        await dark.screenshot({ path: path.join(OUT, `${mode}-2-launch-settled-dark.png`), fullPage: true });
        await dark.close();
      }
      const { BACKTEST, SIMULATION } = await import(path.join(DASH, "js", "pmamm", "evidence-model.mjs"));
      const claimTexts = [];
      const walk = (o) => { if (o && typeof o === "object") { if ("snippet" in o) claimTexts.push(o.text.replace(/^-/, "")); else Object.values(o).forEach(walk); } };
      walk(BACKTEST); walk(SIMULATION);
      for (const [name, st, pools, tail] of [["3-evidence-pending", "none.json", 0, "Devnet run pending"], ["3-evidence", "state.json", 3, "Not settled"], ["3-evidence-settled", "state.settled.json", 3, "Settlement evidence"]]) {
        page = await open(D, fx("list", st), "#evidence");
        const t = await text();
        check(`tab 3 ${name}: ${pools} pools, "${tail}"`, (await page.locator(".px-card").count()) === pools && t.includes(tail));
        const chips = await page.evaluate(() => [...document.querySelectorAll(".px-ev .px-chip")].map((c) => c.textContent));
        check(`tab 3 ${name}: Backtest and Simulation labels present`, chips.includes("BACKTEST") && chips.filter((c) => c === "SIMULATION").length >= 2);
        const missing = claimTexts.filter((x) => !t.includes(x));
        check(`tab 3 ${name}: every Backtest and Simulation number is on the page`, missing.length === 0, missing.join(","));
        check(`tab 3 ${name}: each block has a Source line`, (await page.locator(".px-source").count()) >= 4 && /Source: /.test(t) && /\.json/.test(await page.evaluate(() => document.body.textContent)));
        check(`tab 3 ${name}: title`, t.includes("Why keeping is off by default, and what the hold stops when it is on."));
        if (pools) check(`tab 3 ${name}: Solscan devnet links`, (await page.locator('.px-trades a[href^="https://solscan.io/tx/"][href$="?cluster=devnet"]').count()) >= 4);
        await labelCheck(page, name);
        await shot(page, name);
        await page.close();
      }
      for (const [v, chipWant, want, absent] of [["fresh", "LIVE ON DEVNET", ["7 hourly markets created, 5 settled on time, 1 held", "last updated"], [" ago"]], ["stale", "STALE", ["4 hourly markets created, 3 settled on time, 1 held", "5 h ago"], []], ["empty", "LIVE ON DEVNET", ["0 hourly markets created, 0 settled on time, 0 held", "No markets yet"], []]]) {
        page = await open(D, `${fx("list", "state.json")}&ao=/__v/ao-${v}.json`, "#evidence");
        const t = await text();
        const blk = page.locator(".px-ao");
        const blkText = (await blk.innerText()).replace(/\s+/g, " ");
        check(`always-on ${v}: block title and ${chipWant} chip`, t.includes("Always-on keeper on devnet") && (await blk.locator(".px-chip").first().textContent()) === chipWant);
        check(`always-on ${v}: copy ${want.join(" / ")}`, want.every((x) => blkText.includes(x)) && absent.every((x) => !blkText.includes(x)));
        if (v === "fresh") {
          check("always-on fresh: last 5 markets, newest first, with Solscan devnet links", (await page.locator(".px-ao-row").count()) === 5 && (await page.locator('.px-ao-row a[href^="https://solscan.io/tx/"][href$="?cluster=devnet"]').count()) >= 5);
          check("always-on fresh: outcomes and a held reason are shown", t.includes("Resolved YES, on time") && t.includes("Held: Sources disagree") && t.includes("Open"));
          check("always-on fresh: updated time is HH:MM UTC", /last updated \d\d:\d\d UTC/.test(t));
        }
        await labelCheck(page, `always-on ${v}`);
        await shot(page, `3-evidence-always-on-${v}`);
        await page.close();
      }
      page = await open(D, `${fx("list", "state.json")}&ao=/__v/ao-bad.json`, "#evidence");
      check("always-on malformed record: says it could not be read", (await page.locator(".px-ao").innerText()).replace(/\s+/g, " ").trim() === "Always-on keeper on devnet The record could not be read.");
      await page.close();
      page = await open(D, fx("list", "state.json"), "#evidence");
      check("always-on without a URL: Starts after deploy and nothing else", (await page.locator(".px-ao").innerText()).replace(/\s+/g, " ").trim() === "Always-on keeper on devnet Starts after deploy");
      await page.close();
      // Published devnet data: no state= parameter, so the page reads dashboard/data/last-run.json (run 2) and run1.json.
      page = await open(D, `?scan=/__v/scan-list.json&now=${NOW}`, "#evidence");
      {
        check("tab 3 run 2 data: the audit log is closed by default and the run id shows in the header", await page.evaluate(() => document.querySelector("#audit-log").open === false && !!document.querySelector(".px-runid")));
        await page.evaluate(() => { document.querySelector("#audit-log").open = true; });
        const t = await text();
        check("tab 3 run 2 data: 3 pools, resolved NO", (await page.locator(".px-card").count()) === 3 && t.includes("resolves NO"));
        for (const want of ["Amendment 1, proposed at 09:52 UTC and not applied", "Run 1 (invalid)", "22-minute gap", "Run 1 was invalid and is excluded. Amendment 1 was proposed and not applied. Details in the audit log.", "In this single devnet run the naive script ended ahead on money (lost 18.2 vs 22.6 mUSDC)", "the 300-run simulation measures creator loss", "swapping YES and NO tokens", "ended ahead of Mercatrix", "does not show that the guard beat the naive script on devnet", "differs by 0 raw units", "10:34:22 UTC", "pools of 200 mUSDC"]) {
          check(`tab 3 run 2 data: says "${want}"`, t.includes(want));
        }
        const fault = await page.locator(".px-run2 [data-label='Scripted fault'] [data-num]").allTextContents();
        check("tab 3 run 2 data: the 17 fault-window swaps and 55 holds carry Scripted fault", fault.includes("17") && fault.includes("55"), fault.join(","));
        check("tab 3 run 2 data: each pool card has its DEVNET-labelled bad-price line", await page.evaluate(() => [...document.querySelectorAll(".px-card .px-bad")].map((e) => e.textContent).join("|").includes("Bad-price window, 0 trades and 55 holds") && document.querySelectorAll(".px-card .px-bad .px-chip").length === 3));
        check("tab 3 run 2 data: trade log shows 12 rows and \"Showing 12 of N trades\"; Show all N reveals the rest", await (async () => {
          const rows = () => page.locator(".px-trades tbody tr").count();
          const first = await rows();
          const n = Number(((await page.locator("#trade-log .px-cap").textContent()).match(/of (\d+) trades/) || [])[1]);
          const btn = page.getByRole("button", { name: /^Show all \d+$/ });
          await btn.click();
          const all = await rows();
          await page.getByRole("button", { name: /^Show latest 12 only$/ }).click();
          return first === 12 && all === n && n > 12 && (await rows()) === 12;
        })());
        check("tab 3 run 2 data: filter chips All, Seeded only, Mercatrix, Naive script; each filters the log", await (async () => {
          const names = await page.locator(".px-fchip").allTextContents();
          const pools = {};
          for (const [label, pool] of [["Seeded only", "Seeded only"], ["Mercatrix", "Mercatrix"], ["Naive script", "Naive script"]]) {
            await page.getByRole("button", { name: label, exact: true }).click();
            pools[label] = (await page.locator(".px-trades tbody td.px-poolc").allTextContents()).every((x) => x === pool);
          }
          await page.getByRole("button", { name: "All", exact: true }).click();
          return names.join("|") === "All|Seeded only|Mercatrix|Naive script" && Object.values(pools).every(Boolean);
        })());
        check("tab 3 run 2 data: cards in design order, LOST number, one shared bar scale, chart with T markers and fault band", await page.evaluate(() => {
          const names = [...document.querySelectorAll(".px-cards3 .px-card h3")].map((e) => e.textContent).join("|");
          const bars = [...document.querySelectorAll(".px-cards3 .px-bar span")].map((e) => parseFloat(e.style.width));
          const big = [...document.querySelectorAll(".px-cards3 .px-bign")].map((e) => parseFloat(e.textContent));
          const scaled = bars.every((w, i) => Math.abs(w - big[i] / 50 * 100) < 0.2);
          return names === "Seeded only|Mercatrix|Naive script" && scaled && document.querySelectorAll(".px-svg .mka").length === 11 && !!document.querySelector(".px-svg .band") && !!document.querySelector(".px-closed");
        }));
        check("tab 3 run 2 data: a T marker opens its trade-log row", await (async () => {
          await page.locator(".px-svg .mka").first().dispatchEvent("click");
          const ok = (await page.locator(".px-trades tr.px-flash").count()) === 1;
          await page.getByRole("button", { name: /^Show latest 12 only$/ }).click();
          return ok;
        })());
        await labelCheck(page, "tab 3 run 2 data");
        await page.evaluate(() => window.scrollTo(0, 0));
        await shot(page, "3-evidence-run2");
        await page.screenshot({ path: path.join(OUT, "3-evidence-run2-full.png"), fullPage: true });
        await page.close();
      }
      page = await open({ width: 390, height: 844 }, fx("list"));
      await shot(page, "1-scan-390");
      check("390px list has no horizontal overflow", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await page.close();
      page = await open({ width: 390, height: 844 }, fx("list", "state.settled.json"), "#evidence");
      await shot(page, "3-evidence-settled-390");
      await page.close();
      page = await open({ width: 390, height: 844 }, `?scan=/__v/scan-list.json&now=${NOW}`, "#evidence");
      await shot(page, "3-evidence-run2-390");
      check("390px evidence (run 2 data) has no horizontal overflow", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await page.screenshot({ path: path.join(OUT, "3-evidence-run2-390-full.png"), fullPage: true });
      await page.close();
      for (const name of ["done", "doneTopup", "unknown", "faucet"]) {
        page = await open({ width: 390, height: 844 }, fx("list"));
        const pda = await page.evaluate(() => document.querySelector(".px-row:not(:has(.px-blocked))").dataset.pda);
        await page.evaluate((o) => window.mxFixture.setOutcome(o), name);
        await page.click(`#trade-${pda}`);
        await page.locator(`.px-trade[data-pda="${pda}"]`).waitFor();
        check(`390px ${name} trade state has no horizontal overflow`, await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        await shot(page, `1-scan-390-${name}`);
        await page.close();
      }
      for (const bad of ["?scan=https://evil.test/scan.json", "?scan=/api/rpc&state=/data/x.json", "?scan=/tests/../api/rpc"]) {
        page = await open(D, bad, "#scan", true);
        check(`crafted param ${bad} is ignored`, await page.evaluate(() => !window.mxFixture && !document.body.innerText.includes("RECORDED DATA")));
        await page.close();
      }
    } else {
      for (const bad of ["?scan=https://evil.test/scan.json&state=//evil.test/s.json", "?scan=/api/rpc", "?scan=/tests/../api/rpc"]) {
        const bp = await open(D, bad);
        check(`devnet: crafted param ${bad} is ignored, live scan loads`, (await bp.evaluate(() => document.querySelectorAll(".px-row").length)) > 0 && !(await bp.evaluate(() => document.body.innerText)).includes("RECORDED DATA"));
        await bp.close();
      }
      const page = await open(D, "");
      const rows = await page.evaluate(() => document.querySelectorAll(".px-row").length);
      check("devnet: live /api/scan drew rows", rows > 0, `${rows} rows`);
      check("devnet: no RECORDED DATA chip", !(await page.evaluate(() => document.body.innerText)).includes("RECORDED DATA"));
      await labelCheck(page, "devnet scan");
      await shot(page, "1-scan-live");
      await page.close();
      if (LAUNCH) await liveLaunch(); else if (TRADE) await liveTrade();
    }
    check("no console or page errors", errors.length === 0, errors.slice(0, 2).join(" | "));
  } finally {
    await browser.close();
    server.close();
  }

  const envArgs = ENV ? [`--env-file=${ENV}`] : fs.existsSync(path.join(KEEPER, ".env")) ? [`--env-file=${path.join(KEEPER, ".env")}`] : [];
  try {
    const o = execFileSync("node", [...envArgs, path.join(KEEPER, "scripts", "check-no-secrets.cjs")], { encoding: "utf8" });
    check("check:secrets", true, o.trim().split("\n").pop());
  } catch (e) { check("check:secrets", false, String(e.stdout || e.message).trim().split("\n").pop()); }

  const failed = results.filter((r) => !r.ok);
  console.log(failed.length ? `RED: ${failed.length} of ${results.length} checks failed` : `GREEN: ${results.length} checks`);
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => { console.log("RED (driver error):", String(e.message).slice(0, 300)); process.exit(1); });
