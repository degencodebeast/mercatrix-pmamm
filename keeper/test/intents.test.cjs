"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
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

const tmpJournal = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mx-journal-")), "intents.jsonl");

test("file journal: a second store on a held lock throws naming the file, until the first closes", () => {
  const file = tmpJournal();
  const first = fileStore(file);
  assert.throws(() => fileStore(file), (e) => e.message.includes(`${file}.lock is held by pid ${process.pid}, which is alive`));
  createJournal(first).add("B", { status: "signed", signature: "X" });
  first.close();
  const second = fileStore(file);
  assert.equal(createJournal(second).get("B").signature, "X");
  second.close();
});

test("file journal: a lock left by a dead process is refused, not taken over", () => {
  const file = tmpJournal();
  const dead = spawnSync(process.execPath, ["-e", ""]).pid;
  fs.writeFileSync(`${file}.lock`, String(dead));
  assert.throws(() => fileStore(file), (e) => e.message.includes(`${file}.lock is held by pid ${dead}, which is not running`)
    && e.message.includes("if no keeper is running, delete this file and start again"));
  assert.equal(fs.readFileSync(`${file}.lock`, "utf8"), String(dead));
});

test("file journal: a lock file without a pid is refused with the file to delete", () => {
  const file = tmpJournal();
  fs.writeFileSync(`${file}.lock`, "");
  assert.throws(() => fileStore(file), (e) => e.message.includes(`${file}.lock holds no pid`) && /delete this file/.test(e.message));
  assert.equal(fs.readFileSync(`${file}.lock`, "utf8"), "");
});

test("file journal: close() does not remove a lock that holds another pid", () => {
  const file = tmpJournal();
  const s = fileStore(file);
  fs.writeFileSync(`${file}.lock`, String(process.ppid));
  s.close();
  assert.equal(fs.readFileSync(`${file}.lock`, "utf8"), String(process.ppid));
});

// A real process that calls fileStore(file) when told to, then stays alive (holding the lock if it got it). It runs
// orphaned (started by `sh -c "... &"`), so once it exits the system reaps it at once, as for a keeper in production.
async function startPeer(file) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mx-peer-"));
  const go = path.join(dir, "go"), out = path.join(dir, "out"), ready = path.join(dir, "ready");
  const store = require.resolve("../src/node/journal.cjs");
  const script = `
    const fs = require("fs");
    fs.writeFileSync(${JSON.stringify(ready)}, String(process.pid));
    const t = setInterval(() => {
      if (!fs.existsSync(${JSON.stringify(go)})) return;
      clearInterval(t);
      try { require(${JSON.stringify(store)}).fileStore(${JSON.stringify(file)}); fs.writeFileSync(${JSON.stringify(out)}, "held"); }
      catch (e) { fs.writeFileSync(${JSON.stringify(out)}, "refused: " + e.message); }
      setTimeout(() => {}, 30000); // stays alive; ends by itself if a failed test never stops it
    }, 2);`;
  const quote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
  spawnSync("sh", ["-c", `${quote(process.execPath)} -e ${quote(script)} >/dev/null 2>&1 &`]);
  while (!fs.existsSync(ready) || !fs.readFileSync(ready, "utf8")) await new Promise((r) => setTimeout(r, 5));
  const pid = Number(fs.readFileSync(ready, "utf8"));
  const running = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  return {
    pid,
    // Runs fileStore in the peer to completion while this process is paused mid-call.
    runNow() {
      fs.writeFileSync(go, "");
      for (let i = 0; i < 1000 && !fs.existsSync(out); i++) pause(5);
      return fs.readFileSync(out, "utf8");
    },
    // SIGTERM, then wait (without yielding) until the process is gone.
    stopNow() {
      if (running()) process.kill(pid, "SIGTERM");
      for (let i = 0; i < 1000 && running(); i++) pause(5);
      assert.equal(running(), false, `peer ${pid} did not exit`);
    },
  };
}
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// The reviewer's interleaving: we try fileStore while owner O holds the lock and pause at the first `method` call
// that names the lock. There, O closes (SIGTERM) and exits, and a third process P3 opens the store; then we continue.
async function raceWithHandover(method, when) {
  const file = tmpJournal(), lockFile = `${file}.lock`;
  const owner = await startPeer(file);
  assert.equal(owner.runNow(), "held");
  const p3 = await startPeer(file);
  const orig = fs[method];
  let p3Result = null;
  const handover = () => { owner.stopNow(); p3Result = p3.runNow(); };
  fs[method] = function (...args) {
    const hit = p3Result === null && args.includes(lockFile);
    if (hit && when === "before") handover();
    const r = orig.apply(fs, args);
    if (hit && when === "after") handover();
    return r;
  };
  let ours = null, oursError = null;
  try { ours = fileStore(file); } catch (e) { oursError = e; } finally { fs[method] = orig; }
  const holders = [ours && "us", p3Result === "held" && "p3"].filter(Boolean);
  const lockPid = fs.readFileSync(lockFile, "utf8");
  ours?.close();
  p3.stopNow();
  return { holders, lockPid, p3Pid: p3.pid, oursError, p3Result };
}

test("file journal: the owner closing and a third process locking right after we read the lock leaves one holder", async () => {
  const { holders, lockPid, p3Pid, oursError, p3Result } = await raceWithHandover("readFileSync", "after");
  assert.deepEqual(holders, ["p3"], `${p3Result} / ${oursError}`);
  assert.equal(lockPid, String(p3Pid));
  assert.match(oursError.message, /delete this file and start again/);
});

test("file journal: the owner closing and a third process locking just before our link leaves one holder", async () => {
  const { holders, lockPid, p3Pid, oursError, p3Result } = await raceWithHandover("linkSync", "before");
  assert.deepEqual(holders, ["p3"], `${p3Result} / ${oursError}`);
  assert.equal(lockPid, String(p3Pid));
  assert.match(oursError.message, new RegExp(`held by pid ${p3Pid}, which is alive`));
});

test("file journal: a process starting the moment our lock file appears is refused", async () => {
  const file = tmpJournal();
  const peer = await startPeer(file);
  const orig = fs.linkSync;
  let peerResult = null;
  fs.linkSync = function (...args) {
    const r = orig.apply(fs, args);
    if (peerResult === null && args.includes(`${file}.lock`)) peerResult = peer.runNow();
    return r;
  };
  let ours;
  try { ours = fileStore(file); } finally { fs.linkSync = orig; }
  assert.match(peerResult, new RegExp(`refused: .*held by pid ${process.pid}, which is alive`));
  assert.equal(fs.readFileSync(`${file}.lock`, "utf8"), String(process.pid));
  ours.close();
  peer.stopNow();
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
