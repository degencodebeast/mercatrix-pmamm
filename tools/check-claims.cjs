"use strict";

const fs = require("node:fs");
const path = require("node:path");

const RULES = [
  {
    id: "PROFIT",
    reason: 'Say "gap to our fair price", never profit',
    test: (l) => l.includes("profit"),
  },
  {
    id: "ORACLE",
    reason: "Settlement is creator-signed from exchange prices, not an oracle",
    test: (l) => l.includes("oracle") && !l.includes("not an oracle") && !l.includes("no oracle"),
  },
  {
    id: "KEEP_BEATS_SEED",
    reason: "Tests showed keeping does not beat seeding",
    test: (l) =>
      l.includes("beats seeding") ||
      l.includes("outperforms seeding") ||
      (l.includes("keeping") && l.includes("beats")),
  },
  {
    id: "BREAK_EVEN",
    reason: "No known break-even share",
    test: (l) => l.includes("break-even") || l.includes("breakeven"),
  },
  {
    id: "FIRST",
    reason: 'No "first" claims',
    test: (l) => {
      if (l.includes("first to")) return true;
      if (l.includes("first-ever") || l.includes("first ever")) return true;
      if (l.includes("first of its kind")) return true;
      if (l.includes("world's first") || l.includes("world first")) return true;
      const at = l.indexOf("the first");
      return at !== -1 && /on solana|on devnet|on pm-amm|in the hackathon/.test(l.slice(at));
    },
  },
  {
    id: "MARKOUT",
    reason: "Markouts were cut",
    test: (l) => l.includes("markout"),
  },
  {
    id: "DERIBIT_FAIR",
    reason: "Deribit only widens the band (Mac keeper); it does not set the fair price",
    test: (l) =>
      l.includes("deribit") &&
      (l.includes("fair price") || l.includes("blend") || l.includes("sets the price")),
  },
  {
    id: "UNTESTED",
    reason: "Only BTC at 7, 30 and 60 minutes is backtested",
    test: (l) =>
      (/\bsol\b/.test(l) || /\beth\b/.test(l) || l.includes("7-min") || l.includes("7 min")) &&
      l.includes("tested") &&
      !l.includes("not tested") &&
      !l.includes("not backtested"),
  },
  {
    id: "DEMAND",
    reason: "Demand is not proven; no interviews",
    test: (l) => l.includes("users love") || l.includes("proven demand") || l.includes("traders use"),
  },
];

function checkText(text, fileName) {
  const findings = [];
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const low = line.toLowerCase();
    if (low.includes("claims-ok")) continue;
    for (const rule of RULES) {
      if (rule.test(low)) {
        findings.push({ file: fileName, line: i + 1, rule: rule.id, reason: rule.reason, match: line.trim() });
      }
    }
  }
  return findings;
}

function walkHtml(dir, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walkHtml(p, out);
    else if (entry.isFile() && entry.name.endsWith(".html")) out.push(p);
  }
}

function defaultFiles(repoRoot) {
  const files = [];
  const readme = path.join(repoRoot, "README.md");
  if (fs.existsSync(readme)) files.push(readme);
  const dashboard = path.join(repoRoot, "dashboard");
  if (fs.existsSync(dashboard)) {
    const html = [];
    walkHtml(dashboard, html);
    html.sort();
    files.push(...html);
  }
  return files.map((p) => ({ read: p, display: path.relative(repoRoot, p) || p }));
}

function main(argv) {
  const repoRoot = path.resolve(__dirname, "..");
  const files =
    argv.length > 0
      ? argv.map((a) => ({ read: a, display: a }))
      : defaultFiles(repoRoot);
  const findings = [];
  let checked = 0;
  for (const f of files) {
    let text;
    try {
      text = fs.readFileSync(f.read, "utf8");
    } catch (err) {
      process.stderr.write(`check-claims: cannot read ${f.display}: ${err.message}\n`);
      return 2;
    }
    checked++;
    findings.push(...checkText(text, f.display));
  }
  for (const f of findings) {
    console.log(`${f.file}:${f.line}: ${f.rule}: ${f.reason}: "${f.match}"`);
  }
  console.log(`check-claims: ${findings.length} findings in ${checked} files`);
  return findings.length > 0 ? 1 : 0;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { checkText, main, RULES };
