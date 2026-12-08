"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");

const kreq = createRequire(path.join(__dirname, "..", "..", "..", "keeper", "package.json"));
const { PublicKey, TransactionInstruction, SystemProgram } = kreq("@solana/web3.js");
const { getAssociatedTokenAddressSync } = kreq("@solana/spl-token");

const { parseArgs, runProbe } = require("../lp-probe.cjs");

const DEVNET_GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const NOW = 1_796_700_000;
const PROGRAM_PK = new PublicKey("GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y");
const USDC_PK = new PublicKey("3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ");
const YES_PK = new PublicKey("So11111111111111111111111111111111111111112");
const NO_PK = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const MARKET_PDA = "11111111111111111111111111111112";
const MARKET_PK = new PublicKey(MARKET_PDA);
const DUMMY_PK = new PublicKey("11111111111111111111111111111111");
const FIXTURE_KEY = path.join(__dirname, "fixtures", "fake-key.json");
const DEVNET_URL = "https://api.devnet.solana.com";
const MAINNET_URL = "https://api.mainnet-beta.solana.com";
const SOLSCAN = (sig) => `https://solscan.io/tx/${sig}?cluster=devnet`;

const fixed = (n) => (BigInt(Math.round(n * 2 ** 20)) << 28n).toString();
const bn = (v) => ({ toString: () => String(v) });

function loadFakeOwner() {
  const { Keypair } = kreq("@solana/web3.js");
  const bytes = Uint8Array.from(JSON.parse(fs.readFileSync(FIXTURE_KEY, "utf8")));
  return Keypair.fromSecretKey(bytes);
}

const OWNER = loadFakeOwner();

function marketAccount({ authority = DUMMY_PK, resolved = false } = {}) {
  return {
    authority,
    collateralMint: USDC_PK,
    yesMint: YES_PK,
    noMint: NO_PK,
    reserveYes: fixed(1000),
    reserveNo: fixed(980),
    lZero: fixed(50),
    endTs: bn(NOW + 3600),
    lastAccrualTs: bn(NOW),
    totalLpShares: fixed(10),
    resolved,
    winningSide: 0,
  };
}

function lpPosition(shares = 10) {
  return {
    owner: OWNER.publicKey,
    market: MARKET_PK,
    shares: fixed(shares),
    collateralDeposited: fixed(100),
    yesPerShareCheckpoint: fixed(0),
    noPerShareCheckpoint: fixed(0),
    excessYes: fixed(1.5),
    excessNo: fixed(2.5),
    bump: 255,
  };
}

function stubConnection({
  genesis = DEVNET_GENESIS,
  endpoint = DEVNET_URL,
  tokenBalances = new Map(),
  sol = 1_500_000_000,
  onSend = null,
} = {}) {
  const conn = {
    rpcEndpoint: endpoint,
    calls: [],
    sends: [],
    getGenesisHash: async () => { conn.calls.push("getGenesisHash"); return genesis; },
    getBalance: async () => { conn.calls.push("getBalance"); return sol; },
    getTokenAccountBalance: async (ata) => {
      conn.calls.push("getTokenAccountBalance");
      const v = tokenBalances.get(ata.toBase58());
      if (v == null) throw new Error("account not found");
      return { value: { amount: String(v) } };
    },
    getTokenSupply: async () => { conn.calls.push("getTokenSupply"); return { value: { amount: "1", decimals: 6 } }; },
    getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 100 }),
    getAccountInfo: async () => null,
    sendRawTransaction: async (wire) => {
      conn.calls.push("sendRawTransaction");
      conn.sends.push(wire);
      const sig = `SIG${conn.sends.length}`;
      onSend?.(conn.sends.length);
      return sig;
    },
    getSignatureStatuses: async () => ({ value: [{ confirmationStatus: "confirmed", err: null }] }),
  };
  return conn;
}

function stubClient({ market, position = lpPosition(10) } = {}) {
  const ixCalls = [];
  const mkIx = () => new TransactionInstruction({
    keys: [{ pubkey: DUMMY_PK, isSigner: false, isWritable: true }],
    programId: PROGRAM_PK,
    data: Buffer.alloc(0),
  });
  const client = {
    ixCalls,
    fetchMarket: async () => market,
    fetchLpPosition: async () => position,
    ix: {
      depositLiquidity: async (args) => { ixCalls.push({ name: "depositLiquidity", args }); return mkIx(); },
      withdrawLiquidity: async (args) => { ixCalls.push({ name: "withdrawLiquidity", args }); return mkIx(); },
      claimLpResiduals: async (args) => { ixCalls.push({ name: "claimLpResiduals", args }); return mkIx(); },
    },
  };
  return client;
}

function baseBalances() {
  return new Map([
    [getAssociatedTokenAddressSync(USDC_PK, OWNER.publicKey).toBase58(), 100_000_000],
    [getAssociatedTokenAddressSync(YES_PK, OWNER.publicKey).toBase58(), 0],
    [getAssociatedTokenAddressSync(NO_PK, OWNER.publicKey).toBase58(), 0],
  ]);
}

const cfg = (over = {}) => ({
  rpc: DEVNET_URL,
  market: MARKET_PDA,
  keypair: FIXTURE_KEY,
  deposit: 10,
  withdrawPct: null,
  claim: false,
  send: false,
  json: false,
  ...over,
});

async function run(config, { conn, client, onSend = null } = {}) {
  const out = [];
  const errs = [];
  const connection = conn ?? stubConnection({ onSend });
  const deps = {
    io: { log: (l) => out.push(l), err: (l) => errs.push(l) },
    connection,
    client: client ?? stubClient({ market: marketAccount() }),
    nowS: () => NOW,
    sleep: async () => {},
  };
  const code = await runProbe(config, deps);
  return { code, out, errs, connection, client: deps.client };
}

test("mainnet host is refused with exit 2 before any rpc call", async () => {
  const { code, out, connection } = await run(cfg({ rpc: MAINNET_URL }));
  assert.equal(code, 2);
  assert.equal(connection.calls.length, 0);
  assert.ok(out.some((l) => /mainnet/.test(l)), "refusal line names mainnet");
});

test("wrong genesis is refused with exit 2 before any send", async () => {
  const { code, out, connection } = await run(cfg({ send: true }), { conn: stubConnection({ genesis: "wronggenesis" }) });
  assert.equal(code, 2);
  assert.equal(connection.sends.length, 0);
  assert.ok(out.some((l) => /genesis/.test(l)), "refusal line names genesis");
});

test("dry run sends nothing and prints the planned instructions", async () => {
  const { code, out, connection } = await run(cfg({ deposit: 10, withdrawPct: 50, claim: true }));
  assert.equal(code, 0);
  assert.equal(connection.sends.length, 0);
  const text = out.join("\n");
  assert.match(text, /deposit: dry-run would send depositLiquidity/);
  assert.match(text, /amount=10000000 raw/);
  assert.match(text, /withdraw: dry-run would send withdrawLiquidity/);
  assert.match(text, /claim: skipped, market not resolved/);
  assert.doesNotMatch(text, /solscan\.io/);
});

test("signer equal to the market authority is refused", async () => {
  const { code, out, connection } = await run(cfg({ send: true }), {
    client: stubClient({ market: marketAccount({ authority: OWNER.publicKey }) }),
  });
  assert.equal(code, 1);
  assert.ok(out.some((l) => /authority/.test(l) && /refused/.test(l)), "refusal line names the authority");
  assert.equal(connection.sends.length, 0);
});

test("happy path with stubbed reads prints balances, lp shares, price change and signatures", async () => {
  const tokenBalances = baseBalances();
  const onSend = (n) => {
    if (n === 1) tokenBalances.set(getAssociatedTokenAddressSync(USDC_PK, OWNER.publicKey).toBase58(), 90_000_000);
    if (n === 2) {
      tokenBalances.set(getAssociatedTokenAddressSync(YES_PK, OWNER.publicKey).toBase58(), 3_000_000);
      tokenBalances.set(getAssociatedTokenAddressSync(NO_PK, OWNER.publicKey).toBase58(), 3_000_000);
    }
  };
  const client = stubClient({ market: marketAccount(), position: lpPosition(10) });
  const { code, out, errs, connection } = await run(cfg({ send: true, deposit: 10, withdrawPct: 50 }), { client, conn: stubConnection({ tokenBalances, onSend }) });
  assert.equal(code, 0);
  assert.equal(errs.length, 0);
  assert.equal(connection.sends.length, 2);
  const text = out.join("\n");
  assert.match(text, /balances before: SOL=1\.500000 mUSDC=100\.00 YES=0\.00 NO=0\.00/);
  assert.match(text, /balances after: SOL=1\.500000 mUSDC=90\.00 YES=3\.00 NO=3\.00/);
  assert.match(text, /net: SOL \+0\.000000 mUSDC -10\.00 YES \+3\.00 NO \+3\.00/);
  assert.match(text, /lp position: shares=10\.0000/);
  assert.match(text, /excessYes=1\.5000 excessNo=2\.5000/);
  assert.match(text, /price: /);
  assert.match(text, /deposit: sent SIG1 /);
  assert.match(text, /withdraw: sent SIG2 /);
  assert.ok(out.some((l) => l.includes(`SIG1 ${SOLSCAN("SIG1")}`)), "every signature has a solscan devnet link");
  assert.ok(out.some((l) => l.includes(`SIG2 ${SOLSCAN("SIG2")}`)));
  assert.equal(client.ixCalls[0].name, "depositLiquidity");
  assert.equal(client.ixCalls[0].args.amount, 10_000_000n);
  assert.equal(client.ixCalls[1].name, "withdrawLiquidity");
  assert.equal(String(client.ixCalls[1].args.sharesToBurn), fixed(5));
});

test("the key file bytes never appear in stdout or stderr", async () => {
  const raw = fs.readFileSync(FIXTURE_KEY, "utf8");
  const bytes = Uint8Array.from(JSON.parse(raw));
  const hex = Buffer.from(bytes).toString("hex");
  const { out, errs } = await run(cfg({ send: true, deposit: 10, withdrawPct: 50 }));
  const text = [...out, ...errs].join("\n");
  assert.ok(!text.includes(raw), "raw key json never printed");
  assert.ok(!text.includes(hex), "hex key bytes never printed");
});

test("claim on a resolved market sends, json output is one object at the end", async () => {
  const client = stubClient({ market: marketAccount({ resolved: true }), position: lpPosition(10) });
  const { code, out, connection } = await run(cfg({ send: true, deposit: 10, claim: true, json: true }), { client });
  assert.equal(code, 0);
  assert.equal(connection.sends.length, 2);
  const text = out.join("\n");
  assert.match(text, /claim: sent SIG2 /);
  const last = out[out.length - 1];
  const parsed = JSON.parse(last);
  assert.equal(parsed.dryRun, false);
  assert.equal(parsed.deposit.human, 10);
  assert.equal(parsed.deposit.raw, "10000000");
  assert.equal(parsed.signatures.length, 2);
  assert.ok(parsed.priceChange !== undefined);
});

test("parseArgs rejects a missing deposit", () => {
  const parsed = parseArgs(["--rpc", DEVNET_URL, "--market", MARKET_PDA, "--keypair", FIXTURE_KEY]);
  assert.ok(parsed.error);
});
