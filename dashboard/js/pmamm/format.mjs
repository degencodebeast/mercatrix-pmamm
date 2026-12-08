// Pure formatters for the pm-AMM page. No DOM.
export const pct = (p) => `${(p * 100).toFixed(1)}%`;
export const pts = (p) => `${(Math.abs(p) * 100).toFixed(1)} pts`;
export const usdc = (n) => `${Number(n).toFixed(1)} mUSDC`;

export function timeLeft(s) {
  if (s < 60) return `${Math.max(0, s)} s`;
  if (s < 120) return `1 min ${s - 60} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
  return `${Math.floor(s / 86400)} d ${Math.floor((s % 86400) / 3600)} h`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function endLabel(endTs, nowS) {
  const d = new Date(endTs * 1000);
  const hm = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;
  return endTs - nowS > 86400 ? `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${hm}` : hm;
}

export const marketTitle = (row, nowS) => `${row.asset} above $${Number(row.strike).toLocaleString("en-US")} at ${endLabel(row.endTs, nowS)}`;
export const shortKey = (k) => (k.length > 9 ? `${k.slice(0, 4)}…${k.slice(-4)}` : k);
export const solscanAccount = (k) => `https://solscan.io/account/${k}?cluster=devnet`;
export const solscanTx = (s) => `https://solscan.io/tx/${s}?cluster=devnet`;

// Age of the last trade, from minutes: minutes up to 120, hours up to 48 h, then days.
export function idleAgo(min) {
  if (min <= 120) return `${min} min`;
  if (min <= 2880) return `${Math.floor(min / 60)} h`;
  return `${Math.floor(min / 1440)} d`;
}

// Text after the count of open markets the scanner skipped (not a BTC, SOL or ETH above-strike market).
export const unparsedNote = (n) => (n === 1 ? "other open market is not a BTC, SOL or ETH above-strike market" : "other open markets are not BTC, SOL or ETH above-strike markets");
