import { h } from "../dom.mjs";
import { chip } from "./chip.mjs";
import { flap, kicker, link, num, source } from "./evidence-ui.mjs";
import { LAST_RUN } from "./evidence-model.mjs";

const ORDER = ["seeded", "mercatrix", "naive"];
const SCALE = 50;
const COPY = {
  seeded: { desc: "Opened at fair price. No keeper.", foot: "No keeper." },
  mercatrix: { desc: "Opened at fair price. Trades when the gap pays. Holds on bad data.", foot: "Trades when the gap pays." },
  naive: { desc: "Opened at fair price. Copies one price source every step.", foot: "Copies one price source every step." },
};
export const CARDS_CAPTION = `Same market, three pools. Bars share one scale, 0 to ${SCALE} mUSDC lost by the creator. Gap is pool price minus fair price, in points.`;

const stat = (head, m, sub) => h("div", { class: "px-stat px-c", "data-label": m.label },
  h("dt", {}, head), h("dd", {}, num(m.text)), sub ? h("span", { class: "px-sub" }, sub) : null, chip(m.label));

function badWindow(p, w) {
  if (!w || !w.lines[p.id]) return null;
  return h("p", { class: "px-bad px-c", "data-label": w.label }, h("b", {}, w.lines[p.id]), " ", chip(w.label));
}

function card(p, m, w) {
  const done = p.settled;
  const width = Math.max(0, Math.min(100, (p.lossValue / SCALE) * 100));
  const fairHead = done ? "FAIR, CLOSE" : "FAIR";
  return h("article", { class: "px-card", "data-pool": p.id, "aria-label": `${p.title} pool` },
    h("div", { class: "px-ch" }, h("h3", {}, p.title), h("p", {}, COPY[p.id].desc)),
    h("div", { class: "px-loss px-c", "data-label": p.loss.label },
      h("div", { class: "px-lrow" }, kicker(p.lossValue < 0 ? "GAINS" : done ? "LOST" : "LOSES"), chip(p.loss.label)),
      h("div", { class: "px-big2" }, h("span", { class: "px-bign" }, num(p.loss.text)), h("span", { class: "px-bigu" }, "mUSDC")),
      h("div", { class: "px-bar", "aria-hidden": "true" }, h("span", { style: `width:${width}%` }))),
    h("dl", { class: "px-stats" },
      stat(done ? "POOL, CLOSE" : "POOL", p.price),
      m.fair ? stat(fairHead, m.fair, done ? "market resolved" : null) : null,
      stat("GAP", p.gap)),
    badWindow(p, w),
    h("p", { class: "px-foot" }, COPY[p.id].foot));
}

export function poolCards(m) {
  const w = m.run2 && m.run2.badWindow;
  const by = Object.fromEntries(m.pools.map((p) => [p.id, p]));
  return [h("div", { class: "px-cards3" }, ORDER.filter((id) => by[id]).map((id) => card(by[id], m, w))),
    h("p", { class: "px-cap" }, CARDS_CAPTION),
    source({ label: "devnet run data", path: LAST_RUN, details: `Source: ${LAST_RUN}` })];
}

export function lastAction(m) {
  const a = m.lastAction;
  if (!a) return null;
  return h("section", { class: "px-act", "aria-label": "Last Mercatrix action" },
    h("div", { class: "px-act-l" }, kicker("LAST MERCATRIX ACTION"), h("b", {}, `${a.time} UTC`)),
    flap(a.kind, "m", a.kind === "Hold" || a.kind === "Skip" ? "sub" : a.kind === "Trade" ? "blue" : ""),
    h("p", {}, a.reason, a.url ? [" ", link(a.url, `tx ${a.sig}, Solscan ↗`)] : null),
    h("div", { class: "px-act-r" }, chip("Devnet")));
}
