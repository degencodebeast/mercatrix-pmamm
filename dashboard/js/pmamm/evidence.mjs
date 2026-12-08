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
  return { line: claimLine(SIMULATION.label, "The hold against a one-source cron script, under a feed fault."), more: h("div", { class: "px-block" },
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
  return { line: claimLine(SIMULATION.label, "Keeping helps only with heavy uninformed flow."), more: h("div", { class: "px-block" },
    claim(SIMULATION.label, "In a simulation of 60-minute runs, keeping did better than leaving a pool seeded at fair alone when up to 30% of orders were informed, and did worse when all were. The flow assumed is about ",
      num(k.flow.text), " mUSDC an hour on a ", num(k.pool.text), " mUSDC pool, far above what devnet pools see; with real devnet flow the effect is near zero. These numbers are also optimistic: the keeping model was given the true volatility with 10% error, which the naive script did not get, and real implied volatility did not help in the backtest. So these runs do not show that keeping pays on real pm-AMM flow. A creator cannot know the informed share, so keeping is off by default."),
    h("div", { class: "px-scroll" }, h("table", { class: "t px-simtable" },
      head(["Informed share", "Keeping minus seeded only, creator result a run", "Keeping better in"]), h("tbody", {}, rows))),
    source(k.source)) };
}

function poolCard(p) {
  return h("article", { class: "px-card", "data-pool": p.id },
    h("h3", {}, p.title), h("p", { class: "small" }, p.role),
    metric(`Creator result, ${p.basis}`, p.total, true),
    h("div", { class: "px-parts" }, p.parts.map(([t, m]) => metric(t, m))),
    h("div", { class: "px-parts" }, metric("Seed price", p.seed), metric("Pool price", p.price), metric("Gap to fair", p.gap), metric("Trades", p.trades)));
}

function tradeLog(trades) {
  const rows = trades.map((t) => h("tr", {},
    h("td", { class: "mono nw" }, t.time), h("td", {}, t.pool), h("td", {}, t.actor), h("td", {}, t.side),
    h("td", { "data-label": t.label }, num(t.nums[0]), " mUSDC · ", num(t.nums[1]), " → ", num(t.nums[2]), " ", chip(t.label)),
    h("td", { class: "mono nw" }, link(t.url, `${t.sig} ↗`))));
  return h("div", { class: "px-block" }, h("h3", {}, "Trade log, latest at the top"),
    h("div", { class: "px-scroll" }, h("table", { class: "t px-trades" }, head(["Time", "Pool", "Who traded", "Side", "Size, pool price before and after", "Solscan"]), h("tbody", {}, rows))));
}

function holds(m) {
  const items = m.holds.length ? m.holds.map((x) => h("li", {}, h("span", { class: "mono" }, x.time), " ", x.reason)) : [h("li", {}, "No holds in this run.")];
  return h("div", { class: "px-block" }, h("h3", {}, "Holds, with reasons"), h("ul", { class: "px-list" }, items), h("p", { class: "small" }, m.controls.rule));
}

function controlsBlock(c) {
  return h("div", { class: "px-block" }, h("h3", {}, "Controls"),
    h("p", {}, h("b", {}, c.status), `: ${c.reason} Keeping is ${c.keep}.`),
    h("div", { class: "px-parts" }, c.limits.map(([t, m]) => metric(t, m))));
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

function devnetTop(m) {
  if (m.pending) return h("div", { class: "px-block" }, h("p", { class: "px-empty", role: "status" }, PENDING_NOTE), source(m.source));
  return h("div", { class: "px-cards" }, m.pools.map(poolCard));
}

function devnetRest(m) {
  if (m.pending) return null;
  return h("div", { class: "px-block" },
    m.fault ? h("p", { class: "px-c", "data-label": m.fault.label }, `Scripted fault: ${m.fault.source} read `, num(m.fault.size), ` too high from ${m.fault.span}. `, chip(m.fault.label)) : null,
    tradeLog(m.trades), holds(m), controlsBlock(m.controls), settlementBlock(m.settlement), source(m.source));
}

export function renderEvidence(state, stateSource = LAST_RUN) {
  const m = devnetModel(state, stateSource);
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
