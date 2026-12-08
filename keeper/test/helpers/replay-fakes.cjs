"use strict";
const assert = require("node:assert/strict");
const { createJournal, memoryStore } = require("../../src/intents.cjs");
const { seedPool, quoteSwap, FEE_BPS } = require("../../src/curve.cjs");

const USDC = 1e6;
const T0 = Date.UTC(2026, 11, 8, 10, 0, 7);

function recordedFeed(clock, { minutes = 25, jumpAtS = 120, jump = 0.004, shiftAfterMs = null, shift = 0 } = {}) {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31 - 0.5; };
  const rows = [];
  let p = 100_000;
  for (let s = -300 * 60; s <= minutes * 60 + 300; s++) {
    p *= 1 + rnd() * 0.0004 + (s === jumpAtS ? jump : 0);
    const atMs = T0 + s * 1000;
    const k = shiftAfterMs !== null && atMs > shiftAfterMs ? 1 + shift : 1;
    rows.push({ atMs, coinbase: p * k, kraken: p * k * (1 + rnd() * 0.0002) });
  }
  const at = (t) => {
    if (t > clock.nowMs()) throw new Error(`read after now: ${t} > ${clock.nowMs()}`);
    let lo = 0;
    let hi = rows.length - 1;
    while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (rows[mid].atMs <= t) lo = mid; else hi = mid - 1; }
    return rows[lo];
  };
  const minuteCandle = (startMs) => {
    if (startMs + 60_000 > clock.nowMs()) throw new Error("read after now: candle still forming");
    const inMin = rows.filter((r) => r.atMs >= startMs && r.atMs < startMs + 60_000);
    return (src) => ({ low: Math.min(...inMin.map((r) => r[src])), high: Math.max(...inMin.map((r) => r[src])), url: "recorded" });
  };
  return {
    at,
    spots: async () => { const r = at(clock.nowMs()); return [{ source: "coinbase", price: r.coinbase, atMs: r.atMs }, { source: "kraken", price: r.kraken, atMs: r.atMs }]; },
    history: async (asOfMs) => { const out = []; for (let t = Math.floor(asOfMs / 60_000) * 60_000 - 120 * 60_000; t + 60_000 <= asOfMs; t += 60_000) out.push({ price: at(t + 60_000).coinbase, atMs: t + 60_000 }); return out; },
    iv: async () => ({ markIv: 0.6, markIvAtMs: clock.nowMs() - 1000 }),
    candles: async ({ startMs, endMs }) => {
      assert.equal(startMs % 60_000, 0, "test assumes a minute-aligned window");
      assert.equal(endMs - startMs, 60_000);
      const c = minuteCandle(startMs);
      return { coinbase: c("coinbase"), kraken: c("kraken") };
    },
  };
}

function fakeClock(t = T0) {
  const c = { t, reads: 0, nowMs: () => { c.reads++; return c.t; }, sleep: async (ms) => { c.t += Math.max(0, ms); } };
  return c;
}

function fakeChain(clock, world = { markets: new Map(), lines: [], wallet: { usdc: 1000 * USDC, lamports: 1e9 }, n: 0 }, { crashOn = null, key = "KeeperWallet1111111111111111111111111111111" } = {}) {
  const journal = createJournal(memoryStore(world.lines));
  const sends = { create: 0, swap: 0, resolve: 0, claim: 0 };
  const sig = () => `S${String(++world.n).padStart(87, "0")}`;
  const nowS = () => Math.floor(clock.nowMs() / 1000);
  const once = async (id, kind, fn) => {
    const prev = journal.get(id);
    if (prev) return { ...prev, sent: false };
    sends[kind]++;
    (world.effects ??= []).push(id);
    const r = fn();
    journal.add(id, { status: "confirmed", ...r });
    if (crashOn && crashOn(kind, sends[kind])) throw new Error("killed after send");
    return { ...r, sent: true };
  };
  const wallet = world.wallet;
  return {
    sends, world,
    publicKey: { toBase58: () => key },
    balances: async (pda) => {
      if (pda == null) return { lamports: wallet.lamports, usdc: wallet.usdc };
      const m = world.markets.get(pda);
      return { lamports: wallet.lamports, usdc: wallet.usdc, yes: m.yes, no: m.no, vault: m.vault, yesSupply: m.yesSupply, noSupply: m.noSupply };
    },
    readPools: async (pdas) => pdas.map((p) => ({ ...world.markets.get(p).pool, pda: p })),
    createMarket: async ({ name, durationSecs, seedBps, depositUsdc, intentId }) => {
      const r = await once(intentId, "create", () => {
        const pda = `Pda${world.markets.size}`;
        const depositRaw = depositUsdc * USDC;
        world.markets.set(pda, { pool: seedPool({ price: seedBps / 1e4, depositRaw, nowS: nowS(), endTs: nowS() + durationSecs }), vault: depositRaw, yesSupply: 0, noSupply: 0, yes: 0, no: 0, name });
        wallet.usdc -= depositRaw;
        return { pda, signature: sig() };
      });
      return { pda: r.pda, signature: r.signature, sent: r.sent };
    },
    swap: async ({ pda, direction, amountIn, intentId }) => once(intentId, "swap", () => {
      const m = world.markets.get(pda);
      const q = quoteSwap(m.pool, direction, amountIn, nowS());
      m.pool = q.after;
      if (direction === "usdcToYes" || direction === "usdcToNo") {
        const fee = Math.floor((amountIn * FEE_BPS) / 10_000);
        wallet.usdc -= amountIn;
        (world.creator ?? wallet).usdc += fee - Math.floor(fee / 2);
        m.vault += amountIn - fee;
        if (direction === "usdcToYes") { m.yesSupply += q.out; m.yes += q.out; } else { m.noSupply += q.out; m.no += q.out; }
      } else if (direction === "yesToNo") { m.yes -= amountIn; m.yesSupply -= amountIn; m.no += q.out; m.noSupply += q.out; }
      else { m.no -= amountIn; m.noSupply -= amountIn; m.yes += q.out; m.yesSupply += q.out; }
      return { signature: sig(), quotedOut: q.out };
    }),
    resolve: async (pda, side, intentId) => {
      const m = world.markets.get(pda);
      assert.ok(nowS() >= m.pool.endTs, "resolve before endTs");
      return (await once(intentId, "resolve", () => { m.pool = { ...m.pool, resolved: true, winningSide: side === "yes" ? 1 : 2 }; return { signature: sig() }; })).signature;
    },
    claimAll: async (pda, intentId) => {
      const m = world.markets.get(pda);
      const r = await once(intentId, "claim", () => {
        m.yes += m.vault - m.yesSupply; m.no += m.vault - m.noSupply; m.yesSupply = m.vault; m.noSupply = m.vault;
        const won = m.pool.winningSide === 1 ? "yes" : "no";
        wallet.usdc += m[won]; m.vault -= m[won]; m[`${won}Supply`] -= m[won]; m[won] = 0;
        return { signature: sig(), signatures: [sig(), sig()] };
      });
      return r.signatures;
    },
    recentSignatures: async () => [],
  };
}

function memoryRunStore(files = new Map()) {
  return {
    files, samplesFile: "settlement-samples.json", states: [],
    loadRun: () => (files.has("run.json") ? JSON.parse(files.get("run.json")) : null),
    saveRun: (run) => files.set("run.json", JSON.stringify(run)),
    loadSamples: () => (files.has("samples") ? JSON.parse(files.get("samples")) : null),
    saveSamples: (s) => files.set("samples", JSON.stringify(s)),
    readCommit: () => files.get("forecast.json") ?? null,
    writeCommit: (text) => { if (files.has("forecast.json")) throw new Error("forecast exists"); files.set("forecast.json", text); },
    writeState(state) { this.states.push(state); files.set("state.json", JSON.stringify(state)); },
  };
}

module.exports = { USDC, T0, recordedFeed, fakeClock, fakeChain, memoryRunStore };
