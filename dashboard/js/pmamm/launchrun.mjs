
import { endMinute } from "./format.mjs";
import { TOPUP_NOTE, fundMusdc } from "./topup.mjs";

export const RECORD_KEY = "mercatrix.launch.v1";
export const FAUCET_URL = "https://pm-amm-devnet.vercel.app/api/faucet";
export const MIN_MINUTES = 7;
export const MAX_DEPOSIT = 4;
export const MIN_DEPOSIT = 1;
export const DURATIONS = [7, 30, 60];
export const KEEP_MIN_MINUTES = 30;
export const BURNER_USDC = 5;
export const KEEP_MAX_DEPOSIT = 3;
export const POLL_MS = 15_000;
export const AGREE_LIMIT = 0.002;
export const SETTLE_RETRY_MS = 60_000;
export const SETTLE_AFTER_MS = 5_000;
export const MIN_LAMPORTS = 30_000_000;
const EWMA = { prior: 0.7, halfLifeS: 3600, floor: 0.05 };
const USDC = 1e6;
const MIN_KEEP_BUDGET = 1;
const DEFAULT_LIMITS = { maxTrade: 1, maxLoss: 2, minEdge: 0.01 };
const FINAL_PHASES = new Set(["done", "held", "failed", "dry-ended"]);
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const fmt = (n) => Number(n).toLocaleString("en-US", { maximumFractionDigits: 2 });
const hhmm = (ms) => iso(ms).slice(11, 16);

const getJson = async (fetchFn, url) => {
  const r = await fetchFn(url, { headers: { accept: "application/json" } });
  if (!r.ok) throw new Error(`http ${r.status}`);
  return r.json();
};

// Public links to the one candle the settlement used. Coinbase returns exactly that candle when start = end. Kraken's OHLC
// has no end and keeps only the last 720 one-minute candles (12 hours): the row at `time` is first while it is kept.
export const candleLinks = (startMs) => ({
  coinbase: `https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60&start=${iso(startMs)}&end=${iso(startMs)}`,
  kraken: `https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1&since=${Math.floor(startMs / 1000)}`,
  time: Math.floor(startMs / 1000),
});

export function browserFeed(fetchFn) {
  const cbCandles = (startMs, endMs) => `https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60&start=${iso(startMs)}&end=${iso(endMs)}`;
  const krCandles = (startMs) => `https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1&since=${Math.floor(startMs / 1000) - 60}`;
  const cb = async (startMs, endMs) => {
    const url = cbCandles(startMs, endMs);
    const rows = await getJson(fetchFn, url);
    return { url, rows: rows.map((c) => ({ startMs: c[0] * 1000, low: c[1], high: c[2], close: c[4] })).sort((a, b) => a.startMs - b.startMs) };
  };
  const kr = async (startMs) => {
    const url = krCandles(startMs);
    const j = await getJson(fetchFn, url);
    const rows = Object.entries(j.result).find(([k]) => k !== "last")[1];
    return { url, rows: rows.map((c) => ({ startMs: c[0] * 1000, low: Number(c[3]), high: Number(c[2]), close: Number(c[4]) })) };
  };
  return {
    async spots(nowMs) {
      const got = await Promise.allSettled([
        getJson(fetchFn, "https://api.exchange.coinbase.com/products/BTC-USD/ticker").then((j) => ({ source: "coinbase", price: Number(j.price), atMs: Math.min(Date.parse(j.time), nowMs) })),
        getJson(fetchFn, "https://api.kraken.com/0/public/Ticker?pair=XBTUSD").then((j) => ({ source: "kraken", price: Number(Object.values(j.result)[0].c[0]), atMs: nowMs })),
      ]);
      return got.filter((g) => g.status === "fulfilled" && g.value.price > 0 && Number.isFinite(g.value.atMs)).map((g) => g.value);
    },
    async history(nowMs) {
      const { rows } = await cb(nowMs - 290 * 60_000, nowMs);
      return rows.filter((c) => c.startMs + 60_000 <= nowMs).map((c) => ({ price: c.close, atMs: c.startMs + 60_000 }));
    },
    async closes(startMs, nowMs) {
      const pick = (src, { url, rows }) => {
        const row = rows.find((r) => r.startMs === startMs);
        return row && startMs + 60_000 <= nowMs ? { close: row.close, low: row.low, high: row.high, url, startMs } : null;
      };
      const [a, b] = await Promise.allSettled([cb(startMs - 60_000, startMs + 120_000), kr(startMs)]);
      return { coinbase: a.status === "fulfilled" ? pick("coinbase", a.value) : null, kraken: b.status === "fulfilled" ? pick("kraken", b.value) : null };
    },
  };
}

export const SETTLE_RULE = "YES if the mean of the Coinbase and Kraken 1-minute closes is at or above the strike. If the two closes differ by more than 0.2%, retry once after 1 minute, then do not resolve.";

export function settleCandles({ strike, closes, limit = AGREE_LIMIT }) {
  const held = (reason, extra = {}) => ({ status: "held", outcome: null, heldReason: reason, ...extra });
  for (const [src, label] of [["coinbase", "Coinbase"], ["kraken", "Kraken"]]) {
    const c = closes?.[src];
    if (!c || !(c.close > 0)) return held(`Held. No closed 1-minute candle from ${label} yet.`, { missing: src });
  }
  const cb = closes.coinbase.close;
  const kr = closes.kraken.close;
  const diff = Math.abs(cb / kr - 1);
  if (diff > limit) {
    return held(`Held. Sources disagree. The 1-minute closes were $${fmt(cb)} on Coinbase and $${fmt(kr)} on Kraken, ${(diff * 100).toFixed(2)}% apart. The limit is ${(limit * 100).toFixed(1)}%, so the market is not resolved.`, { diff });
  }
  const mean = (cb + kr) / 2;
  return { status: "resolved", outcome: mean >= strike ? "YES" : "NO", mean, diff, heldReason: null };
}

export const poolName = (strike, endMs) => {
  const name = `BTC above ${fmt(strike)} at ${hhmm(endMs)}Z`;
  if (new TextEncoder().encode(name).length > 32) throw new Error(`launch: market name "${name}" is over 32 bytes`);
  return name;
};
// The first 1-minute candle that closes at or after endTs.
export const candleStartMs = (endTs) => Math.ceil(endTs / 60) * 60_000 - 60_000;
export const defaultStrike = (mid) => Math.round(mid / 25) * 25;

export function clampForm(f) {
  const num = (v, d) => (Number.isFinite(Number(v)) && v !== "" && v !== null ? Number(v) : d);
  const asked = num(f.minutes, MIN_MINUTES);
  const minutes = DURATIONS.reduce((best, d) => (Math.abs(d - asked) < Math.abs(best - asked) ? d : best), DURATIONS[0]);
  const keep = Boolean(f.keep) && minutes >= KEEP_MIN_MINUTES;
  return {
    strike: Math.max(1, num(f.strike, 0)),
    minutes,
    deposit: Math.max(MIN_DEPOSIT, Math.min(keep ? KEEP_MAX_DEPOSIT : MAX_DEPOSIT, num(f.deposit, keep ? KEEP_MAX_DEPOSIT : MAX_DEPOSIT))),
    keep,
    limits: { ...DEFAULT_LIMITS, ...(f.limits || {}) },
  };
}

export function keeperPlan(f, usdcRaw) {
  const balance = Number.isFinite(usdcRaw) && usdcRaw !== null ? usdcRaw / USDC : BURNER_USDC;
  const budget = Math.max(0, Math.round((balance - f.deposit) * 1e6) / 1e6);
  if (!f.keep) return { balance, budget, maxLoss: f.limits.maxLoss, maxTrade: f.limits.maxTrade };
  const maxLoss = Math.min(f.limits.maxLoss, budget);
  const maxTrade = Math.min(f.limits.maxTrade, maxLoss);
  return { balance, budget, maxLoss, maxTrade };
}

export function liveCreatorResult(M, R, b) {
  if (typeof b.lpYes !== "number" || typeof b.lpNo !== "number" || !R.walletStart) return null;
  const price = Math.min(1, Math.max(0, R.fair.F));
  return M.accounting.creatorValue({
    deposit: R.deposit, lp: { yes: b.lpYes / USDC, no: b.lpNo / USDC }, wallet: { yes: (b.yes ?? 0) / USDC, no: (b.no ?? 0) / USDC },
    keeperUsdcNet: (b.usdc - R.walletStart.usdc) / USDC + R.deposit, feeShare: 0, yesPrice: price,
  }).total;
}

export function createLaunch(deps) {
  const { M, storage, fetchFn, origin, now = () => Date.now(), onChange = () => {} } = deps;
  const feed = deps.feed ?? browserFeed(fetchFn);
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  let R = null;
  let form = clampForm({ strike: 0, minutes: MIN_MINUTES, deposit: MAX_DEPOSIT, keep: false });
  let wallet = { status: "none", address: null, lamports: null, usdc: null, error: null };
  let preview = null;
  let ewma = null;
  let busy = false;
  let formTouched = false;
  let notice = null;
  let lastRaw;

  const changed = () => onChange();
  const save = () => {
    if (!R) return;
    lastRaw = JSON.stringify(R);
    storage.setItem(RECORD_KEY, lastRaw);
  };

  // Chromium delivers a localStorage write to other tabs late, so a tab that waited for the lock pauses before it reads (see journal.cjs).
  const STORAGE_SYNC_MS = 250;
  async function locked(fn) {
    const locks = deps.locks ?? globalThis.navigator?.locks;
    if (!locks) return fn();
    const name = "mercatrix.launch.run";
    const free = await locks.request(name, { mode: "exclusive", ifAvailable: true }, (lock) => (lock ? Promise.resolve(fn()).then((value) => ({ value })) : null));
    if (free) return free.value;
    return locks.request(name, { mode: "exclusive" }, async () => { await sleep(STORAGE_SYNC_MS); return fn(); });
  }

  function adopt() {
    const raw = storage.getItem(RECORD_KEY);
    if (raw === lastRaw) return false;
    lastRaw = raw;
    try { R = JSON.parse(raw || "null"); } catch { R = null; }
    if (R && R.v !== 1) R = null;
    if (R) {
      ewma = Object.assign(new M.fair.EwmaVol(EWMA.prior, EWMA.halfLifeS, EWMA.floor), R.ewma || {});
      form = clampForm({ ...R.form });
      formTouched = true;
    }
    return true;
  }
  const burner = () => M.loadOrCreateBurner(storage);
  const address = () => burner().publicKey.toBase58();

  async function withChain(fn) {
    const b = burner();
    return M.withSendLock(b.publicKey.toBase58(), async () => {
      const connection = M.createConnection(origin);
      const journal = M.intents.createJournal(M.createIntentStore(storage));
      return fn(M.createChain({ connection, signer: M.keypairSigner(b), journal }), journal);
    });
  }

  function load() {
    lastRaw = undefined;
    adopt();
    try { wallet.address = storage.getItem("mercatrix.burner.v1") ? address() : null; } catch { wallet.address = null; }
    if (wallet.address) wallet.status = "ready";
    changed();
    return R;
  }

  function setForm(patch) {
    if (R && !FINAL_PHASES.has(R.phase)) return;
    form = clampForm({ ...form, ...patch, limits: { ...form.limits, ...(patch.limits || {}) } });
    formTouched = true;
    changed();
  }

  async function post(url, body) {
    try {
      const r = await fetchFn(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      let json = {};
      try { json = await r.json(); } catch {}
      return { status: r.status, json };
    } catch { return { status: 0, json: {} }; }
  }
  const until = async (read, ok, tries = 30) => {
    let last;
    for (let i = 0; i < tries; i++) { last = await read(); if (ok(last)) return last; await sleep(1000); }
    return last;
  };

  async function readWallet() {
    const bal = await withChain((chain) => chain.balances());
    wallet = { ...wallet, address: address(), lamports: bal.lamports, usdc: bal.usdc };
    return bal;
  }

  async function getWallet() {
    if (wallet.status === "asking") return wallet;
    wallet = { ...wallet, status: "asking", error: null, notice: null };
    changed();
    let topupNote = null;
    try {
      wallet.address = address();
      let bal = await readWallet();
      if (bal.lamports === 0) {
        const s = await post(`${origin}/api/sponsor`, { pubkey: wallet.address });
        if (s.status === 0 || s.status === 502) throw Object.assign(new Error("rpc"), { kind: "rpc" });
        if (s.status !== 200) throw Object.assign(new Error("sponsor"), { kind: "sponsor" });
        bal = await until(readWallet, (b) => b.lamports >= MIN_LAMPORTS);
        if (bal.lamports < MIN_LAMPORTS) throw Object.assign(new Error("sponsor"), { kind: "sponsor" });
        if (s.json.musdc > 0) bal = await until(readWallet, (b) => b.usdc >= MIN_DEPOSIT * USDC);
      }
      if (bal.usdc < MIN_DEPOSIT * USDC) {
        const f = await fundMusdc({ fetchFn, origin, address: wallet.address, faucetUrl: FAUCET_URL });
        if (f.via) bal = await until(readWallet, (b) => b.usdc >= MIN_DEPOSIT * USDC);
        if (bal.usdc < MIN_DEPOSIT * USDC) {
          const kind = f.via === null && f.reason === "rpc" ? "rpc" : f.via === null && f.reason === "refused" ? "topup" : f.via === null && f.reason === "busy" ? "busy" : "faucet";
          throw Object.assign(new Error(kind), { kind });
        }
        if (f.via === "sponsor") topupNote = TOPUP_NOTE;
      }
      wallet = { ...wallet, status: "ready", error: null, notice: topupNote };
    } catch (e) {
      wallet = { ...wallet, status: "error", error: e.kind || "rpc" };
    }
    changed();
    return wallet;
  }

  async function buildEwma(nowMs) {
    const w = new M.fair.EwmaVol(EWMA.prior, EWMA.halfLifeS, EWMA.floor);
    for (const c of await feed.history(nowMs)) if (c.atMs <= nowMs) w.update(c.price, c.atMs);
    return w;
  }

  function priceNow(spots, nowMs, endMs, strike, w) {
    if (spots.length < 2) return { ok: false, reason: "A price source did not answer. Launch waits." };
    const check = M.policy.checkPrices(spots, nowMs);
    const f = M.fair.fairPrice({ spots, strike, endMs, nowMs, sigma: w.sigma });
    return { ok: check.ok, reason: check.ok ? null : check.reason, F: f.F, u: f.u, sigma: f.sigma, mid: (spots[0].price + spots[1].price) / 2, spots, atMs: nowMs };
  }

  async function refreshFair() {
    if (R && !FINAL_PHASES.has(R.phase)) return;
    const nowMs = now();
    try {
      const [spots, w] = await Promise.all([feed.spots(nowMs), buildEwma(nowMs)]);
      if (spots.length < 2) { preview = { ok: false, reason: "A price source did not answer. Launch waits.", atMs: nowMs }; changed(); return; }
      const mid = (spots[0].price + spots[1].price) / 2;
      if (!formTouched || !(form.strike > 0)) form = { ...form, strike: defaultStrike(mid) };
      const endMs = Math.ceil((nowMs / 1000 + form.minutes * 60) / 60) * 60_000;
      preview = { ...priceNow(spots, nowMs, endMs, form.strike, w), endMs };
    } catch {
      preview = { ok: false, reason: "The price sources did not answer. Launch waits.", atMs: nowMs };
    }
    changed();
  }

  async function start({ dry = false } = {}) {
    if (busy) return;
    busy = true;
    try {
      await locked(async () => {
        adopt();
        if (R && !FINAL_PHASES.has(R.phase)) { notice = "A market is already running in this browser"; return; }
        notice = null;
        if (!dry && wallet.status !== "ready") return;
        const nowMs = now();
        const f = clampForm(form);
        const plan = keeperPlan(f, wallet.usdc);
        if (!dry && f.keep && plan.budget < MIN_KEEP_BUDGET) { notice = "Keeping needs at least 1 mUSDC left after the deposit. Lower the deposit or turn keeping off."; return; }
        const [spots, w] = await Promise.all([feed.spots(nowMs), buildEwma(nowMs)]);
        const endMs = Math.ceil((nowMs / 1000 + f.minutes * 60) / 60) * 60_000;
        const p = priceNow(spots, nowMs, endMs, f.strike, w);
        if (!p.ok) { preview = { ...p, endMs }; return; }
        const runId = (await M.intents.actionIntentId("launch", "run", nowMs, f.strike, f.minutes)).slice(0, 8);
        const name = poolName(f.strike, endMs);
        ewma = w;
        const seedBps = Math.round(Math.min(0.99, Math.max(0.01, p.F)) * 10_000);
        R = {
          v: 1, runId, phase: dry ? "dry" : "creating", mode: dry ? "dry-run" : "live", keep: f.keep || dry, userKeep: f.keep,
          form: f, startMs: nowMs, plannedEndMs: endMs, endTs: endMs / 1000, strike: f.strike, deposit: f.deposit, name, seedBps,
          question: `BTC above $${fmt(f.strike)} at ${hhmm(endMs)} UTC?`,
          fair: { F: p.F, u: p.u, sigma: p.sigma, spots: p.spots, atMs: nowMs, ok: true, reason: null },
          sigmaAtOpen: p.sigma, ewma: null,
          controls: M.controls.initial({ mode: dry ? "dry-run" : "live", limits: { maxTrade: Math.round(plan.maxTrade * USDC), maxLoss: Math.round(plan.maxLoss * USDC), minEdge: f.limits.minEdge }, nowMs }),
          stale: M.policy.newStaleTracker(), actions: [], trades: [], lastAction: null, lastReprice: null, lastPollMs: nowMs, step: 0,
          pda: null, createSignature: null, createIntentId: null, poolPrice: seedBps / 10_000, walletStart: null, holdings: { usdc: 0, yes: 0, no: 0 }, spentRaw: 0, feeRaw: 0, budgetRaw: f.keep && !dry ? Math.round(plan.budget * USDC) : null,
          stopRequested: false, settlement: null, resolveSignature: null, claimSignatures: null, creatorResult: null, liveResult: null, error: null, fails: 0,
        };
        R.ewma = { variancePerS: ewma.variancePerS, last: ewma.last };
        if (dry) act("Dry run: Skip", `Would launch at fair price, ${(p.F * 100).toFixed(1)}%, with ${f.deposit} mUSDC. Nothing sent.`, nowMs);
        save();
      });
    } finally { busy = false; changed(); }
    if (R && R.phase === "creating") await tick({ force: true });
  }

  function sample(nowMs) {
    R.samples = [...(R.samples || []), { t: nowMs, f: R.fair.F, p: R.poolPrice }].slice(-240);
  }

  function act(kind, reason, atMs, signature = null) {
    const a = { at: iso(atMs), kind, reason, signature };
    R.actions.unshift(a);
    R.actions.length = Math.min(R.actions.length, 50);
    R.lastAction = a;
  }

  async function stop() {
    await locked(async () => {
      adopt();
      if (!R || FINAL_PHASES.has(R.phase) || R.settlement) return;
      R.stopRequested = true;
      const nowMs = now();
      R.controls = M.controls.step(R.controls, { nowMs, stop: true });
      if (R.mode === "dry-run") R.phase = "dry-ended";
      act(R.mode === "dry-run" ? "Dry run: Skip" : "Skip", R.mode === "dry-run" ? "Dry run ended by you. Nothing was sent." : "Re-pricing stopped by you. The market stays open. Settlement still runs.", nowMs);
      save();
    });
    changed();
  }

  async function reset() {
    await locked(async () => {
      adopt();
      if (R && !FINAL_PHASES.has(R.phase)) return;
      R = null; ewma = null; preview = null;
      storage.removeItem(RECORD_KEY);
      lastRaw = null;
    });
    changed();
  }

  async function create() {
    const out = await withChain(async (chain) => {
      if (!R.walletStart) {
        const b = await chain.balances();
        if (b.lamports < MIN_LAMPORTS) throw Object.assign(new Error("sol"), { kind: "sol" });
        if (b.usdc < R.deposit * USDC) throw Object.assign(new Error("usdc"), { kind: "usdc" });
        R.walletStart = { usdc: b.usdc, lamports: b.lamports };
        save();
      }
      R.createIntentId ??= await M.intents.actionIntentId(R.runId, "createMarket", R.name, R.plannedEndMs / 1000);
      save();
      const durationSecs = Math.max(360, Math.round(R.plannedEndMs / 1000 - now() / 1000));
      const made = await chain.createMarket({ name: R.name, durationSecs, seedBps: R.seedBps, depositUsdc: R.deposit, intentId: R.createIntentId });
      const [pool] = await chain.readPools([made.pda]);
      return { made, pool };
    });
    R.pda = out.made.pda;
    R.createSignature = out.made.signature;
    if (out.pool) { R.endTs = out.pool.endTs; R.poolPrice = M.curve.price(out.pool); R.question = `BTC above $${fmt(R.strike)} at ${endMinute(R.endTs)} UTC?`; }
    R.phase = "running";
    R.error = null;
    sample(now());
    act("Launch", `Launched at fair price, ${(R.seedBps / 100).toFixed(1)}%, with ${R.deposit} mUSDC. ${R.keep ? "Re-pricing is on." : "Re-pricing is off, so the price moves only with trades."} Settles at ${endMinute(R.endTs)} UTC.`, now(), R.createSignature);
    save();
  }

  async function poll(nowMs) {
    const spots = await feed.spots(nowMs);
    const fresh = spots.filter((s) => !R.fair.spots.some((o) => o.source === s.source && o.atMs >= s.atMs));
    if (spots.length === 2) {
      const check = M.policy.checkPrices(spots, nowMs);
      const sigmaBefore = ewma.sigma;
      const f = M.fair.stepFair({ spots, strike: R.strike, endMs: R.endTs * 1000, nowMs, ewma }, "coinbase");
      R.fair = { F: f.F, u: f.u, sigma: f.sigma ?? sigmaBefore, spots, atMs: nowMs, ok: check.ok, reason: check.ok ? null : check.reason };
      R.stale = M.policy.stepStaleTracker(R.stale, check, nowMs);
      R.ewma = { variancePerS: ewma.variancePerS, last: ewma.last };
      return { check, spots, fair: f, fresh };
    }
    const check = { ok: false, cause: "stale", stale: [], reason: "A price source did not answer." };
    R.stale = M.policy.stepStaleTracker(R.stale, check, nowMs);
    R.fair = { ...R.fair, ok: false, reason: check.reason };
    return { check, spots, fair: null, fresh };
  }

  async function readPool(nowMs) {
    let pool;
    if (R.mode === "dry-run") pool = M.curve.seedPool({ price: R.seedBps / 10_000, depositRaw: R.deposit * USDC, nowS: Math.floor(R.startMs / 1000), endTs: R.endTs });
    else {
      try { pool = (await withChain((chain) => chain.readPools([R.pda])))[0]; } catch { pool = null; }
      if (pool) R.poolPrice = M.curve.price(pool);
    }
    sample(nowMs);
    let bal = null;
    if (R.mode === "live") { try { bal = await withChain((chain) => chain.balances(R.pda)); } catch {} }
    if (bal) R.liveResult = liveCreatorResult(M, R, bal);
    return { pool, bal };
  }

  async function noteTrade(d) {
    await locked(async () => {
      adopt();
      if (!R || R.mode !== "live" || !["running", "settling"].includes(R.phase) || (d.pda && d.pda !== R.pda)) return;
      if (R.trades.some((t) => t.signature === d.signature)) return;
      const nowMs = now();
      const before = d.before ?? R.poolPrice;
      await readPool(nowMs);
      R.trades.unshift({ at: iso(d.atMs ?? nowMs), by: "card", side: d.side, direction: d.side === "YES" ? "usdcToYes" : "usdcToNo", usdcIn: d.usdc, priceBefore: before, priceAfter: d.after ?? R.poolPrice, signature: d.signature });
      save();
    });
    changed();
  }

  async function runStep(nowMs) {
    const { check, spots, fair } = await poll(nowMs);
    const { pool, bal } = await readPool(nowMs);
    if (!R.keep) { R.controls = M.controls.step(R.controls, { nowMs, stop: R.stopRequested }); return; }
    if (bal && !R.stopRequested) R.holdings = { usdc: bal.usdc, yes: bal.yes ?? 0, no: bal.no ?? 0 };
    const loss = Math.max(0, R.spentRaw - R.feeRaw - (R.holdings.yes * R.fair.F + R.holdings.no * (1 - R.fair.F)));
    R.controls = M.controls.step(R.controls, { nowMs, stop: R.stopRequested, realizedLoss: loss, breaker: R.stale.tripped ? R.stale.tripReason : null, hold: check.ok ? null : check.reason });
    if (!pool || !fair || spots.length < 2) return;
    if (R.budgetRaw != null && R.spentRaw >= R.budgetRaw) {
      if (!R.lastAction || R.lastAction.reason !== "Keeper budget used") act("Skip", "Keeper budget used", nowMs);
      return;
    }
    const d = M.policy.decide({ nowMs, pool, spots, fair: { F: fair.F, u: fair.u }, sigma: fair.sigma, sigmaAtOpen: R.sigmaAtOpen, lastReprice: R.lastReprice, holdings: R.holdings, controls: R.controls, keep: true, rules: M.policy.KEEPER });
    if (d.kind !== "Trade") {
      const last = R.lastAction;
      if (!last || last.reason !== d.reason) act(R.mode === "dry-run" ? `Dry run: ${d.kind}` : d.kind, d.reason, nowMs);
      return;
    }
    if (R.mode === "dry-run") { act("Dry run: Trade", `${d.reason} Not sent.`, nowMs); R.lastReprice = { spot: d.spot, atMs: nowMs }; return; }
    let sig = null;
    for (const [i, leg] of d.legs.entries()) {
      const id = await M.intents.intentId(R.runId, R.pda, R.step++, leg.direction, leg.amountIn, "browser", i);
      const res = await withChain((chain) => chain.swap({ pda: R.pda, direction: leg.direction, amountIn: leg.amountIn, intentId: id }));
      sig = res.signature;
      R.trades.unshift({ at: iso(nowMs), side: leg.direction.endsWith("Yes") ? "YES" : "NO", direction: leg.direction, usdcIn: leg.direction.startsWith("usdc") ? leg.amountIn / USDC : 0, priceBefore: R.poolPrice, priceAfter: leg.priceAfter, signature: sig });
      if (leg.direction.startsWith("usdc")) { R.spentRaw += leg.amountIn; R.feeRaw += Math.floor(leg.amountIn * 0.01); }
      R.poolPrice = leg.priceAfter;
    }
    R.lastReprice = { spot: d.spot, atMs: nowMs };
    try { const b = await withChain((chain) => chain.balances(R.pda)); R.holdings = { usdc: b.usdc, yes: b.yes, no: b.no }; } catch {}
    act("Trade", d.reason, nowMs, sig);
  }

  async function settleStep(nowMs) {
    if (!R.settlement) R.settlement = { status: "pending", attempts: 0, nextTryMs: candleStartMs(R.endTs) + 60_000 + SETTLE_AFTER_MS, closes: null };
    const s = R.settlement;
    if (s.status === "pending") {
      if (nowMs < s.nextTryMs) return;
      const startMs = candleStartMs(R.endTs);
      const closes = await feed.closes(startMs, nowMs).catch(() => ({ coinbase: null, kraken: null }));
      const r = settleCandles({ strike: R.strike, closes });
      s.attempts += 1;
      s.closes = closes;
      s.startMs = startMs;
      if (r.status === "resolved") Object.assign(s, { status: "resolved", outcome: r.outcome, mean: r.mean, diff: r.diff, atMs: nowMs, heldReason: null });
      else if (s.attempts >= 2) { Object.assign(s, { status: "held", outcome: null, atMs: nowMs, diff: r.diff ?? null, heldReason: r.heldReason }); R.phase = "held"; act("Settle", r.heldReason, nowMs); }
      else { s.nextTryMs = nowMs + SETTLE_RETRY_MS; s.lastHeld = r.heldReason; }
      save();
      if (s.status !== "resolved") return;
      act("Settle", `1-minute closes were $${fmt(closes.coinbase.close)} on Coinbase and $${fmt(closes.kraken.close)} on Kraken, ${(r.diff * 100).toFixed(3)}% apart, ${r.mean >= R.strike ? "at or above" : "below"} the $${fmt(R.strike)} strike. Resolving ${r.outcome}.`, nowMs);
      R.phase = "resolving";
    }
    if (R.phase === "resolving") {
      if (R.mode === "dry-run") return;
      R.resolveSignature = await withChain(async (chain) => chain.resolve(R.pda, s.outcome.toLowerCase(), await M.intents.actionIntentId(R.runId, "resolve", R.pda)));
      R.phase = "claiming";
      save();
    }
    if (R.phase === "claiming") {
      R.claimSignatures = await withChain(async (chain) => chain.claimAll(R.pda, await M.intents.actionIntentId(R.runId, "claimAll", R.pda)));
      const after = await withChain((chain) => chain.balances());
      R.creatorResult = (after.usdc - R.walletStart.usdc) / USDC;
      R.phase = "done";
      R.lastAction = { ...R.lastAction, signature: R.resolveSignature };
      save();
    }
  }

  async function tick({ force = false } = {}) {
    if (busy) return;
    if (adopt()) changed();
    if (!R || FINAL_PHASES.has(R.phase)) return;
    busy = true;
    try {
      await locked(async () => {
        adopt();
        if (!R || FINAL_PHASES.has(R.phase)) return;
        const nowMs = now();
        try {
          if (R.phase === "creating") await create();
          if (R.phase === "dry" && nowMs >= R.endTs * 1000) { R.phase = "dry-ended"; act("Dry run: Skip", "Market end time reached. Nothing was sent.", nowMs); }
          else if (R.phase === "dry" || R.phase === "running") {
            if (nowMs < R.endTs * 1000) {
              if (force || nowMs - R.lastPollMs >= POLL_MS) { R.lastPollMs = nowMs; await runStep(nowMs); }
            } else if (R.phase === "running") R.phase = "settling";
          }
          if (["settling", "resolving", "claiming"].includes(R.phase)) await settleStep(nowMs);
          R.error = null;
          R.fails = 0;
        } catch (e) {
          const final = e && e.name === "ChainError" && (e.status === "failed" || e.status === "expired");
          R.fails = (R.fails || 0) + 1;
          R.error = e && e.kind ? e.kind : final ? "failed" : "rpc";
          if (final || R.fails >= 5 || R.error === "sol" || R.error === "usdc") R.phase = "failed";
        } finally {
          save();
        }
      });
    } finally {
      busy = false;
      changed();
    }
    if (R && R.phase === "failed" && R.mode === "live") readWallet().then(changed, () => {});
  }

  function snapshot() {
    const nowMs = now();
    const run = R && {
      ...R, kind: runKind(R), secondsLeft: Math.max(0, R.endTs - Math.floor(nowMs / 1000)),
      busy,
    };
    return { wallet: { ...wallet }, form: { ...form }, preview, notice, run, nowMs, minutesFloor: MIN_MINUTES, maxDeposit: MAX_DEPOSIT };
  }

  return { load, setForm, getWallet, readWallet, refreshFair, start, stop, tick, noteTrade, reset, snapshot, get record() { return R; } };
}

export function runKind(R) {
  if (R.phase === "failed") return "failed";
  if (R.phase === "dry-ended") return "dry-ended";
  if (R.mode === "dry-run") return "dryrun";
  if (R.phase === "held" || R.settlement?.status === "held") return "settled-held";
  if (R.phase === "done") return "settled";
  if (["settling", "resolving", "claiming"].includes(R.phase)) return "settling";
  if (R.phase === "creating") return "creating";
  const s = R.controls.status;
  if (s === "Stopped by creator") return "stopped";
  if (s === "Loss limit reached") return "losslimit";
  if (s === "Holding" || s === "Breaker") return "hold";
  return R.keep ? "repricing" : "launched";
}
