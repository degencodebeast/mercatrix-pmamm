import { h } from "../dom.mjs";
import { chip } from "./chip.mjs";
import { rowId } from "./evidence-chart.mjs";
import { flap, head, link, num, tsHms } from "./evidence-ui.mjs";

const ROWS = 12;
const FILTERS = [["all", "All"], ["seeded", "Seeded only"], ["mercatrix", "Mercatrix"], ["naive", "Naive script"]];
const ui = { filter: "all", expanded: false, flash: null };

function row(t) {
  return h("tr", { id: rowId(t.id), class: ui.flash === t.id ? "px-flash" : "" },
    h("td", { class: "mono nw" }, t.time), h("td", { class: "px-poolc" }, t.pool), h("td", {}, t.actor),
    h("td", {}, flap(`BUY ${t.side}`, "xs")),
    h("td", { "data-label": t.label }, num(t.nums[0]), " mUSDC · ", num(t.nums[1]), " → ", num(t.nums[2]), " ", chip(t.label)),
    h("td", { class: "mono nw" }, link(t.url, `${t.sig} ↗`)));
}

export function tradeLog(trades) {
  const box = h("div", { class: "px-logbox", id: "trade-log" });
  const draw = () => {
    const shown = trades.filter((t) => ui.filter === "all" || t.poolId === ui.filter);
    const n = ui.expanded ? shown.length : Math.min(ROWS, shown.length);
    const chips = h("div", { class: "px-filters", role: "group", "aria-label": "Filter by pool" }, FILTERS.map(([id, label]) =>
      h("button", { type: "button", class: "px-fchip", "aria-pressed": String(ui.filter === id), onclick: () => { ui.filter = id; ui.expanded = false; draw(); } }, label)));
    box.replaceChildren(
      h("div", { class: "px-log-h" }, h("h2", {}, "Trade log, all three pools"), h("span", { class: "small" }, "newest first · one line per devnet transaction")),
      chips,
      h("div", { class: "px-scroll" }, h("table", { class: "t px-trades" }, head(["Time", "Pool", "Who traded", "Side", "Size · price before → after", "Solscan"]), h("tbody", {}, shown.slice(0, n).map(row)))),
      h("p", { class: "px-cap" }, `Showing ${n} of ${shown.length} trades${ui.filter === "all" ? "" : " in this pool"}. Size in mUSDC; prices are the pool's YES price. `,
        shown.length > ROWS ? h("button", { class: "px-linkbtn", type: "button", "aria-expanded": String(ui.expanded), onclick: () => { ui.expanded = !ui.expanded; draw(); } }, ui.expanded ? `Show latest ${ROWS} only` : `Show all ${shown.length}`) : null));
  };
  draw();
  box.reveal = (sig) => {
    ui.filter = "all"; ui.expanded = true; ui.flash = sig; draw();
    const el = document.getElementById(rowId(sig));
    if (el) el.scrollIntoView({ block: "center" });
  };
  return box;
}

export function tradePanel(state) {
  const done = state.settlement;
  const closed = done ? `Trading closed at ${tsHms(state.market.endTs).slice(0, 5)} UTC.` : "Trading is not open on this recorded page.";
  return h("section", { class: "px-trade-side", "aria-labelledby": "burner-h" },
    h("div", { class: "px-log-h top" }, h("h2", { id: "burner-h" }, "Trade this market"), h("span", { class: "small" }, "Mercatrix pool only")),
    h("p", { class: "px-closed" }, closed),
    state.burner && state.burner.disabledReason ? h("p", { class: "small" }, state.burner.disabledReason) : null);
}
