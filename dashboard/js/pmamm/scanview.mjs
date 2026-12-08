import { h, flap } from "../dom.mjs";
import { DEFAULT_ROWS, whyAfterTrade } from "./scan.mjs";
import { idleAgo, pct, pctFloor, shortKey, solscanAccount, solscanTx, timeLeft, unparsedNote } from "./format.mjs";
import { ERROR_COPY, FIRST_TRADE_CAP, STATE_WORD, doneMessage, sentUsdc, afterPriceUntilNewerScan, slippageMessage, stepList, stepStates } from "./trade.mjs";

export const LABELS = ["Devnet", "Live", "Simulation", "Backtest"];
const chip = (label) => h("span", { class: "px-chip" }, label.toUpperCase());
const cell = (head, label, ...kids) => h("div", { class: "px-c", "data-h": head, "data-label": label }, ...kids, chip(label));
const colCell = (head, label, attrs, ...kids) => h("div", { class: "px-c", "data-h": head, "data-label": label, ...attrs }, ...kids, h("span", { class: "px-chip px-chip-col" }, label.toUpperCase()));
const HEAD_CHIPS = { "Size → price after": "Devnet", "Why flagged": "Live" };
const num = (text, cls = "") => h("span", { class: `px-n ${cls}`.trim(), "data-num": "" }, text);

function tradeResult(trade) {
  return h("p", { class: "px-result", "data-label": "Devnet" }, doneMessage(trade.done), " ",
    h("a", { href: solscanTx(trade.done.signature), target: "_blank", rel: "noopener" }, `tx ${shortKey(trade.done.signature)}, Solscan ↗`), " ", chip("Devnet"));
}

function tradePanel(row, trade, view) {
  const states = stepStates(trade);
  const steps = stepList(row, trade.status === "done" ? trade.done.usdc : null).map((s, i) =>
    h("li", { class: `px-step ${states[i]}`, "aria-current": states[i] === "progress" ? "step" : null },
      h("span", { class: "px-step-n" }, s.n),
      h("div", {}, h("b", {}, s.title), h("div", { class: "small" }, states[i] === "progress" || states[i] === "waiting" || states[i] === "failed" ? STATE_WORD[states[i]] : `${STATE_WORD.done} ${s.note}`))));
  const out = [h("ol", { class: "px-steps" }, steps)];
  if (trade.status === "done") {
    out.push(tradeResult(trade));
  }
  if (trade.status === "failed") {
    const e = trade.error;
    out.push(h("div", { class: "px-error", role: "alert" },
      e.kind === "slippage"
        ? h("p", {}, slippageMessage(e))
        : ERROR_COPY[e.kind]
        ? h("p", {}, ERROR_COPY[e.kind], e.kind === "unknown" && e.signature ? [" ", h("a", { href: solscanTx(e.signature), target: "_blank", rel: "noopener" }, `tx ${shortKey(e.signature)}, Solscan ↗`)] : null)
        : h("p", {}, "Sponsor is empty or busy. Get devnet SOL at ", h("a", { href: "https://faucet.solana.com", target: "_blank", rel: "noopener" }, "faucet.solana.com"), " and paste your address: ", h("span", { class: "mono" }, e.address || ""), "."),
      h("button", { class: "btn ghost", type: "button", id: `retry-${row.pda}`, onclick: () => view.onRetry(row.pda) }, "Try again")));
  }
  return h("div", { class: "px-trade", "data-pda": row.pda }, ...out);
}

function action(row, trade, view) {
  if (!row.tradable) {
    return h("div", { class: "px-c px-blocked", "data-h": "" }, h("b", {}, "Can’t trade: "), row.blockedReason);
  }
  const busy = trade && trade.status === "running";
  // aria-disabled, not disabled: the button keeps keyboard focus and a redraw can restore it.
  return h("div", { class: "px-c", "data-h": "" },
    h("button", { class: "btn px-trade-btn", type: "button", id: `trade-${row.pda}`, "aria-disabled": busy ? "true" : null, onclick: () => { if (!busy) view.onTrade(row); } },
      busy ? "Trading…" : `Trade ${row.side}`));
}

function rowView(row, view) {
  const trade = view.trades.get(row.pda);
  const urgent = row.secondsLeft < 120;
  const tag = row.tested
    ? h("span", { class: "px-tested", title: "One-hour BTC market: the kind our fair price was tested on (720 events)." }, "TESTED")
    : h("span", { class: "small" }, "Model price, not backtested");
  const live = afterPriceUntilNewerScan(trade, view.scannedMs);
  const idle = h("div", { class: "small px-idle" }, "last trade ", num(idleAgo(row.idleMin)), " ago");
  return h("li", { class: "px-row", "data-pda": row.pda },
    h("div", { class: "px-main" },
      h("div", { class: "px-c px-market", "data-h": "Market" },
        h("b", { class: "px-title", title: row.name || null }, row.title, " ", h("span", { class: "small mono px-mid" }, `#${String(row.marketId).slice(-4)}`)),
        h("div", { class: "px-sub" }, h("a", { class: "mono", id: `acct-${row.pda}`, href: solscanAccount(row.pda), target: "_blank", rel: "noopener" }, `${shortKey(row.pda)} ↗`), tag),
      ),
      cell("Time left", "Live", h("b", { class: urgent ? "accent" : "" }, num(timeLeft(row.secondsLeft))), idle),
      cell("Pool", "Devnet", h("b", { class: "px-big" }, num(pct(live ? live.after : row.poolPrice.value)))),
      cell("Our fair ± band", "Live", h("b", { class: "px-big px-fair" }, num(pctFloor(row.fair.value))), " ", h("span", { class: "px-band" }, row.u.value < 0.001 ? [num("under 0.1"), " pts"] : ["± ", num((row.u.value * 100).toFixed(1))])),
      cell("Gap", live ? "Devnet" : "Live", h("b", { class: "px-big" }, num((Math.abs(live ? live.gapNow : row.gap.value) * 100).toFixed(1)), " pts")),
      h("div", { class: "px-c", "data-h": "Cheap side" }, flap(row.side, { size: "s" })),
      colCell("Size → price after", "Devnet", {}, h("b", {}, num(sentUsdc(row).toFixed(1)), " mUSDC"), h("div", { class: "small" }, sentUsdc(row) < row.suggestedUsdc.value ? "stops short of " : "→ ", num(pct(row.priceAfter.value)))),
      colCell("Why flagged", "Live", { class: "px-c px-why" }, live ? whyAfterTrade(row, live.after) : row.why),
      action(row, trade, view)),
    trade ? tradePanel(row, trade, view) : null);
}

function banner(kind, head, text) {
  return h("div", { class: `banner px-banner ${kind}`, role: "status" }, h("b", {}, head), " · ", text);
}

export function renderScan(view) {
  const { header, rows } = view.model;
  const shown = view.expanded ? rows : rows.slice(0, DEFAULT_ROWS);
  const root = h("section", { class: `px-scan${header.stale ? " px-grey" : ""}`, "aria-label": "Mispriced markets" });

  root.append(h("div", { class: "px-status", "data-label": "Devnet" },
    h("span", { class: `px-pulse${header.stale ? " stale" : ""}`, "aria-hidden": "true" }),
    h("b", {}, "updated ", num(header.ageS), " s ago"),
    h("span", {}, h("b", { class: "px-flagged" }, num(header.flagged)), " of ", num(header.open.toLocaleString("en-US")), " open markets flagged"),
    header.unparsed > 0 ? h("span", { class: "small" }, num(header.unparsed.toLocaleString("en-US")), " ", unparsedNote(header.unparsed)) : null,
    h("span", { class: "tag solid" }, "DEVNET, TEST MONEY"),
    header.rpcFallback ? h("span", { class: "tag hot" }, "PUBLIC RPC") : null,
    header.rpcFallback ? h("span", { class: "small" }, "Our RPC is not answering; using the public one. Updates may be slower.") : null));

  if (header.stale) root.append(banner("stale", "STALE FEED", header.staleNote));
  if (header.sponsorEmpty) root.append(banner("sponsor", "SPONSOR EMPTY", "One-tap trades are paused: the sponsor that funds burner wallets is empty or busy. Get devnet SOL at faucet.solana.com and paste your address, or try again later."));

  root.append(h("p", { class: "px-intro" }, "Live pm-AMM strike markets on devnet (BTC, SOL, ETH). A market is flagged when its pool price is further from our fair price than the fair price’s band plus the 2% fee. Sorted by gap to our fair price, tested markets first."));

  if (header.flagged === 0 || rows.length === 0) {
    root.append(h("div", { class: "px-empty", "data-label": "Devnet" }, h("b", {}, "No market is further from fair than its band plus the fee."),
      h("p", { class: "small" }, num(header.flagged), " of ", num(header.open.toLocaleString("en-US")), " open markets flagged. The list refreshes every 15 s. "), chip("Devnet")));
  } else {
    root.append(h("div", { class: "px-head", "aria-hidden": "true" }, ["Market", "Time left", "Pool", "Our fair ± band", "Gap", "Cheap side", "Size → price after", "Why flagged", ""].map((t) => h("span", { class: "label" }, t, HEAD_CHIPS[t] ? [" ", chip(HEAD_CHIPS[t])] : null))));
    root.append(h("ul", { class: "px-rows" }, shown.map((r) => rowView(r, view))));
    if (rows.length > DEFAULT_ROWS) {
      root.append(h("button", { class: "btn ghost px-more", type: "button", id: "px-more", "aria-expanded": String(view.expanded), onclick: view.onToggle },
        view.expanded ? `Show top ${DEFAULT_ROWS} only` : `Show all ${rows.length} flagged`));
    }
  }
  const gone = [...view.trades].filter(([pda, t]) => t.status === "done" && !shown.some((r) => r.pda === pda));
  if (gone.length) root.append(h("div", { class: "px-trade" }, h("b", {}, "Your trades on markets no longer listed"), ...gone.map(([, t]) => tradeResult(t))));
  root.append(h("p", { class: "small px-foot" }, "Trade buys the cheap side with a burner wallet the sponsor funds on devnet: one tap, test money. Max 1% worse than quoted: the trade fails if the pool moves further. “Tested” appears only on one-hour BTC markets, the kind our fair price was tested on. Sizes move the pool half way to our fair price, up to 10 mUSDC. A new burner gets 5 mUSDC from the sponsor, so its first trade is capped at 5 mUSDC and the size shown is what it sends."));
  return root;
}
