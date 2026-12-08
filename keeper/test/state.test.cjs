"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { validate, LABELS } = require("../src/state.cjs");
const { writeAtomic } = require("../src/node/files.cjs");

const CONTRACT = path.join(__dirname, "..", "..", "contract");
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(CONTRACT, name), "utf8"));
const live = () => fixture("state.example.json");
const settled = () => fixture("state.settled.example.json");

test("both contract fixtures pass the validator", () => {
  assert.deepEqual(validate(live()), []);
  assert.deepEqual(validate(settled()), []);
});

test("a Metric without a label is rejected, and so is an unknown label", () => {
  const s = live();
  delete s.fair.price.label;
  assert.match(validate(s).join("\n"), /fair\.price: label must be one of/);
  const t = settled();
  t.pools[1].creator.feeShare.label = "Guess";
  assert.match(validate(t).join("\n"), /pools\[1\]\.creator\.feeShare: label/);
  const u = live();
  u.pools[0].gap = 0.004;
  assert.match(validate(u).join("\n"), /pools\[0\]\.gap: must be a Metric/);
  assert.ok(LABELS.includes("Simulation") && LABELS.includes("Backtest"));
});

test("a trade without a signature is rejected", () => {
  for (const sig of [null, undefined, ""]) {
    const s = live();
    s.trades[2].signature = sig;
    assert.match(validate(s).join("\n"), /trades\[2\]\.signature: every trade needs a signature/);
  }
});

test("creator totals that do not add up are rejected", () => {
  const s = settled();
  s.pools[0].creator.total.value = -30.8;
  assert.match(validate(s).join("\n"), /pools\[0\]\.creator\.total: -30\.8 is not lpClaim \+ keeperWallet \+ feeShare/);
});

test("a settled basis needs a resolved settlement; a hold needs a reason and no outcome", () => {
  const s = live();
  s.pools[0].creator.basis = "settled";
  assert.match(validate(s).join("\n"), /settled needs a resolved settlement/);
  const h = settled();
  h.settlement.status = "held";
  assert.match(validate(h).join("\n"), /must be null when held/);
  h.settlement.outcome = null;
  h.settlement.heldReason = null;
  assert.match(validate(h).join("\n"), /a hold needs a reason/);
  for (const p of h.pools) p.creator.basis = "mark_to_fair";
  h.settlement.heldReason = "Sources disagree.";
  assert.deepEqual(validate(h), []);
});

test("the forecast must be saved before the create", () => {
  const s = live();
  s.commit.beforeCreate = false;
  assert.match(validate(s).join("\n"), /commit\.beforeCreate/);
});

test("writeAtomic replaces the file whole and leaves no temp file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mx-state-"));
  const file = path.join(dir, "state.json");
  writeAtomic(file, JSON.stringify(live()));
  writeAtomic(file, JSON.stringify(settled()));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), settled());
  assert.deepEqual(fs.readdirSync(dir), ["state.json"]);
});
