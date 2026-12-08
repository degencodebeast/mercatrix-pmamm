"use strict";
// state.json (`mercatrix.state/1`): built from the run, checked by `validate` before every write. Pure: no I/O, no
// clock (callers pass nowMs). The page is the only reader; the contract is add-only.

const SCHEMA = "mercatrix.state/1";
const LABELS = Object.freeze(["Devnet", "Live", "Scripted trader", "Scripted fault", "Simulation", "Backtest"]);
const ACTORS = Object.freeze(["Mercatrix", "Naive script", "Scripted trader", "Visitor"]);
const KINDS = Object.freeze(["Trade", "Skip", "Hold", "Breaker", "Settle"]);
const CONTROL_STATUS = Object.freeze(["Running", "Holding", "Stopped by creator", "Loss limit reached", "Breaker"]);
const TOTAL_TOL = 0.00001;
const USDC = 1e6;
const STALE_RULE = "Hold if a price is more than 10 s old. Breaker after 3 stale holds in 10 minutes, or one source stale for more than 60 s.";
const RESOLVED_BY = "the market creator (Mercatrix wallet), from saved spot samples";

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const r6 = (n) => Math.round(n * 1e6) / 1e6;
const m = (value, label) => ({ value: r6(value), label });

function creatorOf(pool) {
  const v = pool.value;
  if (!v) return { basis: "mark_to_fair", total: m(0, "Devnet"), lpClaim: m(0, "Devnet"), keeperWallet: m(0, "Devnet"), feeShare: m(0, "Devnet") };
  const lpClaim = r6(v.lpClaim), keeperWallet = r6(v.keeperWallet), feeShare = r6(v.feeShare);
  return { basis: v.basis, total: m(lpClaim + keeperWallet + feeShare, "Devnet"), lpClaim: m(lpClaim, "Devnet"), keeperWallet: m(keeperWallet, "Devnet"), feeShare: m(feeShare, "Devnet") };
}

function settlementOf(run) {
  const s = run.settlement;
  if (!s) return null;
  const live = (v) => m(v, "Live");
  const sources = ["coinbase", "kraken"].filter((src) => s.averages?.[src] != null);
  const candle = (src) => (s.candles?.[src] ? { low: s.candles[src].low, high: s.candles[src].high, url: s.candles[src].url } : null);
  return {
    status: s.status,
    outcome: s.outcome,
    resolvedBy: RESOLVED_BY,
    at: iso(s.atMs),
    window: { start: iso(s.endMs - 60_000), end: iso(s.endMs) },
    averages: sources.map((src) => ({ source: src, average: live(s.averages[src]), samples: s.counts[src], candle: candle(src) })),
    method: "spot-60s-average",
    sources: sources.map((src) => ({ source: src, value: live(s.averages[src]), kind: "60 s average", samples: s.counts[src], candle: candle(src) })),
    mean: s.mean == null ? null : live(s.mean),
    sourcesAgree: s.status === "resolved",
    attempts: s.attempts,
    rule: s.rule,
    heldReason: s.heldReason,
    samplesFile: s.samplesFile,
    resolveSignatures: s.resolveSignatures,
    claimSignatures: s.claimSignatures,
    ...(s.walletCheck && {
      walletCheck: {
        walletChange: m(s.walletCheck.walletChange, "Devnet"),
        ownChange: m(s.walletCheck.ownChange, "Devnet"),
        ownSignatures: s.walletCheck.ownSignatures,
        creatorTotal: m(s.walletCheck.creatorTotal, "Devnet"),
        diff: r6(s.walletCheck.diff),
        ok: s.walletCheck.ok,
      },
    }),
  };
}

// run: the in-memory run (see run.cjs). Returns a State that `validate` accepts.
function build(run, nowMs) {
  const endTs = run.endTs ?? run.plannedEndTs;
  const fair = run.fair;
  const ageS = (atMs) => Math.max(0, Math.round((fair.atMs - atMs) / 1000));
  const mercatrix = run.poolConfigs.find((p) => p.rules === "keeper") ?? run.poolConfigs[0];
  const visitors = run.visitors;
  const resolved = run.settlement?.status === "resolved";
  return {
    schema: SCHEMA,
    writtenAt: iso(nowMs),
    run: {
      id: run.runId,
      status: run.status,
      network: "devnet",
      keeperPollSecs: run.pollMs / 1000,
      traderOrder: run.traderOrder,
      notes: run.notes,
    },
    market: { question: run.question, asset: run.asset, strike: run.strike, startTs: Math.floor(run.startMs / 1000), endTs, secondsLeft: Math.max(0, endTs - Math.floor(nowMs / 1000)) },
    fair: {
      price: m(fair.F, "Live"),
      uncertainty: m(fair.u, "Live"),
      sigmaAnnual: m(fair.sigma, "Live"),
      spot: fair.spots.map((s) => ({ source: s.source, price: m(s.price, fair.labels?.[s.source] ?? "Live"), at: iso(s.atMs), ageS: m(ageS(s.atMs), "Live") })),
      sourcesAgree: fair.sourcesAgree,
    },
    pools: run.poolConfigs.map((cfg) => {
      const p = run.pools[cfg.id];
      const label = p.lastLabel ?? "Devnet";
      return {
        id: cfg.id,
        title: cfg.title,
        role: cfg.role,
        marketPda: p.pda,
        seedPrice: m(p.seedPrice, "Devnet"),
        poolPrice: m(p.poolPrice ?? p.seedPrice, label),
        gap: m((p.poolPrice ?? p.seedPrice) - fair.F, label),
        creator: creatorOf(p),
        trades: m(run.trades.filter((t) => t.pool === cfg.id).length, "Devnet"),
      };
    }),
    lastAction: run.lastAction,
    controls: {
      mode: run.controls.mode,
      limits: {
        maxTrade: m(run.controls.limits.maxTrade / USDC, "Devnet"),
        maxLoss: m(run.controls.limits.maxLoss / USDC, "Devnet"),
        minEdge: m(run.controls.limits.minEdge, "Devnet"),
      },
      status: run.controls.status,
      statusReason: run.controls.statusReason,
      since: iso(run.controls.since),
      stale: {
        holdsInWindow: m(run.stale.holdTimesMs.length, "Live"),
        staleSources: Object.keys(run.stale.staleSinceMs),
        breaker: run.stale.tripped,
        reason: run.stale.tripReason,
        rule: STALE_RULE,
      },
      keep: run.keep,
    },
    actions: run.actions.slice(0, 50),
    trades: run.trades,
    fault: run.fault ?? null,
    burner: {
      pool: mercatrix.id,
      visitorTrades: m(visitors.count, "Devnet"),
      lastVisitorSignature: visitors.last,
      enabled: !resolved && run.status === "live",
      ...(resolved && { disabledReason: "Market resolved: swaps are closed." }),
      ...(!resolved && run.status !== "live" && { disabledReason: "The run is finished." }),
    },
    commit: {
      hash: run.commit.hash,
      writtenAt: run.commit.writtenAt,
      beforeCreate: run.commit.beforeCreate,
      record: run.commit.record,
      score: resolved ? { outcome: run.settlement.outcome } : null,
    },
    settlement: settlementOf(run),
  };
}

// ---- validate ---------------------------------------------------------------------------------------------------

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isIso = (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(v) && Number.isFinite(Date.parse(v));
const isSig = (v) => typeof v === "string" && v.length > 0;

// Returns a list of problems; empty means valid.
function validate(state) {
  const errs = [];
  const err = (path, msg) => errs.push(`${path}: ${msg}`);
  const metric = (v, path) => {
    if (!isObj(v)) return err(path, "must be a Metric {value, label}");
    if (typeof v.value !== "number" || !Number.isFinite(v.value)) err(path, "value must be a finite number");
    if (!LABELS.includes(v.label)) err(path, `label must be one of ${LABELS.join(", ")}`);
  };
  const optMetric = (v, path) => { if (v !== null) metric(v, path); };
  const time = (v, path) => { if (!isIso(v)) err(path, "must be an ISO 8601 UTC time"); };
  const oneOf = (v, list, path) => { if (!list.includes(v)) err(path, `must be one of ${list.join(", ")}`); };

  if (!isObj(state)) return ["state: must be an object"];
  if (state.schema !== SCHEMA) err("schema", `must be ${SCHEMA}`);
  time(state.writtenAt, "writtenAt");

  const run = state.run;
  if (!isObj(run)) err("run", "missing");
  else {
    if (typeof run.id !== "string" || !run.id) err("run.id", "missing");
    oneOf(run.status, ["live", "finished"], "run.status");
    if (run.network !== "devnet") err("run.network", "must be devnet");
    if (!(run.keeperPollSecs > 0)) err("run.keeperPollSecs", "must be positive");
  }

  const mk = state.market;
  if (!isObj(mk)) err("market", "missing");
  else {
    if (typeof mk.question !== "string" || !mk.question) err("market.question", "missing");
    if (!(mk.strike > 0)) err("market.strike", "must be positive");
    for (const k of ["startTs", "endTs", "secondsLeft"]) if (!Number.isInteger(mk[k]) || mk[k] < 0) err(`market.${k}`, "must be a whole number of seconds");
  }

  const fair = state.fair;
  if (!isObj(fair)) err("fair", "missing");
  else {
    for (const k of ["price", "uncertainty", "sigmaAnnual"]) metric(fair[k], `fair.${k}`);
    if (!Array.isArray(fair.spot)) err("fair.spot", "must be a list");
    else fair.spot.forEach((s, i) => { metric(s.price, `fair.spot[${i}].price`); time(s.at, `fair.spot[${i}].at`); if (s.ageS !== undefined) metric(s.ageS, `fair.spot[${i}].ageS`); });
    if (typeof fair.sourcesAgree !== "boolean") err("fair.sourcesAgree", "must be true or false");
  }

  const resolved = state.settlement?.status === "resolved";
  if (!Array.isArray(state.pools) || state.pools.length === 0) err("pools", "must be a non-empty list");
  else state.pools.forEach((p, i) => {
    const at = `pools[${i}]`;
    if (typeof p.id !== "string" || !p.id) err(`${at}.id`, "missing");
    for (const k of ["seedPrice", "poolPrice", "gap", "trades"]) metric(p[k], `${at}.${k}`);
    const c = p.creator;
    if (!isObj(c)) return err(`${at}.creator`, "missing");
    oneOf(c.basis, ["mark_to_fair", "settled"], `${at}.creator.basis`);
    if (c.basis === "settled" && !resolved) err(`${at}.creator.basis`, "settled needs a resolved settlement");
    for (const k of ["total", "lpClaim", "keeperWallet", "feeShare"]) metric(c[k], `${at}.creator.${k}`);
    const parts = [c.lpClaim, c.keeperWallet, c.feeShare].map((x) => x?.value);
    if (parts.every(Number.isFinite) && Number.isFinite(c.total?.value)) {
      const sum = parts[0] + parts[1] + parts[2];
      if (Math.abs(c.total.value - sum) > TOTAL_TOL) err(`${at}.creator.total`, `${c.total.value} is not lpClaim + keeperWallet + feeShare (${sum})`);
    }
  });

  const kind = (k, path) => { if (typeof k !== "string" || !KINDS.includes(k.replace(/^Dry run: /, ""))) err(path, `must be one of ${KINDS.join(", ")}`); };
  if (state.lastAction !== null) {
    const a = state.lastAction;
    if (!isObj(a)) err("lastAction", "must be an object or null");
    else { kind(a.kind, "lastAction.kind"); time(a.at, "lastAction.at"); if (typeof a.reason !== "string") err("lastAction.reason", "missing"); if (a.signature !== null && !isSig(a.signature)) err("lastAction.signature", "must be a signature or null"); }
  }
  if (!Array.isArray(state.actions)) err("actions", "must be a list");
  else state.actions.forEach((a, i) => { kind(a.kind, `actions[${i}].kind`); time(a.at, `actions[${i}].at`); if (typeof a.reason !== "string") err(`actions[${i}].reason`, "missing"); });

  if (!Array.isArray(state.trades)) err("trades", "must be a list");
  else state.trades.forEach((t, i) => {
    const at = `trades[${i}]`;
    if (!isSig(t.signature)) err(`${at}.signature`, "every trade needs a signature");
    time(t.at, `${at}.at`);
    oneOf(t.actor, ACTORS, `${at}.actor`);
    oneOf(t.label, LABELS, `${at}.label`);
    oneOf(t.side, ["YES", "NO"], `${at}.side`);
    if (!(typeof t.usdcIn === "number" && t.usdcIn >= 0)) err(`${at}.usdcIn`, "must be a number >= 0");
    for (const k of ["priceBefore", "priceAfter"]) if (!(typeof t[k] === "number" && t[k] >= 0 && t[k] <= 1)) err(`${at}.${k}`, "must be a price from 0 to 1");
    if (t.actor === "Visitor" ? t.intentId !== null : !isSig(t.intentId)) err(`${at}.intentId`, t.actor === "Visitor" ? "must be null for visitors" : "missing");
    if (t.markouts !== undefined) for (const h of ["m1", "m5", "m15", "m60"]) if (t.markouts[h] !== null && !Number.isFinite(t.markouts[h])) err(`${at}.markouts.${h}`, "must be a number or null");
  });

  const ctl = state.controls;
  if (!isObj(ctl)) err("controls", "missing");
  else {
    oneOf(ctl.mode, ["live", "dry-run"], "controls.mode");
    oneOf(ctl.status, CONTROL_STATUS, "controls.status");
    for (const k of ["maxTrade", "maxLoss", "minEdge"]) metric(ctl.limits?.[k], `controls.limits.${k}`);
    time(ctl.since, "controls.since");
    if (ctl.stale) metric(ctl.stale.holdsInWindow, "controls.stale.holdsInWindow");
  }

  const b = state.burner;
  if (!isObj(b)) err("burner", "missing");
  else { metric(b.visitorTrades, "burner.visitorTrades"); if (typeof b.enabled !== "boolean") err("burner.enabled", "must be true or false"); }

  if (state.fault !== null && state.fault !== undefined) {
    const f = state.fault;
    if (!isObj(f)) err("fault", "must be an object or null");
    else { oneOf(f.label, LABELS, "fault.label"); time(f.from, "fault.from"); time(f.to, "fault.to"); }
  }

  const cm = state.commit;
  if (!isObj(cm)) err("commit", "missing");
  else {
    if (!/^sha256:[0-9a-f]{64}$/.test(cm.hash ?? "")) err("commit.hash", "must be sha256:<64 hex>");
    time(cm.writtenAt, "commit.writtenAt");
    if (cm.beforeCreate !== true) err("commit.beforeCreate", "the forecast must be written before the market is created");
    if (!isObj(cm.record) || !(cm.record.strike > 0) || !Number.isInteger(cm.record.endTs)) err("commit.record", "needs strike and endTs");
  }

  const s = state.settlement;
  if (s !== null) {
    if (!isObj(s)) err("settlement", "must be an object or null");
    else {
      oneOf(s.status, ["resolved", "held"], "settlement.status");
      time(s.at, "settlement.at");
      if (s.status === "resolved") {
        oneOf(s.outcome, ["YES", "NO"], "settlement.outcome");
        metric(s.mean, "settlement.mean");
        if (!isObj(s.resolveSignatures) || Object.values(s.resolveSignatures).some((v) => !isSig(v))) err("settlement.resolveSignatures", "every pool needs a resolve signature");
      } else {
        if (s.outcome !== null) err("settlement.outcome", "must be null when held");
        if (typeof s.heldReason !== "string" || !s.heldReason) err("settlement.heldReason", "a hold needs a reason");
        optMetric(s.mean ?? null, "settlement.mean");
      }
      if (!Array.isArray(s.averages) && !Array.isArray(s.sources)) err("settlement", "needs averages[] or sources[]");
      (s.averages ?? []).forEach((a, i) => metric(a.average, `settlement.averages[${i}].average`));
      (s.sources ?? []).forEach((a, i) => metric(a.value, `settlement.sources[${i}].value`));
      if (s.walletCheck) for (const k of ["walletChange", "ownChange", "creatorTotal"]) metric(s.walletCheck[k], `settlement.walletCheck.${k}`);
    }
  }
  return errs;
}

module.exports = { SCHEMA, LABELS, ACTORS, KINDS, TOTAL_TOL, iso, build, validate };
