"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");

const kreq = createRequire(path.join(__dirname, "..", "..", "..", "keeper", "package.json"));
const { PublicKey, TransactionInstruction } = kreq("@solana/web3.js");
const { getAssociatedTokenAddressSync } = kreq("@solana/spl-token");

const { parseArgs, runProbe, main } = require("../lp-probe.cjs");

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

function marketAccount({ authority = DUMMY_PK, resolved = false, endTs = NOW + 3600 } = {}) {
  return {
    authority,
    collateralMint: USDC_PK,
    yesMint: YES_PK,
    noMint: NO_PK,
    reserveYes: fixed(1000),
    reserveNo: fixed(980),
    lZero: fixed(50),
    endTs: bn(endTs),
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
  sigStatus = { confirmationStatus: "confirmed", err: null },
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
    getSignatureStatuses: async () => ({ value: [sigStatus] }),
  };
  return conn;
}

function stubClient({ market, positions = [lpPosition(10), lpPosition(20)] } = {}) {
  const ixCalls = [];
  const reads = [];
  const mkIx = () => new TransactionInstruction({
    keys: [{ pubkey: DUMMY_PK, isSigner: false, isWritable: true }],
    programId: PROGRAM_PK,
    data: Buffer.alloc(0),
  });
  const client = {
    ixCalls,
    fetchMarket: async () => market,
    fetchLpPosition: async () => { reads.push(positions.length); return positions[Math.min(reads.length - 1, positions.length - 1)]; },
    ix: {
      depositLiquidity: async (args) => { ixCalls.push({ name: "depositLiquidity", args }); return mkIx(); },
      withdrawLiquidity: async (args) => { ixCalls.push({ name: "withdrawLiquidity", args }); return mkIx(); },
      claimLpResiduals: async (args) => { ixCalls.push({ name: "claimLpResiduals", args }); return mkIx(); },
      redeemPair: async (args) => { ixCalls.push({ name: "redeemPair", args }); return mkIx(); },
    },
  };
  return client;
}

function baseBalances({ collateral = 100_000_000, yes = 0, no = 0 } = {}) {
  return new Map([
    [getAssociatedTokenAddressSync(USDC_PK, OWNER.publicKey).toBase58(), collateral],
    [getAssociatedTokenAddressSync(YES_PK, OWNER.publicKey).toBase58(), yes],
    [getAssociatedTokenAddressSync(NO_PK, OWNER.publicKey).toBase58(), no],
  ]);
}

const cfg = (over = {}) => ({
  rpc: DEVNET_URL,
  market: MARKET_PDA,
  keypair: FIXTURE_KEY,
  deposit: 10,
  withdrawPct: null,
  claim: false,
  redeem: false,
  send: false,
  json: false,
  ...over,
});

async function run(config, { conn, client, onSend = null, sigStatus } = {}) {
  const out = [];
  const errs = [];
  const connection = conn ?? stubConnection({ onSend, sigStatus });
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

test("a resolved market is refused with exit 2 before any deposit", async () => {
  const client = stubClient({ market: marketAccount({ resolved: true }) });
  const { code, out, connection } = await run(cfg({ send: true }), { client });
  assert.equal(code, 2);
  assert.equal(connection.sends.length, 0);
  assert.equal(client.ixCalls.length, 0);
  assert.match(out.join("\n"), /refused: market .*is resolved/);
});

test("an ended market is refused with exit 2 before any deposit", async () => {
  const client = stubClient({ market: marketAccount({ endTs: NOW - 60 }) });
  const { code, out, connection } = await run(cfg({ send: true }), { client });
  assert.equal(code, 2);
  assert.equal(connection.sends.length, 0);
  assert.equal(client.ixCalls.length, 0);
  assert.match(out.join("\n"), /refused: market .*ended/);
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
  const client = stubClient({ market: marketAccount() });
  const { code, out, errs, connection } = await run(cfg({ send: true, deposit: 10, withdrawPct: 50 }), { client, conn: stubConnection({ tokenBalances, onSend }) });
  assert.equal(code, 0);
  assert.equal(errs.length, 0);
  assert.equal(connection.sends.length, 2);
  const text = out.join("\n");
  assert.match(text, /balances before: SOL=1\.500000 mUSDC=100\.00 YES=0\.00 NO=0\.00/);
  assert.match(text, /balances after: SOL=1\.500000 mUSDC=90\.00 YES=3\.00 NO=3\.00/);
  assert.match(text, /net: SOL \+0\.000000 mUSDC -10\.00 YES \+3\.00 NO \+3\.00/);
  assert.match(text, /lp position: shares=20\.0000 thisRun=10\.0000/);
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

test("withdraw burns only the shares this run deposited", async () => {
  const client = stubClient({ market: marketAccount(), positions: [lpPosition(10), lpPosition(10)] });
  const { code, out, connection } = await run(cfg({ send: true, deposit: 10, withdrawPct: 50 }), { client });
  assert.equal(code, 0);
  assert.equal(connection.sends.length, 1, "only the deposit is sent");
  assert.equal(client.ixCalls.filter((c) => c.name === "withdrawLiquidity").length, 0);
  assert.match(out.join("\n"), /withdraw: skipped, no shares deposited this run/);
});

test("an unconfirmed deposit stops with exit 1 before withdraw and claim", async () => {
  const tokenBalances = baseBalances();
  const onSend = (n) => {
    if (n === 1) tokenBalances.set(getAssociatedTokenAddressSync(USDC_PK, OWNER.publicKey).toBase58(), 90_000_000);
  };
  const client = stubClient({ market: marketAccount() });
  const { code, out, connection } = await run(cfg({ send: true, deposit: 10, withdrawPct: 50, claim: true, redeem: true }), {
    client,
    conn: stubConnection({ tokenBalances, onSend, sigStatus: { confirmationStatus: "confirmed", err: { InstructionError: 1 } } }),
  });
  assert.equal(code, 1);
  assert.equal(connection.sends.length, 1, "the deposit alone was sent");
  const text = out.join("\n");
  assert.match(text, /deposit: sent SIG1 .*failed: not confirmed/);
  assert.match(text, /withdraw: skipped, deposit not confirmed/);
  assert.match(text, /claim: skipped, deposit not confirmed/);
  assert.equal(client.ixCalls.filter((c) => c.name !== "depositLiquidity").length, 0, "no other instruction is built");
});

test("redeem dry run plans redeemPair for the smaller of YES and NO held", async () => {
  const tokenBalances = baseBalances({ yes: 3_000_000, no: 2_500_000 });
  const { code, out, connection, client } = await run(cfg({ withdrawPct: 50, redeem: true }), { conn: stubConnection({ tokenBalances }) });
  assert.equal(code, 0);
  assert.equal(connection.sends.length, 0);
  const text = out.join("\n");
  assert.match(text, /redeem: dry-run would send redeemPair amount=2500000 raw \(2\.50 mUSDC\); not sent/);
  assert.equal(client.ixCalls.filter((c) => c.name === "redeemPair").length, 1);
});

test("redeem in send mode sends after the withdraw and the net shows the mUSDC back", async () => {
  const tokenBalances = baseBalances();
  const ata = (mint) => getAssociatedTokenAddressSync(mint, OWNER.publicKey).toBase58();
  const onSend = (n) => {
    if (n === 1) tokenBalances.set(ata(USDC_PK), 90_000_000);
    if (n === 2) {
      tokenBalances.set(ata(YES_PK), 2_500_000);
      tokenBalances.set(ata(NO_PK), 2_500_000);
    }
    if (n === 3) {
      tokenBalances.set(ata(USDC_PK), 92_500_000);
      tokenBalances.set(ata(YES_PK), 0);
      tokenBalances.set(ata(NO_PK), 0);
    }
  };
  const client = stubClient({ market: marketAccount() });
  const { code, out, connection } = await run(cfg({ send: true, deposit: 10, withdrawPct: 100, redeem: true }), { client, conn: stubConnection({ tokenBalances, onSend }) });
  assert.equal(code, 0);
  assert.equal(connection.sends.length, 3);
  const text = out.join("\n");
  assert.match(text, /withdraw: sent SIG2 /);
  assert.match(text, /redeem: sent SIG3 /);
  assert.match(text, /net: SOL \+0\.000000 mUSDC -7\.50 YES \+0\.00 NO \+0\.00/);
  assert.equal(client.ixCalls[2].name, "redeemPair");
  assert.equal(client.ixCalls[2].args.amount, 2_500_000n);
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

test("json output is one object at the end and records the skipped claim", async () => {
  const client = stubClient({ market: marketAccount() });
  const { code, out, connection } = await run(cfg({ send: true, deposit: 10, withdrawPct: 50, claim: true, json: true }), { client });
  assert.equal(code, 0);
  assert.equal(connection.sends.length, 2);
  const text = out.join("\n");
  assert.match(text, /claim: skipped, market not resolved/);
  const last = out[out.length - 1];
  const parsed = JSON.parse(last);
  assert.equal(parsed.dryRun, false);
  assert.equal(parsed.deposit.human, 10);
  assert.equal(parsed.deposit.raw, "10000000");
  assert.equal(parsed.deposit.sharesThisRun, 10);
  assert.equal(parsed.signatures.length, 2);
  assert.ok(parsed.claim.skipped);
  assert.ok(parsed.priceChange !== undefined);
});

test("claim-only on a resolved market plans claimLpResiduals and sends nothing", async () => {
  const client = stubClient({ market: marketAccount({ resolved: true }) });
  const { code, out, connection } = await run(cfg({ deposit: null, claim: true }), { client });
  assert.equal(code, 0);
  assert.equal(connection.sends.length, 0);
  const text = out.join("\n");
  assert.match(text, /claim: dry-run would send claimLpResiduals; not sent/);
  assert.match(text, /lp position: shares=10\.0000 thisRun=0\.0000/);
  assert.doesNotMatch(text, /deposit: dry-run would send/);
});

test("claim-only on an unresolved market is refused with exit 2", async () => {
  const { code, out, connection } = await run(cfg({ deposit: null, claim: true }));
  assert.equal(code, 2);
  assert.equal(connection.sends.length, 0);
  assert.match(out.join("\n"), /refused: claim-only needs a resolved market/);
});

test("claim-only on an ended but unresolved market is refused with exit 2", async () => {
  const client = stubClient({ market: marketAccount({ endTs: NOW - 60 }) });
  const { code, out, connection } = await run(cfg({ deposit: null, claim: true }), { client });
  assert.equal(code, 2);
  assert.equal(connection.sends.length, 0);
  assert.match(out.join("\n"), /refused: claim-only needs a resolved market/);
});

test("without --deposit and without --claim the CLI exits 2 with the usage line", async () => {
  const out = [];
  const errs = [];
  const io = { log: (l) => out.push(l), err: (l) => errs.push(l) };
  const code = await main(["--rpc", DEVNET_URL, "--market", MARKET_PDA, "--keypair", FIXTURE_KEY], { io });
  assert.equal(code, 2);
  assert.match(errs.join("\n"), /no --deposit and no --claim/);
  assert.match(errs.join("\n"), /^usage: node tools\/lp-probe\/lp-probe\.cjs/m);
});

test("parseArgs rejects a missing deposit with the usage code", () => {
  const parsed = parseArgs(["--rpc", DEVNET_URL, "--market", MARKET_PDA, "--keypair", FIXTURE_KEY]);
  assert.ok(parsed.error);
  assert.equal(parsed.code, 2);
  const rogue = parseArgs(["--rpc", DEVNET_URL, "--market", MARKET_PDA, "--keypair", FIXTURE_KEY, "--withdraw-pct", "50"]);
  assert.ok(rogue.error, "withdraw without deposit is rejected");
  assert.notEqual(rogue.code, 2);
});
