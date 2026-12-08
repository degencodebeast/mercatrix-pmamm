import { pct, usdc } from "./format.mjs";

export const SLIPPAGE = 0.01;

// sentUsdc is the size the swap really used; the burner balance can cap it below the suggestion.
export function stepList(row, sentUsdc = null) {
  return [
    { n: 1, title: "Creating wallet", note: "burner made in this tab" },
    { n: 2, title: "Funding", note: "0.05 SOL and 5 mUSDC from the sponsor" },
    { n: 3, title: "Trading", note: `buy ${row.side} for ${usdc(sentUsdc ?? row.suggestedUsdc.value)}, max 1% worse than quoted` },
    { n: 4, title: "Done", note: "confirmed on devnet" },
  ];
}

export function stepStates(trade) {
  return [1, 2, 3, 4].map((n) => {
    if (trade.status === "done") return "done";
    if (n < trade.step) return "done";
    if (n === trade.step) return trade.status === "failed" ? (trade.error?.kind === "unknown" ? "unconfirmed" : "failed") : "progress";
    return "waiting";
  });
}

export const STATE_WORD = { waiting: "waiting", progress: "in progress…", done: "✓", failed: "failed", unconfirmed: "not confirmed yet" };

// A scan cached before the trade landed still shows the old pool price; the chain-read price replaces it until a scan taken after the trade arrives.
export function liveAfter(trade, scannedMs) {
  if (!trade || trade.status !== "done" || trade.done.after === null || trade.done.after === undefined) return null;
  return scannedMs > trade.doneAtMs ? null : trade.done;
}

export function slippageMessage(e) {
  return `Price moved: the pool is now ${pct(e.poolNow)}, so the trade would be more than 1% worse than the ${pct(e.quote)} quote. Nothing was traded; only the network fee was spent.`;
}

export function doneMessage(d) {
  if (d.after === null || d.after === undefined) return `Bought ${d.side} for ${usdc(d.usdc)}. Pool price updates on the next scan.`;
  const from = d.before === null || d.before === undefined ? "" : `${pct(d.before)} → `;
  return `Bought ${d.side} for ${usdc(d.usdc)}. Pool ${from}${pct(d.after)}. Gap to our fair price now ${(d.gapNow * 100).toFixed(1)} pts.`;
}

export const ERROR_COPY = {
  unknown: "Not confirmed yet. Check Solscan before you try again.",
  faucet: "The pm-AMM faucet did not send test mUSDC. Nothing was traded. Try again in a minute.",
  rpc: "The network did not answer. Nothing was traded. Try again in a moment.",
  failed: "The trade did not confirm on devnet. Check the pool price before you try again.",
};
