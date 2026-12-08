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
