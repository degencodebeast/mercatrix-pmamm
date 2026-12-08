// The first-visit tour, adapted from the Hedera board tour (js/tour.mjs, not shipped with this site).
// A card points at one real part of the page at a time. To change the wording, edit STEPS only.
import { h } from "../dom.mjs";

export const TOUR_KEY = "mercatrix.pmamm.tour.v1";

export const STEPS = [
  { id: "headline", tab: "launch", target: ".px-h1", title: "WHAT THIS IS", text: "Start with step 1 for free test funds, set a strike, then launch. Everything is Solana devnet test money." },
  { id: "wallet", tab: "launch", target: "#step-wallet", title: "STEP 1, YOUR WALLET", text: "Click once for a free devnet wallet. No install. The sponsor sends test SOL and 5 test mUSDC." },
  { id: "fair", tab: "launch", target: "#fair-card", ready: (el) => !el.querySelector(".px-empty"), title: "STEP 2, THE FAIR PRICE", text: "This is your market's starting price. It is the chance BTC ends above the strike, from recent volatility and the Coinbase and Kraken price." },
  { id: "launch", tab: "launch", target: "#step-launch", title: "STEP 3, LAUNCH IT", text: "Launch, then watch the chart. Launch waits while price data is bad or stale. At the end it settles from both exchanges' 1-minute closes, holds if they disagree, and your burner signs." },
  { id: "scan", tab: "scan", target: "#tab-scan", title: "MISPRICED MARKETS", text: "Live devnet pools priced far from our fair price. Trade buys the cheap side with test money." },
  { id: "evidence", tab: "evidence", target: "#tab-evidence", title: "THE EVIDENCE", text: "The proof is a backtest, a simulation and a devnet run with three pools. It also shows where Mercatrix did not win." },
];

let openNow = false;
export const isTourOpen = () => openNow;

export function seen(storage) { try { return storage?.getItem(TOUR_KEY) === "1"; } catch { return false; } }
export function remember(storage) { try { storage?.setItem(TOUR_KEY, "1"); } catch { /* storage may be off: the tour just shows again */ } }

// Pure. Card position next to the lit box: below if it fits, else above, else pinned to the bottom of the view.
// `avoid` ({top, bottom}, optional) is a band the card must not cover, such as the tab bar: the card moves below it.
export function cardPlace(rect, vw, vh, cardH = 200, avoid = null) {
  const width = Math.min(360, vw - 24), left = Math.max(12, Math.min(rect.left, vw - width - 12)), gap = 12;
  const below = rect.top + rect.height + gap, above = rect.top - gap - cardH;
  if (avoid && below < avoid.bottom + gap && below + cardH > avoid.top) {
    const under = avoid.bottom + gap;
    if (under + cardH <= vh - 8) return { top: under, left, width };
  }
  if (below + cardH <= vh - 8) return { top: below, left, width };
  if (above >= 8) return { top: above, left, width };
  return { top: Math.max(8, vh - cardH - 12), left, width };
}

// deps: query(sel) finds a real part, selectTab(id) shows a tab, wait(ms) pauses. waitMs is how long a part may take to appear.
export function openTour({ steps = STEPS, query, selectTab = () => {}, doc = globalThis.document, win = globalThis.window, storage = null, mount, unmount, onClose = () => {}, waitMs = 1500, wait = (ms) => new Promise((r) => setTimeout(r, ms)), restoreFocus = null } = {}) {
  if (openNow || !steps.length) return null;
  let i = -1, done = false, token = 0, target = null;
  const stepWord = h("span", { class: "tour-n" }), title = h("b", { class: "tour-title", id: "tour-title" }), text = h("p", { class: "tour-text", id: "tour-text" });
  const dots = h("span", { class: "tour-dots", "aria-hidden": "true" });
  const hole = h("div", { class: "tour-hole", "aria-hidden": "true" });
  const back = h("button", { type: "button", class: "btn ghost tour-back", onclick: () => go(i - 1, -1) }, "Back");
  const next = h("button", { type: "button", class: "btn tour-next", onclick: () => (i >= steps.length - 1 ? finish() : go(i + 1, 1)) }, "Next");
  const skip = h("button", { type: "button", class: "tour-skip", onclick: () => finish() }, "Skip tour ×");
  const card = h("div", { class: "tour-card px-tour-card", role: "dialog", "aria-modal": "true", "aria-labelledby": "tour-title", "aria-describedby": "tour-text" },
    h("div", { class: "tour-head" }, stepWord, skip), title, text, h("div", { class: "tour-foot" }, dots, back, next));
  const overlay = h("div", { class: "tour-overlay", "data-tour": "1" }, hole, card);

  const place = () => {
    target = (i >= 0 && query(steps[i].target)) || target;
    if (!target) return;
    const r = target.getBoundingClientRect(), pad = 6;
    const box = { top: r.top - pad, left: r.left - pad, width: r.width + 2 * pad, height: r.height + 2 * pad };
    hole.setAttribute("style", `top:${box.top}px;left:${box.left}px;width:${box.width}px;height:${box.height}px`);
    const vw = win?.innerWidth ?? 1440, vh = win?.innerHeight ?? 900, width = Math.min(360, vw - 24);
    card.setAttribute("style", `top:0px;left:12px;width:${width}px;visibility:hidden`);
    const bar = query(".px-tabs"), br = bar && !bar.contains?.(target) ? bar.getBoundingClientRect() : null;
    const p = cardPlace(box, vw, vh, card.offsetHeight || 200, br && { top: br.top, bottom: br.bottom });
    card.setAttribute("style", `top:${p.top}px;left:${p.left}px;width:${p.width}px`);
  };
  const find = async (step) => {
    selectTab(step.tab);
    for (let waited = 0; ; waited += 100) {
      const el = query(step.target);
      if (el && (!step.ready || step.ready(el))) return el;
      if (waited >= waitMs) return null;
      await wait(100);
    }
  };
  // Step toward `dir` (1 or -1) from index k; a step whose part is missing is skipped. Stays put when nothing is left in that direction.
  async function go(k, dir = 1) {
    const mine = ++token;
    for (; k >= 0 && k < steps.length; k += dir) {
      const step = steps[k], el = await find(step);
      if (mine !== token || done) return;
      if (!el) continue;
      i = k; target = el;
      el.scrollIntoView?.({ block: "center", behavior: "auto" });
      stepWord.replaceChildren(document.createTextNode(`${k + 1} OF ${steps.length}`));
      title.replaceChildren(document.createTextNode(step.title));
      text.replaceChildren(document.createTextNode(step.text));
      next.replaceChildren(document.createTextNode(k === steps.length - 1 ? "Done" : "Next"));
      if (k === 0) back.setAttribute("disabled", "disabled"); else if (back.removeAttribute) back.removeAttribute("disabled"); else delete back.attrs.disabled;
      dots.replaceChildren(...steps.map((_, j) => h("i", { class: j === k ? "on" : "" })));
      place();
      return;
    }
    if (i < 0 || dir > 0) finish(); // nothing left to show in that direction
  }
  const finish = () => { if (done) return; done = true; token++; close(); };
  const keys = (e) => {
    if (e.key === "Escape") { e.preventDefault?.(); e.stopPropagation?.(); finish(); return; }
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault?.(); e.stopPropagation?.();
      if (e.key === "ArrowRight") { if (i >= steps.length - 1) finish(); else go(i + 1, 1); } else go(i - 1, -1);
      return;
    }
    if (e.key === "Tab") {
      const ctl = [skip, back, next].filter((b) => !b.attrs?.disabled), at = ctl.indexOf(doc.activeElement);
      e.preventDefault?.();
      ctl[(at + (e.shiftKey ? ctl.length - 1 : 1)) % ctl.length]?.focus?.();
    }
  };
  const onMove = () => place();
  function close() {
    if (!openNow) return;
    openNow = false;
    doc.removeEventListener?.("keydown", keys, true); win?.removeEventListener?.("resize", onMove); win?.removeEventListener?.("scroll", onMove, true);
    (unmount ?? ((el) => el.remove?.()))(overlay);
    onClose();
    restoreFocus?.();
  }
  openNow = true;
  remember(storage);
  (mount ?? ((el) => doc.body.append(el)))(overlay);
  doc.addEventListener?.("keydown", keys, true); win?.addEventListener?.("resize", onMove); win?.addEventListener?.("scroll", onMove, true);
  next.focus?.();
  const first = go(0, 1);
  return { close, finish, overlay, go, keys, refresh: place, first, get index() { return i; }, steps };
}

// The first visit gets a banner, not an overlay: the tour starts only when someone clicks. True until the tour was opened or the banner was closed.
export const offerTour = (storage) => !seen(storage);
