import { h } from "../dom.mjs";
import { chip } from "./chip.mjs";
import { dayLabel, flap, kicker, num, source, tsHms } from "./evidence-ui.mjs";
import { LAST_RUN } from "./evidence-model.mjs";

const LIMIT_SOURCE = {
  label: "run 2 limits and policy",
  path: "keeper/src/policy.cjs",
  details: `Source: ${LAST_RUN} controls.limits (max trade, max loss, min edge) and controls.stale.rule (breaker); keeper/src/policy.cjs line 16 (sources within 0.2%).`,
};

export function marketStrip(state) {
  const m = state.market;
  const done = state.settlement;
  const title = `${m.asset} above $${m.strike.toLocaleString("en-US")} at ${tsHms(m.endTs).slice(0, 5)} UTC, ${dayLabel(m.endTs)}`;
  const item = (k, v, label = "Devnet") => h("span", { class: "px-mi px-c", "data-label": label }, kicker(k), h("b", {}, v), chip(label));
  return h("div", { class: "px-mstrip" },
    h("span", { class: "px-mtitle" }, title),
    item("STRIKE", num(`$${m.strike.toLocaleString("en-US")}`)),
    item("ENDS", `${tsHms(m.endTs)} UTC`),
    done ? h("span", { class: "px-mi" }, kicker(done.status === "resolved" ? "OUTCOME" : "RESULT"), flap(done.status === "resolved" ? done.outcome : "HELD", "m"), chip("Live")) : null);
}

export function limitsStrip(state) {
  const l = state.controls.limits;
  const item = (k, v) => h("div", { class: "px-li" }, h("dt", {}, k), h("dd", {}, v));
  return h("div", { class: "px-lwrap" },
    h("dl", { class: "px-limits-strip px-c", "aria-label": "Active limits, read-only", "data-label": "Devnet" },
      kicker("MERCATRIX LIMITS · READ-ONLY"),
      item("max trade", [num(l.maxTrade.value.toFixed(1)), " mUSDC"]),
      item("max loss", [num(String(l.maxLoss.value)), " mUSDC"]),
      item("min edge", [num((l.minEdge.value * 100).toFixed(1)), " pts"]),
      item("sources within", [num("0.2"), "%"]),
      item("breaker after", [num("3"), " stale holds in 10 min"]),
      chip("Devnet")),
    source(LIMIT_SOURCE));
}
