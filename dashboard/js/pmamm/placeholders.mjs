// Tabs 2 and 3 until B6 (launch) and B7 (evidence) fill them. They read a mercatrix.state/1 file and show
// each number with the label that file gives it.
import { h } from "../dom.mjs";
import { pct } from "./format.mjs";

const chip = (label) => h("span", { class: "px-chip" }, String(label).toUpperCase());
const metric = (head, m, text) =>
  h("div", { class: "px-c", "data-label": m.label }, h("span", { class: "label" }, head), h("br"), h("b", { class: "px-big" }, h("span", { class: "px-n", "data-num": "" }, text)), chip(m.label));

function shell(title, note, ...kids) {
  return h("section", { class: "px-ph" }, h("p", { class: "label" }, note), h("h2", {}, title), ...kids);
}

function noState() {
  return h("p", { class: "px-empty" }, "No run is recorded yet.");
}

export function renderLaunch(state) {
  if (!state) return shell("Launch your market", "placeholder, filled by the launch unit", noState());
  const f = state.fair;
  return shell("Launch your market", "placeholder, filled by the launch unit (reads a recorded run)",
    h("p", { class: "px-q" }, state.market.question),
    h("div", { class: "px-cards" },
      metric("Our fair price", f.price, pct(f.price.value)),
      metric("Band ±", f.uncertainty, (f.uncertainty.value * 100).toFixed(1)),
      metric("Volatility a year", f.sigmaAnnual, pct(f.sigmaAnnual.value))));
}

export function renderEvidence(state) {
  if (!state) return shell("Evidence", "placeholder, filled by the evidence unit", noState());
  const cards = state.pools.map((p) => h("article", { class: "px-card" },
    h("h3", {}, p.title),
    h("p", { class: "small" }, p.role),
    metric(p.creator.basis === "settled" ? "Creator result" : "Creator result, marked to fair", p.creator.total, `${p.creator.total.value.toFixed(1)} mUSDC`),
    metric("Pool", p.poolPrice, pct(p.poolPrice.value))));
  return shell("Evidence", "placeholder, filled by the evidence unit (reads a recorded run)",
    h("p", { class: "px-q" }, state.market.question),
    h("div", { class: "px-cards" }, cards));
}
