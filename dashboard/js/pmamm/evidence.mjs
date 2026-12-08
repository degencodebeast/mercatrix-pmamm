import { h } from "../dom.mjs";
import { BACKTEST, LAST_RUN, LIMITS, PENDING_NOTE, SIMULATION, TITLE, devnetModel } from "./evidence-model.mjs";

const chip = (label) => h("span", { class: "px-chip" }, String(label).toUpperCase());
const num = (text) => h("span", { class: "px-n", "data-num": "" }, text);
const metric = (head, m, big = false) => h("div", { class: "px-c", "data-label": m.label }, h("span", { class: "label" }, head), h("br"), h(big ? "b" : "span", { class: big ? "px-big" : "" }, num(m.text)), chip(m.label));
const source = (text) => h("p", { class: "small px-source" }, text);
const link = (href, text) => h("a", { href, target: "_blank", rel: "noopener" }, text);
const claim = (label, ...kids) => h("div", { class: "px-claim px-c", "data-label": label }, h("p", {}, ...kids), chip(label));
const claimLine = (label, ...kids) => h("li", { class: "px-line px-c", "data-label": label }, chip(label), h("p", {}, ...kids));
const head = (cols) => h("thead", {}, h("tr", {}, cols.map((x) => h("th", {}, x))));

function backtest() {
  const b = BACKTEST;
  return {
    line: claimLine(b.label, "Our fair price scored a Brier of ", num(b.ewma.text), " ± ", num(b.ewmaSe.text), " against ", num(b.fifty.text),
      " for a flat 50% launch, on ", num(b.events.text), " one-hour BTC events."),
    more: h("div", { class: "px-block" },
      claim(b.label, "Lower is better. It is one 30-day window, in which BTC fell ", num(`${b.fall.text}%`), "."),
      source(b.source)),
  };
}

function guard() {
  const g = SIMULATION.guard;
  return { line: claimLine(SIMULATION.label, "Under a feed fault on one source, the hold lost ", num(g.saved.text), " ± ", num(g.savedSe.text), " mUSDC a run less than a one-source cron script, in ", num(g.paths.text), " simulated paths."), more: h("div", { class: "px-block" },
    claim(SIMULATION.label, "In a simulation of ", num(g.paths.text), " paths with a ", num(`${g.fault.text}%`), " fault on one source, the creator lost ",
      num(g.mercatrix.text.replace("-", "")), " ± ", num(g.mercatrixSe.text), " mUSDC a run with the hold and ", num(g.naive.text.replace("-", "")), " ± ", num(g.naiveSe.text),
      " mUSDC with the script. In the same fair rerun a pool seeded at fair and left alone lost ", num(g.seeded.text.replace("-", "")), " ± ", num(g.seededSe.text),
      " mUSDC, less than either keeper. The hold saved ", num(g.saved.text), " ± ", num(g.savedSe.text), " mUSDC a run, and did better in ", num(`${g.better.text}%`), " of paths. The informed trader acts before the keeper. Not run on devnet."),
    source(g.source)) };
}

function keeping() {
  const k = SIMULATION.keeping;
  const row = (first, diff, se, better) => h("tr", {},
    h("td", { "data-label": SIMULATION.label }, first, " ", chip(SIMULATION.label)), h("td", { "data-label": SIMULATION.label }, diff, " ± ", num(se), " mUSDC ", chip(SIMULATION.label)), h("td", { "data-label": SIMULATION.label }, num(`${better}%`), " of paths ", chip(SIMULATION.label)));
  const rows = k.rows.map((r) => row([num(`${r.share.text}%`), " of orders informed"], num(r.diff.text), r.se.text, r.better.text));
  rows.push(row("All orders informed (fair rerun, a different keeper)", num(k.allInformed.diff.text), k.allInformed.se.text, k.allInformed.better.text));
  return { line: claimLine(SIMULATION.label, "Keeping beat a pool seeded at fair and left alone by ", num(k.rows[0].diff.text), " ± ", num(k.rows[0].se.text), " mUSDC a run with no informed orders, and lost by ", num(k.allInformed.diff.text.replace("-", "")), " ± ", num(k.allInformed.se.text), " mUSDC when all were informed. It assumed heavy uninformed flow."), more: h("div", { class: "px-block" },
    claim(SIMULATION.label, "In a simulation of 60-minute runs, keeping did better than leaving a pool seeded at fair alone when up to 30% of orders were informed, and did worse when all were. The flow assumed is about ",
      num(k.flow.text), " mUSDC an hour on a ", num(k.pool.text), " mUSDC pool, far above what devnet pools see; with real devnet flow the effect is near zero. These numbers are also optimistic: the keeping model was given the true volatility with 10% error, which the naive script did not get, and real implied volatility did not help in the backtest. So these runs do not show that keeping pays on real pm-AMM flow. A creator cannot know the informed share, so keeping is off by default."),
    h("div", { class: "px-scroll" }, h("table", { class: "t px-simtable" },
      head(["Informed share", "Keeping minus seeded only, creator result a run", "Keeping better in"]), h("tbody", {}, rows))),
    source(k.source)) };
}

function badWindow(p, w) {
  if (!w || !w.lines[p.id]) return null;
  return h("div", { class: "px-c px-bad", "data-label": w.label }, h("b", {}, w.lines[p.id]), " ", chip(w.label),
    h("p", { class: "small px-source" }, `Source: ${LAST_RUN}, ${w.span}; holds from the run log.`));
}

function poolCard(p, w) {
  return h("article", { class: "px-card", "data-pool": p.id },
    h("h3", {}, p.title), h("p", { class: "small" }, p.role), badWindow(p, w),
    metric(`Creator result, ${p.basis}`, p.total, true),
    h("div", { class: "px-parts" }, p.parts.map(([t, m]) => metric(t, m))),
    h("div", { class: "px-parts" }, metric("Seed price", p.seed), metric("Pool price", p.price), metric("Gap to fair", p.gap), metric("Trades", p.trades)));
}

const LOG_ROWS = 20;

function tradeLog(trades) {
  const row = (t) => h("tr", {},
    h("td", { class: "mono nw" }, t.time), h("td", {}, t.pool), h("td", {}, t.actor), h("td", {}, t.side),
    h("td", { "data-label": t.label }, num(t.nums[0]), " mUSDC · ", num(t.nums[1]), " → ", num(t.nums[2]), " ", chip(t.label)),
    h("td", { class: "mono nw" }, link(t.url, `${t.sig} ↗`)));
  const body = h("tbody", {}, trades.slice(0, LOG_ROWS).map(row));
  const more = trades.length > LOG_ROWS ? h("button", { class: "btn ghost", type: "button", "aria-expanded": "false", onclick: (e) => {
    const open = e.currentTarget.getAttribute("aria-expanded") !== "true";
    body.replaceChildren(...trades.slice(0, open ? trades.length : LOG_ROWS).map(row));
    e.currentTarget.setAttribute("aria-expanded", String(open));
    e.currentTarget.textContent = open ? `Show latest ${LOG_ROWS} only` : `Show all ${trades.length}`;
  } }, `Show all ${trades.length}`) : null;
  return h("div", { class: "px-block" }, h("h3", {}, "Trade log, latest at the top"),
    h("div", { class: "px-scroll" }, h("table", { class: "t px-trades" }, head(["Time", "Pool", "Who traded", "Side", "Size, pool price before and after", "Solscan"]), body)), more);
}

function holds(m) {
  const items = m.holds.length ? m.holds.map((x) => h("li", {}, h("span", { class: "mono" }, x.time), " ", x.reason)) : [h("li", {}, m.run2 ? "None in the latest 50 actions kept in the state file. The fault-window holds are counted from the run log, above." : "No holds in this run.")];
  return h("div", { class: "px-block" }, h("h3", {}, "Holds, with reasons"), h("ul", { class: "px-list" }, items), h("p", { class: "small" }, m.controls.rule));
}

function controlsBlock(c) {
  return h("div", { class: "px-block" }, h("h3", {}, "Controls"),
    h("p", {}, h("b", {}, c.status), `: ${c.reason} Keeping is ${c.keep}.`),
    h("div", { class: "px-parts" }, c.limits.map(([t, m]) => metric(t, m))), c.note ? h("p", { class: "small px-source" }, c.note) : null);
}

function settlementBlock(s) {
  if (s.status === "pending") return h("div", { class: "px-block" }, h("h3", {}, "Settlement"), h("p", {}, s.text));
  const rows = s.sources.map((x) => h("tr", {},
    h("td", {}, x.source), h("td", {}, x.kind),
    h("td", { "data-label": x.value.label }, num(x.value.text), " ", chip(x.value.label)),
    h("td", x.samples === null ? {} : { "data-label": x.value.label }, x.samples === null ? "" : [num(x.samples), " ", chip(x.value.label)]),
    h("td", { "data-label": x.value.label }, x.candle ? [num(x.candle.nums[0]), " to ", num(x.candle.nums[1]), " ", link(x.candle.url, "candle ↗"), " ", chip(x.value.label)] : "")));
  return h("div", { class: "px-block" }, h("h3", {}, "Settlement"),
    h("p", {}, h("b", {}, s.status === "resolved" ? `Resolved ${s.outcome}` : "Held, not resolved"), `. Resolved by: ${s.resolvedBy || "n/a"}. Method: ${s.method}. Window ${s.window || "n/a"}.`),
    s.heldReason ? h("p", {}, s.heldReason) : null,
    h("div", { class: "px-scroll" }, h("table", { class: "t" }, head(["Source", "Kind", "Value", "Samples", "Candle low to high"]), h("tbody", {}, rows))),
    h("div", { class: "px-parts" }, s.mean ? metric("Mean of the sources", s.mean) : null, metric("Strike", s.strike)),
    h("p", { class: "small" }, `Rule: ${s.rule}`),
    s.sigs.length ? h("p", { class: "small" }, "Resolve transactions: ", s.sigs.flatMap((x) => [`${x.pool} `, link(x.url, `${x.sig} ↗`), "  "])) : null);
}

function run2Block(r) {
  const c = r.config;
  const b = r.budget;
  const a = r.accounting;
  const k = r.ranking;
  const am = r.amendment;
  const r1 = r.run1;
  const rows = r1.rows.map((x) => h("tr", {}, h("td", {}, x.title),
    h("td", { "data-label": x.total.label }, num(x.total.text), " ", chip(x.total.label)), h("td", { "data-label": x.trades.label }, num(x.trades.text), " ", chip(x.trades.label))));
  return h("div", { class: "px-block px-run2" },
    h("h3", {}, "Run 2, as registered"),
    claim(c.label, "Run 2 is the one evidence run. It is published as registered, and no rule changed during it. Three pools of ", num(c.pool.text), " mUSDC each, for ", num(c.minutes.text), " minutes."),
    claim(SIMULATION.label, "The simulation used pools of ", num(c.sim.text), " mUSDC. The devnet pools are smaller."),
    source(c.source),
    h("h3", {}, "What the naive script did"),
    claim(c.label, "The naive script re-prices with ", num(b.reprice.text), " mUSDC on every ", num(b.poll.text), "-second poll, so it spent ", num(b.spent.text), " of its ", num(b.budget.text), " mUSDC budget in ", num(b.minutes.text), " minutes."),
    claim(r.fault.label, "In the fault window it still traded ", num(r.fault.swaps), " times by swapping YES and NO tokens, which the budget rule leaves free."),
    source(b.source),
    h("h3", {}, "What the devnet run shows"),
    claim(r.fault.label, "In the fault window the naive pool made ", num(r.fault.swaps), " swaps. In the same window Mercatrix held ", num(r.fault.holds), " times."),
    source(r.fault.source),
    claim(a.label, "The accounting reconciles to the raw unit. The three creator results sum to ", num(a.total.text), " and the wallet's own change over ", num(a.signatures), " transactions is ", num(a.own.text),
      ", a difference of ", num(a.diffRaw), " raw units. The run recorded a gap of ", num(a.recordedRaw), " raw units before the LP claim formula was fixed."),
    source(a.source),
    claim(k.label, k.ahead ? "The naive pool still ended ahead of Mercatrix in this run: " : "The naive pool did not end ahead of Mercatrix in this run: ", num(k.naive.text), " against ", num(k.mercatrix.text),
      ". Ranking is not what the run tests. This run does not show that the guard beat the naive script on devnet."),
    source(k.source),
    h("h3", {}, `Amendment 1: proposed at ${am.proposedAt.text}Z, not applied`),
    claim(c.label, "Text: each keeper pool gets ", num(am.extra.text), " mUSDC more budget that exists only inside the fault window (cap ", num(am.capOut.text), " outside, ", num(am.capIn.text), " inside). Reason: the naive keeper spent ",
      num(am.spent.text), " of its ", num(am.budget.text), " mUSDC budget in ", num(am.minutes.text), " minutes, so it would have had no budget in the fault window. This is the run 1 failure again. The code was committed but not loaded, so run 2 ran under the original ",
      num(am.budget.text), " mUSDC cap. The amendment stays here only as a proposal."),
    source(am.source),
    h("h3", {}, "Run 1: invalid"),
    claim(c.label, "Run 1 (", r1.id, ") is invalid: the naive pool had no budget in the fault window; ", num(r1.gap.text), "-minute gap. Its numbers are shown for the record. After the same accounting fix its walletCheck difference is ",
      num(r1.diffRaw), " raw units over ", num(r1.signatures), " transactions."),
    h("div", { class: "px-scroll" }, h("table", { class: "t" }, head(["Pool", "Creator result, settled", "Trades"]), h("tbody", {}, rows))),
    source(r1.source),
    h("h3", {}, "Restart during settlement"),
    claim(c.label, "The keeper process stopped with a fetch error after it resolved the Mercatrix pool at ", num("10:34:17"), "Z and claimed it. The restart wrapper started it again at ", num("10:34:22"),
      "Z. The restarted process resolved the naive pool at ", num("10:34:33"), "Z and the seeded pool at ", num("10:34:42"), "Z. An earlier restart at ", num("09:48:13"), "Z came before the run started, because the trader wallet was below its funding check."),
    source(r.restart.source));
}

function devnetTop(m) {
  if (m.pending) return h("div", { class: "px-block" }, h("p", { class: "px-empty", role: "status" }, PENDING_NOTE), source(m.source));
  return h("div", { class: "px-cards" }, m.pools.map((p) => poolCard(p, m.run2 && m.run2.badWindow)));
}

function devnetRest(m) {
  if (m.pending) return null;
  return h("div", { class: "px-block" },
    m.fault ? h("p", { class: "px-c", "data-label": m.fault.label }, `Scripted fault: ${m.fault.source} read `, num(m.fault.size), ` too high from ${m.fault.span}. `, chip(m.fault.label)) : null,
    m.run2 ? run2Block(m.run2) : null,
    tradeLog(m.trades), holds(m), controlsBlock(m.controls), settlementBlock(m.settlement), source(m.source));
}

export function renderEvidence(state, stateSource = LAST_RUN, run1 = null) {
  const m = devnetModel(state, stateSource, run1);
  const parts = [backtest(), guard(), keeping()];
  return h("section", { class: "px-ev" },
    m.pending ? null : h("p", { class: "px-q" }, m.question),
    h("p", { class: "small px-limits" }, LIMITS),
    h("h2", {}, "Backtest and simulation"), h("ul", { class: "px-lines" }, parts.map((x) => x.line)),
    h("h2", {}, TITLE), h("p", { class: "small" }, "Devnet proof with test money. The informed trader and the feed fault are scripts."),
    devnetTop(m),
    parts.map((x) => x.more),
    devnetRest(m));
}
