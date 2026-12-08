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

test("file journal: an empty lock file (crash before the pid write) is taken over", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mx-journal-")), "intents.jsonl");
  fs.writeFileSync(`${file}.lock`, "");
  const s = fileStore(file);
  assert.equal(fs.readFileSync(`${file}.lock`, "utf8"), String(process.pid));
  s.close();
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
