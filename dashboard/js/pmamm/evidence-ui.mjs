import { h } from "../dom.mjs";
import { chip } from "./chip.mjs";

const GH = "https://github.com/degencodebeast/mercatrix-pmamm/blob/main/";
export const num = (text) => h("span", { class: "px-n", "data-num": "" }, text);
export const link = (href, text) => h("a", { href, target: "_blank", rel: "noopener" }, text);
export const source = (item) => {
  if (typeof item === "string") return h("p", { class: "small px-source" }, item);
  return h("div", { class: "small px-source" },
    "Source: ",
    item.path ? link(`${GH}${item.path}`, `${item.label} ↗`) : item.label,
    item.details ? h("details", { class: "px-src-d" }, h("summary", {}, "Details"), h("span", {}, item.details)) : null);
};
export const head = (cols) => h("thead", {}, h("tr", {}, cols.map((x) => h("th", {}, x))));
export const cell = (label, ...kids) => h("span", { class: "px-c px-in", "data-label": label }, ...kids, " ", chip(label));
export const kicker = (text, cls = "") => h("span", { class: `px-k ${cls}`.trim() }, text);

export function flap(word, size = "m", tone = "") {
  const tiles = [...String(word).toUpperCase()].map((ch) => (ch === " " ? h("span", { class: "px-gap", "aria-hidden": "true" }) : h("span", { class: "tile", "aria-hidden": "true" }, ch)));
  return h("span", { class: `flap px-fl px-fl-${size} ${tone}`.trim(), role: "img", "aria-label": word }, tiles);
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const p2 = (n) => String(n).padStart(2, "0");
export const hms = (iso) => iso.slice(11, 19);
export const hm = (iso) => iso.slice(11, 16);
export const dayLabel = (ts) => { const d = new Date(ts * 1000); return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`; };
export const tsHms = (ts) => { const d = new Date(ts * 1000); return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}`; };
export const money = (v, digits = 2) => `$${Number(v).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
