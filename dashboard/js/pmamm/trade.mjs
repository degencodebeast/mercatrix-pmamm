import { pct, usdc } from "./format.mjs";

export const SLIPPAGE = 0.01;

export function stepList(row) {
  return [
    { n: 1, title: "Creating wallet", note: "burner made in this tab" },
    { n: 2, title: "Funding", note: "0.05 SOL from the sponsor, 20 mUSDC from the pm-AMM faucet" },
    { n: 3, title: "Trading", note: `buy ${row.side} for ${usdc(row.suggestedUsdc.value)}, max 1% worse than quoted` },
    { n: 4, title: "Done", note: "confirmed on devnet" },
  ];
}

export function stepStates(trade) {
  return [1, 2, 3, 4].map((n) => {
    if (trade.status === "done") return "done";
    if (n < trade.step) return "done";
    if (n === trade.step) return trade.status === "failed" ? "failed" : "progress";
    return "waiting";
  });
}

export const STATE_WORD = { waiting: "waiting", progress: "in progress…", done: "✓", failed: "failed" };

export function slippageMessage(e) {
  return `Price moved: the pool is now ${pct(e.poolNow)}, so the trade would be more than 1% worse than the ${pct(e.quote)} quote. Nothing was traded; only the network fee was spent.`;
}

export function doneMessage(d) {
  return `Bought ${d.side} for ${usdc(d.usdc)}. Pool ${pct(d.before)} → ${pct(d.after)}. Gap to our fair price now ${(d.gapNow * 100).toFixed(1)} pts.`;
}

export const ERROR_COPY = {
  faucet: "The pm-AMM faucet did not send test mUSDC. Nothing was traded. Try again in a minute.",
  rpc: "The network did not answer. Nothing was traded. Try again in a moment.",
  failed: "The trade did not confirm on devnet. Check the pool price before you try again.",
};
