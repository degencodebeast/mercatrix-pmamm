export const pct = (p) => `${(p * 100).toFixed(1)}%`;
export const pctFloor = (p) => (p < 0.001 ? "< 0.1%" : pct(p));
// Fair price with its give-or-take band. Inside 0 to 100% it reads "0.8% ± 1.3"; when the band would
// cross 0% or 100% it reads the clamped range instead, "0.8% (0.0 to 2.1%)", never a negative or >100% chance.
export function fairBand(fair, u, suffix = "") {
  const lo = fair - u, hi = fair + u;
  const clamped = lo < 0 || hi > 1;
  const band = clamped ? `(${(Math.max(0, lo) * 100).toFixed(1)} to ${(Math.min(1, hi) * 100).toFixed(1)}%)` : `± ${(u * 100).toFixed(1)}${suffix}`;
  return { fair: pctFloor(fair), band, clamped };
}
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

export const endMinute = (endTs) => new Date(Math.ceil(endTs / 60) * 60_000).toISOString().slice(11, 16);
export const marketTitle = (row, nowS) => `${row.asset} above $${Number(row.strike).toLocaleString("en-US")} at ${endLabel(row.endTs, nowS)}`;
export const shortKey = (k) => (k.length > 9 ? `${k.slice(0, 4)}…${k.slice(-4)}` : k);
export const solscanAccount = (k) => `https://solscan.io/account/${k}?cluster=devnet`;
export const solscanTx = (s) => `https://solscan.io/tx/${s}?cluster=devnet`;

export function idleAgo(min) {
  if (min <= 120) return `${min} min`;
  if (min <= 2880) return `${Math.floor(min / 60)} h`;
  return `${Math.floor(min / 1440)} d`;
}

export const unparsedNote = (n) => (n === 1 ? "other open market is not a BTC, SOL or ETH above-strike market" : "other open markets are not BTC, SOL or ETH above-strike markets");
