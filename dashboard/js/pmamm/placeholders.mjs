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
