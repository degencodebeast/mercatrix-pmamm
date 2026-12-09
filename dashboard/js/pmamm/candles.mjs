// Public links to the one 1-minute BTC candle a settlement used. Coinbase returns exactly that candle when start = end.
// Kraken's OHLC has no end and keeps only the last 720 one-minute candles (12 hours): the row at `time` is first while kept.
import { h, s } from "../dom.mjs";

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

// --- candle drawing ------------------------------------------------------------------------------------------
// Each candle: { label, low, high, open?, close?, mark?, markLabel? }. Without `open` the body is a close tick
// (markets saved before open was recorded). `mark` is a dot, such as the keeper's 60-second average.
const CW = 660, CH = 170, PT = 18, PB = 30, AXL = 78, LABELS = 190;

// Price scale over the candles; the strike joins it when it is near, otherwise it is marked off the chart.
export function candleGeometry({ candles, strike = null, width = CW, height = CH }) {
  const vals = candles.flatMap((c) => [c.low, c.high, c.open, c.close, c.mark]).filter(Number.isFinite);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const span0 = Math.max(hi - lo, Math.abs(hi) * 0.0002);
  const near = Number.isFinite(strike) && strike >= lo - 2 * span0 && strike <= hi + 2 * span0;
  if (near) { lo = Math.min(lo, strike); hi = Math.max(hi, strike); }
  const pad = Math.max(hi - lo, span0) * 0.12;
  lo -= pad; hi += pad;
  const y = (v) => PT + (hi - v) / (hi - lo) * (height - PT - PB);
  const slot = (width - AXL - LABELS) / candles.length;
  const out = candles.map((c, i) => {
    const x = AXL + slot * (i + 0.5);
    const body = Number.isFinite(c.open) && Number.isFinite(c.close)
      ? { top: y(Math.max(c.open, c.close)), bottom: y(Math.min(c.open, c.close)), up: c.close >= c.open } : null;
    return { label: c.label, x, wick: [y(c.high), y(c.low)], body, tick: !body && Number.isFinite(c.close) ? y(c.close) : null,
      mark: Number.isFinite(c.mark) ? y(c.mark) : null, markLabel: c.markLabel ?? null };
  });
  const strikeAt = !Number.isFinite(strike) ? null : near ? { y: y(strike), off: null } : { y: strike > hi ? PT : height - PB, off: strike > hi ? "above" : "below" };
  return { width, height, lo, hi, y, candles: out, strike: strikeAt };
}

const usd2 = (v) => "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd0 = (v) => "$" + Math.round(v).toLocaleString("en-US");

export function candleChart({ candles, strike = null, title }) {
  const g = candleGeometry({ candles, strike });
  const bw = 26;
  const ticks = [g.hi - (g.hi - g.lo) * 0.12, (g.hi + g.lo) / 2, g.lo + (g.hi - g.lo) * 0.12];
  return h("figure", { class: "px-candles" },
    s("svg", { viewBox: `0 0 ${g.width} ${g.height}`, role: "img", "aria-label": title },
      ticks.map((v) => s("g", {}, s("line", { x1: AXL - 4, x2: g.width - LABELS + 10, y1: g.y(v), y2: g.y(v), class: "px-cgrid" }), s("text", { x: AXL - 8, y: g.y(v) + 4, "text-anchor": "end", class: "px-caxis" }, usd0(v)))),
      g.strike ? s("g", { class: "px-cstrike" },
        g.strike.off ? null : s("line", { x1: AXL, x2: g.width - LABELS + 10, y1: g.strike.y, y2: g.strike.y }),
        s("text", { x: g.width - LABELS + 16, y: g.strike.y + 4 },
          g.strike.off ? `strike ${usd2(strike)} ${g.strike.off === "above" ? "↑ above" : "↓ below"}` : `strike ${usd2(strike)}`)) : null,
      g.candles.map((c) => s("g", { class: "px-cone" },
        s("line", { x1: c.x, x2: c.x, y1: c.wick[0], y2: c.wick[1], class: "px-cwick" }),
        c.body ? s("rect", { x: c.x - bw / 2, y: c.body.top, width: bw, height: Math.max(2, c.body.bottom - c.body.top), class: c.body.up ? "px-cup" : "px-cdown" }) : null,
        c.tick !== null ? s("line", { x1: c.x, x2: c.x + bw / 2 + 4, y1: c.tick, y2: c.tick, class: "px-ctick" }) : null,
        c.mark !== null ? s("circle", { cx: c.x, cy: c.mark, r: 5, class: "px-cmark" }) : null,
        s("text", { x: c.x, y: g.height - 8, "text-anchor": "middle", class: "px-clabel" }, c.label)))),
    h("figcaption", { class: "small" }, title));
}

// --- opens for markets saved before the open was recorded ---------------------------------------------------
// Fetched once per candle from the same public data the candle links open. Coinbase keeps old candles; Kraken
// keeps 12 hours, so an older Kraken candle stays a close tick. `onFilled` asks the page to redraw.
const KRAKEN_KEEP_MS = 12 * 3600_000 - 5 * 60_000;
const opens = new Map();
let onFilled = () => {};
export function setOpenListener(fn) { onFilled = fn; }

export function openFor(source, startMs, { nowMs = Date.now(), fetchFn = globalThis.fetch } = {}) {
  const key = `${source}:${startMs}`;
  if (opens.has(key)) return opens.get(key);
  if (!Number.isFinite(startMs) || startMs % 60_000 !== 0 || typeof fetchFn !== "function") return null;
  if (source === "kraken" && nowMs - startMs > KRAKEN_KEEP_MS) { opens.set(key, null); return null; }
  opens.set(key, null);
  const l = candleLinks(startMs);
  const read = source === "coinbase"
    ? fetchFn(l.coinbase).then((r) => r.json()).then((rows) => rows.find((c) => c[0] === l.time)?.[3])
    : fetchFn(l.kraken).then((r) => r.json()).then((j) => Object.entries(j.result).find(([k]) => k !== "last")[1].find((c) => c[0] === l.time)?.[1]);
  read.then((v) => { const n = Number(v); if (Number.isFinite(n)) { opens.set(key, n); onFilled(); } }).catch(() => {});
  return null;
}

// A fetched open counts only when it lies inside the saved candle: same minute, same exchange.
export const fitOpen = (o, x) => (Number.isFinite(o) && o >= x.low && o <= x.high ? o : undefined);
