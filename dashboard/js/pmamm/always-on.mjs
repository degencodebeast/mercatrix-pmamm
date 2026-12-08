import { h } from "../dom.mjs";
import { chip } from "./chip.mjs";
import { link, num, source } from "./evidence-ui.mjs";
import { solscanTx } from "./format.mjs";

// URL of the always-on keeper's record.json (keeper/scripts/always-on-cycle.cjs). Empty until the keeper is deployed.
export const ALWAYS_ON_URL = "https://mercatrix-solana.169.58.102.224.sslip.io/record";

const FRESH_MS = 2 * 3600_000;
const SHOWN = 5;
const SIG = /^[1-9A-HJ-NP-Za-km-z]{60,100}$/;
const p2 = (n) => String(n).padStart(2, "0");

export function ageText(ms) {
  const min = Math.floor(ms / 60_000);
  if (min < 120) return `${min} min`;
  if (min < 2880) return `${Math.floor(min / 60)} h`;
  return `${Math.floor(min / 1440)} d`;
}

export function alwaysOnModel(rec, nowMs) {
  const at = Date.parse(rec?.updatedAt);
  if (!rec || !Array.isArray(rec.markets) || !Number.isFinite(at)) return null;
  const markets = rec.markets.filter((m) => m !== null && typeof m === "object");
  const age = Math.max(0, nowMs - at);
  const d = new Date(at);
  const t = rec.totals ?? {};
  const count = (k, f) => (Number.isFinite(t[k]) ? t[k] : markets.filter(f).length);
  return {
    live: age < FRESH_MS,
    age: ageText(age),
    updated: `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())} UTC`,
    totals: { created: count("created", (m) => m.pda), settledOnTime: count("settledOnTime", (m) => m.settledOnTime), held: count("held", (m) => m.held && !m.skipped), skipped: count("skipped", (m) => m.skipped) },
    markets: markets.slice(-SHOWN).reverse(),
  };
}

function outcomeOf(m) {
  if (m.skipped) return `Skipped: ${String(m.heldReason ?? "no reason recorded")}`;
  if (m.held) return `Held: ${String(m.heldReason ?? "no reason recorded")}`;
  if (m.outcome) return `Resolved ${m.outcome}${m.settledOnTime ? ", on time" : ", late"}`;
  return "Open";
}

function marketRow(m) {
  const sigs = [["create", m.createSig], ["resolve", m.resolveSig]].filter(([, s]) => typeof s === "string" && SIG.test(s));
  return h("li", { class: "px-ao-row" },
    h("span", { class: "px-ao-q" }, m.question ?? "Market not created"),
    h("span", { class: "px-ao-o" }, outcomeOf(m)),
    h("span", { class: "px-ao-l" }, sigs.map(([k, s]) => link(solscanTx(s), `${k} tx, Solscan ↗`))));
}

export function alwaysOnBlock(rec, { url = ALWAYS_ON_URL, nowMs = Date.now(), failed = false } = {}) {
  const head = h("h2", {}, "Always-on keeper on devnet");
  if (!url) return h("section", { class: "px-ao", "aria-label": "Always-on keeper" }, head, h("p", { class: "px-empty", role: "status" }, "Starts after deploy"));
  const m = alwaysOnModel(rec, nowMs);
  if (!m) return h("section", { class: "px-ao", "aria-label": "Always-on keeper" }, head, h("p", { class: "px-empty", role: "status" }, failed || rec != null ? "The record could not be read." : "Loading the record…"));
  const label = m.live ? "Live on devnet" : "Stale";
  const t = m.totals;
  return h("section", { class: "px-ao px-c", "aria-label": "Always-on keeper", "data-label": label, "data-state": m.live ? "live" : "stale" },
    head,
    h("p", { class: "px-ao-t" }, chip(label), " ",
      num(t.created), t.created === 1 ? " hourly market created, " : " hourly markets created, ", num(t.settledOnTime), ` settled on time, `, num(t.held), " held", t.skipped > 0 ? `, ${t.skipped} skipped` : ""),
    h("p", { class: "small px-ao-u" }, `last updated ${m.updated}`, m.live ? "" : `, ${m.age} ago`),
    m.markets.length ? h("ul", { class: "px-ao-list" }, m.markets.map(marketRow)) : h("p", { class: "px-empty", role: "status" }, "No markets yet. The first one is created on the next hour."),
    source("Source: the keeper's record.json, written once an hour by a keeper with keeping off. A market counts as on time when the keeper's recorded resolve time is within 10 minutes after it ends."));
}
