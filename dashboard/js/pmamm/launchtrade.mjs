import { runTrade } from "./tradeflow.mjs";
import { FIRST_TRADE_CAP } from "./trade.mjs";
import { MIN_TRADE_LEFT_S } from "./scan.mjs";

export const TRADER_KEY = "mercatrix.trader.v1";
const DONE_KINDS = new Set(["settled", "settled-held", "settling"]);

// open | paused | closed | none, from the run snapshot alone.
export function tradeWindow(r) {
  if (r.mode === "dry-run") return "none";
  if (!r.pda || ["failed", "creating"].includes(r.kind)) return "none";
  if (DONE_KINDS.has(r.kind) || r.secondsLeft <= 0) return "closed";
  return r.secondsLeft < MIN_TRADE_LEFT_S ? "paused" : "open";
}

// One trade at a time, from a second burner (its own storage key), through the scanner's runTrade.
export function createLaunchTrader({ deps, onChange = () => {}, run = runTrade, now = () => Date.now() }) {
  let side = "YES";
  let trade = null;
  const report = (t) => { trade = t.status === "done" ? { ...t, doneAtMs: now() } : t; onChange(); };
  return {
    view: () => ({ side, trade }),
    setSide(s) { if (trade?.status !== "running") { side = s; onChange(); } },
    click(r) {
      if (trade?.status === "running" || tradeWindow(r) !== "open") return false;
      const row = { pda: r.pda, side, endTs: r.endTs, suggestedUsdc: { value: FIRST_TRADE_CAP }, fair: { value: r.fair.F } };
      report({ status: "running", step: 1 });
      run({ row, nowMs: now(), report, deps: { ...deps, burnerKey: TRADER_KEY } });
      return true;
    },
  };
}
