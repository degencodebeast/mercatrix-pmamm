import { h } from "../dom.mjs";
import { chip } from "./chip.mjs";
import { dayLabel, flap, hms, link, money, num, source, tsHms } from "./evidence-ui.mjs";
import { LAST_RUN } from "./evidence-model.mjs";
import { candleChart, candleLink, candleLinks, candleStartFromUrl } from "./candles.mjs";

// The one candle the keeper checked: its single-candle link, and the row time to look for in the exchange data.
const candleRef = (x) => {
  const t = candleStartFromUrl(x.candle.url);
  if (t === null) return [candleLink(x.candle.url)];
  const l = candleLinks(t);
  return [candleLink(x.source === "kraken" ? l.kraken : l.coinbase), ` ${new Date(t).toISOString().slice(11, 16)} UTC row, time ${l.time}`];
};

const AGREE = 0.002;
const MIN_SAMPLES = 8;
const NAMES = { coinbase: "Coinbase BTC-USD", kraken: "Kraken XBT/USD" };
const title = (state) => `${state.market.asset} above $${state.market.strike.toLocaleString("en-US")} at ${tsHms(state.market.endTs).slice(0, 5)} UTC, ${dayLabel(state.market.endTs)}`;
const sec = (t) => h("div", { class: "px-rc-t" }, t);
const dl = (rows) => h("dl", { class: "px-rc-dl" }, rows.flatMap(([k, v, sub]) => [h("dt", {}, k), h("dd", {}, h("b", {}, [v].flat(Infinity)), sub ? h("span", { class: "px-sub" }, [sub].flat(Infinity)) : null)]));

function banner(kick, state, big, time, pill, word, tone) {
  return h("div", { class: "px-rc-h" }, flap(word, "m", tone),
    h("div", { class: "px-rc-m" }, h("span", { class: "px-rc-k" }, kick), h("span", { class: "px-rc-ti" }, title(state)), pill ? h("span", { class: "px-rc-pill" }, pill) : null),
    h("div", { class: "px-rc-r" }, h("span", { class: "px-rc-big" }, big), h("span", { class: "px-rc-time" }, time)), chip("Live"));
}

function derive(s) {
  const [a, b] = s.sources;
  if (!a || !b || s.sources.length !== 2) return null;
  const va = Number(a.value.text.replace(/,/g, "")), vb = Number(b.value.text.replace(/,/g, ""));
  const diff = Math.abs(va / vb - 1);
  const inside = s.sources.map((x) => (x.candle ? Number(x.value.text.replace(/,/g, "")) >= Number(x.candle.nums[0].replace(/,/g, "")) && Number(x.value.text.replace(/,/g, "")) <= Number(x.candle.nums[1].replace(/,/g, "")) : null));
  return { va, vb, diff, diffText: (diff * 100).toFixed(3), mean: (va + vb) / 2, inside };
}

export function settlementCard(state, m) {
  const s = m.settlement;
  if (s.status === "pending") return h("div", { class: "px-block" }, h("h3", {}, "Settlement"), h("p", {}, s.text));
  const d = derive(s);
  const done = s.status === "resolved";
  const strike = `$${state.market.strike.toLocaleString("en-US")}`;
  const word = done ? s.outcome : "HELD";
  const end = hms(new Date(state.market.endTs * 1000).toISOString());
  const t = (x) => num(money(x));
  const lead = d ? (done
    ? ["Over the 60 seconds before ", `${end} UTC`, ", BTC averaged ", t(d.va), " on Coinbase and ", t(d.vb), " on Kraken, ", num(d.diffText), "% apart. Their mean, ", t(d.mean), `, is ${s.outcome === "YES" ? "at or above" : "below"} the ${strike} strike. The market resolves ${s.outcome}.`]
    : [s.heldReason || "Held. Not resolved."])
    : [s.heldReason || `Resolved ${s.outcome}.`];
  const cls = (ok) => (ok ? "✓ passed" : "✗ not passed");
  const steps = d ? [
    [`1 ${s.sources[0].source} avg`, money(d.va), done || d.inside[0] !== false, "code"],
    [`2 ${s.sources[1].source} avg`, money(d.vb), done || d.inside[1] !== false, "code"],
    ["3 Within 0.2%", `${d.diffText}% apart`, d.diff <= AGREE, "code"],
    ["4 Mean vs strike", `${money(d.mean)} ${d.mean >= state.market.strike ? ">=" : "<"} ${strike}`, done, "code"],
    ["5 Resolve", done ? `${s.outcome}, signed` : "not resolved", done, "creator"],
  ] : [];
  const sig = s.sigs[0];
  return h("article", { class: "px-rc px-c", "data-label": "Live", "aria-label": "Settlement evidence" },
    banner("SETTLEMENT EVIDENCE · " + s.method.toUpperCase() + " · DEVNET", state, word, s.at ? `${s.at} UTC` : "", done ? "Resolved by the market creator" : "Held. Sources disagree.", word, done ? "" : "sub"),
    h("p", { class: "px-rc-lead" }, lead),
    steps.length ? h("div", { class: "px-rc-s" }, h("div", { class: "px-rc-sh" }, h("span", { class: "px-k" }, "STEPS"), h("span", {}, "Fixed checks run in code. The market creator signs the resolve, not an oracle.")),
      h("div", { class: "px-pipe" }, steps.map(([n, v, ok, tag]) => h("div", { class: "px-pc" }, h("span", { class: "px-sub" }, n), h("b", {}, v), h("span", { class: ok ? "px-ok" : "px-no" }, cls(ok)), h("span", { class: "px-rc-tag" }, tag))))) : null,
    h("div", { class: "px-rc-b" },
      sec(`60-SECOND AVERAGE OF BTC SPOT, ${s.window ? s.window.replace(" UTC", "").replace(" to ", " TO ") : ""} UTC`),
      dl([...s.sources.map((x) => [NAMES[x.source] || x.source, money(Number(x.value.text.replace(/,/g, ""))), [`${x.samples} spot samples before ${end} UTC. `, x.candle ? [`candle ${money(Number(x.candle.nums[0].replace(/,/g, "")))} to ${money(Number(x.candle.nums[1].replace(/,/g, "")))} `, ...candleRef(x)] : null]]),
        ...(d ? [["Difference", `${d.diffText}%`, "limit 0.2%"], ["Mean of the two averages", money(d.mean)]] : [])]),
      s.sources.every((x) => x.candle) ? candleChart({ strike: state.market.strike, title: "Each exchange's 1-minute candle (line: low to high) and its 60-second average (dot). The rule needs each dot inside its line.",
        candles: s.sources.map((x) => ({ label: NAMES[x.source] || x.source, low: Number(x.candle.nums[0].replace(/,/g, "")), high: Number(x.candle.nums[1].replace(/,/g, "")), mark: Number(x.value.text.replace(/,/g, "")) })) }) : null,
      h("div", { class: "px-c px-strikeline", "data-label": "Devnet" }, h("span", {}, "Strike "), h("b", {}, num(strike)), " ", chip("Devnet")),
      sec("RULE"),
      h("ul", { class: "px-rule" }, [
        h("li", {}, h("span", {}, "✓ Each average lies inside its 1-minute candle"), h("span", {}, d && d.inside.every((x) => x !== false) ? "yes" : "no")),
        h("li", {}, h("span", {}, `✓ Both averages have at least ${MIN_SAMPLES} samples`), h("span", {}, s.sources.map((x) => x.samples).join(" and "))),
        h("li", {}, h("span", {}, "✓ Averages differ by 0.2% or less"), h("span", {}, d ? `${d.diffText}%` : "n/a")),
        h("li", {}, h("span", {}, "✓ Otherwise held because sources disagree"), h("span", {}, done ? "not needed" : "applied"))]),
      h("p", { class: "small" }, s.rule),
      dl([["Outcome", done ? s.outcome : "Held", done ? `Mean ${d ? money(d.mean) : ""} against the ${strike} strike` : null], ["Resolved by", s.resolvedBy || "n/a", s.at ? `Signed the resolve transaction at ${s.at} UTC.` : null]]),
      s.sigs.length ? [sec("ON SOLANA DEVNET"), h("ul", { class: "px-rc-links" }, s.sigs.map((x) => h("li", {}, "■ ", link(x.url, `${x.pool} resolve tx ${x.sig}, Solscan ↗`))))] : null),
    h("div", { class: "px-rc-f" }, sig ? link(sig.url, `Resolve tx ${sig.sig}, Solscan`) : null, s.at ? h("span", {}, `resolved ${s.at} UTC`) : null, h("span", {}, "Devnet")));
}

export function commitCard(state) {
  const c = state.commit;
  if (!c || !c.record) return null;
  const r = c.record, saved = hms(c.writtenAt);
  const lead = c.beforeCreate
    ? ["Mercatrix saved its ", num((r.fair * 100).toFixed(1)), "% YES forecast before creating the pools. A SHA-256 hash locks the record so later edits show."]
    : ["Mercatrix saved its ", num((r.fair * 100).toFixed(1)), "% YES forecast with a SHA-256 hash."];
  return h("article", { class: "px-rc px-c", "data-label": "Live", "aria-label": "Commit record" },
    banner("COMMIT RECORD · DEVNET", state, `Saved ${saved} UTC`, c.beforeCreate ? "saved before the pools were created" : "", null, "SAVED", ""),
    h("p", { class: "px-rc-lead" }, lead),
    h("div", { class: "px-rc-b" },
      sec("SAVED FORECAST"),
      dl([["Forecast", [num((r.fair * 100).toFixed(1)), "% YES"], `chance ${state.market.asset} ends above $${state.market.strike.toLocaleString("en-US")}`],
        ["Saved at", `${saved} UTC`, c.beforeCreate ? "before the pools were created" : null],
        ["Uncertainty", [num((r.uncertainty * 100).toFixed(1)), " pts"]],
        ["Volatility", [num((r.sigmaAnnual * 100).toFixed(1)), "% a year"]],
        ["Spot at save", [`Coinbase `, num(money(r.spot.coinbase)), `, Kraken `, num(money(r.spot.kraken))]],
        ...(c.score ? [["Outcome", c.score.outcome]] : []),
        ["SHA-256", h("span", { class: "mono hash" }, c.hash.replace("sha256:", "")), "Hash the saved text yourself to verify it."]]),
      h("p", { class: "small" }, "No transaction link is saved in this file."),
      source({ label: "devnet run commit", path: LAST_RUN, details: `Source: ${LAST_RUN}, commit.` })));
}
