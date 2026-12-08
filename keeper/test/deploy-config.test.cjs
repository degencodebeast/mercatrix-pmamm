"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const DASH = path.resolve(__dirname, "..", "..", "dashboard");
const vercel = JSON.parse(fs.readFileSync(path.join(DASH, "vercel.json"), "utf8"));
const patterns = fs.readFileSync(path.join(DASH, ".vercelignore"), "utf8")
  .split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));

function walk(dir, base = "") {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const rel = base ? `${base}/${e.name}` : e.name;
    return e.isDirectory() ? walk(path.join(dir, e.name), rel) : [rel];
  });
}

// Supports the subset used here: "/path", "/dir/", "name*" (matched on the basename or anchored path).
function ignored(rel) {
  return patterns.some((p) => {
    const anchored = p.startsWith("/");
    const body = anchored ? p.slice(1) : p;
    if (body.endsWith("/")) return rel.startsWith(body) || (!anchored && rel.includes(`/${body}`));
    const re = new RegExp(`^${body.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`);
    return anchored ? re.test(rel) : re.test(rel) || re.test(path.basename(rel));
  });
}

const deployed = walk(DASH).filter((f) => !ignored(f));

test("root serves the pm-AMM page and no rewrite targets /board", () => {
  const root = vercel.rewrites.find((r) => r.source === "/");
  assert.equal(root.destination, "/pmamm");
  assert.ok(fs.existsSync(path.join(DASH, "pmamm.html")));
  assert.ok(!deployed.includes("index.html"), "a static index.html would beat the rewrite");
  for (const r of vercel.rewrites) assert.ok(!/board/.test(r.destination), r.destination);
  assert.equal(vercel.buildCommand, undefined);
});

test("scan function gets 60 seconds", () => {
  assert.equal(vercel.functions["api/scan.js"].maxDuration, 60);
});

test("deploy set holds the pm-AMM site and nothing from Hedera", () => {
  const pm = walk(path.join(DASH, "js", "pmamm")).map((f) => `js/pmamm/${f}`);
  const need = ["pmamm.html", "style.css", "js/dom.mjs", "js/keeper.bundle.js", ...pm,
    "api/rpc.js", "api/sponsor.js", "api/scan.js", "data/last-run.json", "data/run1.json"];
  const seen = new Set();
  const trace = (rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const src = fs.readFileSync(path.join(DASH, rel), "utf8");
    for (const m of src.matchAll(/(?:from\s*|import\()\s*["'](\.[^"']+)["']/g)) trace(path.posix.join(path.posix.dirname(rel), m[1]));
  };
  trace("js/pmamm/main.mjs");
  need.push(...seen);
  for (const f of need) assert.ok(deployed.includes(f), `missing ${f}`);
  assert.ok(pm.length > 5);
  for (const f of deployed) {
    assert.ok(f !== "board.html" && f !== "js/home.mjs" && f !== "config.js", f);
    assert.ok(!f.startsWith("tests/") && !/(^|\/)\.env/.test(f), f);
    if (f.startsWith("js/") && f.endsWith(".mjs")) assert.ok(f === "js/dom.mjs" || f === "js/tokens.mjs" || f.startsWith("js/pmamm/"), f);
  }
});
