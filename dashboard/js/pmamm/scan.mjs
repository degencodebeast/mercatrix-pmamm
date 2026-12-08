// Scanner view model: turns a mercatrix.scan/1 body into what the page shows. Pure; the clock is passed in.
import { marketTitle, pct, pts } from "./format.mjs";

export const MIN_TRADE_LEFT_S = 120;
export const FEE = 0.02;
export const AGREE_LIMIT = 0.002;
export const STALE_LIMIT_S = 10;
// Rows shown before "Show all". Measured by verify at 1440x900 (see .claude/skills/verify/README.md).
export const DEFAULT_ROWS = 5;

const SOURCE_NAME = { coinbase: "Coinbase", kraken: "Kraken" };
const sourceName = (s) => SOURCE_NAME[s] || s;

function spotsOf(feed, asset) {
  const own = (feed.spot || []).filter((s) => s.asset === asset);
  return own.length >= 2 ? own : feed.spot || [];
}

function disagreement(feed, asset) {
  const [a, b] = spotsOf(feed, asset);
  if (!a || !b) return null;
  const diff = Math.abs(a.price / b.price - 1);
  return diff > AGREE_LIMIT ? { diff, a, b } : null;
}

export function staleNote(feed) {
  const worst = [...(feed.spot || [])].sort((x, y) => y.ageS - x.ageS)[0];
  if (!worst) return "Fair prices and flags are paused, and trading is off until the feed is fresh.";
  return `${sourceName(worst.source)} last updated ${worst.ageS} s ago (limit ${STALE_LIMIT_S} s). Fair prices and flags are paused, and trading is off until the feed is fresh.`;
}

// The cached scan can be 60 s old: seconds left and tradability come from endTs and the clock now.
export function blockedReason(row, { feed, nowS, sponsorEmpty }) {
  if (feed.stale) return "Stale feed";
  if (row.endTs - nowS < MIN_TRADE_LEFT_S) return "Under 2 minutes left";
  const d = disagreement(feed, row.asset);
  if (d || /disagree/i.test(row.blockedReason || "")) {
    return d ? `Sources disagree (${sourceName(d.a.source)} and ${sourceName(d.b.source)} ${(d.diff * 100).toFixed(1)}% apart)` : "Sources disagree";
  }
  if (row.tradable === false && row.blockedReason) { const r = row.blockedReason.replace(/\.$/, ""); return REASON_TEXT[r] || r; }
  if (sponsorEmpty) return "Paused: sponsor empty";
  return null;
}

// The scanner's reason strings, as the page says them. The data keeps the scanner's value.
const REASON_TEXT = { "Other collateral": "pays in another token, not devnet mUSDC" };

export function whyFlagged(row) {
  const gap = row.gap.value;
  const band = row.u.value;
  return `Pool ${pct(row.poolPrice.value)} is ${pts(gap)} ${gap > 0 ? "above" : "below"} our fair price. Band ${(band * 100).toFixed(1)} + fee ${(FEE * 100).toFixed(1)} = ${((band + FEE) * 100).toFixed(1)} pts.`;
}

// Tested rows first, then tradable before not tradable, then by |gap|. Applied inside one list, so the
// not-tradable rows sit below the tradable ones inside each group.
export function orderRows(rows) {
  return [...rows].sort((a, b) =>
    Number(b.tested) - Number(a.tested) ||
    Number(b.tradable) - Number(a.tradable) ||
    Math.abs(b.gap.value) - Math.abs(a.gap.value));
}

export function prepareScan(body, { nowMs, sponsorEmpty = false, rpcFallback = false } = {}) {
  const nowS = Math.floor(nowMs / 1000);
  sponsorEmpty = Boolean(sponsorEmpty || body.sponsor?.empty);
  const scannedMs = Date.parse(body.scannedAt);
  const rows = body.rows
    .filter((r) => r.endTs > nowS)
    .map((r) => {
      const secondsLeft = r.endTs - nowS;
      const blocked = blockedReason(r, { feed: body.feed, nowS, sponsorEmpty });
      return { ...r, secondsLeft, tradable: blocked === null, blockedReason: blocked, title: marketTitle(r, nowS), why: whyFlagged(r) };
    });
  return {
    header: {
      ageS: Math.max(0, Math.round((nowMs - scannedMs) / 1000)),
      flagged: body.counts.flagged,
      open: body.counts.open,
      unparsed: body.counts.unparsed,
      stale: body.feed.stale,
      staleNote: body.feed.stale ? staleNote(body.feed) : null,
      rpcFallback: Boolean(rpcFallback || body.rpc?.fallback),
      sponsorEmpty,
    },
    rows: orderRows(rows),
  };
}
