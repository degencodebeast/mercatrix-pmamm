import { pct, usdc } from "./format.mjs";
import { TOPUP_NOTE } from "./topup.mjs";

export const SLIPPAGE = 0.01;
export const FIRST_TRADE_CAP = 5;
export const sentUsdc = (row) => Math.min(row.suggestedUsdc.value, FIRST_TRADE_CAP);

export function stepList(row, sent = null) {
  return [
    { n: 1, title: "Creating wallet", note: "burner wallet made in this tab" },
    { n: 2, title: "Funding", note: "0.05 SOL and 5 mUSDC from the airdrop" },
    { n: 3, title: "Trading", note: `buy ${row.side} for ${usdc(sent ?? sentUsdc(row))}, max 1% worse than quoted` },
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

export function afterPriceUntilNewerScan(trade, scannedMs) {
  if (!trade || trade.status !== "done" || trade.done.after === null || trade.done.after === undefined) return null;
  return scannedMs > trade.doneAtMs ? null : trade.done;
}

export function slippageMessage(e) {
  return `Price moved to ${pct(e.poolNow)}, more than 1% worse than the ${pct(e.quote)} quote. Nothing traded. Only the network fee was spent.`;
}

export function doneMessage(d) {
  const note = d.topup ? ` ${TOPUP_NOTE}` : "";
  if (d.after === null || d.after === undefined) return `Bought ${d.side} for ${usdc(d.usdc)}. Pool price updates on the next scan.${note}`;
  const from = d.before === null || d.before === undefined ? "" : `${pct(d.before)} → `;
  return `Bought ${d.side} for ${usdc(d.usdc)}. Pool ${from}${pct(d.after)}. Gap to our fair price now ${(d.gapNow * 100).toFixed(1)} pts.${note}`;
}

export const ERROR_COPY = {
  unknown: "Not confirmed yet. Check Solscan before you try again.",
  faucet: "pm-AMM's test faucet is down and our test-token airdrop is empty. Nothing traded.",
  topup: "pm-AMM's test faucet is down and this test wallet already got its 5 test mUSDC from Mercatrix. Nothing traded. Open the page in a private window for a fresh wallet.",
  busy: "pm-AMM's test faucet is down and our test-token airdrop is busy. Nothing traded. Try again in a few minutes.",
  rpc: "The network did not answer. Nothing traded. Try again soon.",
  failed: "The trade did not confirm on devnet. Check the pool price before you try again.",
};
