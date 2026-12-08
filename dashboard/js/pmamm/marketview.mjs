import { h } from "../dom.mjs";
import { chip } from "./chip.mjs";
import { FEE, whyAfterTrade } from "./scan.mjs";
import { action, num, tradePanel } from "./scanview.mjs";
import { fairBand, idleAgo, pct, shortKey, solscanAccount, timeLeft } from "./format.mjs";
import { FIRST_TRADE_CAP, afterPriceUntilNewerScan, sentUsdc } from "./trade.mjs";

const SOURCE = { coinbase: "Coinbase", kraken: "Kraken" };
const kv = (head, label, ...kids) => h("div", { class: "px-c pm-kv", "data-label": label }, h("span", { class: "label" }, head), ...kids, chip(label));
const sec = (title, ...kids) => h("section", { class: "pm-sec" }, h("h2", {}, title), ...kids);

function spotLine(feed, asset) {
  const own = (feed.spot || []).filter((s) => s.asset === asset && SOURCE[s.source]);
  if (own.length === 0) return null;
  const mean = own.reduce((t, s) => t + s.price, 0) / own.length;
  return h("p", { class: "px-c", "data-label": "Live" },
    `${asset} spot, `, own.flatMap((s, i) => [i ? ", " : "", `${SOURCE[s.source]} `, num(`$${s.price.toLocaleString("en-US")}`)]), ". Mean ", num(`$${mean.toLocaleString("en-US", { maximumFractionDigits: 2 })}`), " ", chip("Live"));
}

export function renderMarket(view, pda) {
  const back = h("a", { class: "pm-back", href: "#scan" }, "← Back to the list");
  const row = view.model.rows.find((r) => r.pda === pda);
  if (!row) return h("section", { class: "px-scan", "aria-label": "Market" }, back, h("div", { class: "px-empty" }, h("b", {}, "This market is not in the flagged list now."), h("p", { class: "small" }, "It may have closed or moved back inside the band plus the fee.")));
  const trade = view.trades.get(pda);
  const live = afterPriceUntilNewerScan(trade, view.scannedMs);
  const pool = live ? live.after : row.poolPrice.value;
  const gap = live ? live.gapNow : Math.abs(row.gap.value);
  const band = row.u.value;
  const fb = fairBand(row.fair.value, band);
  const sent = sentUsdc(row);
  const tag = row.tested
    ? "TESTED. BTC market with 7 to 60 minutes left, the horizons our backtest covers."
    : "Model price. Not checked against our backtest.";
  return h("section", { class: "px-scan", "aria-label": "Market" },
    back,
    h("div", { class: "pm-head" },
      h("h2", { class: "pm-title" }, row.title),
      h("p", { class: "pm-q" }, row.name || row.title, " · market ", h("span", { class: "mono" }, `#${String(row.marketId).slice(-4)}`), " · ", h("a", { class: "mono", href: solscanAccount(row.pda), target: "_blank", rel: "noopener" }, `${shortKey(row.pda)} on Solscan ↗`))),
    h("div", { class: "pm-grid" },
      sec("Pool and fair price",
        kv("Pool price", "Devnet", h("span", { class: "pm-big" }, num(pct(pool)))),
        kv("Our fair price ± band", "Live", h("span", { class: "pm-big px-fair" }, num(fb.fair), " ", h("span", { class: fb.clamped ? "px-band px-range" : "px-band" }, num(fb.band), fb.clamped ? "" : " pts"))),
        h("p", {}, "Pool price comes from devnet. Fair price estimates the chance the asset finishes above the strike, using EWMA (recent volatility) of 1-minute closes and the mean of Coinbase and Kraken. The band shows how far fair price could be off."),
        spotLine(view.feed, row.asset)),
      sec("The gap",
        kv("Gap to our fair price", "Live", h("span", { class: "pm-big" }, num((gap * 100).toFixed(1)), " pts")),
        h("p", {}, live ? whyAfterTrade(row, live.after) : row.why),
        h("p", {}, `A market is flagged when the gap is larger than the band plus the ${(FEE * 100).toFixed(1)}% fee.`)),
      sec("Trade",
        h("div", { class: "pm-kv" }, h("span", { class: "label" }, "Cheap side"), h("b", {}, row.side)),
        kv("Size", "Devnet", h("b", {}, num(sent.toFixed(1)), " mUSDC")),
        kv("Pool price after", "Devnet", h("b", {}, num(pct(row.priceAfter.value)))),
        h("p", {}, `A new burner gets ${FIRST_TRADE_CAP} mUSDC airdropped by Mercatrix, so this trade is capped at ${FIRST_TRADE_CAP} mUSDC. It cancels if the pool moves more than 1% past the quote.`),
        row.suggestedUsdc.value > sent ? h("p", { class: "px-c", "data-label": "Devnet" }, "Target size for this market is ", num(row.suggestedUsdc.value.toFixed(1)), " mUSDC. ", chip("Devnet")) : null),
      sec("Model note", h("p", {}, tag)),
      sec("Timing",
        kv("Time left", "Live", h("b", { class: row.secondsLeft < 120 ? "accent" : "" }, num(timeLeft(row.secondsLeft)))),
        kv("Last trade", "Devnet", h("b", {}, num(idleAgo(row.idleMin)), " ago"))),
      sec("Act", h("div", { class: "pm-act" }, action(row, trade, view)), trade ? tradePanel(row, trade, view) : null)));
}
