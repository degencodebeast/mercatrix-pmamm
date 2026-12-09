// Public links to the one 1-minute BTC candle a settlement used. Coinbase returns exactly that candle when start = end.
// Kraken's OHLC has no end and keeps only the last 720 one-minute candles (12 hours): the row at `time` is first while kept.
import { h } from "../dom.mjs";

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

export const candleLinks = (startMs) => ({
  coinbase: `https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60&start=${iso(startMs)}&end=${iso(startMs)}`,
  kraken: `https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=1&since=${Math.floor(startMs / 1000)}`,
  time: Math.floor(startMs / 1000),
});

// The keeper saved its fetch link, which starts one minute before the candle it checked (keeper/src/node/feed.cjs).
export function candleStartFromUrl(url) {
  const u = new URL(url);
  if (u.hostname === "api.exchange.coinbase.com") { const t = Date.parse(u.searchParams.get("start")); return Number.isFinite(t) ? t + 60_000 : null; }
  if (u.hostname === "api.kraken.com") { const s = Number(u.searchParams.get("since")); return Number.isFinite(s) && s > 0 ? (s + 60) * 1000 : null; }
  return null;
}

// A candle link, coloured so it reads as a link to check, not plain text.
export const candleLink = (href) => h("a", { href, target: "_blank", rel: "noopener", class: "px-candle" }, "candle ↗");
