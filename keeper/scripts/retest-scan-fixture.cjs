// One-off: recompute row.tested in the recorded scan fixture with the current scanner rule.
const fs = require("fs");
const path = require("path");
const file = path.join(__dirname, "../../dashboard/tests/fixtures/pmamm/scan.json");
const raw = fs.readFileSync(file, "utf8");
const d = JSON.parse(raw);
const [lo, hi] = [7 * 60, 60 * 60]; // keep in step with TESTED_LEFT_S in keeper/src/scanner.cjs
let changed = 0;
for (const r of d.rows) {
  const t = r.asset === "BTC" && r.secondsLeft >= lo && r.secondsLeft <= hi;
  if (r.tested !== t) { r.tested = t; changed++; }
}
const indent = /^\{\n/.test(raw) ? 2 : 0;
fs.writeFileSync(file, JSON.stringify(d, null, indent) + (raw.endsWith("\n") ? "\n" : ""));
console.log(`rows ${d.rows.length}, changed ${changed}, tested ${d.rows.filter((r) => r.tested).length}`);
