// pm-AMM page: three tabs. Live mode reads /api/scan. Fixture mode (?scan=URL&state=URL&now=ISO) reads recorded files;
// the page then says so in a chip. No key or secret is read here.
import { h } from "../dom.mjs";
import { prepareScan } from "./scan.mjs";
import { renderScan } from "./scanview.mjs";
import { renderEvidence, renderLaunch } from "./placeholders.mjs";

const q = new URLSearchParams(location.search);
const FIXTURE = q.has("scan") || q.has("state");
const SCAN_URL = q.get("scan") || "/api/scan";
const STATE_URL = q.get("state") || "/data/last-run.json";
const FIXED_NOW = q.get("now") ? Date.parse(q.get("now")) || Number(q.get("now")) : null;
const clock = () => (FIXED_NOW !== null ? FIXED_NOW : Date.now());
const POLL_MS = 15_000;
const REDRAW_MS = 5_000;

const TABS = [
  { id: "scan", title: "Mispriced markets", sub: "Live mispriced devnet pools (manual creator settlement)" },
  { id: "launch", title: "Launch your market", sub: "about 7 minutes, from this tab" },
  { id: "evidence", title: "Evidence", sub: "backtest, simulation, devnet run" },
];
const HEADLINES = {
  scan: "Devnet markets priced further from our fair price than the band plus the 2% fee.",
  launch: "Launch your prediction market at a fair price. Stop on bad or stale data. Settle from prices anyone can check.",
  evidence: "Same market, three ways. The guard stops the losses a naive keeper takes on bad data.",
};

const app = { tab: TABS.some((t) => t.id === location.hash.slice(1)) ? location.hash.slice(1) : "scan", scan: null, scanError: null, state: null, rpcFallback: false, sponsorEmpty: false, expanded: false, trades: new Map(), tradeReady: false };
// Fixture mode only: lets the verify skill put a row into a trade state. Never present on the live page.
if (FIXTURE) window.mxFixture = { setTrade(pda, t) { if (t) app.trades.set(pda, t); else app.trades.delete(pda); draw(); }, setSponsorEmpty(v) { app.sponsorEmpty = v; draw(); }, setExpanded(v) { app.expanded = v; draw(); } };

const root = document.getElementById("app");

function header() {
  const now = new Date(clock());
  const hms = now.toISOString().slice(11, 19);
  return h("header", { class: "hdr" },
    h("div", { class: "wrap hdr-row" },
      h("a", { class: "wordmark", href: "/pmamm" }, "MERCATRIX"),
      h("span", { class: "tag solid", title: "Pools, trades and records are on Solana devnet. No real money." }, "DEVNET"),
      FIXTURE ? h("span", { class: "tag dashed", title: "This page reads recorded files, not the live scanner." }, "RECORDED DATA") : null,
      h("span", { class: "px-hdr-r small" }, "pm-AMM pools on Solana devnet · ", h("b", {}, `${hms} UTC`), app.state ? [" · run ", h("span", { class: "mono" }, app.state.run.id)] : null)));
}

function tabs() {
  return h("div", { class: "px-tabs", role: "tablist" }, TABS.map((t) =>
    h("button", { class: "px-tab", type: "button", role: "tab", id: `tab-${t.id}`, "aria-selected": String(app.tab === t.id), "aria-controls": "px-panel", onclick: () => { app.tab = t.id; history.replaceState(null, "", `#${t.id}`); draw(); } },
      h("b", {}, t.title), h("span", { class: "small" }, t.sub))));
}

function panel() {
  if (app.tab === "launch") return renderLaunch(app.state);
  if (app.tab === "evidence") return renderEvidence(app.state);
  if (!app.scan) return h("p", { class: "px-empty", role: "status" }, app.scanError ? "The scanner did not answer. Trying again in 15 s." : "Loading the scan…");
  const model = prepareScan(app.scan, { nowMs: clock(), sponsorEmpty: app.sponsorEmpty, rpcFallback: app.rpcFallback });
  return renderScan({
    model, expanded: app.expanded, trades: app.trades, tradeReady: app.tradeReady,
    onToggle: () => { app.expanded = !app.expanded; draw(); },
    onTrade: () => {}, onRetry: (pda) => { app.trades.delete(pda); draw(); },
  });
}

function draw() {
  const y = window.scrollY;
  root.replaceChildren(header(),
    h("main", { class: "wrap" }, h("h1", { class: "px-h1" }, HEADLINES[app.tab]), tabs(), h("div", { id: "px-panel", role: "tabpanel", "aria-labelledby": `tab-${app.tab}` }, panel()),
      h("footer", { class: "site" }, h("span", {}, "Built on Solana devnet · pm-AMM pools · test money"))));
  window.scrollTo(0, y);
}

async function getJson(url) {
  const r = await fetch(url, { headers: { accept: "application/json" } });
  if (!r.ok) throw new Error(String(r.status));
  if (r.headers.get("x-rpc-fallback")) app.rpcFallback = true;
  return r.json();
}

async function pollScan() {
  try { app.scan = await getJson(SCAN_URL); app.scanError = null; } catch (e) { app.scanError = e; }
  draw();
}

async function loadState() {
  try { app.state = await getJson(STATE_URL); } catch { app.state = null; }
  draw();
}

draw();
await Promise.all([pollScan(), loadState()]);
document.documentElement.setAttribute("data-ready", "1");
if (!FIXTURE) setInterval(pollScan, POLL_MS);
setInterval(draw, REDRAW_MS);
