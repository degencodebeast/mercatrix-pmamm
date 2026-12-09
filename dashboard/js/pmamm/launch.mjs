import { h } from "../dom.mjs";
import { chip } from "./chip.mjs";
import { endMinute, pct, shortKey, solscanAccount, solscanTx, usdc } from "./format.mjs";
import { BACKTEST, HORIZON_LIMIT, HORIZON_SOURCE_URL } from "./evidence-model.mjs";
import { DURATIONS, KEEP_MAX_DEPOSIT, KEEP_MIN_MINUTES, SETTLE_RULE, candleLinks, clampForm, keeperPlan } from "./launchrun.mjs";
import { candleChart, candleLink, fitOpen, openFor } from "./candles.mjs";
import { chartCard } from "./launchchart.mjs";
import { ERROR_COPY, FIRST_TRADE_CAP, slippageMessage } from "./trade.mjs";
import { tradeWindow } from "./launchtrade.mjs";

const fmt = (n, d = 2) => Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const usd = (n) => `$${fmt(n)}`;
const num = (text) => h("span", { class: "px-n", "data-num": "" }, text);
const stat = (head, text, label, big = false) => h("div", { class: "px-c", "data-label": label }, h("span", { class: "label" }, head), h("br"), h(big ? "b" : "span", { class: big ? "px-big" : "" }, num(text)), chip(label));
const line = (label, text, label2) => h("p", { class: "px-c", "data-label": label2 }, text, " ", chip(label2));
const busyClick = (fn) => async (e) => {
  const b = e.currentTarget;
  b.setAttribute("aria-busy", "true");
  b.disabled = true;
  try { await fn(); } finally { b.removeAttribute("aria-busy"); b.disabled = false; }
};
const hhmm = (iso) => String(iso).slice(11, 16);
const link = (href, text) => h("a", { href, target: "_blank", rel: "noopener" }, text);
const utcT = (ms) => new Date(ms).toISOString().slice(11, 19);

const KINDS = {
  creating: { word: "LAUNCHING", status: "Creating your market on devnet. Your burner signs one transaction." },
  launched: { word: "LAUNCHED", status: (r) => `Re-pricing off. The price moves only with trades. Settles at ${endHm(r)} UTC.` },
  repricing: { word: "RE-PRICING", status: () => "Re-pricing is on. Trades when the gap beats your min edge, never in the last 10 minutes." },
  hold: { word: "HOLD", status: (r) => `Re-pricing on hold. ${r.controls.statusReason.replace(/^Holding: /, "")}` },
  dryrun: { word: "DRY RUN", status: () => "Dry run. Nothing is sent. This pool is on paper." },
  "dry-ended": { word: "DRY RUN", status: () => "Dry run ended. Nothing was sent." },
  stopped: { word: "STOPPED", status: (r) => `Re-pricing stopped by you. Settles at ${endHm(r)} UTC.` },
  losslimit: { word: "LOSS LIMIT", status: (r) => `Re-pricing stopped at your loss limit. Settles at ${endHm(r)} UTC.` },
  settling: { word: "SETTLING", status: (r) => settlingText(r) },
  settled: { word: (r) => r.settlement.outcome, status: (r) => `Final at ${endHm(r)} UTC. Resolved ${r.settlement.outcome} by you, the creator.` },
  "settled-held": { word: "HELD", status: () => "Held. Sources disagree. Nobody resolved the market." },
  failed: { word: "FAILED", status: (r) => failText(r) },
};
const endHm = (r) => endMinute(r.endTs);

function settlingText(r) {
  const s = r.settlement;
  if (s && s.status === "pending" && s.attempts > 0) return `${s.lastHeld || "Waiting for both 1-minute candles."} Trying again in a minute.`;
  if (r.phase === "resolving") return "Both closes agree. Your burner is signing the resolve transaction.";
  if (r.phase === "claiming") return "Resolved. Your burner is claiming the pool back.";
  return "Waiting for the 1-minute candle at market close. This tab or your next visit will settle it.";
}
function failText(r) {
  const why = { sol: "Burner wallet has too little SOL for fees (needs about 0.03 SOL).", usdc: "Burner wallet has too little mUSDC for the deposit.", failed: "The transaction did not confirm on devnet. Nothing was resent.", rpc: "The network did not answer after several tries." }[r.error] || "The run stopped.";
  return `${why} ${r.pda ? "Your market is still on devnet." : "No market was created."}`;
}

function wordTiles(word, size = "m") {
  return h("span", { class: `flap ${size}`, role: "img", "aria-label": word }, [...word].map((c) => h("span", { class: "tile", "aria-hidden": "true" }, c === " " ? " " : c)));
}

const BURNER_NOTE = "A burner is a temporary wallet kept in this browser. mUSDC is free devnet test money with no real value.";

function walletCard(s, a, retry = false) {
  const w = s.wallet;
  const kids = [h("h2", { class: "px-step-h" }, h("span", { class: "px-step-n" }, "1"), "Get free devnet test funds")];
  if (w.status === "ready" || (w.status === "error" && w.address)) {
    kids.push(
      h("p", { class: "px-c" }, h("span", { class: "label" }, "Address"), " ", w.address ? link(solscanAccount(w.address), `${shortKey(w.address)} ↗`) : ""),
      w.lamports === null ? h("p", { class: "small" }, "Reading the balance…") : h("div", { class: "px-parts" }, stat("SOL", (w.lamports / 1e9).toFixed(3), "Devnet"), stat("mUSDC", (w.usdc / 1e6).toFixed(1), "Devnet")),
    );
  }
  if (w.status === "error") {
    const msg = w.error === "sponsor" ? ["The test-token airdrop is empty or busy. Get devnet SOL at ", link("https://faucet.solana.com", "faucet.solana.com"), " and paste your address."]
      : w.error === "faucet" ? [ERROR_COPY.faucet]
      : w.error === "topup" ? [ERROR_COPY.topup]
      : w.error === "busy" ? [ERROR_COPY.busy]
      : ["The network did not answer. Try again."];
    kids.push(h("p", { class: "px-error", role: "alert" }, h("span", {}, ...msg)));
    if (w.address) kids.push(h("p", { class: "mono small", id: "wallet-address" }, w.address), h("button", { class: "btn ghost", type: "button", id: "wallet-copy", onclick: () => a.copy(w.address) }, "Copy address"));
    kids.push(h("button", { class: "btn ghost", type: "button", id: "wallet-btn", onclick: a.getWallet }, "Check balance again"));
  } else if (w.status === "ready") {
    if (w.notice) kids.push(h("p", { class: "small", id: "wallet-topup-note" }, w.notice));
    kids.push(h("p", { class: "small" }, `${BURNER_NOTE} Mercatrix airdropped 0.05 devnet SOL for fees and 5 test mUSDC for your deposit.`),
      h("button", { class: "btn ghost", type: "button", id: "wallet-save", onclick: a.saveKey }, "Save wallet key"),
      retry ? h("button", { class: "btn ghost", type: "button", id: "wallet-btn", onclick: a.getWallet }, "Check balance and top up") : null);
  } else {
    kids.push(h("p", { class: "small" }, `${BURNER_NOTE} Mercatrix airdrops 0.05 devnet SOL for fees and 5 test mUSDC for your pool.`),
      h("button", { class: "btn primary", type: "button", id: "wallet-btn", disabled: w.status === "asking" || null, onclick: a.getWallet }, w.status === "asking" ? "Asking for the airdrop…" : "Get free devnet test funds"));
  }
  return h("section", { class: "px-step-card", id: "step-wallet" }, ...kids);
}

function field(id, label, value, unit, attrs, onchange, locked) {
  return h("label", { class: "px-field", for: id }, h("span", { class: "label" }, label),
    h("span", { class: "px-input" }, h("input", { id, value, inputmode: "decimal", ...attrs, disabled: locked || null, onchange: (e) => onchange(e.target.value, e.target) }), h("span", { class: "unit" }, unit)));
}

let asked = 0;
const grouped = (t) => Number(t).toLocaleString("en-US");
function briers() {
  const H = BACKTEST.horizons;
  const part = (m, i) => [num(H[m].ewma.text), ` (${m} min, `, num(grouped(H[m].events.text)), i === 0 ? " events)" : ")", i < 2 ? ", " : " "];
  return h("p", { class: "small px-c", id: "dur-brier", "data-label": "Backtest" }, "Backtested fair price. Brier score, lower is better: ", ...[7, 30, 60].flatMap(part), "vs ", num(H[7].fifty.text), " for a 50% guess. ", chip("Backtest"));
}
function durationPick(f, a, locked) {
  return h("div", { class: "px-field", id: "f-duration", role: "radiogroup", "aria-label": "Market length" }, h("span", { class: "label" }, "Length"),
    DURATIONS.map((m) => h("span", { class: "px-durwrap" },
      h("button", { type: "button", class: "px-dur", id: `dur-${m}`, role: "radio", "aria-checked": String(f.minutes === m), disabled: locked || null, onclick: () => { asked = Number(f.deposit); a.setForm({ minutes: m }); } }, `${m} min`, chip("Backtest")))),
    briers(),
    h("p", { class: "small", id: "dur-limit" }, HORIZON_LIMIT, " ", h("a", { class: "small px-durlink", id: "dur-src", href: HORIZON_SOURCE_URL, target: "_blank", rel: "noopener" }, "Source: backtest ↗")));
}

function fairCard(s) {
  const p = s.preview && { ...s.preview, strike: s.form.strike, minutes: s.form.minutes };
  const head = "Fair price from BTC spot and EWMA (recent volatility)";
  if (!p || p.F === undefined) return h("div", { class: "px-fairbox", id: "fair-card" }, h("p", { class: "label" }, head), h("p", { class: "px-empty", role: "status" }, p && p.reason ? p.reason : "Reading BTC prices from Coinbase and Kraken…"));
  const lo = Math.max(0, p.F - p.u);
  const hi = Math.min(1, p.F + p.u);
  const spots = p.spots || [];
  const cb = spots.find((x) => x.source === "coinbase");
  const kr = spots.find((x) => x.source === "kraken");
  const mid = spots.length === 2 ? (cb.price + kr.price) / 2 : null;
  const b = BACKTEST;
  const loP = lo * 100, hiP = hi * 100;
  let aLo = Math.max(0, Math.floor((loP - 5) / 10) * 10), aHi = Math.min(100, Math.ceil((hiP + 5) / 10) * 10);
  while (aHi - aLo < 30) { if (aLo > 0) aLo -= 10; if (aHi - aLo < 30 && aHi < 100) aHi += 10; }
  const at = (v) => `${(((v - aLo) / (aHi - aLo)) * 100).toFixed(2)}%`;
  const ticks = []; for (let v = aLo; v <= aHi; v += 10) ticks.push(v);
  const trow = (k, ...v) => h("div", { class: "px-frow" }, h("span", { class: "small" }, k), h("div", { class: "px-c", "data-label": "Live" }, ...v));
  return h("div", { class: "px-fairbox", id: "fair-card" },
    h("p", { class: "label" }, head),
    h("div", { class: "px-fairrow" }, h("div", { class: "px-c", "data-label": "Live" }, h("b", { class: "px-fair px-huge" }, num(pct(p.F))), " YES ", chip("Live")),
      h("div", { class: "px-bandbox px-c", "data-label": "Live" },
        h("p", {}, p.u < 0.001 ? [h("b", {}, num("under 0.1 pts")), " uncertainty band at launch"] : [h("b", {}, num(`${loP.toFixed(1)} to ${hiP.toFixed(1)}%`)), " (±", num(`${(p.u * 100).toFixed(1)}`), " pts) uncertainty band at launch"], " ", chip("Live")),
        h("div", { class: "px-band-bar", role: "img", "aria-label": `Uncertainty band ${loP.toFixed(1)} to ${hiP.toFixed(1)} percent` }, h("i", { class: "band", style: `left:${at(loP)};width:calc(${at(hiP)} - ${at(loP)})` }), h("i", { class: "tick", style: `left:${at(p.F * 100)}` })),
        h("div", { class: "px-band-ax" }, ticks.map((v) => h("span", { style: `left:${at(v)}` }, `${v}%`))),
        h("p", { class: "small" }, "The keeper widens the band when prices get stale."))),
    h("div", { class: "px-ftable" },
      mid !== null ? trow("BTC, two exchanges", num(usd(mid)), ` mean of Coinbase `, num(usd(cb.price)), " and Kraken ", num(usd(kr.price)), " ", chip("Live")) : null,
      trow("Recent volatility", num(pct(p.sigma)), " a year, from 1-minute closes ", chip("Live")),
      h("div", { class: "px-frow" }, h("span", { class: "small" }, "Strike, time"), h("div", {}, `${usd(p.strike)}, ${p.minutes} min · ends ${utcT(p.endMs).slice(0, 5)} UTC`))),
    p.reason ? h("p", { class: "px-error", role: "status" }, `${p.reason} Launch waits.`) : h("p", {}, h("b", {}, "The pool opens at this price.")));
}

function marketCard(s, a) {
  const locked = false;
  const f = s.form;
  const lim = f.limits;
  const plan = keeperPlan(f, s.wallet.usdc);
  const canKeep = f.minutes >= KEEP_MIN_MINUTES;
  return h("section", { class: "px-step-card", id: "step-market" },
    h("h2", { class: "px-step-h" }, h("span", { class: "px-step-n" }, "2"), "Set your market"),
    h("p", { class: "small" }, "BTC above the strike at the end time"),
    h("div", { class: "px-mrow" },
      h("div", { class: "px-fields" },
        field("f-strike", "Strike", f.strike || "", "USD", {}, (v) => a.setForm({ strike: v }), locked),
        durationPick(f, a, locked),
        field("f-deposit", "Deposit", f.deposit, "mUSDC", {}, (v, input) => { asked = Number(v); const c = clampForm({ ...f, deposit: v }).deposit; if (input && Number.isFinite(c) && Number(input.value) !== c) input.value = c; a.setForm({ deposit: v }); }, locked),
        f.keep && asked > KEEP_MAX_DEPOSIT ? h("p", { class: "small", id: "deposit-cap" }, `Capped at ${KEEP_MAX_DEPOSIT} mUSDC while keeping is on.`) : null,
        h("p", { class: "small" }, `Deposit 1 to ${f.keep ? KEEP_MAX_DEPOSIT : s.maxDeposit} mUSDC. A new burner holds 5.`),
        f.keep ? h("p", { class: "small", id: "budget-split" }, `Deposit ${fmt(f.deposit, 0)} mUSDC · keeper budget ${fmt(plan.budget, 0)} mUSDC`) : null),
      h("div", { class: "px-keep" },
        h("button", { class: "px-switch", type: "button", id: "keep-switch", role: "switch", "aria-checked": String(f.keep), disabled: locked || !canKeep || null, onclick: () => { if (!canKeep) return; asked = Number(f.deposit); a.setForm({ keep: !f.keep }); } }, h("span", { class: "knob" }), h("b", {}, "Keep the price after launch"), h("span", { class: "tag" }, f.keep ? "ON" : "OFF")),
        h("p", { class: "small", id: "keep-note" }, canKeep ? "Only helps when casual bets outnumber fast informed traders. Off by default. Keep this tab open. Never re-prices in the last 10 minutes." : "Only helps when casual bets outnumber fast informed traders. Off by default. Not available on 7-minute markets because the keeper stops 10 minutes before close."),
        f.keep ? h("div", { class: "px-limits-in", id: "keep-limits" }, h("p", { class: "label" }, "Re-pricing limits"),
          field("l-trade", "Max trade", lim.maxTrade, "mUSDC", {}, (v) => a.setForm({ limits: { maxTrade: Number(v) || 1 } }), locked),
          field("l-loss", "Max loss", lim.maxLoss, "mUSDC", {}, (v) => a.setForm({ limits: { maxLoss: Number(v) || 2 } }), locked),
          field("l-edge", "Min edge", lim.minEdge, "prob.", {}, (v) => a.setForm({ limits: { minEdge: Number(v) || 0.01 } }), locked),
          h("p", { class: "small", id: "keep-cap" }, `Keeper max trade ${fmt(plan.maxTrade, 2)} mUSDC · max loss ${fmt(plan.maxLoss, 2)} mUSDC (set from the ${fmt(plan.budget, 0)} mUSDC budget).`)) : null)),
    fairCard(s));
}

function launchCard(s, a) {
  const w = s.wallet;
  const waiting = !s.preview || s.preview.F === undefined || !s.preview.ok;
  const busy = s.run && !["failed", "dry-ended", "done", "held"].includes(s.run.phase);
  const off = Boolean(busy);
  const kids = [h("h2", { class: "px-step-h" }, h("span", { class: "px-step-n" }, "3"), "Launch it"),
    h("div", { class: "px-btns" },
      h("button", { class: `btn ${off || w.status !== "ready" || waiting ? "ghost" : "primary"}`, type: "button", id: "launch-btn", "aria-disabled": String(off || w.status !== "ready" || waiting), onclick: () => !(off || w.status !== "ready" || waiting) && a.launch() }, "Launch"),
      h("button", { class: "btn ghost", type: "button", id: "dry-btn", "aria-disabled": String(off || waiting), onclick: () => !(off || waiting) && a.dry() }, "Dry run")),
    h("p", { class: "small" }, h("b", {}, "Launch"), " opens your pool on devnet at fair price. ", h("b", {}, "Dry run"), " simulates it and sends nothing. Settlement runs at close either way."),
    h("p", { class: "small" }, "Launch waits while price data is bad or stale."),
    s.notice ? h("p", { class: "small", id: "launch-notice", role: "status" }, s.notice) : null,
    w.status !== "ready" && !s.run ? h("p", { class: "small", id: "need-wallet" }, "Get a wallet first (step 1).") : null,
    h("div", { class: "px-note" }, h("b", {}, "Keep this tab open."), " Your market and burner stay in this browser. If you close it, settlement and claiming resume when you return.")];
  return h("section", { class: "px-step-card", id: "step-launch" }, ...kids);
}

function terminalCard(a) {
  const cmd = "git clone https://github.com/degencodebeast/mercatrix-pmamm && cd mercatrix-pmamm/keeper && npm ci && node src/cli.cjs create --asset BTC --strike 48000 --minutes 60 --deposit 200 --keypair <your devnet keypair> --dry-run";
  return h("section", { class: "px-step-card px-terminal", id: "terminal" }, h("details", { class: "px-fold", id: "terminal-fold" }, h("summary", {}, "Run from your terminal (devnet CLI)"),
    h("div", { class: "px-trow" }, h("p", { class: "small" }, "Devnet only. Run from the repo. This dry run sends nothing; drop --dry-run to launch."), h("button", { class: "btn ghost", type: "button", onclick: () => a.copy(cmd) }, "Copy")), h("pre", { class: "mono" }, cmd)));
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const dayOf = (endTs) => { const d = new Date(endTs * 1000); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`; };

function countdown(sec) {
  const m = String(Math.floor(sec / 60)).padStart(2, "0"), x = String(sec % 60).padStart(2, "0");
  return h("span", { class: "flap m px-cd", role: "img", "aria-label": `${m} minutes ${x} seconds` }, [...`${m}:${x}`].map((c) => h("span", { class: c === ":" ? "px-colon" : "tile", "aria-hidden": "true" }, c)));
}

function stripOf(r) {
  const k = KINDS[r.kind];
  const word = typeof k.word === "function" ? k.word(r) : k.word;
  const ended = ["settled", "settled-held"].includes(r.kind);
  const noClock = ["failed", "dry-ended", "creating"].includes(r.kind);
  const title = `${r.question.replace("?", "")}, ${dayOf(r.endTs)}`;
  return h("div", { class: "px-strip px-lhead", id: "run-strip", "data-kind": r.kind },
    wordTiles(word),
    h("div", { class: "px-lmain" }, h("p", { class: "label" }, "Your market"), h("p", { class: "px-q" }, title, r.pda ? [" · ", h("a", { class: "mono small", href: solscanAccount(r.pda), target: "_blank", rel: "noopener" }, `market ${shortKey(r.pda)} ↗`)] : r.mode === "dry-run" ? " · market not created (dry run)" : "")),
    noClock ? null : h("div", { class: "px-ends", id: "ends-in" }, h("span", { class: "label" }, ended ? "Outcome" : "Ends in"),
      ended ? wordTiles(r.kind === "settled" ? r.settlement.outcome : "HELD") : countdown(r.secondsLeft ?? 0), r.mode === "dry-run" ? chip("Not sent") : chip(ended ? "Devnet" : "Live")));
}

function keepBar(r, a) {
  if (!r.pda || ["settled", "settled-held", "failed", "dry-ended"].includes(r.kind)) return null;
  return h("p", { class: "px-keepbar", id: "keep-bar", role: "note" }, h("b", {}, "Keep this tab open."),
    h("span", {}, " Your market and burner stay in this browser. Reopen this tab anytime to finish settlement and claiming. Market ", h("code", {}, r.pda)),
    h("button", { class: "btn ghost", type: "button", onclick: () => a.copy(r.pda) }, "Copy"));
}

const bigStat = (head, text, label, sub) => h("div", { class: "px-c px-st", "data-label": label }, h("span", { class: "label" }, head), h("b", { class: "px-stat" }, num(text)), sub ? h("span", { class: "small" }, sub) : null, chip(label));

function resultBlock(head, result, deposit, note, digits) {
  const frac = result < 0 ? Math.min(1, -result / deposit) : 0;
  const abs = Math.abs(result).toFixed(digits);
  return h("div", { class: "px-res px-c", "data-label": "Devnet" }, h("div", { class: "px-reshead" }, h("span", { class: "label" }, head), chip("Devnet")),
    h("p", { class: "px-resnum" }, num(`${result < 0 ? "−" : "+"}${abs}`), " ", h("span", { class: "unit" }, "mUSDC")),
    h("div", { class: "px-lossbar", role: "img", "aria-label": `${abs} of ${deposit} mUSDC` }, h("i", { style: `width:${(frac * 100).toFixed(1)}%` })),
    h("p", { class: "small" }, note));
}

function poolCard(r) {
  const dry = r.mode === "dry-run";
  const lab = dry ? "NOT SENT" : "Devnet";
  const fairF = r.fair.F;
  const title = dry ? "Your pool, on paper" : "Your pool";
  const sub = dry ? `Would launch at fair, ${pct(r.seedBps / 10_000)}, with ${r.deposit} mUSDC. Nothing sent.` : `Launched at fair, ${pct(r.seedBps / 10_000)}, with ${r.deposit} mUSDC. ${r.keep ? "Re-pricing on." : "Re-pricing off."}`;
  const result = r.creatorResult;
  const known = result !== null && result !== undefined;
  const live = !known && r.mode === "live" && typeof r.liveResult === "number";
  const resolved = Boolean(r.settlement && r.settlement.status === "resolved");
  const k = KINDS[r.kind];
  const status = typeof k.status === "function" ? k.status(r) : k.status;
  return h("section", { class: "px-card px-pool", id: "pool-card" },
    h("div", {}, h("h3", {}, title), h("p", { class: "small" }, sub)),
    known ? resultBlock("Creator result, final", result, r.deposit, `${result < 0 ? `${Math.abs(result).toFixed(2)} of your` : `Up ${result.toFixed(2)} mUSDC on your`} ${r.deposit} mUSDC deposit. The claim returned the pool's value to your burner.`, 2)
      : live ? resultBlock("Creator result, marked to fair", r.liveResult, r.deposit, r.liveResult < 0 ? `${Math.abs(r.liveResult).toFixed(1)} of your ${r.deposit} mUSDC deposit` : `Up ${r.liveResult.toFixed(1)} mUSDC on your ${r.deposit} mUSDC deposit`, 1) : null,
    h("div", { class: "px-parts" }, resolved
      ? [bigStat("Pool, close", pct(r.poolPrice), lab), bigStat("Outcome", r.settlement.outcome, "Devnet")]
      : [bigStat("Pool", pct(r.poolPrice), lab), bigStat("Fair", pct(fairF), "Live", `±${((r.fair.u || 0) * 100).toFixed(1)} pts · recent volatility, 2 exchanges`), bigStat("Gap", `${(Math.abs(r.poolPrice - fairF) * 100).toFixed(1)} pts`, "Live")]),
    h("p", { class: "small px-pstatus", id: "pool-status" }, status));
}

function tradeErr(e) {
  if (e.kind === "slippage") return slippageMessage(e);
  if (e.kind === "sponsor") return "The airdrop that funds the second burner is empty or busy. Try again later.";
  return ERROR_COPY[e.kind] || ERROR_COPY.failed;
}

function tradeCard(r, s, a) {
  const win = tradeWindow(r);
  if (win === "none" && r.mode !== "dry-run") return null;
  const { side, trade } = s.trade;
  const running = trade && trade.status === "running";
  const sides = h("div", { class: "px-sides", role: "group", "aria-label": "Side to buy" }, ["YES", "NO"].map((x) =>
    h("button", { class: "btn ghost", type: "button", "aria-pressed": String(side === x), disabled: running || null, onclick: () => a.tradeSide(x) }, `Buy ${x}`)));
  const body = r.mode === "dry-run" ? h("p", { class: "px-tclosed" }, "No market to trade in a dry run.")
    : win === "closed" ? h("p", { class: "px-tclosed" }, `Trading closed at ${endMinute(r.endTs)} UTC.`)
    : [h("div", { class: "px-trow2" }, sides, h("span", {}, "Size ", h("b", {}, usdc(FIRST_TRADE_CAP)))),
      win === "paused" ? h("p", { class: "small" }, "Trading is paused with under 2 minutes left.") : null,
      h("button", { class: "btn primary", type: "button", id: "trade-btn", "aria-busy": running ? "true" : null, "aria-disabled": String(win !== "open" || Boolean(running)), onclick: () => a.trade(r) }, running ? "Sending…" : "Trade this market")];
  const d = trade && trade.status === "done" ? trade.done : null;
  const receipt = win === "closed" || r.mode === "dry-run" ? null : d ? h("div", { class: "px-receipt", id: "trade-receipt", role: "status" },
    h("div", { class: "px-reshead" }, h("span", { class: "label" }, `YOUR TRADE · ${utcT(trade.doneAtMs)} UTC`), chip("Devnet")),
    h("b", {}, `Bought ${d.side} for ${usdc(d.usdc)} in your pool.`),
    h("span", {}, d.after === null || d.after === undefined ? "Pool price updates on the next read. " : `Pool ${d.before === null || d.before === undefined ? "" : `${pct(d.before)} → `}${pct(d.after)} · `, d.signature ? link(solscanTx(d.signature), `tx ${shortKey(d.signature)}, Solscan ↗`) : null),
    h("span", { class: "small" }, r.keep && !["stopped", "losslimit"].includes(r.kind) ? "Re-pricing checks the new gap at its next step." : "Re-pricing is not running, so the pool keeps this price until the next trade."))
    : trade && trade.status === "failed" ? h("p", { class: "px-error", role: "alert", id: "trade-error" }, tradeErr(trade.error)) : null;
  return h("section", { class: "px-card px-trade", id: "trade-card" },
    h("div", { class: "px-chead" }, h("h3", {}, "Trade this market"), h("span", { class: "small" }, "your own live market")),
    h("p", {}, "Trades from a second burner so your order hits the pool like any other trader's."),
    body, receipt);
}

function guardCard(r, s) {
  const lim = r.form.limits;
  const rows = [["Re-pricing", r.mode === "dry-run" ? "on, dry run" : r.kind === "stopped" ? "stopped" : r.keep ? "on" : "off"]];
  if (r.keep) rows.push(["Max trade", `${lim.maxTrade} mUSDC`], ["Max loss", `${lim.maxLoss} mUSDC`], ["Min edge", `${(lim.minEdge * 100).toFixed(1)} pts`]);
  rows.push(["Stale price limit", "10 s"], ["Sources must agree within", "0.2%"], ["Breaker resets after", "3 clean checks"], ["Deposit", `${r.deposit} mUSDC`]);
  return h("section", { class: "px-card", id: "guard-card" }, h("h3", {}, "Guard and limits"), h("p", { class: "small px-aside" }, "set at start · read-only"),
    h("dl", { class: "px-dl" }, rows.flatMap(([k, v]) => [h("dt", {}, k), h("dd", {}, v)])),
    r.keep ? h("p", { class: "small" }, `No re-pricing in the last 10 minutes.${r.form.minutes < 30 ? ` A ${r.form.minutes}-minute market never re-prices.` : ""}`) : null,
    s.wallet && s.wallet.address ? h("p", { class: "small", id: "creator-wallet" }, "Creator wallet ", h("a", { class: "mono", href: solscanAccount(s.wallet.address), target: "_blank", rel: "noopener" }, shortKey(s.wallet.address)), s.wallet.usdc !== null && s.wallet.usdc !== undefined ? ` · ${(s.wallet.usdc / 1e6).toFixed(1)} mUSDC left after the ${r.deposit} mUSDC deposit` : "") : null);
}

const ACT_WORD = { Launch: "LAUNCHED", Trade: "TRADE", Hold: "HOLD", Skip: "SKIP", "Dry run: Skip": "DRY RUN" };

function lastAction(r, a) {
  const act = r.lastAction;
  const stopBtn = (r.keep && !["settled", "settled-held", "stopped", "losslimit", "failed", "settling", "dry-ended"].includes(r.kind)) || r.kind === "dryrun";
  const dry = r.mode === "dry-run";
  const lab = dry ? "NOT SENT" : "Devnet";
  return h("section", { class: "px-last", id: "last-action" },
    h("div", { class: "px-lrow" },
      h("div", {}, h("p", { class: "label" }, dry ? "Last decision" : "Last action"), act ? h("p", { class: "px-lat" }, `${utcT(Date.parse(act.at))} UTC`) : null),
      act ? wordTiles(ACT_WORD[act.kind] || String(act.kind).toUpperCase().slice(0, 9)) : h("span"),
      act ? h("p", { class: "px-c px-lsay", "data-label": lab }, h("b", {}, act.reason), " ", act.signature ? link(solscanTx(act.signature), `tx ${shortKey(act.signature)}, Solscan ↗`) : null) : h("p", {}, "Waiting for the next check."),
      act ? chip(dry ? "Not sent" : "Devnet") : null),
    r.error ? h("p", { class: "px-error", role: "status" }, "Last step failed. Retrying. ", r.fails >= 3 ? "The network may be slow." : "") : null,
    stopBtn ? h("p", {}, h("button", { class: "btn ghost", type: "button", id: "stop-btn", onclick: busyClick(a.stop) }, "Stop"), " ", dry ? "Ends the dry run." : `Stops re-pricing. Settlement still runs at ${endHm(r)} UTC.`) : null);
}

function dryBar() {
  return h("p", { class: "px-banner stale", id: "dry-bar", role: "status" }, h("b", {}, "DRY RUN"), " · Nothing goes on chain. No market, pool, or trade is sent. Lines marked NOT SENT stay on paper, with keeping simulated on.");
}

const cell = (label, kids) => h("div", { class: "px-c", "data-label": label }, kids, " ", chip(label));
const drow = (k, v, sub) => h("div", { class: "px-drow" }, h("span", { class: "small" }, k), h("div", {}, v, sub ? h("p", { class: "small" }, sub) : null));

function evidence(r) {
  const s = r.settlement;
  if (!s || !s.closes) return null;
  const c = s.closes;
  const held = s.status === "held";
  const both = c.coinbase && c.kraken;
  const resolved = s.status === "resolved";
  const label = held ? "LIVE" : "DEVNET";
  const cl = candleLinks(s.startMs ?? 0);
  const win = s.startMs ? `${utcT(s.startMs).slice(0, 5)}:00 to ${utcT(s.startMs + 60_000).slice(0, 5)}:00 UTC` : "";
  const above = s.outcome === "YES";
  const lines = held || !resolved ? s.heldReason || ""
    : `The 1-minute closes were ${usd(c.coinbase.close)} on Coinbase and ${usd(c.kraken.close)} on Kraken, ${(s.diff * 100).toFixed(3)}% apart. The mean, ${usd(s.mean)}, is ${above ? "at or above" : "below"} the ${usd(r.strike)} strike. The market resolves ${s.outcome}.`;
  const passed = (ok) => (ok ? "passed" : "failed");
  const steps = [["1 Coinbase close", c.coinbase ? usd(c.coinbase.close) : "not found", c.coinbase ? "passed" : "missing", "code"], ["2 Kraken close", c.kraken ? usd(c.kraken.close) : "not found", c.kraken ? "passed" : "missing", "code"],
    ["3 Within 0.2%", both ? `${(Math.abs(c.coinbase.close / c.kraken.close - 1) * 100).toFixed(3)}% apart` : "n/a", both ? passed(s.diff <= 0.002) : "n/a", "code"],
    ["4 Close vs strike", resolved ? `mean ${above ? "at or above" : "below"} ${usd(r.strike)}` : "not decided", resolved ? "passed" : "n/a", "code"],
    ["5 Resolve", resolved ? `${s.outcome}, signed` : "not resolved", resolved && r.resolveSignature ? "passed" : resolved ? "pending" : "n/a", "you"]];
  const at = s.atMs ? `${utcT(s.atMs)} UTC` : "";
  const day = `${r.question.replace("?", "")}, ${dayOf(r.endTs)}`;
  return h("section", { class: "px-ev px-settle", id: "settlement" },
    h("h2", {}, "Settlement evidence"),
    h("div", { class: "px-setcard" },
      h("div", { class: "px-sethead" },
        wordTiles(held ? "HELD" : s.outcome || "-", "s"),
        h("div", { class: "px-setmid" }, h("p", { class: "label" }, "SETTLEMENT EVIDENCE · 1-MINUTE CANDLE CLOSES · DEVNET"), h("p", { class: "px-settitle" }, day),
          h("p", { class: "px-banner-big", id: "resolver" }, held ? "Held. Sources disagree." : "Resolved by you, the creator")),
        h("div", { class: "px-setbig" }, h("b", {}, held ? "HELD" : s.outcome), at ? h("span", {}, at) : null)),
      h("div", { class: "px-setbody" },
        h("p", { class: "px-lead", id: "settle-text" }, lines),
        h("div", { class: "px-stepsh" }, h("span", { class: "label" }, "STEPS"), h("span", { class: "small" }, "Fixed checks run in this tab. Your burner signs the resolve.")),
        h("ol", { class: "px-chk" }, steps.map(([tt, v, st, who]) => h("li", {}, h("span", { class: "small" }, tt), h("b", {}, v), h("span", { class: "small" }, st === "passed" ? "✓ passed" : st), h("span", { class: "px-who" }, who)))),
        h("p", { class: "label px-rl" }, `BOTH EXCHANGES, CANDLE ${win}`),
        h("div", { class: "px-drows" },
          drow("Coinbase BTC-USD, 1-minute close", cell("Live", c.coinbase ? [num(usd(c.coinbase.close))] : "not found"), c.coinbase ? [`candle ${win} `, candleLink(cl.coinbase)] : null),
          drow("Kraken XBT/USD, 1-minute close", cell("Live", c.kraken ? [num(usd(c.kraken.close))] : "not found"), c.kraken ? [`candle ${win} `, candleLink(cl.kraken), ` first row, time ${cl.time}`] : null),
          both ? drow("Difference", cell("Live", [num(`${(Math.abs(c.coinbase.close / c.kraken.close - 1) * 100).toFixed(3)}%`)]), "limit 0.2%") : null,
          drow("Strike", cell("Live", [num(usd(r.strike))]))),
        both ? candleChart({ strike: r.strike, title: `Both 1-minute candles, ${win}. Body: open to close (green up, red down), line: low to high, dashed: strike.`,
          candles: [["Coinbase", c.coinbase], ["Kraken", c.kraken]].map(([label, x]) => ({ label, low: x.low, high: x.high, open: x.open ?? fitOpen(openFor(label.toLowerCase(), s.startMs), x), close: x.close })) }) : null,
        h("p", { class: "small" }, "Each candle link opens the exchange's public data for that minute. Time is in Unix seconds. Coinbase rows are [time, low, high, open, close, volume]; Kraken rows are [time, open, high, low, close, ...]. Kraken keeps only the last 12 hours of 1-minute candles, so after that its link shows newer rows; the Coinbase link keeps working."),
        h("p", { class: "label px-rl" }, "RULE"),
        h("ul", { class: "px-rule" }, [["Both closes found", both ? "yes" : "no"], ["Closes differ by 0.2% or less", both ? `${(s.diff * 100).toFixed(3)}%` : "n/a"], ["Otherwise held because sources disagree", held ? "applies" : "not needed"]].map(([k, v]) => h("li", {}, h("span", {}, k), h("span", { class: "small" }, v)))),
        h("p", { class: "small" }, SETTLE_RULE),
        h("p", { class: "small", id: "settle-kalshi" }, "Like Kalshi's BTC markets, this settles from more than one exchange at close and waits for the data instead of guessing. Kalshi averages a multi-exchange index over the last 60 seconds. This tab uses Coinbase and Kraken 1-minute closes. ", link("https://assets.kalshi.com/contract_terms/BTC.pdf", "Kalshi BTC rules ↗")),
        resolved ? h("div", { class: "px-drows" }, drow("Outcome", h("b", {}, s.outcome), `BTC ended ${above ? "at or above" : "below"} ${usd(r.strike)}`), drow("Resolved by", h("b", {}, "you, the creator"), `Your burner signed the resolve transaction${at ? ` at ${at}` : ""}.`)) : null,
        resolved && r.resolveSignature ? [h("p", { class: "label px-rl" }, "ON SOLANA DEVNET"), h("p", { class: "px-c", "data-label": label }, link(solscanTx(r.resolveSignature), `Resolve transaction ${shortKey(r.resolveSignature)}, Solscan ↗`), " signed by your burner. ", chip(label))] : null,
        r.claimSignatures && r.claimSignatures.length ? h("p", { class: "small", id: "claims" }, "Claim ", r.claimSignatures.flatMap((x) => [link(solscanTx(x), `${shortKey(x)} ↗`), " "])) : null,
        resolved ? h("p", {}, h("b", {}, "Resolved by you, the creator."), " Your burner signed this from public prices. It is not an oracle.") : null),
      h("div", { class: "px-setfoot" }, resolved && r.resolveSignature ? link(solscanTx(r.resolveSignature), `Resolve tx ${shortKey(r.resolveSignature)}, Solscan`) : h("span", {}, "No resolve transaction"), at ? h("span", {}, `${held ? "held" : "resolved"} ${at}`) : null, h("span", {}, "settled by this tab"), h("span", { class: "px-fr" }, label === "LIVE" ? "Live" : "Devnet"))));
}

function tradeLog(r) {
  if (!r.pda && !r.trades.length) return null;
  const rows = r.trades.map((t) => ({ at: t.at, who: t.by === "card" ? "Your second burner (Trade card)" : "Your re-pricing keeper", side: `BUY ${t.side}`, size: `${t.usdcIn.toFixed(2)} mUSDC · ${pct(t.priceBefore)} → ${pct(t.priceAfter)}`, sig: t.signature }));
  if (r.pda && r.createSignature) rows.push({ at: new Date(r.startMs).toISOString(), who: "Launch (you)", side: "LAUNCH", size: `${r.deposit} mUSDC deposit · opened at ${pct(r.seedBps / 10_000)}`, sig: r.createSignature });
  return h("section", { class: "px-ev px-tlog", id: "trade-log" },
    h("div", { class: "px-chead" }, h("h3", {}, "Trade log, your market"), h("p", { class: "small" }, "newest first · one line per devnet transaction")),
    h("div", { class: "px-scroll" }, h("table", { class: "t" }, h("thead", {}, h("tr", {}, ["Time", "Pool", "Who traded", "Side", "Size · price before → after", "Solscan"].map((x) => h("th", {}, x)))),
      h("tbody", {}, rows.map((t) => h("tr", {}, h("td", { class: "mono nw" }, hhmm(t.at) + ":" + String(t.at).slice(17, 19)), h("td", {}, h("b", {}, "Your pool")), h("td", {}, t.who), h("td", {}, wordTiles(t.side, "xs")),
        h("td", { class: "px-c", "data-label": "Devnet" }, num(t.size), " ", chip("Devnet")),
        h("td", { class: "mono nw" }, link(solscanTx(t.sig), `${shortKey(t.sig)} ↗`))))))),
    h("p", { class: "small" }, `Showing ${rows.length} of ${rows.length} lines.`));
}

function resultStrip(r) {
  const s = r.settlement;
  if (!s || !["resolved", "held"].includes(s.status) || !s.closes) return null;
  const c = s.closes;
  const held = s.status === "held";
  const txt = held ? s.heldReason : `1-minute closes were Coinbase ${usd(c.coinbase.close)} and Kraken ${usd(c.kraken.close)}, ${s.outcome === "YES" ? "above" : "below"} ${usd(r.strike)}. Resolved ${s.outcome} by you, the creator.${r.creatorResult != null ? ` Creator result was ${r.creatorResult < 0 ? "−" : "+"}${Math.abs(r.creatorResult).toFixed(2)} mUSDC on a ${r.deposit} mUSDC deposit.` : " Claiming the pool back."}`;
  return h("div", { class: "px-result-strip px-lrow", id: "result-strip" }, h("div", {}, h("p", { class: "label" }, "Result"), s.atMs ? h("p", { class: "px-lat" }, `${utcT(s.atMs)} UTC`) : null), wordTiles(held ? "HELD" : s.outcome), h("p", { class: "px-lsay" }, h("b", {}, txt)), h("span", { class: "px-chips" }, chip("Live"), " ", chip("Devnet")));
}

function newRun(a) {
  return h("p", {}, h("button", { class: "btn ghost", type: "button", id: "new-run", onclick: busyClick(a.reset) }, "Launch another market"));
}

const explainer = () => h("p", { class: "px-explain", id: "launch-explain" },
  h("b", {}, "The problem. "), "On pm-AMM, the creator funds the pool and settles the result. If it opens at a wrong price, traders buy the cheap side and the creator takes the loss. ", h("br", {}),
  h("b", {}, "What Mercatrix does. "), "It opens your pool at a fair BTC price, waits if the exchange feeds disagree or go stale, and settles from Coinbase and Kraken closes anyone can check. Everything here uses Solana devnet test money, and your wallet signs the outcome, not an oracle.");

export function renderLaunch(s, a) {
  if (s.run && s.run.kind) {
    const r = s.run;
    const done = ["settled", "settled-held", "failed", "dry-ended"].includes(r.kind);
    const retry = ["failed", "dry-ended"].includes(r.kind);
    return h("section", { class: "px-launch", id: "launch-root", "data-kind": r.kind },
      r.mode === "dry-run" ? [explainer(), dryBar()] : null,
      stripOf(r), keepBar(r, a),
      h("div", { class: "px-cards" }, poolCard(r), tradeCard(r, s, a), guardCard(r, s)),
      resultStrip(r) || lastAction(r, a), r.pda || r.mode === "dry-run" ? chartCard(r, s.nowMs) : null, evidence(r), tradeLog(r),
      done ? newRun(a) : null,
      retry ? [walletCard(s, a, true), h("div", { class: "px-cards" }, marketCard(s, a), launchCard(s, a)), terminalCard(a)] : null);
  }
  return h("section", { class: "px-launch", id: "launch-root", "data-kind": s.wallet.status === "error" ? "sponsor-error" : s.wallet.status === "ready" ? "wallet" : "setup" },
    explainer(),
    h("div", { class: "px-three" }, walletCard(s, a), marketCard(s, a), h("div", {}, launchCard(s, a), terminalCard(a))));
}
