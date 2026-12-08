// The first-visit tour, adapted from the Hedera board tour (js/tour.mjs, not shipped with this site).
// A card points at one real part of the page at a time. To change the wording, edit STEPS only.
import { h } from "../dom.mjs";

export const TOUR_KEY = "mercatrix.pmamm.tour.v1";

export const STEPS = [
  { id: "headline", tab: "launch", target: ".px-h1", title: "WHAT THIS IS", text: "Launch a BTC prediction market at a fair price and settle YES or NO from prices anyone can check. Start at step 1, pick a target price, then click Launch or Dry run. Solana devnet test money only." },
  { id: "wallet", tab: "launch", target: "#step-wallet", title: "STEP 1, GET FREE DEVNET TEST FUNDS", text: "Click Get free devnet test funds for a temporary browser wallet. No install. We airdrop test SOL for fees and 5 mUSDC, free test dollars with no real value." },
  { id: "fair", tab: "launch", target: "#step-market", title: "STEP 2, SET YOUR MARKET", text: "Pick a target BTC price, called the strike, plus length and deposit. The fair price is the chance BTC ends above that target, from Coinbase, Kraken and recent price swings." },
  { id: "launch", tab: "launch", target: "#step-launch", title: "STEP 3, LAUNCH IT", text: "Click Launch, or Dry run to send nothing. Launch waits while price data is bad or stale. Coinbase and Kraken 1-minute closes decide YES or NO, or it holds if they disagree. Your browser wallet signs the result. It is not an oracle." },
  { id: "scan", tab: "scan", target: ".px-rows", title: "MISPRICED MARKETS", text: "Open Solana devnet markets priced far from our fair price, past the uncertainty band and the 2% fee. Trade YES or Trade NO buys the cheap side with test money. Not tested on SOL or ETH." },
  { id: "evidence", tab: "evidence", target: ".px-cards3", title: "EVIDENCE", text: "Tests on past BTC prices, simulations, and three devnet pools on one market, with test money. It also shows where Mercatrix did not win, and why re-pricing stays off by default." },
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
  let i = -1, done = false, token = 0, target = null, shownTab = null, seeking = false;
  const stepWord = h("span", { class: "tour-n" }), title = h("b", { class: "tour-title", id: "tour-title" }), text = h("p", { class: "tour-text", id: "tour-text" });
  const dots = h("span", { class: "tour-dots", "aria-hidden": "true" });
  const hole = h("div", { class: "tour-hole", "aria-hidden": "true" });
  const back = h("button", { type: "button", class: "btn ghost tour-back", onclick: () => go(i - 1, -1) }, "Back");
  const next = h("button", { type: "button", class: "btn tour-next", onclick: () => forward() }, "Next");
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
  // A part may still be drawing after a tab switch, or waiting for live data (ready). A part missing from the tab already shown
  // is absent, as the setup steps are after a launch: skip it at once instead of waiting.
  const find = async (step) => {
    const switched = step.tab !== shownTab;
    shownTab = step.tab;
    selectTab(step.tab);
    for (let waited = 0; ; waited += 100) {
      const el = query(step.target);
      if (el && (!step.ready || step.ready(el))) return el;
      if (waited >= waitMs || (!el && !switched)) return null;
      await wait(100);
    }
  };
  // Step toward `dir` (1 or -1) from index k; a step whose part is missing is skipped. Stays put when nothing is left in that direction.
  async function go(k, dir = 1) {
    const mine = ++token;
    seeking = true;
    try { await seek(mine, k, dir); } finally { if (mine === token) seeking = false; }
  }
  async function seek(mine, k, dir) {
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
  // A press while the tour is still looking is ignored: restarting would put the search back to the start.
  const forward = () => { if (seeking) return; if (i >= steps.length - 1) finish(); else return go(i + 1, 1); };
  const finish = () => { if (done) return; done = true; token++; close(); };
  const keys = (e) => {
    if (e.key === "Escape") { e.preventDefault?.(); e.stopPropagation?.(); finish(); return; }
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault?.(); e.stopPropagation?.();
      return e.key === "ArrowRight" ? forward() : go(i - 1, -1);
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
