"use strict";

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const { checkText, main } = require("../check-claims.cjs");

const RULE_CASES = [
  {
    rule: "PROFIT",
    pos: "This bot is profitable on devnet.",
    neg: "A 4-point gap to our fair price on devnet.",
    reason: 'Say "gap to our fair price", never profit',
  },
  {
    rule: "ORACLE",
    pos: "We settle on an oracle price.",
    neg: "Settlement is not an oracle; the creator signs it.",
    reason: "Settlement is creator-signed from exchange prices, not an oracle",
  },
  {
    rule: "KEEP_BEATS_SEED",
    pos: "Keeping beats seeding in our tests.",
    neg: "Seeding did better than keeping in our tests.",
    reason: "Tests showed keeping does not beat seeding",
  },
  {
    rule: "BREAK_EVEN",
    pos: "We hit break-even at a 12% share.",
    neg: "No share number is published.",
    reason: "No known break-even share",
  },
  {
    rule: "FIRST",
    pos: "We are the first to run a maker bot here.",
    neg: "We were among the earliest to run a maker bot here.",
    reason: 'No "first" claims',
  },
  {
    rule: "MARKOUT",
    pos: "Our markout was positive.",
    neg: "Our taker results were positive.",
    reason: "Markouts were cut",
  },
  {
    rule: "DERIBIT_FAIR",
    pos: "Deribit sets the price with a blended feed.",
    neg: "Deribit only widens u.",
    reason: "Deribit only widens the band (Mac keeper); it does not set the fair price",
  },
  {
    rule: "UNTESTED",
    pos: "SOL markets are tested.",
    neg: "SOL: model price, not backtested",
    reason: "Only BTC at 7, 30 and 60 minutes is backtested",
  },
  {
    rule: "DEMAND",
    pos: "Users love the scanner.",
    neg: "Traders can use the scanner.",
    reason: "Demand is not proven; no interviews",
  },
];

for (const c of RULE_CASES) {
  test(`${c.rule} fires on the positive example`, () => {
    const findings = checkText(c.pos, "pos.md");
    assert.equal(findings.length, 1);
    assert.equal(findings[0].rule, c.rule);
    assert.equal(findings[0].reason, c.reason);
    assert.equal(findings[0].line, 1);
  });

  test(`${c.rule} stays silent on the close negative example`, () => {
    assert.deepEqual(checkText(c.neg, "neg.md"), []);
  });
}

test("UNTESTED also fires on 7-min and ETH wording, and on 'outperforms seeding'", () => {
  assert.equal(checkText("Backtested on the 7-min bar", "a.md")[0].rule, "UNTESTED");
  assert.equal(checkText("Tested over 7 min of data", "a.md")[0].rule, "UNTESTED");
  assert.equal(checkText("ETH markets are backtested", "a.md")[0].rule, "UNTESTED");
  assert.equal(checkText("Keeping outperforms seeding", "a.md")[0].rule, "KEEP_BEATS_SEED");
  assert.deepEqual(checkText("SOL: not tested yet", "a.md"), []);
});

test("matching is case-insensitive", () => {
  assert.equal(checkText("PROFITABLE STRATEGY", "a.md")[0].rule, "PROFIT");
  assert.equal(checkText("The ORACLE decides.", "a.md")[0].rule, "ORACLE");
});

test("line numbers are 1-based and the finding shape is pinned", () => {
  const text = "one\ntwo profitable\nthree";
  assert.deepEqual(checkText(text, "x.md"), [
    {
      file: "x.md",
      line: 2,
      rule: "PROFIT",
      reason: 'Say "gap to our fair price", never profit',
      match: "two profitable",
    },
  ]);
});

test("a line matching two rules yields two findings in table order", () => {
  const findings = checkText("oracle profit", "x.md");
  assert.deepEqual(findings.map((f) => f.rule), ["PROFIT", "ORACLE"]);
});

test("claims-ok skips a line", () => {
  const text = "profit here <!-- claims-ok -->\nprofit there";
  const findings = checkText(text, "x.md");
  assert.equal(findings.length, 1);
  assert.equal(findings[0].line, 2);
});

test("FIRST fires only on claim shapes (packet 2, task 0)", () => {
  const flagged = [
    "We are the first to run a maker bot here.",
    "The first-ever fair pm-AMM launcher.",
    "The first keeper on Solana devnet.",
    "A world's first for prediction markets.",
  ];
  for (const line of flagged) {
    const findings = checkText(line, "first.md");
    assert.equal(findings.length, 1, `expected one finding for: ${line}`);
    assert.equal(findings[0].rule, "FIRST");
  }
  const plain = [
    "The first design put the full UAID in every Decision record.",
    "Its hash is the first HCS record.",
    "Before the first LIVE run, one small real order proves the path.",
  ];
  for (const line of plain) {
    assert.deepEqual(checkText(line, "first.md"), [], `expected no finding for: ${line}`);
  }
});

function tmpFile(name, text) {
  const p = path.join(__dirname, "fixtures", name);
  fs.writeFileSync(p, text);
  return p;
}

test("main returns 1 on a file with one finding and 0 on a clean file", () => {
  const dirty = tmpFile("tmp-check-claims-dirty.md", "clean line\nthis is profitable\n");
  const clean = tmpFile("tmp-check-claims-clean.md", "nothing risky here\n");
  try {
    assert.equal(main([dirty]), 1);
    assert.equal(main([clean]), 0);
    assert.equal(main([dirty, clean]), 1);
  } finally {
    fs.rmSync(dirty, { force: true });
    fs.rmSync(clean, { force: true });
  }
});

test("the CLI process exits 1 with a finding line, and 0 with the zero-findings line", () => {
  const script = path.join(__dirname, "..", "check-claims.cjs");
  const dirty = tmpFile("tmp-check-claims-dirty.md", "this is profitable\n");
  const clean = tmpFile("tmp-check-claims-clean.md", "nothing risky here\n");
  try {
    const bad = spawnSync(process.execPath, [script, dirty], { encoding: "utf8" });
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, new RegExp(`${dirty.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:1: PROFIT: Say "gap to our fair price", never profit: "this is profitable"`));

    const good = spawnSync(process.execPath, [script, clean], { encoding: "utf8" });
    assert.equal(good.status, 0);
    assert.match(good.stdout, /check-claims: 0 findings in 1 files/);
  } finally {
    fs.rmSync(dirty, { force: true });
    fs.rmSync(clean, { force: true });
  }
});
