import { h } from "../dom.mjs";
import { chip } from "./chip.mjs";
import { prepareScan } from "./scan.mjs";
import { renderMarket } from "./marketview.mjs";
import { renderScan } from "./scanview.mjs";
import { renderLaunch } from "./launch.mjs";
import { clampForm, createLaunch, RECORD_KEY } from "./launchrun.mjs";
import { renderEvidence } from "./evidence.mjs";
import { ALWAYS_ON_URL } from "./always-on.mjs";
import { HEADLINE } from "./evidence-model.mjs";
import { fixturePath, isLocalHost } from "./fixture.mjs";
import { runTrade } from "./tradeflow.mjs";
import { sentUsdc } from "./trade.mjs";
import { createLaunchTrader } from "./launchtrade.mjs";
import { openTour, offerTour, isTourOpen, remember } from "./tour.mjs";
import { setOpenListener } from "./candles.mjs";

const q = new URLSearchParams(location.search);
const LOCAL = isLocalHost(location);
const SCAN_FILE = fixturePath(q.get("scan"), location);
const STATE_FILE = fixturePath(q.get("state"), location);
const FIXTURE = SCAN_FILE !== null || STATE_FILE !== null;
const SCAN_URL = SCAN_FILE || "/api/scan";
const STATE_URL = STATE_FILE || "/data/last-run.json";
const AO_URL = fixturePath(q.get("ao"), location) || (FIXTURE ? "" : ALWAYS_ON_URL);
let fixedNow = LOCAL && q.get("now") ? Date.parse(q.get("now")) || Number(q.get("now")) || null : null;
const clock = () => (fixedNow !== null ? fixedNow : Date.now());
const POLL_MS = 15_000;
const REDRAW_MS = 5_000;

const TABS = [
  { id: "launch", title: "Launch your market", sub: "7, 30 or 60 minutes, from this tab" },
  { id: "scan", title: "Mispriced markets", sub: "live devnet pools, creator-settled" },
  { id: "evidence", title: "Evidence", sub: "backtest, simulation, devnet run" },
];
const HEADLINES = {
  scan: "Devnet markets priced further from our fair price than the band plus the 2% fee.",
  launch: "Launch your crypto prediction market at a fair price. Settle it from prices anyone can check.",
  evidence: HEADLINE,
};

let tour = null;
const tourDeps = () => ({ query: (sel) => document.querySelector(sel), selectTab: (id) => { if (app.tab !== id || app.market) selectTab(id); }, storage: localStorage, doc: document, win: window, waitMs: FIXTURE ? 600 : 4000, restoreFocus: () => document.getElementById("tour-link")?.focus() });
const closeBanner = () => { banner = false; remember(localStorage); draw(); };
const startTour = () => { if (isTourOpen()) return; banner = false; tour = openTour(tourDeps()); draw(); };

const marketOf = () => (location.hash.startsWith("#market/") ? decodeURIComponent(location.hash.slice(8)) : null);
const app = { market: marketOf(), launchFix: null, tab: marketOf() ? "scan" : TABS.some((t) => t.id === location.hash.slice(1)) ? location.hash.slice(1) : "launch", scan: null, scanError: null, state: null, run1: null, ao: { record: null, failed: false }, sponsorEmpty: false, expanded: false, trades: new Map(), outcome: "done" };
let banner = !marketOf() && offerTour(localStorage);
let draws = 0;
if (FIXTURE) window.mxFixture = { setLaunch(kind) { import("./launchfixtures.mjs").then((m) => { app.launchFix = kind ? m.fixtureSnapshot(kind, clock()) : null; draw(); }); }, get draws() { return draws; }, advance(ms) { if (fixedNow !== null) fixedNow += ms; }, setTrade(pda, t) { if (t) app.trades.set(pda, t); else app.trades.delete(pda); draw(); }, setOutcome(v) { app.outcome = v; }, setSponsorEmpty(v) { app.sponsorEmpty = v; draw(); }, setExpanded(v) { app.expanded = v; draw(); } };

const root = document.getElementById("app");

function header() {
  const now = new Date(clock());
  const hms = now.toISOString().slice(11, 19);
  return h("header", { class: "hdr" },
    h("div", { class: "wrap hdr-row" },
      h("a", { class: "wordmark", href: "/pmamm" }, "MERCATRIX"),
      h("span", { class: "tag solid", title: "Pools, trades and records are on Solana devnet. No real money." }, "DEVNET"),
      FIXTURE ? h("span", { class: "tag dashed", title: "This page reads recorded files, not the live scanner." }, "RECORDED DATA") : null,
      h("div", { class: "px-hdr-r" }, h("button", { class: "px-tour-link", type: "button", id: "tour-link", onclick: () => startTour() }, "Take the tour"), h("span", {}, "pm-AMM pools on Solana devnet"), h("b", {}, `${hms} UTC`), app.state && app.tab === "evidence" ? h("span", { class: "px-runid" }, "run ", h("span", { class: "mono" }, app.state.run.id)) : null)));
}

const REPO = "https://github.com/degencodebeast/mercatrix-pmamm";
function howToRead() {
  return h("section", { class: "px-read", "aria-labelledby": "read-h" },
    h("h2", { id: "read-h" }, "How to read this"),
    h("ol", {},
      h("li", {}, "A creator funds each pool and loses money when traders buy at a wrong price. In the Evidence run, all three pools lost test money. Lower loss is better."),
      h("li", {}, "In Evidence, three pools share one market. At each step, Mercatrix and the naive script act before the scripted trader. Neither sees that step's trade ahead of time."),
      h("li", {}, "Our fair price estimates the chance an asset finishes above the strike, using EWMA (recent volatility) and the Coinbase and Kraken average. Gap is pool price minus fair price, in points. It is not a promise of return."),
      h("li", {}, "Every pool, fair-price and gap number carries a label. ", chip("Devnet"), " comes from Solana devnet. ", chip("Live"), " comes from Coinbase and Kraken now. ", chip("Simulation"), " and ", chip("Backtest"), " are offline tests. ", chip("Scripted trader"), " and ", chip("Scripted fault"), " come from the test script. ", chip("Not sent"), " marks a dry run.")));
}

function selectTab(id, focus = false) {
  app.tab = id;
  app.market = null;
  if (id === "launch") ensureLaunch();
  history.replaceState(null, "", `#${id}`);
  draw();
  if (focus) document.getElementById(`tab-${id}`)?.focus();
}

function tabKey(e) {
  const i = TABS.findIndex((t) => t.id === app.tab);
  const to = { ArrowRight: (i + 1) % TABS.length, ArrowLeft: (i + TABS.length - 1) % TABS.length, Home: 0, End: TABS.length - 1 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  selectTab(TABS[to].id, true);
}

function tabs() {
  return h("div", { class: "px-tabs", role: "tablist", onkeydown: tabKey }, TABS.map((t) =>
    h("button", { class: "px-tab", type: "button", role: "tab", id: `tab-${t.id}`, tabindex: app.tab === t.id ? "0" : "-1", "aria-selected": String(app.tab === t.id), "aria-controls": `panel-${t.id}`, onclick: () => selectTab(t.id) },
      h("b", {}, t.title), h("span", { class: "small" }, t.sub))));
}

function panel() {
  if (app.tab === "launch") return launchPanel();
  if (app.tab === "evidence") return renderEvidence(app.state, STATE_FILE ? `${STATE_FILE.split("?")[0]} (recorded fixture)` : undefined, app.run1, { ...app.ao, url: AO_URL, nowMs: clock() });
  if (!app.scan) return h("p", { class: "px-empty", role: "status" }, app.scanError ? "The scanner did not answer. Trying again in 15 s." : "Loading markets...");
  const model = prepareScan(app.scan, { nowMs: clock(), sponsorEmpty: app.sponsorEmpty });
  const view = {
    model, feed: app.scan.feed, expanded: app.expanded, trades: app.trades, scannedMs: Date.parse(app.scan.scannedAt),
    onToggle: () => { app.expanded = !app.expanded; draw(); },
    onTrade: startTrade, onRetry: (pda) => { app.trades.delete(pda); draw(); },
  };
  return app.market ? renderMarket(view, app.market) : renderScan(view);
}

let launch = null;
const loading = () => h("p", { class: "px-empty", role: "status" }, "Loading launch form...");
const launchActions = {
  getWallet: () => launch?.getWallet(),
  launch: () => launch?.start(),
  dry: () => launch?.start({ dry: true }),
  stop: async () => { await launch?.stop(); },
  reset: async () => { await launch?.reset(); },
  setForm: (p) => launch?.setForm(p),
  copy: (t) => navigator.clipboard?.writeText(t).catch(() => {}),
  saveKey: () => {
    const kp = window.Mercatrix.loadOrCreateBurner(localStorage);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([JSON.stringify(Array.from(kp.secretKey))], { type: "application/json" }));
    a.download = "mercatrix-devnet-burner.json";
    a.click();
  },
};
const fixtureActions = { ...launchActions, getWallet() {}, launch() {}, dry() {}, stop() {}, reset() {}, setForm(p) { const f = app.launchFix; if (!f || f.run) return; app.launchFix = { ...f, form: clampForm({ ...f.form, ...p, limits: { ...f.form.limits, ...(p.limits || {}) } }) }; draw(); } };
async function fixtureLaunchTrade({ row, report }) {
  const before = app.launchFix.run.poolPrice;
  report({ status: "running", step: 3 });
  report({ status: "done", step: 4, done: { side: row.side, usdc: sentUsdc(row), before, after: before + (row.side === "YES" ? 0.008 : -0.008), gapNow: 0, signature: "5hTrExampleSignature1111111111111111111111111111111111111111111111111111111111" } });
}
function fixtureNoteTrade(d) {
  const r = app.launchFix?.run;
  if (!r) return;
  const at = new Date(d.atMs).toISOString();
  app.launchFix.run = { ...r, poolPrice: d.after, samples: [...(r.samples || []), { t: d.atMs, f: r.fair.F, p: d.after }], trades: [{ at, by: "card", side: d.side, direction: d.side === "YES" ? "usdcToYes" : "usdcToNo", usdcIn: d.usdc, priceBefore: d.before, priceAfter: d.after, signature: d.signature }, ...r.trades] };
  draw();
}
const trader = createLaunchTrader({ deps: { loadBundle: () => loadBundle(), storage: localStorage, fetchFn: (...a) => fetch(...a), origin: location.origin }, onChange: () => draw(), onTrade: FIXTURE ? fixtureNoteTrade : (d) => launch?.noteTrade(d), run: FIXTURE ? fixtureLaunchTrade : undefined, now: clock });
launchActions.trade = fixtureActions.trade = (r) => trader.click(r);
launchActions.tradeSide = fixtureActions.tradeSide = (x) => trader.setSide(x);
async function ensureLaunch() {
  if (FIXTURE || launch) return;
  try {
    const M = await loadBundle();
    launch = createLaunch({ M, storage: localStorage, fetchFn: (...a) => fetch(...a), origin: location.origin, onChange: draw });
    launch.load();
    launch.refreshFair();
    launch.tick();
  } catch { launch = null; }
}
function launchPanel() {
  if (FIXTURE) return app.launchFix ? renderLaunch({ ...app.launchFix, trade: trader.view() }, fixtureActions) : h("p", { class: "px-empty" }, "Choose a launch state.");
  if (!launch) { ensureLaunch(); return loading(); }
  return renderLaunch({ ...launch.snapshot(), trade: trader.view() }, launchActions);
}

let bundle = null;
function loadBundle() {
  bundle ??= new Promise((resolve, reject) => {
    if (window.Mercatrix) return resolve(window.Mercatrix);
    const s = document.createElement("script");
    s.src = "/js/keeper.bundle.js";
    s.onload = () => resolve(window.Mercatrix);
    s.onerror = () => { bundle = null; reject(new Error("bundle")); };
    document.head.append(s);
  });
  return bundle;
}

const FIXTURE_ERRORS = {
  slippage: { kind: "slippage", poolNow: 0.412, quote: 0.38 },
  sponsor: { kind: "sponsor", address: "5hTrVz4cExampleAddress11111111111111111111" },
  faucet: { kind: "faucet" }, topup: { kind: "topup" }, unknown: { kind: "unknown", signature: "5hTrPendingSignature11111111111111111111111111111111111111111111111111111111" }, rpc: { kind: "rpc" }, failed: { kind: "failed" },
};
const FIXTURE_STEP = { slippage: 3, sponsor: 2, faucet: 2, topup: 2, unknown: 3, rpc: 3, failed: 3 };

async function fixtureTrade({ row, report }) {
  for (const step of [1, 2, 3]) report({ status: "running", step });
  const e = FIXTURE_ERRORS[app.outcome];
  if (e) return report({ status: "failed", step: FIXTURE_STEP[app.outcome], error: e });
  const after = row.priceAfter.value;
  report({ status: "done", step: 4, done: { side: row.side, usdc: sentUsdc(row), before: row.poolPrice.value, after, gapNow: Math.abs(after - row.fair.value), ...(app.outcome === "doneTopup" ? { topup: true } : {}), signature: "5hTrExampleSignature1111111111111111111111111111111111111111111111111111111111" } });
}

function startTrade(row) {
  if (app.trades.get(row.pda)?.status === "running" || !app.scan) return;
  const now = clock();
  const fresh = prepareScan(app.scan, { nowMs: now, sponsorEmpty: app.sponsorEmpty }).rows.find((r) => r.pda === row.pda);
  if (!fresh || !fresh.tradable) return draw();
  const report = (t) => { if (t.status === "done") t = { ...t, doneAtMs: clock() }; app.trades.set(row.pda, t); draw(); if (t.status === "done" && !FIXTURE) pollScan(); };
  report({ status: "running", step: 1 });
  const deps = { loadBundle, storage: localStorage, fetchFn: (...a) => fetch(...a), origin: location.origin };
  (FIXTURE ? fixtureTrade : runTrade)({ row: fresh, nowMs: now, report, deps });
}

window.addEventListener("hashchange", () => {
  const m = marketOf();
  const id = location.hash.slice(1);
  app.market = m;
  app.tab = m ? "scan" : TABS.some((t) => t.id === id) ? id : "launch";
  if (app.tab === "launch") ensureLaunch();
  draw();
  window.scrollTo(0, 0);
});

let shown = null;
let pointerDown = false;
let drawHeld = false;
let releaseTimer = null;
const release = () => { clearTimeout(releaseTimer); pointerDown = false; if (drawHeld) draw(); };
document.addEventListener("pointerdown", (e) => { if (e.button !== 0) return; pointerDown = true; clearTimeout(releaseTimer); releaseTimer = setTimeout(release, 1500); }, true);
document.addEventListener("pointercancel", release);
document.addEventListener("contextmenu", release);
window.addEventListener("blur", release);
document.addEventListener("pointerup", () => { setTimeout(() => { pointerDown = false; if (drawHeld) draw(); }, 400); });
document.addEventListener("click", () => { pointerDown = false; if (drawHeld) draw(); });
setOpenListener(() => draw());
function draw() {
  if (pointerDown) { drawHeld = true; return; }
  drawHeld = false;
  const next = document.createElement("div");
  next.append(header(),
    h("main", { class: "wrap px-main" }, banner ? h("div", { class: "px-tour-banner", role: "region", "aria-label": "Tour" }, h("span", {}, "New here?"), h("button", { type: "button", class: "px-tour-link", onclick: () => startTour() }, "Take the 30-second tour"), h("button", { type: "button", class: "px-tour-x", "aria-label": "Close the tour offer", onclick: () => closeBanner() }, "×")) : null, h("div", { class: "px-top" }, h("h1", { class: "px-h1" }, HEADLINES[app.tab]), tabs()), h("div", { id: `panel-${app.tab}`, class: "px-panel", role: "tabpanel", "aria-labelledby": `tab-${app.tab}` }, panel()), howToRead()),
    h("footer", { class: "px-foot-bar" }, h("span", {}, "Built on Solana devnet"), h("span", {}, "pm-AMM pools"), h("span", {}, "Test money"), h("a", { href: REPO, target: "_blank", rel: "noopener" }, "Repo ↗")));
  if (next.innerHTML === shown) return;
  if (document.activeElement && document.activeElement.tagName === "INPUT" && root.contains(document.activeElement)) return;
  shown = next.innerHTML;
  draws++;
  const y = window.scrollY;
  const focusId = root.contains(document.activeElement) ? document.activeElement.id : "";
  root.replaceChildren(...next.childNodes);
  if (focusId) document.getElementById(focusId)?.focus({ preventScroll: true });
  window.scrollTo(0, y);
  if (isTourOpen()) tour?.refresh();
}

async function getJson(url) {
  const r = await fetch(url, { headers: { accept: "application/json" } });
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
}

async function pollScan() {
  try { app.scan = await getJson(SCAN_URL); app.scanError = null; } catch (e) { app.scanError = e; }
  draw();
}

async function loadAlwaysOn(redraw = true) {
  if (!AO_URL) return;
  try { app.ao = { record: await getJson(AO_URL), failed: false }; } catch { app.ao = { record: app.ao.record, failed: true }; }
  if (redraw) draw();
}

async function loadState() {
  try { app.state = await getJson(STATE_URL); } catch { app.state = null; }
  try { app.run1 = await getJson("/data/run1.json"); } catch { app.run1 = null; }
  await loadAlwaysOn(false);
  draw();
}

draw();
await Promise.all([pollScan(), loadState()]);
document.documentElement.setAttribute("data-ready", "1");
if (!FIXTURE) setInterval(pollScan, POLL_MS);
if (!FIXTURE) setInterval(loadAlwaysOn, 60_000);
if (!FIXTURE) {
  if (localStorage.getItem(RECORD_KEY) || app.tab === "launch") ensureLaunch();
  setInterval(() => { launch?.tick(); }, REDRAW_MS);
  setInterval(() => { if (launch && app.tab === "launch") launch.refreshFair(); }, POLL_MS);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) launch?.tick(); });
}
setInterval(draw, REDRAW_MS);
