import { h, s } from "../dom.mjs";
import { pct } from "./format.mjs";

// "Your pool and fair price": the fair price (dashed step line, live) and the pool price (solid step line, from
// the chain) for one launched market, from the run's recorded samples and trades. View only.

const W = 1000, X0 = 46, X1 = 800, YT = 16, YB = 196, STRIP = 216, AX = 270;
const hm = (ms) => new Date(ms).toISOString().slice(11, 16);
const hms = (ms) => new Date(ms).toISOString().slice(11, 19);

// Pool price over time: the seed price, then before and after each trade, held until the next change.
export function poolSeries(r, nowMs) {
  const pts = [[r.startMs, r.seedBps / 10_000]];
  for (const t of [...r.trades].reverse()) { const at = Date.parse(t.at); pts.push([at, t.priceBefore], [at, t.priceAfter]); }
  pts.push([nowMs, r.poolPrice]);
  return pts;
}

export function fairSeries(r, nowMs) {
  const open = [r.startMs, r.seedBps / 10_000];
  const smp = (r.samples || []).filter((x) => Number.isFinite(x.f)).map((x) => [x.t, x.f]);
  return [open, ...smp, [nowMs, r.fair.F]];
}

export function yAxis(values) {
  const lo0 = Math.min(...values), hi0 = Math.max(...values);
  const step = hi0 - lo0 > 0.12 ? 0.05 : 0.02;
  let lo = Math.floor((lo0 - 0.005) / step) * step, hi = Math.ceil((hi0 + 0.005) / step) * step;
  if (hi - lo < step * 2) hi = lo + step * 2;
  const ticks = [];
  for (let v = lo; v <= hi + 1e-9; v += step) ticks.push(Math.round(v * 1000) / 1000);
  return { lo, hi: ticks[ticks.length - 1], ticks };
}

function stepPath(pts, X, Y) {
  let d = `M${X(pts[0][0]).toFixed(1)} ${Y(pts[0][1]).toFixed(1)}`;
  for (let i = 1; i < pts.length; i++) d += ` H${X(pts[i][0]).toFixed(1)} V${Y(pts[i][1]).toFixed(1)}`;
  return d;
}

const stateWord = (r) => (r.mode === "dry-run" ? "dry run" : r.kind === "stopped" ? "stopped" : r.kind === "losslimit" ? "loss limit" : r.kind === "hold" ? "holding" : r.keep ? "on" : "off");

export function chartCard(r, nowMs) {
  const endMs = r.endTs * 1000;
  const over = nowMs >= endMs;
  const now = Math.min(Math.max(nowMs, r.startMs + 1000), endMs);
  const pool = poolSeries(r, now), fair = fairSeries(r, now);
  const ax = yAxis([...pool, ...fair].map((p) => p[1]));
  const X = (t) => X0 + ((t - r.startMs) / Math.max(1, endMs - r.startMs)) * (X1 - X0);
  const Y = (v) => YB - ((v - ax.lo) / (ax.hi - ax.lo)) * (YB - YT);
  const txt = (x, y, t, o = {}) => s("text", { x, y, "font-size": 11.5, fill: "var(--ink2)", ...o }, t);
  const kids = [];
  for (const v of ax.ticks) kids.push(s("line", { x1: X0, x2: X1, y1: Y(v), y2: Y(v), stroke: "var(--rule)", "stroke-width": 1 }), txt(X0 - 8, Y(v) + 4, `${Math.round(v * 100)}%`, { "text-anchor": "end" }));
  kids.push(s("path", { d: stepPath(fair, X, Y), fill: "none", stroke: "var(--fair)", "stroke-width": 2, "stroke-dasharray": "5 3", "data-series": "fair" }));
  kids.push(s("path", { d: stepPath(pool, X, Y), fill: "none", stroke: "var(--ours)", "stroke-width": 3.2, "data-series": "pool" }));
  if (!over) kids.push(s("line", { x1: X(now), x2: X(now), y1: YT - 4, y2: YB + 28, stroke: "var(--ink)", "stroke-dasharray": "1 3" }));
  const fEnd = fair[fair.length - 1][1], pEnd = pool[pool.length - 1][1];
  const fy = Y(fEnd), py = Y(pEnd);
  const clash = Math.abs(fy - py) < 18;
  const fy2 = clash ? (fy <= py ? py - 20 : py + 22) : fy;
  kids.push(txt(X1 + 10, fy2 + 4, `fair ${pct(fEnd)}`, { fill: "var(--fair)", "font-weight": 700 }));
  const tag = `Your pool ${pct(pEnd)}`;
  kids.push(s("rect", { x: X1 + 8, y: py - 9, width: tag.length * 6.8 + 8, height: 18, fill: "var(--ours)" }), txt(X1 + 12, py + 4, tag, { fill: "#fff", "font-weight": 700 }));
  // re-pricing strip: the keeper's state, the sources, the feeds
  const gap = r.fair.spots && r.fair.spots.length === 2 ? Math.abs(r.fair.spots[0].price / r.fair.spots[1].price - 1) * 100 : null;
  const bad = r.kind === "hold" || r.kind === "stopped" || r.kind === "losslimit";
  const xe = X(now);
  kids.push(s("line", { x1: X0, x2: xe, y1: STRIP, y2: STRIP, stroke: bad ? "var(--accent)" : "var(--ink)", "stroke-width": 2.4 }),
    s("line", { x1: X0, x2: xe, y1: STRIP + 14, y2: STRIP + 14, stroke: "var(--rule)", "stroke-width": 2 }),
    s("line", { x1: X0, x2: xe, y1: STRIP + 22, y2: STRIP + 22, stroke: "var(--rule)", "stroke-width": 2 }),
    txt(X1 + 10, STRIP + 4, `Re-pricing: ${stateWord(r)}`, { fill: "var(--ink)", "font-weight": 700 }),
    txt(X1 + 10, STRIP + 18, gap === null ? "Sources: one answered" : `Sources: ${gap.toFixed(2)}% apart`, { "font-size": 10.5 }),
    txt(X1 + 10, STRIP + 30, r.error || r.fair.ok === false ? "Feeds, RPC: not answering" : "Feeds, RPC: answering", { "font-size": 10.5 }),
    s("line", { x1: X0, x2: X1, y1: AX - 22, y2: AX - 22, stroke: "var(--ink)" }));
  const mins = Math.max(1, Math.round((endMs - r.startMs) / 60_000));
  const every = Math.max(1, Math.ceil(mins / 7));
  for (let m = 0; m <= mins; m += every) {
    const t = r.startMs + m * 60_000;
    if (!over && Math.abs(X(t) - X(now)) < 46) continue;
    if (m + every > mins && m !== mins && mins - m < every * 0.6 && m !== 0) continue;
    kids.push(txt(X(t), AX - 4, m === 0 ? `${hm(t)} open` : m === mins ? `${hm(t)} end` : hm(t), { "text-anchor": m === 0 ? "start" : m === mins ? "end" : "middle" }));
  }
  if (mins % every) kids.push(txt(X1, AX - 4, `${hm(endMs)} end`, { "text-anchor": "end" }));
  if (!over) kids.push(txt(X(now), AX - 4, `${hms(nowMs).slice(0, 8)} now`, { "text-anchor": "middle", "font-weight": 700, fill: "var(--ink)" }));
  const svg = s("svg", { viewBox: `0 0 ${W} ${AX + 4}`, role: "img", "aria-label": `Pool price ${pct(pEnd)} and fair price ${pct(fEnd)} over the life of the market`, class: "px-chart-svg" }, kids);
  return h("section", { class: "px-chart", id: "pool-chart" },
    h("div", { class: "px-legend" }, h("span", { class: "k-fair" }, "fair price"), h("span", { class: "k-pool" }, "your pool")),
    h("div", { class: "px-chead" }, h("h3", {}, "Your pool and fair price"), h("p", { class: "small" }, `times in UTC · pool ${r.mode === "dry-run" ? "NOT SENT" : "DEVNET"} · fair LIVE`)),
    h("div", { class: "px-chart-box" }, svg),
    h("p", { class: "small px-ccap" }, r.keep ? "The pool moves when someone trades, and when your keeper re-prices. The line under the chart is re-pricing." : "Re-pricing is off, so the pool moves only when someone trades. The line under the chart is re-pricing."));
}
