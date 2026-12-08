"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { PublicKey } = require("@solana/web3.js");
const os = require("node:os");
const path = require("node:path");
const { createScanHandler } = require("../src/server/scan.cjs");
const { scanRows, sigmaFromCandles, validateScan } = require("../src/scanner.cjs");
const { fairPrice } = require("../src/fair.cjs");
const { price, seedPool } = require("../src/curve.cjs");
const { OFFSET, decodeMarket } = require("../src/marketcodec.cjs");
const { scanText } = require("../src/secretscan.cjs");
const { build } = require("../scripts/build-dashboard.cjs");
const fixtures = require("./fixtures/market-accounts.json");

const KEY = "k3y-0123456789-abcdef-SECRET";
const UP = "https://devnet.example-provider.test/path";
const ENV = { RPC_URL: UP, RPC_KEY: KEY };
const NOW_MS = 1_796_700_000_000;
const NOW_S = NOW_MS / 1000;
const USDC = 1_000_000;
const TEMPLATE = Buffer.from(fixtures.accounts[0].dataBase64, "base64");
const seen = [];

function account({ name, endTs, p, depositRaw = 50 * USDC, resolved = false, winningSide = 0, lastAccrualTs = NOW_S - 600, collateral, empty = false }) {
  const b = Buffer.from(TEMPLATE);
  const pool = seedPool({ price: p, depositRaw, nowS: lastAccrualTs, endTs });
  const i80 = (at, v) => { const raw = BigInt(Math.round(v * 2 ** 48)); b.writeBigUInt64LE(raw & 0xffffffffffffffffn, at); b.writeBigUInt64LE(raw >> 64n, at + 8); };
  b.fill(0, OFFSET.name, OFFSET.name + 64);
  b.write(name, OFFSET.name, "utf8");
  b.writeBigInt64LE(BigInt(endTs), OFFSET.end_ts);
  b.writeBigInt64LE(BigInt(lastAccrualTs), OFFSET.last_accrual_ts);
  i80(OFFSET.l_zero, pool.lZero);
  i80(OFFSET.reserve_yes, pool.reserveYes);
  i80(OFFSET.reserve_no, pool.reserveNo);
  if (empty) { i80(OFFSET.l_zero, 0); i80(OFFSET.reserve_yes, 0); i80(OFFSET.reserve_no, 0); }
  if (collateral) Buffer.from(new PublicKey(collateral).toBytes()).copy(b, OFFSET.collateral_mint);
  b[OFFSET.resolved] = resolved ? 1 : 0;
  b[OFFSET.winning_side] = winningSide;
  b.fill(0, OFFSET.group, OFFSET.group + 32);
  return b;
}
let n = 0;
const entry = (buf) => ({ pubkey: `Pda${String(++n).padStart(4, "0")}`, account: { data: [buf.toString("base64"), "base64"] } });

const baseCandles = (nowMs, price = 50000) =>
  Array.from({ length: 300 }, (_, i) => { const t = Math.floor(nowMs / 60000) * 60 - (i + 1) * 60; return [t, price, price, price, price * (1 + 0.0005 * Math.sin(i)), 1]; });

function world(over = {}) {
  const w = {
    gpa: over.gpa || [],
    spot: { BTC: 50000, SOL: 100, ETH: 3000, ...over.spot },
    krakenSpot: { ...over.krakenSpot },
    tickerAgeMs: over.tickerAgeMs ?? 1000,
    candles: over.candles || ((asset, nowMs) => baseCandles(nowMs, w.spot[asset])),
    calls: [],
    rpcReply: over.rpcReply,
  };
  w.fetch = async (url, init) => {
    url = String(url);
    w.calls.push({ url, headers: init.headers, method: init.method, body: init.body });
    const json = (o, status = 200) => ({ status, text: async () => JSON.stringify(o) });
    if (init.method === "POST") {
      const reply = w.rpcReply ? w.rpcReply(url) : null;
      if (reply === "hang") return new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(new Error("aborted"))));
      return reply || json({ jsonrpc: "2.0", id: 1, result: w.gpa });
    }
    const asset = Object.keys({ BTC: 1, SOL: 1, ETH: 1 }).find((a) => url.includes(`/${a}-USD/`) || url.includes(a === "BTC" ? "XBTUSD" : `${a}USD`));
    if (url.includes("/ticker")) return json({ price: String(w.spot[asset]), time: new Date(NOW_MS - w.tickerAgeMs).toISOString() });
    if (url.includes("/candles")) return json(w.candles(asset, NOW_MS));
    if (url.includes("kraken")) return json({ result: { [`X${asset}`]: { c: [String(w.krakenSpot[asset] ?? w.spot[asset]), "1"] } } });
    return json({}, 404);
  };
  return w;
}

function call(handler, { method = "GET" } = {}) {
  return new Promise((resolve, reject) => {
    const res = { statusCode: 0, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = String(v); },
      end(b) { const r = { status: this.statusCode, headers: this.headers, body: b }; seen.push(r); resolve(r); } };
    handler({ method, headers: {} }, res).catch(reject);
  });
}
const mk = (w, extra = {}) => { const clock = { t: NOW_MS }; const h = createScanHandler({ env: ENV, fetch: w.fetch, now: () => clock.t, gpaTimeoutMs: 200, feedTimeoutMs: 200, ...extra }); h.clock = clock; return h; };

const HOUR = NOW_S + 3600;
const flaggedMarket = () => entry(account({ name: "BTC > $50000 at 21:00 UTC", endTs: HOUR, p: 0.9 }));

test.after(() => {
  assert.ok(seen.length > 10);
  for (const r of seen) {
    assert.deepEqual(scanText(String(r.body), KEY, KEY), []);
    assert.deepEqual(scanText(JSON.stringify(r.headers), KEY, KEY), []);
    assert.ok(!String(r.body).includes("example-provider"));
  }
});

test("a mispriced market is a flagged row; a fair one is not; the body validates against section 14", async () => {
  const w = world({ gpa: [flaggedMarket(), entry(account({ name: "ETH > $3000 at 21:00 UTC", endTs: HOUR, p: 0.5 }))] });
  const r = await call(mk(w));
  assert.equal(r.status, 200);
  const body = JSON.parse(r.body);
  assert.deepEqual(validateScan(body), []);
  assert.equal(body.schema, "mercatrix.scan/1");
  assert.deepEqual(body.counts, { markets: 2, open: 2, parsed: 2, unparsed: 0, flagged: 1 });
  assert.equal(body.rows.length, 1);
  const row = body.rows[0];
  assert.equal(row.asset, "BTC");
  assert.equal(row.strike, 50000);
  assert.equal(row.endTs, HOUR);
  assert.equal(row.secondsLeft, 3600);
  assert.equal(row.side, "NO");
  assert.equal(row.poolPrice.label, "Devnet");
  assert.equal(row.gap.label, "Live");
  assert.ok(Math.abs(row.poolPrice.value - 0.9) < 1e-6);
  assert.ok(Math.abs(row.gap.value) > row.u.value + 0.02);
  assert.ok(row.suggestedUsdc.value > 0 && row.suggestedUsdc.value <= 10);
  assert.ok(row.priceAfter.value < row.poolPrice.value && row.priceAfter.value > row.fair.value - 0.05);
  assert.equal(row.tested, true);
  assert.equal(row.tradable, true);
  assert.equal(row.blockedReason, null);
  assert.equal(row.creator.length, 11);
  assert.match(row.reason, /Buy NO/);
  assert.deepEqual(body.feed.spot.filter((s) => s.asset === "BTC").map((s) => s.source), ["coinbase", "kraken"]);
  assert.equal(body.feed.sourcesAgree, true);
  assert.equal(body.feed.stale, false);
  assert.deepEqual(body.rpc, { fallback: false });
});

test("rpc.fallback is true only when the public node served the market read", async () => {
  const bad = { status: 503, text: async () => "" };
  const fell = JSON.parse((await call(mk(world({ gpa: [flaggedMarket()], rpcReply: (url) => (url === UP ? bad : null) })))).body);
  assert.deepEqual(fell.rpc, { fallback: true });
  assert.deepEqual(validateScan(fell), []);
  const direct = JSON.parse((await call(mk(world({ gpa: [flaggedMarket()] })))).body);
  assert.deepEqual(direct.rpc, { fallback: false });
});

test("fair, u and the pool price are the shared core's numbers", async () => {
  const acct = account({ name: "BTC > $50000 at 21:00 UTC", endTs: HOUR, p: 0.9 });
  const w = world({ gpa: [entry(acct)] });
  const row = JSON.parse((await call(mk(w))).body).rows[0];
  const sigma = sigmaFromCandles("BTC", w.candles("BTC", NOW_MS), NOW_MS);
  const spots = [{ source: "coinbase", price: 50000, atMs: NOW_MS - 1000 }, { source: "kraken", price: 50000, atMs: NOW_MS }];
  const f = fairPrice({ spots, strike: 50000, endMs: HOUR * 1000, nowMs: NOW_MS, sigma });
  const m = decodeMarket(acct);
  assert.equal(row.fair.value, f.F);
  assert.equal(row.u.value, f.u);
  assert.equal(row.poolPrice.value, price(m));
  assert.equal(row.gap.value, price(m) - f.F);
});

test("closed, resolved and expired markets are never listed; unparsable ones are counted", async () => {
  const w = world({
    gpa: [
      flaggedMarket(),
      entry(account({ name: "BTC > $50000 at 21:00 UTC", endTs: HOUR, p: 0.9, resolved: true, winningSide: 1 })),
      entry(account({ name: "BTC > $50000 at 21:00 UTC", endTs: HOUR, p: 0.9, winningSide: 2 })),
      entry(account({ name: "BTC > $50000 at 20:00 UTC", endTs: NOW_S - 5, p: 0.9 })),
      entry(account({ name: "BTC > $50000 at 20:00 UTC", endTs: NOW_S, p: 0.9 })),
      entry(account({ name: "SOL up or down? 5m round", endTs: HOUR, p: 0.9 })),
      entry(account({ name: "SOL<=74.50 by 2026-11-14 08:00Z", endTs: HOUR, p: 0.9 })),
    ],
  });
  const body = JSON.parse((await call(mk(w))).body);
  assert.deepEqual(body.counts, { markets: 7, open: 3, parsed: 1, unparsed: 2, flagged: 1 });
  assert.equal(body.rows.length, 1);
  assert.deepEqual(validateScan(body), []);
});

test("a grouped market is not priced as a single pool", async () => {
  const b = account({ name: "BTC > $50000 at 21:00 UTC", endTs: HOUR, p: 0.9 });
  b.fill(7, OFFSET.group, OFFSET.group + 32);
  const body = JSON.parse((await call(mk(world({ gpa: [entry(b)] })))).body);
  assert.deepEqual(body.counts, { markets: 1, open: 1, parsed: 0, unparsed: 1, flagged: 0 });
});

test("stale feed marks rows not tradable and says so", async () => {
  const body = JSON.parse((await call(mk(world({ gpa: [flaggedMarket()], tickerAgeMs: 60_000 })))).body);
  assert.equal(body.feed.stale, true);
  assert.equal(body.rows.length, 1);
  assert.equal(body.rows[0].tradable, false);
  assert.match(body.rows[0].blockedReason, /Stale price: coinbase is 60 s old/);
});

test("sources that disagree mark rows not tradable", async () => {
  const body = JSON.parse((await call(mk(world({ gpa: [flaggedMarket()], krakenSpot: { BTC: 50500 } })))).body);
  assert.equal(body.feed.sourcesAgree, false);
  assert.equal(body.feed.stale, false);
  assert.equal(body.rows[0].tradable, false);
  assert.match(body.rows[0].blockedReason, /Sources disagree/);
});

test("under 120 s left is not tradable; tested is true only for BTC with 30 to 120 minutes left", async () => {
  const at = (asset, left) => entry(account({ name: `${asset} > $${asset === "BTC" ? 50000 : asset === "SOL" ? 100 : 3000} at 21:00 UTC`, endTs: NOW_S + left, p: 0.9 }));
  const w = world({ gpa: [at("BTC", 100), at("BTC", 1799), at("BTC", 1800), at("BTC", 7200), at("BTC", 7201), at("SOL", 3600)] });
  const rows = JSON.parse((await call(mk(w))).body).rows;
  const by = (asset, left) => rows.find((r) => r.asset === asset && r.secondsLeft === left);
  assert.equal(by("BTC", 100).tradable, false);
  assert.match(by("BTC", 100).blockedReason, /Under 120 s/);
  assert.equal(by("BTC", 100).tested, false);
  assert.deepEqual([1799, 1800, 7200, 7201].map((l) => by("BTC", l).tested), [false, true, true, false]);
  assert.equal(by("SOL", 3600).tested, false);
  assert.equal(by("SOL", 3600).tradable, true);
});

test("rows are sorted by how far the gap exceeds the band", async () => {
  const w = world({ gpa: [entry(account({ name: "BTC > $50000 at 21:00 UTC", endTs: HOUR, p: 0.8 })), entry(account({ name: "BTC > $50000 at 21:00 UTC", endTs: HOUR, p: 0.97 }))] });
  const rows = JSON.parse((await call(mk(w))).body).rows;
  assert.equal(rows.length, 2);
  assert.ok(rows[0].poolPrice.value > rows[1].poolPrice.value);
});

test("a second call within 60 s is served from memory; after 60 s it reads again", async () => {
  const w = world({ gpa: [flaggedMarket()] });
  const h = mk(w);
  const a = await call(h);
  const callsAfterFirst = w.calls.length;
  h.clock.t += 59_000;
  const b = await call(h);
  assert.equal(w.calls.length, callsAfterFirst);
  assert.equal(a.headers["x-scan-cache"], "miss");
  assert.equal(b.headers["x-scan-cache"], "hit");
  assert.equal(a.body, b.body);
  assert.equal(a.headers["cache-control"], "s-maxage=60");
  assert.equal(b.headers["cache-control"], "s-maxage=1");
  h.clock.t += 2_000;
  const c = await call(h);
  assert.equal(c.headers["x-scan-cache"], "miss");
  assert.ok(w.calls.length > callsAfterFirst);
});

test("two calls at once share one read", async () => {
  const w = world({ gpa: [flaggedMarket()] });
  const h = mk(w);
  await Promise.all([call(h), call(h)]);
  assert.equal(w.calls.filter((c) => c.method === "POST").length, 1);
});

test("the key goes upstream as x-api-key, and markets are read with getProgramAccounts on data size 443", async () => {
  const w = world({ gpa: [flaggedMarket()] });
  await call(mk(w));
  const post = w.calls.find((c) => c.method === "POST");
  assert.equal(post.url, UP);
  assert.equal(post.headers["x-api-key"], KEY);
  const rpc = JSON.parse(post.body);
  assert.equal(rpc.method, "getProgramAccounts");
  assert.equal(rpc.params[0], "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
  assert.deepEqual(rpc.params[1].filters, [{ dataSize: 443 }]);
});

test("a JSON-RPC error from the upstream falls back to public devnet", async () => {
  const w = world({
    gpa: [flaggedMarket()],
    rpcReply: (url) => (url === UP ? { status: 200, text: async () => JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32005, message: `rate limited ${UP}?api-key=${KEY}` } }) } : null),
  });
  const r = await call(mk(w));
  assert.equal(r.status, 200);
  assert.equal(JSON.parse(r.body).counts.flagged, 1);
  const posts = w.calls.filter((c) => c.method === "POST");
  assert.deepEqual(posts.map((p) => p.url), [UP, "https://api.devnet.solana.com"]);
});

test("an HTTP error or a timeout from the upstream falls back to public devnet", async () => {
  for (const reply of [{ status: 429, text: async () => "slow down" }, { status: 503, text: async () => "" }, "hang"]) {
    const w = world({ gpa: [flaggedMarket()], rpcReply: (url) => (url === UP ? reply : null) });
    const r = await call(mk(w, { gpaTimeoutMs: 30 }));
    assert.equal(r.status, 200);
  }
});

test("both RPC reads failing returns a fixed error with no upstream text", async () => {
  const w = world({ rpcReply: () => ({ status: 500, text: async () => `boom ${UP}?api-key=${KEY}` }) });
  const r = await call(mk(w));
  assert.equal(r.status, 502);
  assert.equal(r.body, JSON.stringify({ error: "rpc unavailable" }));
  assert.equal(r.headers["cache-control"], "no-store");
  const again = await call(mk(w));
  assert.equal(again.status, 502);
});

test("no price feed at all returns a fixed error; one failing asset only drops that asset", async () => {
  const w = world({ gpa: [flaggedMarket()] });
  const dead = async (url, init) => (init.method === "POST" ? w.fetch(url, init) : { status: 500, text: async () => "x" });
  const r = await call(createScanHandler({ env: ENV, fetch: dead, now: () => NOW_MS, feedTimeoutMs: 50 }));
  assert.equal(r.status, 502);
  assert.equal(r.body, JSON.stringify({ error: "price feed unavailable" }));

  const w2 = world({ gpa: [flaggedMarket(), entry(account({ name: "SOL > $100 at 21:00 UTC", endTs: HOUR, p: 0.9 }))] });
  const noBtc2 = async (url, init) => (/BTC-USD|XBTUSD/.test(String(url)) ? { status: 500, text: async () => "x" } : w2.fetch(url, init));
  const ok = JSON.parse((await call(createScanHandler({ env: ENV, fetch: noBtc2, now: () => NOW_MS, feedTimeoutMs: 50 }))).body);
  assert.deepEqual(ok.counts, { markets: 2, open: 2, parsed: 1, unparsed: 1, flagged: 1 });
  assert.equal(ok.rows[0].asset, "SOL");
});

test("only GET is served", async () => {
  const w = world({ gpa: [] });
  for (const method of ["POST", "PUT", "DELETE", "HEAD"]) {
    const r = await call(mk(w), { method });
    assert.equal(r.status, 405);
    assert.equal(r.headers.allow, "GET");
  }
  assert.equal(w.calls.length, 0);
});

test("future-change: candles that close after now change nothing; a closed candle does", async () => {
  const candles = baseCandles(NOW_MS);
  const nowCandle = [Math.floor(NOW_MS / 60000) * 60, 1, 1e9, 1, 1e9, 1];
  const future = [...candles, nowCandle, [nowCandle[0] + 60, 1, 1, 1, 7, 1], [nowCandle[0] + 600, 1, 1, 1, 1e9, 1]];
  const base = sigmaFromCandles("BTC", candles, NOW_MS);
  assert.equal(sigmaFromCandles("BTC", future, NOW_MS), base);
  assert.equal(sigmaFromCandles("BTC", [...candles].reverse(), NOW_MS), base);
  const leaky = candles.map((c, i) => (i === 0 ? [c[0], c[1], c[2], c[3], c[4] * 1.2, c[5]] : c));
  assert.notEqual(sigmaFromCandles("BTC", leaky, NOW_MS), base);

  const rowFor = async (cs) => JSON.parse((await call(mk(world({ gpa: [flaggedMarket()], candles: () => cs })))).body).rows[0];
  const a = await rowFor(candles);
  const b = await rowFor(future);
  assert.equal(b.fair.value, a.fair.value);
  assert.equal(b.u.value, a.u.value);
});

test("scanRows is pure: same input, same body", () => {
  const markets = [{ pda: "P", ...decodeMarket(account({ name: "BTC > $50000 at 21:00 UTC", endTs: HOUR, p: 0.9 })) }];
  const feed = { assets: { BTC: { spots: [{ source: "coinbase", price: 50000, atMs: NOW_MS }, { source: "kraken", price: 50000, atMs: NOW_MS }], sigma: 0.4 } } };
  assert.deepEqual(scanRows({ markets, feed, nowMs: NOW_MS }), scanRows({ markets, feed, nowMs: NOW_MS }));
});

test("validateScan rejects a renamed field, a wrong label and an unflagged row", () => {
  const good = scanRows({
    markets: [{ pda: "P", ...decodeMarket(account({ name: "BTC > $50000 at 21:00 UTC", endTs: HOUR, p: 0.9 })) }],
    feed: { assets: { BTC: { spots: [{ source: "coinbase", price: 50000, atMs: NOW_MS }, { source: "kraken", price: 50000, atMs: NOW_MS }], sigma: 0.4 } } },
    nowMs: NOW_MS,
  });
  assert.deepEqual(validateScan(good), []);
  const clone = () => JSON.parse(JSON.stringify(good));
  const renamed = clone(); renamed.rows[0].poolprice = renamed.rows[0].poolPrice; delete renamed.rows[0].poolPrice;
  assert.ok(validateScan(renamed).length > 0);
  const label = clone(); label.rows[0].fair.label = "Devnet";
  assert.ok(validateScan(label).length > 0);
  const close = clone(); close.rows[0].gap.value = 0.01;
  assert.ok(validateScan(close).length > 0);
  const schema = clone(); schema.schema = "mercatrix.scan/2";
  assert.ok(validateScan(schema).length > 0);
});

test("the generated dashboard function is self-contained and runs with no node_modules", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scan-gen-"));
  build(dir);
  const scanFile = path.join(dir, "scan.js");
  const src = fs.readFileSync(scanFile, "utf8");
  assert.ok(!/require\(["'](@|\.)/.test(src), "no package or relative require left");
  const w = world({ gpa: [flaggedMarket()] });
  const saved = { fetch: globalThis.fetch, now: Date.now, env: { ...process.env } };
  try {
    globalThis.fetch = w.fetch;
    Date.now = () => NOW_MS;
    process.env.RPC_URL = UP;
    process.env.RPC_KEY = KEY;
    const handler = require(scanFile);
    assert.deepEqual(handler.config, { api: { bodyParser: false } });
    const r = await call(handler);
    assert.equal(r.status, 200);
    assert.deepEqual(validateScan(JSON.parse(r.body)), []);
    assert.equal(JSON.parse(r.body).counts.flagged, 1);
  } finally {
    globalThis.fetch = saved.fetch;
    Date.now = saved.now;
    for (const k of ["RPC_URL", "RPC_KEY"]) if (saved.env[k] === undefined) delete process.env[k]; else process.env[k] = saved.env[k];
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the generated files carry no key, no upstream host and no secret-shaped string", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scan-gen-"));
  try {
    for (const p of build(dir)) assert.deepEqual(scanText(fs.readFileSync(p, "utf8"), KEY, KEY), [], p);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a cache hit sends the seconds left in the cache, not 60", async () => {
  const w = world({ gpa: [flaggedMarket()] });
  const h = mk(w);
  await call(h);
  h.clock.t += 20_000;
  const b = await call(h);
  assert.equal(b.headers["x-scan-cache"], "hit");
  assert.equal(b.headers["cache-control"], "s-maxage=40");
});

test("a zero-reserve pool is never a flagged row; it counts as unparsed", async () => {
  const w = world({ gpa: [flaggedMarket(), entry(account({ name: "BTC > $50000 at 21:00 UTC", endTs: HOUR, p: 0.9, empty: true }))] });
  const body = JSON.parse((await call(mk(w))).body);
  assert.equal(body.rows.length, 1);
  assert.equal(body.counts.open, 2);
  assert.equal(body.counts.parsed, 1);
  assert.equal(body.counts.unparsed, 1);
  assert.deepEqual(validateScan(body), []);
});

test("a pool on another collateral mint stays flagged but is not tradable", async () => {
  const other = "So11111111111111111111111111111111111111112";
  const w = world({ gpa: [flaggedMarket(), entry(account({ name: "BTC > $50000 at 21:00 UTC", endTs: HOUR, p: 0.9, collateral: other }))] });
  const body = JSON.parse((await call(mk(w))).body);
  assert.equal(body.rows.length, 2);
  const tradable = body.rows.filter((r) => r.tradable);
  const blocked = body.rows.filter((r) => !r.tradable);
  assert.equal(tradable.length, 1);
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].blockedReason, "Other collateral");
  assert.deepEqual(validateScan(body), []);
});
