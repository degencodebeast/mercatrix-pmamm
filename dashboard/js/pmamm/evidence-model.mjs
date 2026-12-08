import { endLabel, pct, shortKey, solscanTx } from "./format.mjs";

export const HEADLINE = "Same market, three ways. On bad data the guard held while a naive script traded.";
export const TITLE = "Why keeping is off by default, and what the hold stops when it is on.";
export const PENDING_NOTE = "Devnet run pending. The three-pool run is not published yet, so there are no devnet numbers.";
export const LIMITS = "Backtested on 7-, 30- and 60-minute BTC markets. Not tested: SOL, ETH. Demand is not measured.";
export const LAST_RUN = "dashboard/data/last-run.json";

const PROBES = "docs/probes/";
const COPY = "dashboard/tests/fixtures/pmamm/sources/";
const inRepo = (name) => `${PROBES}${name} (in-repo copy ${COPY}${name})`;
const BT = { md: `${PROBES}BACKTEST_CALIBRATION.md`, json: `${PROBES}backtest-calibration-results.json` };
const HZ = { md: `${PROBES}BACKTEST_HORIZONS.md`, json: `${PROBES}backtest-horizons-results.json` };
const SIM = { md: `${PROBES}SIM_DANGEROUS_CLAIM.md` };

const n = (text, file, line, snippet, json) => ({ text, file, line, snippet, json });

const horizon = (m, mdLine, jsonLine, ewma, ewmaSnip, events) => ({
  minutes: m,
  ewma: n(ewma, HZ.md, mdLine, ewmaSnip, { file: HZ.json, path: `horizons.${m}.summary.brier.ewma.mean`, digits: 2, rounded: true }),
  fifty: n("0.25", HZ.md, mdLine, "| 0.2500 |", { file: HZ.json, path: `horizons.${m}.summary.brier.fifty.mean`, digits: 2 }),
  events: n(String(events), HZ.json, jsonLine, `"events": ${events}`, { file: HZ.json, path: `horizons.${m}.events`, digits: 0 }),
});
const HORIZONS = {
  7: horizon(7, 22, 9, "0.12", "0.1245 +- 0.0012", 6179),
  30: horizon(30, 23, 142, "0.12", "0.1227 +- 0.0026", 1441),
  60: horizon(60, 24, 275, "0.13", "0.1272 +- 0.0038", 720),
};
export const HORIZON_SOURCE_URL = "https://github.com/degencodebeast/mercatrix-pmamm/blob/main/docs/probes/BACKTEST_HORIZONS.md";
export const HORIZON_LIMIT = "One 30-day window of BTC; nearby events overlap, so the error bars are too narrow.";

export const BACKTEST = {
  horizons: HORIZONS,
  label: "Backtest",
  ewma: n("0.1272", BT.md, 37, "0.1272 ± 0.0038", { file: `${PROBES}backtest-calibration-results.json`, path: "summary.brier.ewma.mean", digits: 4 }),
  ewmaSe: n("0.0038", BT.md, 37, "0.1272 ± 0.0038", { file: `${PROBES}backtest-calibration-results.json`, path: "summary.brier.ewma.se", digits: 4 }),
  fifty: n("0.2500", BT.md, 35, "| 50% price | 0.2500", { file: `${PROBES}backtest-calibration-results.json`, path: "summary.brier.fifty.mean", digits: 4 }),
  events: n("720", BT.md, 27, "720 hourly", { file: `${PROBES}backtest-calibration-results.json`, path: "events", digits: 0 }),
  fall: n("37.2", BT.md, 28, "BTC fell 37.2%"),
  source: `Source: ${inRepo("BACKTEST_CALIBRATION.md")} (results table, line 37 and 35), ${inRepo("backtest-calibration-results.json")}. Fair price uses EWMA (recent volatility) of one-minute BTC returns, Coinbase candles, 8 Nov to 7 Dec 2026. 7- and 30-minute results: ${inRepo("BACKTEST_HORIZONS.md")}, ${inRepo("backtest-horizons-results.json")}.`,
  sourceLink: { label: "backtest, 720 events", path: `${COPY}BACKTEST_CALIBRATION.md` },
};

const FIXED = `${PROBES}sim-final-results-fixed.json`;
const keepRow = (share, line, text, se, better, i) => ({
  share: n(String(share), SIM.md, line, `| ${share}% |`, { file: FIXED, path: `rows.${i}.share`, digits: 0, scale: 100 }),
  diff: n(text, SIM.md, line, `${text} ± ${se}`, { file: FIXED, path: `rows.${i}.keepMinusSeeded.mean`, digits: 1 }),
  se: n(se, SIM.md, line, `${text} ± ${se}`, { file: FIXED, path: `rows.${i}.keepMinusSeeded.se`, digits: 1 }),
  better: n(better, SIM.md, line, `| ${better}%`, { file: FIXED, path: `rows.${i}.keepMinusSeeded.keepBetterShare`, digits: 0, scale: 100 }),
});

const FAIR = `${PROBES}sim-fair-results.json`;
export const SIMULATION = {
  label: "Simulation",
  guard: {
    mercatrix: n("-52", SIM.md, 81, "| -52 ± 19 |", { file: FAIR, path: "cases.1.mercatrix.creator.mean", digits: 0 }),
    mercatrixSe: n("19", SIM.md, 81, "| -52 ± 19 |", { file: FAIR, path: "cases.1.mercatrix.creator.se", digits: 0 }),
    naive: n("-97", SIM.md, 81, "| -97 ± 20 |", { file: FAIR, path: "cases.1.naive.creator.mean", digits: 0 }),
    naiveSe: n("20", SIM.md, 81, "| -97 ± 20 |", { file: FAIR, path: "cases.1.naive.creator.se", digits: 0 }),
    saved: n("45", SIM.md, 81, "+45 ± 11, better in 67%", { file: FAIR, path: "cases.1.mercMinusNaive.mean", digits: 0 }),
    savedSe: n("11", SIM.md, 81, "+45 ± 11, better in 67%", { file: FAIR, path: "cases.1.mercMinusNaive.se", digits: 0 }),
    better: n("67", SIM.md, 81, "better in 67%", { file: FAIR, path: "cases.1.mercMinusNaive.aBetterShare", digits: 0, scale: 100 }),
    seeded: n("-26", SIM.md, 81, "| -26 ± 3 |", { file: FAIR, path: "cases.1.seeded.creator.mean", digits: 0 }),
    seededSe: n("3", SIM.md, 81, "| -26 ± 3 |", { file: FAIR, path: "cases.1.seeded.creator.se", digits: 0 }),
    paths: n("300", SIM.md, 62, "300 paths per case", { file: FAIR, path: "n", digits: 0 }),
    fault: n("0.5", SIM.md, 81, "0.5% fault"),
    source: `Source: ${inRepo("SIM_DANGEROUS_CLAIM.md")} (fair rerun, the 0.5% fault row, line 81), ${inRepo("sim-fair-results.json")}.`,
    sourceLink: { label: "simulation, 300 runs", path: `${COPY}SIM_DANGEROUS_CLAIM.md` },
  },
  keeping: {
    rows: [
      keepRow(0, 220, "+33.8", "4.2", "82", 0),
      keepRow(10, 221, "+27.8", "3.1", "85", 1),
      keepRow(20, 222, "+21.2", "2.7", "84", 2),
      keepRow(30, 223, "+16.3", "2.4", "80", 3),
    ],
    allInformed: { diff: n("-22", SIM.md, 80, "-22 ± 15, better in 19%"), se: n("15", SIM.md, 80, "-22 ± 15, better in 19%"), better: n("19", SIM.md, 80, "better in 19%") },
    flow: n("720", SIM.md, 231, "720 mUSDC an hour"),
    pool: n("200", SIM.md, 231, "200 mUSDC pool"),
    source: `Source: ${inRepo("SIM_DANGEROUS_CLAIM.md")} (rows: lines 220 to 223, the pre-registered run after the bug fix, ${inRepo("sim-final-results-fixed.json")}; last row: line 80, the fair rerun with a different keeper, ${inRepo("sim-fair-results.json")} cases.0.mercMinusSeeded; limits: lines 229 to 236).`,
    sourceLink: { label: "keeping simulation", path: `${COPY}SIM_DANGEROUS_CLAIM.md` },
  },
};

const PRE = `${PROBES}A6_RUN2_PREREGISTRATION.md`;
export const RUN2_ID = "a6r2-20261208T0948";
export const RUN1_FILE = "dashboard/data/run1.json";
const RUN2_DIR = `keeper/runs/evidence/${RUN2_ID}`;
const RECOMPUTE = "keeper/scripts/recompute-run.cjs";

export const RUN2 = {
  label: "Devnet",
  pool: n("120", PRE, 11, "Pools are 120 mUSDC"),
  sim: n("200", PRE, 11, "The simulation used 200 mUSDC"),
  budget: n("50", PRE, 28, "48 of its 50 mUSDC budget"),
  spent: n("48", PRE, 28, "48 of its 50 mUSDC budget"),
  minutes: n("4", PRE, 28, "in the first 4 minutes"),
  reprice: n("4", PRE, 28, "a 4 mUSDC re-price each 5 s poll"),
  poll: n("5", PRE, 28, "each 5 s poll"),
  extra: n("12", PRE, 29, "12 mUSDC more budget"),
  capOut: n("50", PRE, 29, "cap 50 outside"),
  capIn: n("62", PRE, 29, "62 inside"),
  proposedAt: n("09:52", PRE, 27, "Amendment 1 (09:52Z"),
  gap: n("22", PRE, 7, "22-minute gap"),
  source: `Source: ${inRepo("A6_RUN2_PREREGISTRATION.md")} (lines 7, 11, 27 to 30).`,
};

const clock = (iso) => iso.slice(11, 19);
const metric = (m, text) => ({ text, label: m.label });
const chainRead = (m, text) => ({ text, label: "Devnet" });
const mu = (v, sign = false) => `${sign && v > 0 ? "+" : ""}${Number(v).toFixed(1)} mUSDC`;

function pool(p) {
  const settled = p.creator.basis === "settled";
  return {
    id: p.id, title: p.title, role: p.role, marketPda: p.marketPda,
    basis: settled ? "settled" : "marked to fair, not settled",
    total: metric(p.creator.total, mu(p.creator.total.value, true)),
    loss: metric(p.creator.total, Math.abs(p.creator.total.value).toFixed(1)),
    lossValue: -p.creator.total.value,
    settled,
    parts: [
      ["LP claim", metric(p.creator.lpClaim, mu(p.creator.lpClaim.value, true))],
      ["Keeper wallet", metric(p.creator.keeperWallet, mu(p.creator.keeperWallet.value, true))],
      ["Fee share", metric(p.creator.feeShare, mu(p.creator.feeShare.value, true))],
    ],
    seed: metric(p.seedPrice, pct(p.seedPrice.value)),
    price: chainRead(p.poolPrice, pct(p.poolPrice.value)),
    gap: chainRead(p.gap, `${(p.gap.value * 100).toFixed(1)} pts`),
    trades: metric(p.trades, String(p.trades.value)),
  };
}

function trade(t, titles = {}) {
  return {
    id: t.signature, poolId: t.pool, time: clock(t.at), pool: titles[t.pool] || t.pool, actor: t.actor, side: t.side, label: t.label,
    text: `${t.usdcIn.toFixed(1)} mUSDC · ${pct(t.priceBefore)} → ${pct(t.priceAfter)}`,
    nums: [t.usdcIn.toFixed(1), pct(t.priceBefore), pct(t.priceAfter)],
    sig: shortKey(t.signature), url: solscanTx(t.signature),
  };
}

function settlement(s, market) {
  if (!s) return { status: "pending", text: `Not settled. Settles after ${endLabel(market.endTs, 0)} from public prices.` };
  const sources = (s.sources || (s.averages || []).map((a) => ({ source: a.source, value: a.average, kind: "60 s average", samples: a.samples, candle: a.candle }))).map((x) => ({
    source: x.source, kind: x.kind, value: metric(x.value, x.value.value.toLocaleString("en-US", { maximumFractionDigits: 2 })),
    samples: x.samples === null || x.samples === undefined ? null : String(x.samples),
    candle: x.candle ? { range: `${x.candle.low.toLocaleString("en-US")} to ${x.candle.high.toLocaleString("en-US")}`, nums: [x.candle.low.toLocaleString("en-US"), x.candle.high.toLocaleString("en-US")], url: x.candle.url } : null,
  }));
  const method = s.method || (sources.some((x) => x.kind === "candle close") ? "candle-close" : "spot-60s-average");
  const sigs = Object.entries(s.resolveSignatures || {}).map(([p, sig]) => ({ pool: p, sig: shortKey(sig), url: solscanTx(sig) }));
  return {
    status: s.status, outcome: s.outcome, resolvedBy: s.resolvedBy, at: s.at ? clock(s.at) : null,
    method: method === "candle-close" ? "Candle closes" : "60-second spot averages",
    sources, rule: s.rule, heldReason: s.heldReason, attempts: String(s.attempts),
    window: s.window ? `${clock(s.window.start)} to ${clock(s.window.end)} UTC` : null,
    mean: s.mean ? metric(s.mean, s.mean.value.toLocaleString("en-US", { maximumFractionDigits: 2 })) : null,
    strike: metric({ label: "Devnet" }, market.strike.toLocaleString("en-US")),
    sigs,
  };
}

function controls(c, finished) {
  const w = c.stale.holdsInFaultWindow;
  const holdStat = w ? [["Holds in fault window", metric(w, String(w.value))]] : finished ? [] : [["Holds in window", metric(c.stale.holdsInWindow, String(c.stale.holdsInWindow.value))]];
  return {
    note: w ? { label: "fault-window holds", path: LAST_RUN, details: `Holds in fault window: ${w.source}.` } : null,
    status: c.status, reason: c.statusReason, mode: c.mode, keep: c.keep ? "on" : "off", rule: c.stale.rule,
    limits: [["Max trade", metric(c.limits.maxTrade, mu(c.limits.maxTrade.value))], ["Max loss", metric(c.limits.maxLoss, mu(c.limits.maxLoss.value))], ["Min edge", metric(c.limits.minEdge, `${(c.limits.minEdge.value * 100).toFixed(1)} pts`)]].concat(holdStat),
  };
}

const one = (v) => Number(v).toFixed(1);

function run1Rows(run1) {
  return run1.pools.map((p) => ({ title: p.title, total: metric(p.creator.total, `${one(p.creator.total.value)} mUSDC`), trades: metric(p.trades, String(p.trades.value)) }));
}

function ranking(pools) {
  const byId = Object.fromEntries(pools.map((p) => [p.id, p]));
  if (!byId.naive || !byId.mercatrix) return null;
  const f = LAST_RUN;
  return {
    label: "Devnet", naive: metric(byId.naive.creator.total, `${one(byId.naive.creator.total.value)} mUSDC`), mercatrix: metric(byId.mercatrix.creator.total, `${one(byId.mercatrix.creator.total.value)} mUSDC`),
    ahead: byId.naive.creator.total.value > byId.mercatrix.creator.total.value,
    source: `Source: ${f}, pools.naive.creator.total and pools.mercatrix.creator.total.`,
    sourceLink: { label: "run 2 pool totals", path: LAST_RUN },
  };
}

function run2Model(state, run1) {
  const byId = Object.fromEntries(state.pools.map((p) => [p.id, p]));
  const fault = state.fault;
  const inFault = (t) => t.at >= fault.from && t.at < fault.to;
  const naiveFault = state.trades.filter((t) => t.pool === "naive" && t.actor === "Naive script" && inFault(t));
  const wc = state.settlement.walletCheck;
  const diffRaw = Math.round(wc.diff * 1e6);
  const f = LAST_RUN;
  const mercFault = state.trades.filter((t) => t.pool === "mercatrix" && inFault(t)).length;
  return {
    id: state.run.id,
    badWindow: {
      label: "Devnet",
      span: `${clock(fault.from).slice(0, 5)} to ${clock(fault.to).slice(0, 5)} UTC`,
      lines: { mercatrix: `Bad-price window, ${mercFault} trades and 55 holds`, naive: `Bad-price window, ${naiveFault.length} swaps on bad price`, seeded: "Never re-priced" },
    },
    config: { label: "Devnet", pool: RUN2.pool, minutes: n("45", PRE, 12, "45 minutes"), sim: RUN2.sim, source: `${RUN2.source} ${f}, run.notes.`, sourceLink: { label: "run 2 plan and data", path: `${COPY}A6_RUN2_PREREGISTRATION.md` } },
    budget: {
      spent: RUN2.spent, budget: RUN2.budget, reprice: RUN2.reprice, poll: RUN2.poll, minutes: RUN2.minutes,
      source: `Source: ${RUN2_DIR}/budget.json (the naive pool's recorded spend, about 49.97 mUSDC in total over the whole run); ${inRepo("A6_RUN2_PREREGISTRATION.md")} line 28 (48 of 50 mUSDC spent by minute 4, from live.log); the 4 mUSDC cap per order is limits.maxTrade in ${f}.`,
      sourceLink: { label: "run 2 plan and budget", path: `${COPY}A6_RUN2_PREREGISTRATION.md` },
    },
    fault: {
      swaps: String(naiveFault.length), label: fault.label,
      holds: "55",
      source: `Source: ${f}, trades where pool is naive, actor is Naive script and label is ${fault.label}, from ${clock(fault.from)} to ${clock(fault.to)} UTC; Mercatrix holds: ${RUN2_DIR}/live.log, 55 Hold lines with "Sources disagree" (run folder, not in git; ${f} keeps only the latest 50 actions).`,
      sourceLink: { label: "run 2 trade data", path: LAST_RUN },
    },
    accounting: {
      label: "Devnet",
      total: metric(wc.creatorTotal, `${one(wc.creatorTotal.value)} mUSDC`),
      own: metric(wc.ownChange, `${one(wc.ownChange.value)} mUSDC`),
      signatures: String(wc.ownSignatures), diffRaw: String(diffRaw), recordedRaw: "38",
      source: `Source: ${f} settlement.walletCheck; the gap recorded during the run is ${RUN2_DIR}/state.json settlement.walletCheck.diff (0.000038 mUSDC, run folder, not in git). Rebuilt read-only from chain history with ${RECOMPUTE} (per pool: 0, 0 and 0 raw units).`,
      sourceLink: { label: "run 2 settlement check", path: LAST_RUN },
    },
    ranking: ranking(state.pools),
    amendment: {
      proposedAt: RUN2.proposedAt, extra: RUN2.extra, capOut: RUN2.capOut, capIn: RUN2.capIn, spent: RUN2.spent, budget: RUN2.budget, minutes: RUN2.minutes,
      source: `${RUN2.source} The change is committed on branch unit/a6-run2 as ad80f65 and reverted here.`,
      sourceLink: { label: "run 2 plan", path: `${COPY}A6_RUN2_PREREGISTRATION.md` },
    },
    run1: {
      id: run1.run.id, gap: RUN2.gap, rows: run1Rows(run1), signatures: String(run1.settlement.walletCheck.ownSignatures),
      diffRaw: String(Math.round(run1.settlement.walletCheck.diff * 1e6)),
      source: `Source: ${RUN1_FILE}, run ${run1.run.id}, written ${run1.writtenAt}; ${RUN2.source}`,
      sourceLink: { label: "run 1 data", path: RUN1_FILE },
    },
    restart: {
      source: `Source: ${RUN2_DIR}/restarts.log (restarts n=1 at 09:48:13Z and n=2 at 10:34:22Z), ${RUN2_DIR}/live.log ("fetch failed"), resolve transaction times from chain (Mercatrix 10:34:17Z, naive 10:34:33Z, seeded 10:34:42Z); run folder, not in git.`,
      sourceLink: { label: "run 2 record", path: LAST_RUN },
    },
  };
}

export function devnetModel(state, source, run1 = null) {
  if (!state) return { pending: true, source: `Source: ${source} (not published yet).` };
  return {
    pending: false,
    source: `Source: ${source}, run ${state.run.id}, written ${state.writtenAt}.`,
    question: state.market.question,
    pools: state.pools.map(pool),
    fair: state.fair?.price ? metric(state.fair.price, pct(state.fair.price.value)) : null,
    lastAction: state.lastAction ? { time: clock(state.lastAction.at), kind: state.lastAction.kind, reason: state.lastAction.reason, sig: state.lastAction.signature ? shortKey(state.lastAction.signature) : null, url: state.lastAction.signature ? solscanTx(state.lastAction.signature) : null } : null,
    fault: state.fault ? { source: state.fault.source, size: `${(state.fault.size * 100).toFixed(1)}%`, span: `${clock(state.fault.from)} to ${clock(state.fault.to)} UTC`, label: state.fault.label } : null,
    trades: [...state.trades].sort((a, b) => b.at.localeCompare(a.at)).map((t) => trade(t, Object.fromEntries(state.pools.map((p) => [p.id, p.title])))),
    holds: state.actions.filter((a) => a.kind === "Hold").map((a) => ({ time: clock(a.at), reason: a.reason })),
    controls: controls(state.controls, !!state.settlement),
    settlement: settlement(state.settlement, state.market),
    ranking: state.pools.every((p) => p.creator.basis === "settled") ? ranking(state.pools) : null,
    outcome: state.settlement?.outcome ?? null,
    run2: state.run.id === RUN2_ID && state.settlement?.walletCheck && run1 ? run2Model(state, run1) : null,
  };
}
