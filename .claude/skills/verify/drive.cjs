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
const TRADE = args.includes("--trade");
const SPONSOR_FILE = path.join(os.homedir(), ".config", "solana", "pmamm-sponsor-devnet.json");
if (!["fixture", "devnet"].includes(mode)) { console.error("usage: drive.cjs fixture|devnet [--env FILE] [--trade] [--out DIR] [--port N]"); process.exit(2); }

const LABELS = new Set(["DEVNET", "LIVE", "SIMULATION", "BACKTEST", "SCRIPTED TRADER", "SCRIPTED FAULT"]);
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
    for (const n of document.querySelectorAll("[data-num]")) {
      const cell = n.closest("[data-label]");
      if (!cell) { out.push(`no label: ${n.textContent}`); continue; }
      const want = cell.getAttribute("data-label").toUpperCase();
      const chip = [...cell.querySelectorAll(".px-chip, .tag.solid")].map((c) => c.textContent.trim());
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
  const open = async (viewport, query, hash = "", quiet = false) => {
    const page = await browser.newPage({ viewport });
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
    const page = await open(D, "", "", true);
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
  const fx = (v, st = "state.json") => `?scan=/__v/scan-${v}.json&state=/__v/${st}&now=${NOW}`;
  try {
    if (mode === "fixture") {
      let page = await open(D, fx("list"));
      const text = () => page.evaluate(() => document.body.innerText);
      check("tab 1 first, selected", await page.evaluate(() => { const t = document.querySelectorAll(".px-tab"); return t[0].getAttribute("aria-selected") === "true" && t[0].textContent.startsWith("Mispriced markets"); }));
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
      check("tabs: only the selected tab is in the tab order; panel labelled by its tab", await page.evaluate(() => { const t = [...document.querySelectorAll(".px-tab")]; const p = document.querySelector("[role=tabpanel]"); return t.map((x) => x.tabIndex).join() === "0,-1,-1" && p.getAttribute("aria-labelledby") === "tab-scan" && document.getElementById("tab-scan").getAttribute("aria-controls") === p.id; }));
      await page.focus("#tab-scan");
      await page.keyboard.press("ArrowRight");
      check("tabs: ArrowRight selects and focuses the next tab", await page.evaluate(() => document.activeElement.id === "tab-launch" && document.activeElement.getAttribute("aria-selected") === "true" && document.querySelector("[role=tabpanel]").getAttribute("aria-labelledby") === "tab-launch"));
      await page.keyboard.press("End");
      check("tabs: End goes to the last tab; ArrowRight wraps", (await page.evaluate(() => document.activeElement.id)) === "tab-evidence" && (await page.keyboard.press("ArrowRight"), await page.evaluate(() => document.activeElement.id)) === "tab-scan");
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

      for (const [v, want] of [["stale", "STALE FEED"], ["empty", "No market is further from fair than its band plus the fee."], ["rpc", "PUBLIC RPC"], ["sponsor", "SPONSOR EMPTY"]]) {
        page = await open(D, fx(v));
        check(`state ${v} shows its copy`, (await page.evaluate(() => document.body.innerText)).includes(want));
        if (v === "stale") check("stale: every row Can't trade, list greyed", await page.evaluate(() => [...document.querySelectorAll(".px-row")].every((r) => /Stale feed/.test(r.textContent)) && !!document.querySelector(".px-grey")));
        if (v === "sponsor") check("sponsor empty: buttons replaced by Paused", (await page.evaluate(() => document.body.innerText)).includes("Paused: sponsor empty"));
        await labelCheck(page, v);
        await shot(page, `1-scan-${v}`);
        await page.close();
      }

      page = await open(D, fx("blocked"));
      await page.evaluate(() => window.mxFixture.setExpanded(true));
      const t = await page.evaluate(() => document.body.innerText);
      check("blocked rows: under 2 minutes, sources disagree, other collateral", ["Under 2 minutes left", "Sources disagree (", "pays in another token, not devnet mUSDC"].every((s) => t.includes(s)));
      const gaps = await page.evaluate(() => [...document.querySelectorAll(".px-row")].map((r) => ({ tested: !!r.querySelector(".px-tested"), blocked: !!r.querySelector(".px-blocked") })));
      let seenBlocked = false, ok = true, lastTested = true;
      for (const g of gaps) { if (g.tested !== lastTested) { seenBlocked = false; lastTested = g.tested; } if (g.blocked) seenBlocked = true; else if (seenBlocked) ok = false; }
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

      const OUTCOMES = { done: "Solscan", slippage: "1% worse than the", sponsor: "faucet.solana.com", faucet: "did not send test mUSDC", unknown: "Check Solscan before you try again", rpc: "network did not answer", failed: "did not confirm on devnet" };
      for (const [name, want] of Object.entries(OUTCOMES)) {
        page = await open(D, fx("list"));
        const pda = await page.evaluate(() => document.querySelector(".px-row:not(:has(.px-blocked))").dataset.pda);
        await page.evaluate((o) => window.mxFixture.setOutcome(o), name);
        await page.click(`#trade-${pda}`);
        const panel = page.locator(`.px-trade[data-pda="${pda}"]`);
        await panel.waitFor();
        const body = await panel.innerText();
        check(`click-through ${name}: steps and copy`, body.includes(want) && (name === "done" || name === "unknown" ? !body.includes("failed") : body.includes("failed")), name);
        check(`click-through ${name}: no raw error text`, !/Error|exception|ChainError|0x[0-9a-f]{4}|stack/i.test(body));
        if (name === "unknown") check("click-through unknown: pending Solscan link is a devnet tx", await page.evaluate((p) => { const a = document.querySelector(`.px-trade[data-pda="${p}"] a[href*="solscan.io/tx/"]`); return !!a && a.href.endsWith("?cluster=devnet"); }, pda));
        if (name === "done") check("click-through done: funding step says 5 mUSDC from the sponsor", body.includes("5 mUSDC from the sponsor") && !body.includes("20 mUSDC"));
        if (name === "done") check("click-through done: Solscan link is a devnet tx", await page.evaluate((p) => { const a = document.querySelector(`.px-trade[data-pda="${p}"] a[href*="solscan.io/tx/"]`); return !!a && a.href.endsWith("?cluster=devnet"); }, pda));
        if (name !== "done") check(`click-through ${name}: Try again clears the panel`, await (async () => { await page.click(`#retry-${pda}`); return (await panel.count()) === 0; })());
        if (name !== "done") await page.evaluate((o) => window.mxFixture.setOutcome(o), "done");
        await labelCheck(page, `click-through ${name}`);
        await shot(page, `1-scan-click-${name}`);
        await page.close();
      }

      page = await open(D, fx("list"), "#launch");
      check("tab 2 placeholder shows the fixture fair price", (await page.evaluate(() => document.body.innerText)).includes("OUR FAIR PRICE"));
      await labelCheck(page, "launch");
      await shot(page, "2-launch");
      await page.close();
      const { BACKTEST, SIMULATION } = await import(path.join(DASH, "js", "pmamm", "evidence-model.mjs"));
      const claimTexts = [];
      const walk = (o) => { if (o && typeof o === "object") { if ("snippet" in o) claimTexts.push(o.text.replace(/^-/, "")); else Object.values(o).forEach(walk); } };
      walk(BACKTEST); walk(SIMULATION);
      for (const [name, st, pools, tail] of [["3-evidence-pending", "none.json", 0, "Devnet run pending"], ["3-evidence", "state.json", 3, "Not settled"], ["3-evidence-settled", "state.settled.json", 3, "Resolved NO"]]) {
        page = await open(D, fx("list", st), "#evidence");
        const t = await text();
        check(`tab 3 ${name}: ${pools} pools, "${tail}"`, (await page.locator(".px-card").count()) === pools && t.includes(tail));
        const chips = await page.evaluate(() => [...document.querySelectorAll(".px-ev .px-chip")].map((c) => c.textContent));
        check(`tab 3 ${name}: Backtest and Simulation labels present`, chips.includes("BACKTEST") && chips.filter((c) => c === "SIMULATION").length >= 2);
        const missing = claimTexts.filter((x) => !t.includes(x));
        check(`tab 3 ${name}: every Backtest and Simulation number is on the page`, missing.length === 0, missing.join(","));
        check(`tab 3 ${name}: each block has a Source line`, (await page.locator(".px-source").count()) >= 4 && /Source: \S+\.json/.test(t));
        check(`tab 3 ${name}: title`, t.includes("Why keeping is off by default, and what the hold stops when it is on."));
        if (pools) check(`tab 3 ${name}: Solscan devnet links`, (await page.locator('.px-trades a[href^="https://solscan.io/tx/"][href$="?cluster=devnet"]').count()) >= 4);
        await labelCheck(page, name);
        await shot(page, name);
        await page.close();
      }
      page = await open({ width: 390, height: 844 }, fx("list"));
      await shot(page, "1-scan-390");
      check("390px list has no horizontal overflow", await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await page.close();
      page = await open({ width: 390, height: 844 }, fx("list", "state.settled.json"), "#evidence");
      await shot(page, "3-evidence-settled-390");
      await page.close();
      for (const name of ["done", "unknown", "faucet"]) {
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
        page = await open(D, bad, "", true);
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
      if (TRADE) await liveTrade();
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
