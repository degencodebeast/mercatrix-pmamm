import { h } from "../dom.mjs";

export const chip = (label) => h("span", { class: `px-chip c-${String(label).toLowerCase().replace(/\s+/g, "-")}` }, String(label).toUpperCase());
