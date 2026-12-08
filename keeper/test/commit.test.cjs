"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { commitText, readCommit } = require("../src/commit.cjs");
const { writeOnce } = require("../src/node/files.cjs");

const RECORD = { asset: "BTC", strike: 47780, endTs: 1796727600, fair: 0.231, uncertainty: 0.006, sigmaAnnual: 0.47, spot: { coinbase: 47640.2, kraken: 47638.7 }, at: "2026-12-08T09:59:40Z" };

test("the hash is SHA-256 of the exact file text, so shasum can check it", async () => {
  const { text, hash } = await commitText(RECORD, "2026-12-08T09:59:40Z");
  assert.equal(hash, `sha256:${crypto.createHash("sha256").update(text).digest("hex")}`);
  const back = await readCommit(text, hash);
  assert.deepEqual(back.record, RECORD);
});

test("the commit file cannot be rewritten: a second write fails and the first text stays", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mx-commit-"));
  const file = path.join(dir, "forecast.json");
  const first = await commitText(RECORD, "2026-12-08T09:59:40Z");
  writeOnce(file, first.text);
  const second = await commitText({ ...RECORD, fair: 0.9 }, "2026-12-08T10:30:00Z");
  assert.throws(() => writeOnce(file, second.text), { code: "EEXIST" });
  if (process.getuid?.() !== 0) assert.throws(() => fs.writeFileSync(file, second.text), { code: "EACCES" });
  assert.equal(fs.readFileSync(file, "utf8"), first.text);
  assert.equal((fs.statSync(file).mode & 0o222), 0, "read-only");
});

test("an edited commit file fails its hash check", async () => {
  const { text, hash } = await commitText(RECORD, "2026-12-08T09:59:40Z");
  await assert.rejects(readCommit(text.replace("0.231", "0.300"), hash), /does not match/);
});
