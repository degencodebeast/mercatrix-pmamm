import { h } from "../dom.mjs";
import { chip } from "./chip.mjs";
import { head, link, num, source } from "./evidence-ui.mjs";
import { limitsStrip, marketStrip } from "./evidence-strips.mjs";
import { lastAction, poolCards } from "./evidence-cards.mjs";
import { chartBlock } from "./evidence-chart.mjs";
import { tradeLog, tradePanel } from "./evidence-log.mjs";
import { commitCard, settlementCard } from "./evidence-receipts.mjs";
import { alwaysOnBlock } from "./always-on.mjs";
import { BACKTEST, LAST_RUN, LIMITS, PENDING_NOTE, SIMULATION, TITLE, devnetModel } from "./evidence-model.mjs";

const metric = (head, m, big = false) => h("div", { class: "px-c", "data-label": m.label }, h("span", { class: "label" }, head), h("br"), h(big ? "b" : "span", { class: big ? "px-big" : "" }, num(m.text)), chip(m.label));
const claim = (label, ...kids) => h("div", { class: "px-claim px-c", "data-label": label }, h("p", {}, ...kids), chip(label));
const claimLine = (label, ...kids) => h("li", { class: "px-line px-c", "data-label": label }, chip(label), h("p", {}, ...kids));
const src = (obj) => source(obj.sourceLink ? { ...obj.sourceLink, details: obj.source } : obj.source);

function backtest() {
  const b = BACKTEST;
  return {
    line: claimLine(b.label, "Our fair price scored a Brier of ", num(b.ewma.text), " ± ", num(b.ewmaSe.text), " vs ", num(b.fifty.text),
      " for a flat 50% launch, across ", num(b.events.text), " one-hour BTC events."),
    more: h("div", { class: "px-block" },
      claim(b.label, "Lower is better. Measured over one 30-day window when BTC fell ", num(`${b.fall.text}%`), "."),
      claim(b.label, "Shorter markets, by the same method. ", ...[7, 30, 60].flatMap((m) => [num(b.horizons[m].events.text), ` ${m}-minute events scored a Brier of `, num(b.horizons[m].ewma.text), " against ", num(b.horizons[m].fifty.text), m === 60 ? ". " : "; "]), "Nearby events overlap, so the error bars are too narrow."),
      src(b)),
  };
}

function guard() {
  const g = SIMULATION.guard;
  return { line: claimLine(SIMULATION.label, "Under a one-source feed fault, the hold lost ", num(g.saved.text), " ± ", num(g.savedSe.text), " mUSDC less per run than a one-source script across ", num(g.paths.text), " simulated runs."), more: h("div", { class: "px-block" },
    claim(SIMULATION.label, "Across ", num(g.paths.text), " simulated runs with a ", num(`${g.fault.text}%`), " fault on one source, the creator lost ",
      num(g.mercatrix.text.replace("-", "")), " ± ", num(g.mercatrixSe.text), " mUSDC per run with the hold and ", num(g.naive.text.replace("-", "")), " ± ", num(g.naiveSe.text),
      " mUSDC with the script. A pool seeded at fair price and left alone lost ", num(g.seeded.text.replace("-", "")), " ± ", num(g.seededSe.text),
      " mUSDC, less than either keeper. The hold saved ", num(g.saved.text), " ± ", num(g.savedSe.text), " mUSDC per run and won ", num(`${g.better.text}%`), " of runs. The informed trader acts before the keeper. Simulation only, not run on devnet."),
    src(g)) };
}

function keeping() {
  const k = SIMULATION.keeping;
  const row = (first, diff, se, better) => h("tr", {},
    h("td", { "data-label": SIMULATION.label }, first, " ", chip(SIMULATION.label)), h("td", { "data-label": SIMULATION.label }, diff, " ± ", num(se), " mUSDC ", chip(SIMULATION.label)), h("td", { "data-label": SIMULATION.label }, num(`${better}%`), " of paths ", chip(SIMULATION.label)));
  const rows = k.rows.map((r) => row([num(`${r.share.text}%`), " of orders informed"], num(r.diff.text), r.se.text, r.better.text));
  rows.push(row("All orders informed (separate keeper rerun)", num(k.allInformed.diff.text), k.allInformed.se.text, k.allInformed.better.text));
  return { line: claimLine(SIMULATION.label, "With no informed orders, keeping beat seeding alone by ", num(k.rows[0].diff.text), " ± ", num(k.rows[0].se.text), " mUSDC per run. When all orders were informed, it lost by ", num(k.allInformed.diff.text.replace("-", "")), " ± ", num(k.allInformed.se.text), " mUSDC. That test assumed heavy uninformed flow."), more: h("div", { class: "px-block" },
    claim(SIMULATION.label, "In 60-minute simulations, keeping beat seeding alone up to 30% informed flow, and lost when all orders were informed. That test assumed ",
      num(k.flow.text), " mUSDC an hour on a ", num(k.pool.text), " mUSDC pool, far above real devnet flow, where the effect is near zero. These runs do not show that keeping pays on real pm-AMM flow. It also gave the keeper true volatility within 10%, which a live keeper does not have. Real implied volatility did not help in the backtest. Because a creator cannot know how much flow is informed, keeping stays off by default."),
    h("div", { class: "px-scroll" }, h("table", { class: "t px-simtable" },
      head(["Informed share", "Keeping minus seeded only (per run)", "Keeping better in"]), h("tbody", {}, rows))),
    src(k)) };
}

function partsBlock(m) {
  const w = m.run2 && m.run2.badWindow;
  return h("div", { class: "px-block" }, h("h3", {}, "Pool breakdown"),
    h("div", { class: "px-cards" }, m.pools.map((p) => h("article", { class: "px-part", "data-pool": p.id },
      h("h4", {}, p.title), h("p", { class: "small" }, p.role),
      metric(`Creator result, ${p.basis}`, p.total, true),
      h("div", { class: "px-parts" }, p.parts.map(([t, x]) => metric(t, x))),
      h("div", { class: "px-parts" }, metric("Seed price", p.seed), metric("Pool price", p.price), metric("Gap to fair", p.gap), metric("Trades", p.trades))))),
    w ? source({ label: `bad-price window (${w.span})`, path: LAST_RUN, details: `Bad-price window lines, ${w.span}. Source: ${LAST_RUN}; holds from the run log.` }) : null);
}

function holds(m) {
  const items = m.holds.length ? m.holds.map((x) => h("li", {}, h("span", { class: "mono" }, x.time), " ", x.reason)) : [h("li", {}, m.run2 ? "None in the latest 50 saved actions. Fault-window holds are counted above." : "No holds in this run.")];
  return h("div", { class: "px-block" }, h("h3", {}, "Holds"), h("ul", { class: "px-list" }, items), h("p", { class: "small" }, m.controls.rule));
}

function controlsBlock(c) {
  return h("div", { class: "px-block" }, h("h3", {}, "Controls"),
    h("p", {}, h("b", {}, c.status), `. ${c.reason} Keeping is ${c.keep}.`),
    h("div", { class: "px-parts" }, c.limits.map(([t, m]) => metric(t, m))), c.note ? source(c.note) : null);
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
    claim(c.label, "Run 2 is the published evidence run. No rule changed during it. Three pools of ", num(c.pool.text), " mUSDC ran for ", num(c.minutes.text), " minutes."),
    claim(SIMULATION.label, "The simulation used pools of ", num(c.sim.text), " mUSDC. Devnet pools are smaller."),
    src(c),
    h("h3", {}, "What the naive script did"),
    claim(c.label, "The naive script re-priced ", num(b.reprice.text), " mUSDC every ", num(b.poll.text), " seconds. It spent ", num(b.spent.text), " of its ", num(b.budget.text), " mUSDC budget in ", num(b.minutes.text), " minutes."),
    claim(r.fault.label, "In the fault window, it still traded ", num(r.fault.swaps), " times by swapping YES and NO tokens, which the budget cap allows."),
    src(b),
    h("h3", {}, "What the devnet run shows"),
    claim(r.fault.label, "In the fault window, the naive pool made ", num(r.fault.swaps), " swaps while Mercatrix held ", num(r.fault.holds), " times."),
    src(r.fault),
    claim(a.label, "Every trade matches the wallet. The three creator results sum to ", num(a.total.text), " and the wallet changed by ", num(a.own.text), " over ", num(a.signatures), " transactions."),
    src(a),
    claim(k.label, k.ahead ? "The naive pool still ended ahead of Mercatrix in this run, at " : "The naive pool did not end ahead of Mercatrix in this run, at ", num(k.naive.text), " vs ", num(k.mercatrix.text),
      ". This run tests the hold, not ranking. It does not show that the guard beat the naive script on devnet."),
    src(k),
    h("p", { class: "small" }, "Run 1 was invalid and is excluded. Amendment 1 was proposed and not applied. Details in the audit log."),
    h("details", { class: "px-fold", id: "audit-log" }, h("summary", {}, "Audit log"),
    claim(a.label, "The wallet check differs by ", num(a.diffRaw), " raw units over ", num(a.signatures),
      " transactions. Before a pool-share math fix, the run logged a ", num(a.recordedRaw), " raw-unit gap."),
    h("h3", {}, `Amendment 1, proposed at ${am.proposedAt.text} UTC and not applied`),
    claim(c.label, "The proposal added ", num(am.extra.text), " mUSDC of budget inside the fault window only (cap ", num(am.capOut.text), " outside, ", num(am.capIn.text), " inside). The naive script had spent ",
      num(am.spent.text), " of its ", num(am.budget.text), " mUSDC budget in ", num(am.minutes.text), " minutes, repeating the run 1 issue. The code was never loaded, so run 2 stayed on the original ",
      num(am.budget.text), " mUSDC cap."),
    src(am),
    h("h3", {}, "Run 1 (invalid)"),
    claim(c.label, "Run 1 is invalid because the naive pool ran out of budget before the fault window, leaving a ", num(r1.gap.text), "-minute gap. Its numbers stay here for the record. After the same math fix, the wallet check differs by ",
      num(r1.diffRaw), " raw units over ", num(r1.signatures), " transactions."),
    h("div", { class: "px-scroll" }, h("table", { class: "t" }, head(["Pool", "Creator result, settled", "Trades"]), h("tbody", {}, rows))),
    src(r1)),
    h("h3", {}, "Restart during settlement"),
    claim(c.label, "The keeper stopped after a network error right after resolving and claiming Mercatrix at ", num("10:34:17"), " UTC. It restarted at ", num("10:34:22"),
      " UTC, then resolved the naive pool at ", num("10:34:33"), " UTC and the seeded pool at ", num("10:34:42"), " UTC. An earlier restart at ", num("09:48:13"), " UTC happened before launch because the trader wallet needed funds."),
    src(r.restart));
}

function devnetTop(m, state) {
  if (m.pending) return h("div", { class: "px-block" }, h("p", { class: "px-empty", role: "status" }, PENDING_NOTE), source({ label: "devnet run data (pending)", path: LAST_RUN, details: m.source }));
  const log = tradeLog(m.trades);
  return [...poolCards(m), lastAction(m), chartBlock(state, (sig) => log.reveal(sig)), h("div", { class: "px-logrow" }, log, tradePanel(state)),
    h("div", { class: "px-tworow" },
      h("section", { "aria-label": "Settlement evidence" }, h("h2", { class: "px-rch" }, "Settlement evidence"), settlementCard(state, m)),
      commitCard(state) ? h("section", { "aria-label": "Commit record" }, h("h2", { class: "px-rch" }, "Commit record"), commitCard(state)) : null)];
}

function runNotes(m) {
  if (m.pending) return null;
  const srcName = m.fault ? m.fault.source[0].toUpperCase() + m.fault.source.slice(1) : "";
  return h("div", { class: "px-notes" }, h("h2", {}, "Run notes"),
    m.fault ? h("p", { class: "px-c", "data-label": m.fault.label }, `Scripted fault pushed ${srcName} `, num(m.fault.size), ` too high from ${m.fault.span}. `, chip(m.fault.label)) : null,
    m.run2 ? run2Block(m.run2) : null);
}

function devnetRest(m) {
  if (m.pending) return null;
  return h("div", { class: "px-block" }, holds(m), controlsBlock(m.controls), source({ label: "devnet run data", path: LAST_RUN, details: m.source }));
}

export function renderEvidence(state, stateSource = LAST_RUN, run1 = null, alwaysOn = {}) {
  const m = devnetModel(state, stateSource, run1);
  const parts = [backtest(), guard(), keeping()];
  return h("section", { class: "px-ev" },
    m.pending ? null : marketStrip(state),
    m.pending ? null : limitsStrip(state),
    h("ul", { class: "px-lines" }, parts.map((x) => x.line)),
    h("p", { class: "small px-limits" }, LIMITS),
    alwaysOnBlock(alwaysOn.record, alwaysOn),
    h("h2", {}, "Three-pool run on devnet"),
    devnetTop(m, state),
    m.pending ? null : partsBlock(m),
    runNotes(m),
    h("h2", {}, TITLE), h("p", { class: "small" }, "Devnet test with test money. The informed trader and feed fault are scripts."),
    parts.map((x) => x.more),
    devnetRest(m));
}
