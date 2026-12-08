"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");
const { intentId, actionIntentId, createJournal, memoryStore } = require("../src/intents.cjs");
const { fileStore } = require("../src/node/journal.cjs");

test("intentId is a stable sha256 hex that changes with every field", async () => {
  const base = ["run1", "pdaA", 3, "yes", 5_000_000];
  const id = await intentId(...base);
  assert.match(id, /^[0-9a-f]{64}$/);
  assert.equal(await intentId(...base), id);
  for (let i = 0; i < base.length; i++) {
    const changed = base.slice();
    changed[i] = typeof changed[i] === "number" ? changed[i] + 1 : `${changed[i]}x`;
    assert.notEqual(await intentId(...changed), id, `field ${i}`);
  }
});

test("actionIntentId is stable per run, action and fields", async () => {
  const id = await actionIntentId("run1", "createMarket", "BTC 7m", 1_796_700_420);
  assert.match(id, /^[0-9a-f]{64}$/);
  assert.equal(await actionIntentId("run1", "createMarket", "BTC 7m", 1_796_700_420), id);
  assert.notEqual(await actionIntentId("run1", "createMarket", "BTC 7m", 1_796_700_421), id);
  assert.notEqual(await actionIntentId("run1", "resolve", "BTC 7m", 1_796_700_420), id);
});

test("journal: the last line wins, and a torn last line is skipped", () => {
  const lines = [
    JSON.stringify({ id: "a", status: "signed", signature: "S" }),
    JSON.stringify({ id: "a", status: "sent", signature: "S" }),
    "{\"id\":\"b\",\"sta",
  ];
  const j = createJournal(memoryStore(lines));
  assert.equal(j.get("a").status, "sent");
  assert.equal(j.has("b"), false);
});

test("journal: a final intent cannot change, and a signature cannot be swapped", () => {
  const j = createJournal(memoryStore());
  j.add("a", { status: "signed", signature: "S1" });
  assert.throws(() => j.add("a", { status: "signed", signature: "S2" }), /another signature/);
  j.add("a", { status: "confirmed" });
  assert.equal(j.get("a").signature, "S1");
  assert.throws(() => j.add("a", { status: "sent" }), /already confirmed/);
  assert.throws(() => j.add("c", { status: "bogus" }), /unknown status/);
});

test("file journal survives a restart and only appends", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mx-journal-")), "intents.jsonl");
  const s1 = fileStore(file);
  const j1 = createJournal(s1);
  j1.add("a", { status: "signed", signature: "S", lastValidBlockHeight: 9 });
  j1.add("a", { status: "sent" });
  s1.close();
  const before = fs.readFileSync(file, "utf8");
  const j2 = createJournal(fileStore(file));
  assert.deepEqual([j2.get("a").status, j2.get("a").signature, j2.get("a").lastValidBlockHeight], ["sent", "S", 9]);
  j2.add("a", { status: "confirmed" });
  const after = fs.readFileSync(file, "utf8");
  assert.ok(after.startsWith(before));
  assert.equal(after.trim().split("\n").length, 3);
});

test("file journal: a torn last line does not swallow the next record", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mx-journal-")), "intents.jsonl");
  fs.writeFileSync(file, "{\"id\":\"A\",\"status\":\"sig"); // crash mid-write: no trailing newline
  const s1 = fileStore(file);
  const j1 = createJournal(s1);
  assert.equal(j1.has("A"), false);
  j1.add("A", { status: "signed", signature: "S", lastValidBlockHeight: 1 });
  s1.close();
  const j2 = createJournal(fileStore(file));
  assert.deepEqual([j2.get("A").status, j2.get("A").signature], ["signed", "S"]);
});

test("file journal: a second store on the same file throws until the first closes", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mx-journal-")), "intents.jsonl");
  const first = fileStore(file);
  assert.throws(() => fileStore(file), /locked by pid/);
  createJournal(first).add("B", { status: "signed", signature: "X" });
  first.close();
  const second = fileStore(file);
  assert.equal(createJournal(second).get("B").signature, "X");
  second.close();
});

test("file journal: a lock left by a dead process is taken over", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mx-journal-")), "intents.jsonl");
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  fs.writeFileSync(`${file}.lock`, String(dead));
  const s = fileStore(file);
  assert.equal(fs.readFileSync(`${file}.lock`, "utf8"), String(process.pid));
  s.close();
  assert.equal(fs.existsSync(`${file}.lock`), false);
});

test("file journal: a lock file without a pid is refused with the file to remove", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mx-journal-")), "intents.jsonl");
  fs.writeFileSync(`${file}.lock`, "");
  assert.throws(() => fileStore(file), (e) => e.message.includes(`${file}.lock`) && /no pid/.test(e.message));
  assert.equal(fs.readFileSync(`${file}.lock`, "utf8"), "");
});

// A rival process that tries fileStore(file) when `go` appears, then stays alive (holding the lock if it won).
async function startRival(file) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mx-rival-"));
  const go = path.join(dir, "go"), out = path.join(dir, "out"), ready = path.join(dir, "ready");
  const store = require.resolve("../src/node/journal.cjs");
  const child = spawn(process.execPath, ["-e", `
    const fs = require("fs");
    fs.writeFileSync(${JSON.stringify(ready)}, "");
    const t = setInterval(() => {
      if (!fs.existsSync(${JSON.stringify(go)})) return;
      clearInterval(t);
      try { require(${JSON.stringify(store)}).fileStore(${JSON.stringify(file)}); fs.writeFileSync(${JSON.stringify(out)}, "held"); }
      catch (e) { fs.writeFileSync(${JSON.stringify(out)}, "refused: " + e.message); }
      setInterval(() => {}, 1000);
    }, 2);`], { stdio: "ignore" });
  while (!fs.existsSync(ready)) await new Promise((r) => setTimeout(r, 5));
  return {
    pid: child.pid,
    // Runs the rival to completion while this process is paused mid-call.
    runNow() {
      fs.writeFileSync(go, "");
      const wait = new Int32Array(new SharedArrayBuffer(4));
      for (let i = 0; i < 1000 && !fs.existsSync(out); i++) Atomics.wait(wait, 0, 0, 5);
      return fs.readFileSync(out, "utf8");
    },
    stop: () => new Promise((r) => { child.once("exit", r); child.kill("SIGTERM"); }),
  };
}

// Pauses this process at the first `method` call on `target` (before or after it runs) and lets the rival run there.
async function raceAt(methods, target, when, { stale = true } = {}) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mx-journal-")), "intents.jsonl");
  if (stale) fs.writeFileSync(`${file}.lock`, String(spawnSync(process.execPath, ["-e", ""]).pid)); // left by a hard-killed keeper
  const rival = await startRival(file);
  const origs = {};
  let rivalResult = null;
  for (const method of methods) {
    const orig = (origs[method] = fs[method]);
    fs[method] = function (...args) {
      const hit = rivalResult === null && args.includes(target(file));
      if (hit && when === "before") rivalResult = rival.runNow();
      const r = orig.apply(fs, args);
      if (hit && when === "after") rivalResult = rival.runNow();
      return r;
    };
  }
  let ours = null, oursError = null;
  try { ours = fileStore(file); } catch (e) { oursError = e; } finally { Object.assign(fs, origs); }
  rivalResult ??= rival.runNow();
  const holders = [ours && "us", rivalResult === "held" && "rival"].filter(Boolean);
  const lockPid = fs.readFileSync(`${file}.lock`, "utf8");
  ours?.close();
  await rival.stop();
  return { holders, lockPid, rivalPid: rival.pid, oursError };
}

test("file journal: a rival taking over a stale lock right after we read it leaves exactly one holder", async () => {
  const { holders, lockPid, rivalPid } = await raceAt(["readFileSync"], (f) => `${f}.lock`, "after");
  assert.equal(holders.length, 1, `holders: ${holders}`);
  assert.equal(lockPid, String(holders[0] === "us" ? process.pid : rivalPid));
});

test("file journal: a rival taking over a stale lock just before our takeover leaves exactly one holder", async () => {
  const { holders, lockPid, rivalPid, oursError } = await raceAt(["openSync"], (f) => `${f}.lock.takeover`, "before");
  assert.deepEqual(holders, ["rival"], String(oursError));
  assert.equal(lockPid, String(rivalPid));
  assert.match(oursError.message, new RegExp(`locked by pid ${rivalPid}`));
});

test("file journal: a rival starting the moment our lock file appears is refused", async () => {
  const { holders, lockPid } = await raceAt(["openSync", "linkSync"], (f) => `${f}.lock`, "after", { stale: false });
  assert.deepEqual(holders, ["us"]);
  assert.equal(lockPid, String(process.pid));
});

test("file journal: the lock is removed on normal exit, SIGINT and SIGTERM", () => {
  const store = require.resolve("../src/node/journal.cjs");
  for (const how of ["exit", "SIGINT", "SIGTERM"]) {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mx-journal-")), "intents.jsonl");
    const end = how === "exit" ? "" : `process.kill(process.pid, ${JSON.stringify(how)}); setTimeout(() => process.exit(9), 5000);`;
    const r = spawnSync(process.execPath, ["-e", `require(${JSON.stringify(store)}).fileStore(${JSON.stringify(file)}); ${end}`]);
    assert.equal(r.status === 0 ? "exit" : r.signal, how, String(r.stderr));
    assert.equal(fs.existsSync(`${file}.lock`), false, how);
  }
});
