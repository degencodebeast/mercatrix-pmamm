"use strict";
// One run: save the forecast, create the pools, keep them every poll, settle after endTs, resolve and claim.
// All I/O comes in through `deps`, so the same loop runs live, in the replay test, and after a restart. The run
// object is plain JSON: `deps.store.saveRun` persists it before and after every chain action, and a restart loads
// it and continues. Chain actions carry intent ids built from saved fields only, so a restart never sends twice.
//
// Point in time: a step reads the feed first, then the clock; readings after that time are dropped. Fair prices
// with the EWMA as it stood (stepFair), candles are asked for only after their minute closed.

const policy = require("./policy.cjs");
const controls = require("./controls.cjs");
const curve = require("./curve.cjs");
const { EwmaVol, fairPrice, stepFair } = require("./fair.cjs");
const { settle } = require("./settle.cjs");
const { creatorValue } = require("./accounting.cjs");
const { intentId, actionIntentId } = require("./intents.cjs");
const { commitText, readCommit } = require("./commit.cjs");
const state = require("./state.cjs");

const USDC = 1e6;
const MIN_DURATION_S = 360;
const SOURCES = ["coinbase", "kraken"];
const MARKOUTS = [["m1", 60], ["m5", 300], ["m15", 900], ["m60", 3600]];
const ACTOR = { keeper: "Mercatrix", naive: "Naive script" };
const RULES = { keeper: policy.KEEPER, naive: policy.NAIVE };
const FEE_BPS = curve.FEE_BPS;
const EWMA = { prior: 0.7, halfLifeS: 3600, floor: 0.05 };

const DEFAULTS = Object.freeze({
  asset: "BTC",
  strike: null,               // null: spot at the start, rounded to 10
  minutes: 7,
  depositUsdc: 50,
  pollMs: 5000,
  mode: "live",               // "live" or "dry-run" (decisions logged, nothing sent)
  keep: false,                // keeping is off by default (builder decision 1)
  limits: {},                 // controls.cjs limits (raw units): maxTrade, maxLoss, minEdge
  valueEvery: 3,              // read balances for creator value every n steps
  visitorEvery: 3,            // scan the Mercatrix pool for visitor swaps every n steps
  ivEveryMs: 60_000,
  settleDelayMs: 15_000,      // wait after the minute that holds endTs closes, for its candle to be published
  retryMs: 60_000,            // settle retries once after this
  minSamples: 8,
  traderOrder: "before the keeper in each step (the hard case)",
  notes: "",
  pools: [{ id: "mercatrix", title: "Mercatrix", role: "Seeded at fair, kept by the agent", rules: "keeper" }],
  fault: null,                // {source, size, from, to, label} shown in state.json; the transform is a hook
});

const iso = state.iso;
const sideOf = (direction) => (direction === "usdcToYes" || direction === "noToYes" ? "YES" : "NO");
const usdcLeg = (direction) => direction === "usdcToYes" || direction === "usdcToNo";
const feeRaw = (amountIn) => Math.floor((amountIn * FEE_BPS) / 10_000);
// The fee splits 50/50 in whole units between the protocol DAO and the creator. Assumed: the DAO takes floor(fee / 2)
// and the creator the rest, so the odd unit goes to the creator. The program's source is not in this repo; check it
// against the first odd-fee swap on devnet.
const creatorFeeRaw = (amountIn) => { const fee = feeRaw(amountIn); return fee - Math.floor(fee / 2); };
const fmt = (n) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
const hhmm = (ms) => iso(ms).slice(11, 16);

function poolName(asset, strike, endTs, cfg, many) {
  const name = `${asset} above ${fmt(strike)} at ${hhmm(endTs * 1000)}Z${many ? ` ${cfg.id.slice(0, 3)}` : ""}`;
  if (new TextEncoder().encode(name).length > 32) throw new Error(`run: market name "${name}" is over 32 bytes`);
  return name;
}

function createRun(options, deps) {
  const cfg = { ...DEFAULTS, ...options };
  const { clock, feed, chain, store, hooks = {}, log = () => {} } = deps;
  const chainOf = (name) => (name ? deps.chains?.[name] : null) ?? chain;
  const stopRequested = deps.stopRequested ?? (() => false);
  let run = null;
  let ewma = null;
  let samples = null;

  const save = () => store.saveRun(run);
  const act = (pool, kind, reason, nowMs, signature = null) => {
    const a = { at: iso(nowMs), pool, kind, reason };
    run.actions.unshift(a);
    run.actions.length = Math.min(run.actions.length, 50);
    if (pool === keeperPoolId()) run.lastAction = { pool, kind, reason, at: a.at, signature };
    log({ step: "action", pool, kind, reason, signature: signature ?? undefined });
  };
  const keeperPoolId = () => (run.poolConfigs.find((p) => p.rules === "keeper") ?? run.poolConfigs[0]).id;

  function writeState(nowMs) {
    const s = state.build(run, nowMs);
    const errs = state.validate(s);
    if (errs.length) {
      run.invalidWrites += 1;
      log({ step: "state invalid", errors: errs.slice(0, 5) });
      return false;
    }
    store.writeState(s);
    return true;
  }

  async function readSpots() {
    const got = await feed.spots();
    const nowMs = clock.nowMs();
    for (const r of got) {
      if (!SOURCES.includes(r.source) || !(r.price > 0) || !(r.atMs <= nowMs)) continue;
      const prev = run.lastSpots[r.source];
      if (prev && r.atMs <= prev.atMs) continue;
      run.lastSpots[r.source] = { source: r.source, price: r.price, atMs: r.atMs };
      samples[r.source].push({ price: r.price, atMs: r.atMs });
    }
    return { nowMs, spots: SOURCES.map((s) => run.lastSpots[s]).filter(Boolean) };
  }

  async function refreshIv(spot, nowMs) {
    if (run.iv && nowMs - run.iv.fetchedMs < cfg.ivEveryMs) return;
    try {
      const iv = await feed.iv(spot);
      run.iv = iv && iv.markIvAtMs <= nowMs ? { ...iv, fetchedMs: nowMs } : { markIv: null, markIvAtMs: null, fetchedMs: nowMs };
    } catch (e) {
      run.iv = { markIv: null, markIvAtMs: null, fetchedMs: nowMs };
      log({ step: "iv unavailable", error: e.message });
    }
  }

  async function plan() {
    const history = await feed.history(clock.nowMs());
    const startMs = clock.nowMs();
    const w = new EwmaVol(EWMA.prior, EWMA.halfLifeS, EWMA.floor);
    for (const c of history) if (c.atMs <= startMs) w.update(c.price, c.atMs);
    run = {
      v: 1, runId: options.runId, status: "live", phase: "plan",
      asset: cfg.asset, pollMs: cfg.pollMs, keep: cfg.keep, traderOrder: cfg.traderOrder, notes: cfg.notes,
      poolConfigs: cfg.pools, fault: cfg.fault, startMs, plannedEndTs: null, endTs: null, strike: null, question: null,
      lastSpots: {}, iv: null, ewma: null, sigmaAtOpen: null, fair: null, commit: null, walletStart: null,
      controls: controls.initial({ mode: cfg.mode, limits: cfg.limits, nowMs: startMs }),
      naiveControls: controls.initial({ mode: cfg.mode, limits: cfg.limits, nowMs: startMs }),
      stale: policy.newStaleTracker(),
      pools: Object.fromEntries(cfg.pools.map((p) => [p.id, { pda: null, name: null, createIntentId: null, seedPrice: null, poolPrice: null, endTs: null,
        keeperUsdcNetRaw: 0, feeShareRaw: 0, holdings: { usdc: 0, yes: 0, no: 0 }, lastReprice: null, lastLabel: null, pending: [], value: null }])),
      actions: [], trades: [], lastAction: null, visitors: { count: 0, last: null, seen: [] },
      lastStep: -1, settlement: null, invalidWrites: 0,
    };
    samples = { coinbase: [], kraken: [] };
    const { nowMs, spots } = await readSpots();
    const check = spots.length === 2 ? policy.checkPrices(spots, nowMs) : { ok: false, reason: "Need both spot sources to plan." };
    if (!check.ok) throw new Error(`run: cannot plan the market: ${check.reason}`);
    await refreshIv(check.mid, nowMs);
    const strike = cfg.strike ?? Math.round(check.mid / 10) * 10;
    const plannedEndTs = Math.ceil((nowMs / 1000 + cfg.minutes * 60) / 60) * 60;
    const f = stepFair({ spots, strike, endMs: plannedEndTs * 1000, nowMs, ewma: w, markIv: run.iv.markIv, markIvAtMs: run.iv.markIvAtMs });
    ewma = w;
    Object.assign(run, {
      strike, plannedEndTs, sigmaAtOpen: f.sigma, phase: "planned",
      question: `${cfg.asset} above $${fmt(strike)} at ${hhmm(plannedEndTs * 1000)} UTC?`,
      fair: { F: f.F, u: f.u, sigma: f.sigma, spots, atMs: nowMs, sourcesAgree: true },
      plan: {
        asset: cfg.asset, strike, endTs: plannedEndTs, fair: f.F, uncertainty: f.u, sigmaAnnual: f.sigma,
        spot: Object.fromEntries(spots.map((s) => [s.source, s.price])), at: iso(nowMs),
      },
    });
    for (const p of cfg.pools) run.pools[p.id].seedPrice = Math.min(0.99, Math.max(0.01, f.F));
    saveAll();
    log({ step: "plan", strike, plannedEndTs, fair: f.F, u: f.u, sigma: f.sigma });
  }

  function saveAll() {
    run.ewma = { variancePerS: ewma.variancePerS, last: ewma.last };
    store.saveSamples(samples);
    save();
  }

  async function ensureCommit() {
    if (run.commit) return;
    const existing = store.readCommit();
    let c;
    if (existing !== null) {
      c = await readCommit(existing, null);
      if (JSON.stringify(c.record) !== JSON.stringify(run.plan)) throw new Error("run: a different forecast is already saved for this run");
    } else {
      const { text, hash } = await commitText(run.plan, iso(clock.nowMs()));
      store.writeCommit(text);
      c = { hash, writtenAt: JSON.parse(text).writtenAt, record: run.plan };
    }
    run.commit = { ...c, beforeCreate: run.poolConfigs.every((p) => run.pools[p.id].createIntentId === null) };
    run.phase = "committed";
    save();
    log({ step: "commit", hash: c.hash, beforeCreate: run.commit.beforeCreate });
  }

  async function createPools() {
    if (!run.walletStart) {
      const b = await chain.balances();
      run.walletStart = { usdcRaw: b.usdc, lamports: b.lamports };
      save();
    }
    const many = run.poolConfigs.length > 1;
    for (const p of run.poolConfigs) {
      const pool = run.pools[p.id];
      if (pool.pda) continue;
      pool.name ??= poolName(run.asset, run.strike, run.plannedEndTs, p, many);
      pool.createIntentId ??= await actionIntentId(run.runId, "createMarket", pool.name, run.plannedEndTs);
      save();
      const durationSecs = Math.max(MIN_DURATION_S, run.plannedEndTs - Math.floor(clock.nowMs() / 1000));
      const made = await chain.createMarket({
        name: pool.name, durationSecs, seedBps: Math.round(pool.seedPrice * 10_000), depositUsdc: cfg.depositUsdc, intentId: pool.createIntentId,
      });
      pool.pda = made.pda;
      pool.createSignature = made.signature;
      const [onChain] = await chain.readPools([made.pda]);
      pool.endTs = onChain?.endTs ?? run.plannedEndTs;
      pool.poolPrice = onChain ? curve.price(onChain) : pool.seedPrice;
      save();
      log({ step: "create", pool: p.id, pda: made.pda, signature: made.signature, sent: made.sent, endTs: pool.endTs, plannedEndTs: run.plannedEndTs });
      if (pool.endTs !== run.plannedEndTs) log({ step: "endTs differs from the plan", pool: p.id, by: pool.endTs - run.plannedEndTs });
    }
    run.endTs = Math.max(...run.poolConfigs.map((p) => run.pools[p.id].endTs));
    run.phase = "running";
    save();
  }

  // Records the intent before the send; a restart finds it in `pending` and asks the chain again with the same id.
  async function send(poolId, order) {
    const pool = run.pools[poolId];
    const id = await intentId(run.runId, poolId, order.step, order.direction, order.amountIn, order.signer ?? "keeper", order.leg ?? 0);
    const p = { id, pool: poolId, ...order };
    pool.pending.push(p);
    save();
    return finishSend(pool, p);
  }

  async function finishSend(pool, p) {
    let r;
    try {
      r = await chainOf(p.signer).swap({ pda: pool.pda, direction: p.direction, amountIn: p.amountIn, intentId: p.id });
    } catch (e) {
      if (e.status === "failed" || e.status === "expired") {
        pool.pending = pool.pending.filter((x) => x.id !== p.id);
        act(p.pool, "Skip", `Swap ${p.direction} ${(p.amountIn / USDC).toFixed(2)} ${e.status}; not resent.`, clock.nowMs());
        save();
        return null;
      }
      log({ step: "send unresolved", pool: p.pool, intentId: p.id, error: e.message });
      return null; // stays pending; the next step asks again with the same id
    }
    if (run.trades.some((t) => t.intentId === p.id)) {
      pool.pending = pool.pending.filter((x) => x.id !== p.id);
      save();
      return run.trades.find((t) => t.intentId === p.id);
    }
    const row = {
      at: iso(p.atMs), pool: p.pool, actor: p.actor, label: p.label, side: sideOf(p.direction),
      usdcIn: usdcLeg(p.direction) ? p.amountIn / USDC : 0, priceBefore: p.priceBefore, priceAfter: p.priceAfter,
      intentId: p.id, signature: r.signature, direction: p.direction, amountIn: p.amountIn / USDC,
      ...(p.actor === "Mercatrix" && { tokensOut: (r.quotedOut ?? p.quotedOut) / USDC, markouts: { m1: null, m5: null, m15: null, m60: null } }),
    };
    run.trades.unshift(row);
    if (usdcLeg(p.direction)) {
      pool.feeShareRaw += creatorFeeRaw(p.amountIn);
      if (p.actor === p.keeperActor) pool.keeperUsdcNetRaw -= p.amountIn;
    }
    pool.lastLabel = p.label;
    pool.holdingsDirty = true;
    pool.pending = pool.pending.filter((x) => x.id !== p.id);
    save();
    log({ step: "trade", pool: p.pool, actor: p.actor, direction: p.direction, amountIn: p.amountIn / USDC, signature: r.signature, sent: r.sent });
    return row;
  }

  async function resumePending() {
    for (const p of run.poolConfigs) {
      const pool = run.pools[p.id];
      for (const order of [...pool.pending]) await finishSend(pool, order);
    }
  }

  async function step(k) {
    const { nowMs, spots: raw } = await readSpots();
    const nowS = Math.floor(nowMs / 1000);
    const endMs = run.endTs * 1000;
    const faulted = hooks.transformSpots ? hooks.transformSpots(raw, nowMs) : { spots: raw, label: null };
    const spots = faulted.spots;
    const label = faulted.label ?? "Devnet";
    const pdas = run.poolConfigs.map((p) => run.pools[p.id].pda);
    let pools;
    try { pools = await chain.readPools(pdas); } catch (e) {
      log({ step: "pool read failed", error: e.message });
      act(keeperPoolId(), "Hold", "Pool read failed; holding until the next step.", nowMs);
      return;
    }

    const check = spots.length === 2 ? policy.checkPrices(spots, nowMs) : { ok: false, cause: "stale", stale: [], reason: "A spot source has no reading yet." };
    let keeperFair = null;
    let naiveFair = null;
    if (spots.length === 2) {
      await refreshIv((spots[0].price + spots[1].price) / 2, nowMs);
      const sigmaBefore = ewma.sigma;
      keeperFair = stepFair({ spots, strike: run.strike, endMs, nowMs, ewma, markIv: run.iv.markIv, markIvAtMs: run.iv.markIvAtMs });
      naiveFair = fairPrice({ spots: [spots[0]], strike: run.strike, endMs, nowMs, sigma: sigmaBefore });
      run.fair = { F: keeperFair.F, u: keeperFair.u, sigma: keeperFair.sigma, spots, atMs: nowMs, sourcesAgree: check.cause !== "disagree",
        labels: faulted.label ? Object.fromEntries(spots.map((s) => [s.source, s.faulted ? faulted.label : "Live"])) : undefined };
    }
    run.stale = policy.stepStaleTracker(run.stale, check, nowMs);
    const stop = stopRequested();
    const loss = Math.max(0, -((run.pools[keeperPoolId()].keeperUsdcNetRaw + run.pools[keeperPoolId()].feeShareRaw) + heldValueRaw(keeperPoolId())));
    run.controls = controls.step(run.controls, { nowMs, stop, realizedLoss: loss, breaker: run.stale.tripped ? run.stale.tripReason : null, hold: check.ok ? null : check.reason });
    run.naiveControls = controls.step(run.naiveControls, { nowMs, stop, realizedLoss: 0, breaker: null, hold: null });

    const views = Object.fromEntries(run.poolConfigs.map((p, i) => [p.id, pools[i]]));
    if (hooks.trader && keeperFair && nowMs < endMs) {
      const orders = (await hooks.trader({ nowMs, step: k, pools: views, fair: keeperFair, spots })) ?? [];
      for (const [leg, o] of orders.entries()) {
        const before = views[o.pool];
        const q = curve.quoteSwap(before, o.direction, o.amountIn, nowS);
        await send(o.pool, { step: k, atMs: nowMs, direction: o.direction, amountIn: o.amountIn, actor: o.actor ?? "Scripted trader", label: o.label ?? "Scripted trader",
          signer: o.signer ?? null, leg, keeperActor: null, priceBefore: curve.price(before), priceAfter: q.priceAfter, quotedOut: q.out });
      }
      if (orders.length) {
        const again = await chain.readPools(pdas);
        run.poolConfigs.forEach((p, i) => { views[p.id] = again[i]; });
      }
    }

    if (k % cfg.valueEvery === 0 || run.poolConfigs.some((p) => run.pools[p.id].holdingsDirty)) await refreshValues(keeperFair?.F ?? run.fair.F);
    for (const p of run.poolConfigs) {
      const pool = run.pools[p.id];
      const view = views[p.id];
      if (!view) continue;
      pool.poolPrice = curve.marketState(view, nowS).price;
      if (pool.pending.length) { for (const o of [...pool.pending]) await finishSend(pool, o); continue; }
      if (p.rules !== "keeper" && p.rules !== "naive") continue;
      const fair = p.rules === "keeper" ? keeperFair : naiveFair;
      if (!fair) { act(p.id, "Hold", check.reason, nowMs); continue; }
      const decision = policy.decide({
        nowMs, pool: view, spots, fair, sigma: keeperFair.sigma, sigmaAtOpen: run.sigmaAtOpen, lastReprice: pool.lastReprice,
        holdings: pool.holdings, controls: p.rules === "keeper" ? run.controls : run.naiveControls,
        keep: p.rules === "keeper" ? run.keep : true, rules: RULES[p.rules],
      });
      if (decision.kind !== "Trade") { act(p.id, decision.kind, decision.reason, nowMs); continue; }
      if (run.controls.mode === "dry-run") { act(p.id, `Dry run: ${decision.kind}`, decision.reason, nowMs); continue; }
      let before = view;
      let sig = null;
      for (const [legIndex, leg] of decision.legs.entries()) {
        const q = curve.quoteSwap(before, leg.direction, leg.amountIn, nowS);
        const row = await send(p.id, { step: k, atMs: nowMs, direction: leg.direction, amountIn: leg.amountIn, actor: ACTOR[p.rules], label: p.rules === "naive" ? label : "Devnet",
          signer: null, leg: legIndex, keeperActor: ACTOR[p.rules], priceBefore: curve.price(before), priceAfter: q.priceAfter, quotedOut: q.out });
        if (!row) break;
        sig = row.signature;
        before = q.after;
      }
      pool.lastReprice = { spot: decision.spot, atMs: nowMs };
      act(p.id, "Trade", decision.reason, nowMs, sig);
    }

    if (k % cfg.visitorEvery === 0) await scanVisitors();
    fillMarkouts(nowMs, keeperFair?.F ?? run.fair.F, endMs);
  }

  function heldValueRaw(poolId) {
    const h = run.pools[poolId].holdings;
    const F = run.fair?.F ?? 0.5;
    return h.yes * F + h.no * (1 - F);
  }

  async function refreshValues(yesPrice) {
    for (const p of run.poolConfigs) {
      const pool = run.pools[p.id];
      try {
        const b = await chain.balances(pool.pda);
        pool.holdings = { usdc: b.usdc, yes: b.yes, no: b.no };
        pool.holdingsDirty = false;
        pool.value = { basis: "mark_to_fair", ...valueOf(pool, b, yesPrice) };
      } catch (e) {
        log({ step: "balances failed", pool: p.id, error: e.message });
      }
    }
  }

  const valueOf = (pool, b, yesPrice) => creatorValue({
    deposit: cfg.depositUsdc, vaultUsdc: b.vault / USDC, yesSupply: b.yesSupply / USDC, noSupply: b.noSupply / USDC,
    wallet: { yes: b.yes / USDC, no: b.no / USDC }, keeperUsdcNet: pool.keeperUsdcNetRaw / USDC, feeShare: pool.feeShareRaw / USDC, yesPrice,
  });

  async function scanVisitors() {
    const pool = run.pools[keeperPoolId()];
    const own = new Set([chain, ...Object.values(deps.chains ?? {})].map((c) => c.publicKey.toBase58()));
    try {
      const scanS = Math.floor(clock.nowMs() / 1000);
      const sigs = await chain.recentSignatures(pool.pda, Math.max(Math.floor(run.startMs / 1000), (run.visitors.scannedS ?? 0) - 120));
      run.visitors.scannedS = scanS;
      for (const s of sigs) {
        if (own.has(s.signer) || run.visitors.seen.includes(s.signature)) continue;
        run.visitors.seen.push(s.signature);
        run.visitors.count += 1;
        run.visitors.last = s.signature;
      }
    } catch (e) {
      log({ step: "visitor scan failed", error: e.message });
    }
  }

  // Pool P&L of each Mercatrix re-price at 1, 5, 15, 60 minutes, marked to fair; horizons past endTs wait for the outcome.
  function fillMarkouts(nowMs, yesPrice, endMs, final = false) {
    for (const t of run.trades) {
      if (!t.markouts) continue;
      const atMs = Date.parse(t.at);
      for (const [h, secs] of MARKOUTS) {
        if (t.markouts[h] !== null) continue;
        const due = atMs + secs * 1000;
        if (due <= endMs ? nowMs < due : !final) continue;
        const pSide = t.side === "YES" ? yesPrice : 1 - yesPrice;
        const cost = usdcLeg(t.direction) ? t.amountIn - creatorFeeRaw(t.amountIn * USDC) / USDC : t.amountIn * (1 - pSide);
        t.markouts[h] = Math.round((t.tokensOut * pSide - cost) * 1e6) / 1e6;
      }
    }
  }

  async function loop() {
    const endMs = run.endTs * 1000;
    for (;;) {
      const nowMs = clock.nowMs();
      if (nowMs >= endMs) break;
      const k = Math.floor((nowMs - run.startMs) / cfg.pollMs);
      if (k > run.lastStep) {
        await step(k);
        run.lastStep = k;
        saveAll();
        writeState(clock.nowMs());
      }
      const next = run.startMs + (k + 1) * cfg.pollMs;
      await clock.sleep(Math.max(0, Math.min(next, endMs) - clock.nowMs()));
    }
    // One last sample at endTs, so the window keeps its final reading.
    await readSpots();
    saveAll();
  }

  async function settleRun() {
    const endMs = run.endTs * 1000;
    if (!run.settlement) {
      await clock.sleep(Math.max(0, Math.ceil(endMs / 60_000) * 60_000 + cfg.settleDelayMs - clock.nowMs()));
      let r;
      let candles;
      for (let attempt = 1; attempt <= 2; attempt++) {
        candles = await feed.candles({ asset: run.asset, startMs: endMs - 60_000, endMs }).catch(() => ({ coinbase: null, kraken: null }));
        r = settle({ strike: run.strike, endMs, samples, candles }, { minSamples: cfg.minSamples });
        log({ step: "settle", attempt, status: r.status, outcome: r.outcome, mean: r.mean, averages: r.averages, heldReason: r.heldReason });
        if (r.status === "resolved" || attempt === 2) {
          const inWindow = (src) => samples[src].filter((s) => s.atMs > endMs - 60_000 && s.atMs <= endMs).length;
          run.settlement = {
            status: r.status, outcome: r.outcome, atMs: clock.nowMs(), endMs, averages: r.averages ?? null, mean: r.mean ?? null,
            counts: { coinbase: inWindow("coinbase"), kraken: inWindow("kraken") }, candles, attempts: attempt, rule: r.rule,
            heldReason: r.heldReason, samplesFile: store.samplesFile, resolveSignatures: {}, claimSignatures: {}, settledValues: {},
          };
          break;
        }
        await clock.sleep(cfg.retryMs);
      }
      const s = run.settlement;
      act(keeperPoolId(), "Settle", s.status === "resolved"
        ? `60-second averages ${fmt(s.averages.coinbase)} (coinbase) and ${fmt(s.averages.kraken)} (kraken) agree and lie inside their candles; mean ${s.mean >= run.strike ? "at or above" : "below"} the strike ${fmt(run.strike)}; resolving ${s.outcome}.`
        : `Held, not resolved: ${s.heldReason}`, clock.nowMs());
      save();
      writeState(clock.nowMs());
    }
    const s = run.settlement;
    if (s.status !== "resolved") return;
    const yesPrice = s.outcome === "YES" ? 1 : 0;
    for (const p of run.poolConfigs) {
      const pool = run.pools[p.id];
      if (!s.resolveSignatures[p.id]) {
        await clock.sleep(Math.max(0, pool.endTs * 1000 - clock.nowMs()));
        s.resolveSignatures[p.id] = await chain.resolve(pool.pda, s.outcome.toLowerCase(), await actionIntentId(run.runId, "resolve", pool.pda));
        if (p.id === keeperPoolId() && run.lastAction?.kind === "Settle") run.lastAction.signature = s.resolveSignatures[p.id];
        save();
      }
      if (!s.settledValues[p.id]) {
        const b = await chain.balances(pool.pda);
        s.settledValues[p.id] = valueOf(pool, b, yesPrice);
        pool.value = { basis: "settled", ...s.settledValues[p.id] };
        save();
      }
      if (!s.claimSignatures[p.id]) {
        s.claimSignatures[p.id] = await chain.claimAll(pool.pda, await actionIntentId(run.runId, "claimAll", pool.pda));
        save();
      }
      log({ step: "resolved", pool: p.id, outcome: s.outcome, resolve: s.resolveSignatures[p.id], claims: s.claimSignatures[p.id], creatorTotal: pool.value.total });
    }
    fillMarkouts(clock.nowMs(), yesPrice, endMs, true);
    const after = await chain.balances();
    const walletChange = (after.usdc - run.walletStart.usdcRaw) / USDC;
    const creatorTotal = run.poolConfigs.reduce((a, p) => a + s.settledValues[p.id].total, 0);
    const own = ownSignatures();
    const ownChange = deps.usdcChanges ? Object.values(await deps.usdcChanges(own)).reduce((a, x) => a + x, 0) : walletChange;
    const unrecorded = await unrecordedSignatures(new Set(own));
    s.walletCheck = { walletChange, ownChange, ownSignatures: own.length, unrecorded, creatorTotal, diff: creatorTotal - ownChange, ok: Math.abs(creatorTotal - ownChange) <= 0.00001 && unrecorded.length === 0 };
    save();
    log({ step: "wallet check", ...s.walletCheck });
  }

  // Signatures our own signers sent to a pool since the run started that the run holds no record of.
  async function unrecordedSignatures(known) {
    const signers = new Set([chain, ...Object.values(deps.chains ?? {})].map((c) => c.publicKey.toBase58()));
    const missing = [];
    for (const p of run.poolConfigs) {
      for (const s of await chain.recentSignatures(run.pools[p.id].pda, Math.floor(run.startMs / 1000))) {
        if (signers.has(s.signer) && !known.has(s.signature) && !missing.includes(s.signature)) missing.push(s.signature);
      }
    }
    return missing;
  }

  // Every transaction this run sent or saw on its pools; the creator wallet's USDC moves only in these.
  function ownSignatures() {
    const s = run.settlement;
    return [
      ...run.poolConfigs.map((p) => run.pools[p.id].createSignature),
      ...run.trades.map((t) => t.signature),
      ...Object.values(s.resolveSignatures),
      ...Object.values(s.claimSignatures).flat(),
    ].filter(Boolean);
  }

  async function start() {
    run = store.loadRun();
    if (run) {
      samples = store.loadSamples() ?? { coinbase: [], kraken: [] };
      ewma = Object.assign(new EwmaVol(EWMA.prior, EWMA.halfLifeS, EWMA.floor), run.ewma);
      log({ step: "resume", runId: run.runId, phase: run.phase, lastStep: run.lastStep });
    } else {
      await plan();
    }
    await ensureCommit();
    await createPools();
    await resumePending();
    writeState(clock.nowMs());
    if (run.status === "live") {
      await loop();
      await settleRun();
      run.status = "finished";
      run.phase = "finished";
      saveAll();
    }
    writeState(clock.nowMs());
    return run;
  }

  return { start, get run() { return run; } };
}

module.exports = { DEFAULTS, createRun, poolName };
