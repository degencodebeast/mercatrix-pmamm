"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { AnchorProvider, Wallet } = require("@anchor-lang/core");
const { Connection, Keypair, PublicKey } = require("@solana/web3.js");
const { PmAmmClient } = require("@pm-amm/sdk");
const { i80f48ToNumber } = require("@pm-amm/sdk/math");
const idl = require("@pm-amm/sdk/idl/pm_amm.json");
const { PROGRAM_ID, DATA_SIZE, DISCRIMINATOR, FIELDS, base58, decodeMarket } = require("../src/marketcodec.cjs");
const fixtures = require("./fixtures/market-accounts.json");

// The SDK client's own account decoder (what fetchAllMarkets applies to each account). It makes no network call here.
const client = PmAmmClient.fromProvider(
  new AnchorProvider(new Connection("http://127.0.0.1:1"), new Wallet(Keypair.generate()), {}),
  new PublicKey(idl.address),
  new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ"),
);
const sdkDecode = (buf) => client.accounts.market._coder.accounts.decode("market", buf);
const ZERO_KEY = "11111111111111111111111111111111";

test("field table matches the SDK IDL (names, order, types) and the discriminator", () => {
  const market = idl.types.find((t) => t.name === "Market").type.fields;
  assert.deepEqual(FIELDS.map(([n]) => n), market.map((f) => f.name));
  const idlType = (t) => (typeof t === "string" ? t : "name");
  assert.deepEqual(FIELDS.map(([, t]) => t), market.map((f) => idlType(f.type)));
  assert.deepEqual([...DISCRIMINATOR], idl.accounts.find((a) => a.name === "Market").discriminator);
  assert.equal(PROGRAM_ID, idl.address);
});

test("recorded accounts are real Market accounts of the filtered size", () => {
  assert.ok(fixtures.accounts.length >= 5);
  for (const a of fixtures.accounts) assert.equal(Buffer.from(a.dataBase64, "base64").length, DATA_SIZE);
});

test("decoder matches the SDK's own decode on every recorded account", () => {
  for (const a of fixtures.accounts) {
    const buf = Buffer.from(a.dataBase64, "base64");
    const sdk = sdkDecode(buf);
    const mine = decodeMarket(buf);
    assert.equal(mine.authority, sdk.authority.toBase58(), a.pda);
    assert.equal(mine.marketId, sdk.marketId.toString());
    assert.equal(mine.startTs, sdk.startTs.toNumber());
    assert.equal(mine.endTs, sdk.endTs.toNumber());
    assert.equal(mine.lastAccrualTs, sdk.lastAccrualTs.toNumber());
    assert.equal(mine.lZero, i80f48ToNumber(sdk.lZero));
    assert.equal(mine.reserveYes, i80f48ToNumber(sdk.reserveYes));
    assert.equal(mine.reserveNo, i80f48ToNumber(sdk.reserveNo));
    assert.equal(mine.resolved, sdk.resolved);
    assert.equal(mine.winningSide, sdk.winningSide);
    assert.equal(mine.initialPriceBps, sdk.initialPriceBps);
    assert.equal(mine.group, sdk.group.toBase58());
    assert.equal(mine.name, Buffer.from(sdk.name).toString("utf8").replace(/\0+$/, ""));
  }
});

test("the fixtures cover an unresolved market, a resolved one, a grouped one and a non-ASCII name", () => {
  const all = fixtures.accounts.map((a) => decodeMarket(Buffer.from(a.dataBase64, "base64")));
  assert.ok(all.some((m) => !m.resolved));
  assert.ok(all.some((m) => m.resolved && m.winningSide > 0));
  assert.ok(all.some((m) => m.group !== ZERO_KEY));
  assert.ok(all.some((m) => /[^\x00-\x7f]/.test(m.name)));
});

test("base58 matches web3.js PublicKey", () => {
  for (const bytes of [new Uint8Array(32), Uint8Array.from({ length: 32 }, (_, i) => i), Uint8Array.from({ length: 32 }, () => 255), Uint8Array.from({ length: 32 }, (_, i) => (i < 3 ? 0 : i * 7))]) {
    assert.equal(base58(bytes), new PublicKey(bytes).toBase58());
  }
});

test("a wrong discriminator or a short buffer is refused", () => {
  const buf = Buffer.from(fixtures.accounts[0].dataBase64, "base64");
  const bad = Buffer.from(buf);
  bad[0] ^= 1;
  assert.throws(() => decodeMarket(bad), /not a Market/);
  assert.throws(() => decodeMarket(buf.subarray(0, 100)), /too short/);
});

test("a buffer that is not exactly 443 bytes is refused", () => {
  const buf = Buffer.from(fixtures.accounts[0].dataBase64, "base64");
  assert.equal(buf.length, 443);
  assert.throws(() => decodeMarket(Buffer.concat([buf, Buffer.alloc(1)])), /443/);
  assert.throws(() => decodeMarket(buf.subarray(0, 442)), /443/);
  assert.ok(decodeMarket(buf));
});
