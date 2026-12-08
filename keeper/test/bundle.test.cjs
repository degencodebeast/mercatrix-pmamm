"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { chromium } = require("playwright");
const { browserBundle, BROWSER_BUNDLE } = require("../scripts/build-dashboard.cjs");
const curve = require("../src/curve.cjs");
const fair = require("../src/fair.cjs");

const POOL = { reserveYes: 30_000_000, reserveNo: 20_000_000, lZero: 90_000, endTs: 2_000_000_000, lastAccrualTs: 1_999_999_000, winningSide: 0 };
const PROBS = [[100, 100, 0.6, 0.001], [101.5, 100, 0.4, 0.0005], [95, 100, 0.8, 0.002]];

test("the committed browser bundle equals a fresh build", () => {
  assert.equal(fs.readFileSync(BROWSER_BUNDLE, "utf8"), browserBundle());
});

test("the bundle holds no URL, key or secret", () => {
  const text = fs.readFileSync(BROWSER_BUNDLE, "utf8");
  assert.ok(!/helius|orbitflare|api[-_]?key|SPONSOR_SECRET|RPC_KEY/i.test(text));
});

test("the only UUID-shaped strings in the bundle are the uuid package's DNS, URL and nil constants", () => {
  const joined = fs.readFileSync(BROWSER_BUNDLE, "utf8").replace(/(["'])([0-9a-f-]+)\1\+\1([0-9a-f]+)\1/gi, (_, q, head, tail) => `${q}${head}${tail}${q}`);
  const found = new Set(joined.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi).map((u) => u.toLowerCase()));
  assert.deepEqual(found, new Set(["6ba7b810-9dad-11d1-80b4-00c04fd430c8", "6ba7b811-9dad-11d1-80b4-00c04fd430c8", "00000000-0000-0000-0000-000000000000"]));
});

test("the bundle loads in a page with no Node globals and matches Node on curve and fair", async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setContent("<!doctype html><title>b</title>");
  const before = await page.evaluate(() => ({ process: typeof process, buffer: typeof Buffer, require: typeof require }));
  assert.deepEqual(before, { process: "undefined", buffer: "undefined", require: "undefined" });
  await page.addScriptTag({ content: fs.readFileSync(BROWSER_BUNDLE, "utf8") });
  const got = await page.evaluate(({ pool, probs }) => ({
    price: window.Mercatrix.curve.price(pool),
    out: window.Mercatrix.curve.quoteSwap(pool, "usdcToYes", 1_000_000, 1_999_999_500).out,
    digital: probs.map((p) => window.Mercatrix.fair.digitalProb(...p)),
    process: typeof process,
  }), { pool: POOL, probs: PROBS });
  assert.deepEqual(errors, []);
  assert.equal(got.process, "undefined");
  assert.equal(got.price, curve.price(POOL));
  assert.equal(got.out, curve.quoteSwap(POOL, "usdcToYes", 1_000_000, 1_999_999_500).out);
  assert.deepEqual(got.digital, PROBS.map((p) => fair.digitalProb(...p)));
});

test("the burner and the journal keep state in storage", async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto("about:blank");
  await page.context().route("http://b.test/**", (r) => r.fulfill({ contentType: "text/html", body: "<title>b</title>" }));
  await page.goto("http://b.test/");
  await page.addScriptTag({ content: fs.readFileSync(BROWSER_BUNDLE, "utf8") });
  const r = await page.evaluate(() => {
    const M = window.Mercatrix;
    const a = M.loadOrCreateBurner(localStorage).publicKey.toBase58();
    const b = M.loadOrCreateBurner(localStorage).publicKey.toBase58();
    const j = M.createJournal(localStorage);
    j.append({ id: 1 });
    j.append({ id: 2 });
    const rows = M.createJournal(localStorage).list();
    const url = M.createConnection("http://127.0.0.1:1234").rpcEndpoint;
    return { same: a === b, rows, url };
  });
  assert.equal(r.same, true);
  assert.deepEqual(r.rows, [{ id: 1 }, { id: 2 }]);
  assert.equal(r.url, "http://127.0.0.1:1234/api/rpc");
});

test("two tabs on one burner send one intent once under the send lock, and twice without it", async (t) => {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext();
  await context.route("http://localhost/**", (r) => r.fulfill({ contentType: "text/html", body: "<title>b</title>" }));
  const pages = [await context.newPage(), await context.newPage()];
  for (const p of pages) {
    await p.goto("http://localhost/");
    await p.addScriptTag({ content: fs.readFileSync(BROWSER_BUNDLE, "utf8") });
  }
  const trySend = ({ locked, id }) => {
    const M = window.Mercatrix;
    const attempt = async () => {
      const journal = M.intents.createJournal(M.createIntentStore(localStorage));
      if (journal.get(id)) return "skipped";
      await new Promise((r) => setTimeout(r, 400));
      journal.add(id, { status: "signed", signature: "s" });
      journal.add(id, { status: "confirmed" });
      return "sent";
    };
    return locked ? M.withSendLock("burner-1", attempt) : attempt();
  };
  const both = (opts) => Promise.all(pages.map((p) => p.evaluate(trySend, opts)));
  assert.deepEqual((await both({ locked: true, id: "a" })).sort(), ["sent", "skipped"]);
  assert.deepEqual((await both({ locked: false, id: "b" })).sort(), ["sent", "sent"]);
  const stored = await pages[0].evaluate(() => window.Mercatrix.intents.createJournal(window.Mercatrix.createIntentStore(localStorage)).get("a").status);
  assert.equal(stored, "confirmed");
});
