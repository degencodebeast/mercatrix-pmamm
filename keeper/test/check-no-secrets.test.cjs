"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

test("a malformed keypair file fails with the file name only, never a snippet of its content", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "nosecrets-"));
  const dir = path.join(home, ".config", "solana");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "pmamm-sponsor-devnet.json"), "SNIPPET-OF-A-SECRET-12345 [1,2,");
  const r = spawnSync(process.execPath, [path.join(__dirname, "..", "scripts", "check-no-secrets.cjs")], { env: { ...process.env, HOME: home }, encoding: "utf8" });
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 1);
  assert.ok(out.includes("pmamm-sponsor-devnet.json: unreadable keypair file"));
  assert.equal(out.includes("SNIPPET"), false);
  assert.equal(out.includes("SyntaxError"), false);
});

const { b58encode } = require("../src/server/_lib/solana.cjs");

function leakRun(render) {
  const bytes = Array.from({ length: 64 }, (_, i) => (i * 37 + 11) % 256);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nosecrets-repo-"));
  const keeper = path.join(root, "keeper");
  for (const rel of ["scripts/check-no-secrets.cjs", "src/secretscan.cjs", "src/server/_lib/solana.cjs"]) {
    fs.mkdirSync(path.dirname(path.join(keeper, rel)), { recursive: true });
    fs.copyFileSync(path.join(__dirname, "..", rel), path.join(keeper, rel));
  }
  fs.mkdirSync(path.join(root, "dashboard"));
  fs.writeFileSync(path.join(root, "dashboard", "page.html"), `<script>var x = ${render(bytes)};</script>`);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "nosecrets-home-"));
  const dir = path.join(home, ".config", "solana");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "pmamm-devnet.json"), JSON.stringify(bytes));
  const r = spawnSync(process.execPath, [path.join(keeper, "scripts", "check-no-secrets.cjs")], { env: { ...process.env, HOME: home }, encoding: "utf8" });
  return { r, out: r.stdout + r.stderr, bytes };
}

test("a shipped file holding a known keypair as 64-byte base58 fails by file name and never prints the key", () => {
  const { r, out, bytes } = leakRun((b) => JSON.stringify(b58encode(Buffer.from(b))));
  assert.equal(r.status, 1);
  assert.ok(out.includes("dashboard/page.html") || out.includes(path.join("dashboard", "page.html")));
  assert.ok(out.includes("known secret key"));
  assert.equal(out.includes(b58encode(Buffer.from(bytes))), false);
});

test("a shipped file holding a known keypair as a JSON array fails by file name and never prints the key", () => {
  const { r, out, bytes } = leakRun((b) => JSON.stringify(b));
  assert.equal(r.status, 1);
  assert.ok(out.includes(path.join("dashboard", "page.html")));
  assert.ok(out.includes("known secret key"));
  assert.equal(out.includes(JSON.stringify(bytes)), false);
  assert.equal(out.includes(String(bytes.slice(0, 4))), false);
});
