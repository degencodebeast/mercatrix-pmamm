import { h, s } from "../dom.mjs";
import { hm, tsHms } from "./evidence-ui.mjs";
import { LAST_RUN } from "./evidence-model.mjs";

const W = 1200, X0 = 56, X1 = 930, Y0 = 44, Y1 = 270, KY = 296, AX = 330;
const STYLE = { mercatrix: { cls: "c-m", w: 4 }, naive: { cls: "c-n", w: 2 }, seeded: { cls: "c-s", w: 2 } };
const NAMES = { mercatrix: "Mercatrix", naive: "Naive script", seeded: "Seeded only" };
const ms = (iso) => Date.parse(iso);

export function chartData(state) {
  const t0 = state.market.startTs * 1000, t1 = state.market.endTs * 1000;
  const series = {};
  const mismatch = [];
  for (const p of state.pools) {
    const tr = state.trades.filter((t) => t.pool === p.id).sort((a, b) => a.at.localeCompare(b.at));
    const pts = [[t0, p.seedPrice.value], ...tr.map((t) => [ms(t.at), t.priceAfter])];
    const last = pts[pts.length - 1];
    if (Math.abs(last[1] - p.poolPrice.value) > 0.001) { mismatch.push({ id: p.id, logged: last[1], close: p.poolPrice.value }); pts.push([t1, p.poolPrice.value]); }
    series[p.id] = pts;
  }
  const f = state.fault ? [ms(state.fault.from), ms(state.fault.to)] : null;
  const fair = state.commit?.record ? [ms(state.commit.writtenAt), state.commit.record.fair] : null;
  const marks = state.trades.filter((t) => t.pool === "mercatrix" && t.actor === "Mercatrix").map((t) => ({ at: ms(t.at), sig: t.signature, price: t.priceAfter }));
  const all = Object.values(series).flat().map((p) => p[1] * 100);
  const lo = Math.floor(Math.min(...all) - 1), hi = Math.ceil(Math.max(...all) + 1);
  return { t0, t1, series, fault: f, fair, marks, lo, hi, mismatch, holds: state.controls?.stale?.holdsInFaultWindow?.value ?? null, done: !!state.settlement };
}

export const rowId = (sig) => `trade-${sig.slice(0, 8)}`;

function spread(items, gap) {
  const out = items.map((i) => ({ ...i })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < out.length; i++) if (out[i].y - out[i - 1].y < gap) out[i].y = out[i - 1].y + gap;
  return out;
}

export function renderChart(state, onMark) {
  const d = chartData(state);
  const X = (t) => X0 + ((Math.min(Math.max(t, d.t0), d.t1) - d.t0) / (d.t1 - d.t0)) * (X1 - X0);
  const Y = (v) => Y1 - ((v * 100 - d.lo) / (d.hi - d.lo)) * (Y1 - Y0);
  const step = (pts) => `M${X(pts[0][0]).toFixed(1)} ${Y(pts[0][1]).toFixed(1)}` + pts.slice(1).map((p, i) => ` L${X(p[0]).toFixed(1)} ${Y(pts[i][1]).toFixed(1)} L${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join("") + ` L${X(d.t1).toFixed(1)} ${Y(pts[pts.length - 1][1]).toFixed(1)}`;
  const kids = [];
  const stepV = d.hi - d.lo <= 16 ? 2 : d.hi - d.lo <= 34 ? 5 : 10;
  for (let v = Math.ceil(d.lo / stepV) * stepV; v <= d.hi; v += stepV) kids.push(s("line", { x1: X0, x2: X1, y1: Y(v / 100), y2: Y(v / 100), class: "g" }), s("text", { x: X0 - 8, y: Y(v / 100) + 4, class: "ax", "text-anchor": "end" }, `${v}%`));
  if (d.fault) {
    const a = X(d.fault[0]), b = X(d.fault[1]);
    kids.push(s("rect", { x: a, y: Y0, width: b - a, height: Y1 - Y0, class: "band" }), s("text", { x: a + 4, y: Y0 + 14, class: "bandl" }, "SOURCES DISAGREE"),
      s("rect", { x: a, y: KY - 4, width: b - a, height: 8, class: "hold" }));
  }
  kids.push(s("line", { x1: X0, x2: X1, y1: KY, y2: KY, class: "kl" }));
  for (const id of ["seeded", "naive", "mercatrix"]) kids.push(s("path", { d: step(d.series[id]), class: `ln ${STYLE[id].cls}`, "stroke-width": STYLE[id].w, fill: "none" }));
  if (d.fair) kids.push(s("circle", { cx: X(d.fair[0]), cy: Y(d.fair[1]), r: 4, class: "fair" }), s("text", { x: X(d.fair[0]) + 8, y: Y(d.fair[1]) - 8, class: "fairl" }, "fair at open"));
  for (const m of d.marks) {
    const x = X(m.at);
    const a = s("a", { href: `#${rowId(m.sig)}`, "aria-label": `Mercatrix trade at ${tsHms(m.at / 1000)} UTC, see the trade log`, class: "mka" },
      s("rect", { x: x - 8, y: 6, width: 16, height: 22, class: "mkt" }), s("text", { x, y: 22, class: "mkl", "text-anchor": "middle" }, "T"));
    a.addEventListener("click", (e) => { e.preventDefault(); onMark(m.sig); });
    kids.push(s("line", { x1: x, x2: x, y1: 28, y2: KY, class: "mk" }), a);
  }
  if (d.fault && d.holds) kids.push(s("text", { x: X(d.fault[0]) + 4, y: Y1 - 8, class: "bandl" }, `${d.holds} HOLDS, NO TRADES`));
  const ends = spread(["naive", "seeded", "mercatrix"].map((id) => ({ id, y: Y(d.series[id].at(-1)[1]) + 4, v: d.series[id].at(-1)[1] })), 16);
  for (const e of ends) kids.push(s("text", { x: X1 + 10, y: e.y, class: `end e-${e.id}` }, `${NAMES[e.id]} ${(e.v * 100).toFixed(1)}%`));
  kids.push(s("text", { x: X1 + 10, y: KY + 4, class: "end" }, `Mercatrix keeper: ${d.done ? "market ended" : "running"}`));
  kids.push(s("line", { x1: X0, x2: X1, y1: AX - 12, y2: AX - 12, class: "kl" }));
  const span = (d.t1 - d.t0) / 60000, tick = span > 30 ? 10 : 5;
  const first = Math.ceil(d.t0 / (tick * 60000)) * tick * 60000;
  kids.push(s("text", { x: X0, y: AX + 8, class: "ax" }, `${hm(new Date(d.t0).toISOString())} open`));
  for (let t = first; t < d.t1 - 300000; t += tick * 60000) if (t > d.t0 + 180000) kids.push(s("text", { x: X(t), y: AX + 8, class: "ax", "text-anchor": "middle" }, hm(new Date(t).toISOString())));
  kids.push(s("text", { x: X1, y: AX + 8, class: "ax", "text-anchor": "end" }, `${hm(new Date(d.t1).toISOString())} end`));
  return { d, svg: s("svg", { viewBox: `0 0 ${W} ${AX + 18}`, class: "px-svg", role: "img", "aria-label": "Pool prices over the run, step lines for each pool" }, kids) };
}

export function chartBlock(state, onMark) {
  const { d, svg } = renderChart(state, onMark);
  const win = `${hm(new Date(d.t0).toISOString())} to ${hm(new Date(d.t1).toISOString())} UTC`;
  const leg = (cls, t) => h("span", { class: "px-lg" }, h("i", { class: cls }), t);
  const note = d.mismatch.map((x) => ` The last logged trade in the ${NAMES[x.id]} pool ended at ${(x.logged * 100).toFixed(1)}%, but the pool read ${(x.close * 100).toFixed(1)}% at the close. The chart draws the logged trades, then a step to the close price at the end.`).join("");
  const fairNote = d.fair ? "The run saved one fair price, at the open (the blue dot). It kept no fair price series, so no fair line is drawn." : "The run kept no fair price samples, so no fair line is drawn.";
  return h("section", { class: "px-chart", "aria-label": "Price chart" },
    h("div", { class: "px-legend" }, d.fair ? leg("lg-fair", "fair at open") : null, leg("lg-m", "Mercatrix"), leg("lg-n", "Naive script"), leg("lg-s", "Seeded only"), leg("lg-band", "sources disagree"), leg("lg-hold", "keeper holding")),
    h("div", { class: "px-ch-head" }, h("h2", {}, "Pool prices and fair price"), h("span", { class: "small" }, `times in UTC · ${win} · pools DEVNET`)),
    h("div", { class: "px-scroll" }, svg),
    h("p", { class: "px-cap" }, `Click a T to find that trade in the trade log. T: Mercatrix traded. The shaded band is the scripted fault window, ${hm(new Date(d.fault ? d.fault[0] : d.t0).toISOString())} to ${hm(new Date(d.fault ? d.fault[1] : d.t0).toISOString())}, when Coinbase and Kraken disagreed. The keeper holding bar sits under the chart. The individual holds are not time stamped in the published file, so they are shown as a count, not as H markers. ${fairNote} Window ${win}.${note} Source: ${LAST_RUN}, trades and fault.`));
}
