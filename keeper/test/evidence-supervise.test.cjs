"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { supervise } = require("../scripts/evidence-supervise.cjs");

const script = (dir, body) => { const f = path.join(dir, "fake.cjs"); fs.writeFileSync(f, body); return f; };

test("a fake command that dies twice is restarted, then a PASS line ends the loop", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sup-"));
  const count = path.join(dir, "n");
  const f = script(dir, `const fs=require("fs");const c=${JSON.stringify(count)};const n=(fs.existsSync(c)?+fs.readFileSync(c):0)+1;fs.writeFileSync(c,String(n));
if(n<3){console.log(JSON.stringify({step:"error"}));process.exit(1)}console.log(JSON.stringify({step:"PASS"}));process.exit(0)`);
  const logs = [];
  const r = await supervise({ command: process.execPath, args: [f], log: (e) => logs.push(e), restartMs: 20 });
  assert.equal(r.restarts, 2);
  assert.equal(r.code, 0);
  assert.deepEqual(logs.map((l) => l.step), ["supervise restart", "supervise restart", "supervise done"]);
});

test("a FAIL line also ends the loop, with its exit code", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sup-"));
  const f = script(dir, `console.log(JSON.stringify({step:"FAIL"}));process.exit(1)`);
  const r = await supervise({ command: process.execPath, args: [f], log: () => {}, restartMs: 20 });
  assert.deepEqual([r.restarts, r.code], [0, 1]);
});

test("a killed command is restarted", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sup-"));
  const mark = path.join(dir, "m");
  const f = script(dir, `const fs=require("fs");if(!fs.existsSync(${JSON.stringify(mark)})){fs.writeFileSync(${JSON.stringify(mark)},"1");process.kill(process.pid,"SIGKILL")}console.log('{"step":"PASS"}')`);
  const r = await supervise({ command: process.execPath, args: [f], log: () => {}, restartMs: 20 });
  assert.equal(r.restarts, 1);
});
