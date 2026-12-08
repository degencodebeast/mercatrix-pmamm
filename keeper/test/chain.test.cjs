"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } = require("@solana/web3.js");
const bs58 = require("@anchor-lang/core").utils.bytes.bs58;
const { DEVNET_GENESIS, PROGRAM_ID, createChain, keypairSigner } = require("../src/chain.cjs");
const { createJournal, memoryStore } = require("../src/intents.cjs");
const { seedPool, quoteSwap } = require("../src/curve.cjs");

const NOW = 1_796_700_000;
const USDC = 1_000_000;
const DEVNET_URL = "https://devnet.helius-rpc.com/?api-key=test";
const fixed = (n) => (BigInt(Math.round(n * 2 ** 20)) << 28n).toString();

function marketAccount(pool) {
  const bn = (v) => ({ toString: () => String(v) });
  return {
    name: Array.from(Buffer.from("BTC test".padEnd(64, "\0"))),
    authority: new PublicKey("11111111111111111111111111111111"),
    reserveYes: fixed(pool.reserveYes), reserveNo: fixed(pool.reserveNo), lZero: fixed(pool.lZero),
    endTs: bn(pool.endTs), lastAccrualTs: bn(pool.lastAccrualTs), resolved: false, winningSide: 0,
  };
}

function stubConnection({ endpoint = DEVNET_URL, genesis = DEVNET_GENESIS, statuses = new Map(), height = 50, markets = new Map(), landSends = true } = {}) {
  const calls = [];
  const conn = {
    rpcEndpoint: endpoint, calls, sends: 0,
    getGenesisHash: async () => { calls.push("getGenesisHash"); return genesis; },
    getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 100 }),
    sendRawTransaction: async (wire) => {
      calls.push("sendRawTransaction"); conn.sends++;
      const sig = bs58.encode(Transaction.from(wire).signature);
      if (landSends) statuses.set(sig, { confirmationStatus: "confirmed", err: null });
      return sig;
    },
    getSignatureStatuses: async ([sig]) => ({ value: [statuses.get(sig) ?? null] }),
    getBlockHeight: async () => height,
    getTokenAccountBalance: async () => ({ value: { amount: "5" } }),
    getMultipleAccountsInfo: async (pks) => { calls.push("getMultipleAccountsInfo"); return pks.map((pk) => (markets.has(pk.toBase58()) ? { data: pk.toBase58() } : null)); },
  };
  return conn;
}

function stubSdk(markets = new Map()) {
  const kp = Keypair.generate();
  const ix = new TransactionInstruction({ keys: [], programId: SystemProgram.programId, data: Buffer.alloc(0) });
  const key = (pubkey) => ({ pubkey, isSigner: false, isWritable: true });
  const initIx = new TransactionInstruction({ keys: [key(Keypair.generate().publicKey), key(kp.publicKey)], programId: PROGRAM_ID, data: Buffer.alloc(0) });
  const sdk = {
    swaps: [], marketPda: kp.publicKey.toBase58(),
    fetchLpPosition: async () => ({ shares: fixed(10) }),
    fetchMarket: async () => ({ resolved: true, winningSide: 2 }),
    yesMint: () => Keypair.generate().publicKey,
    noMint: () => Keypair.generate().publicKey,
    program: { coder: { accounts: { decode: (name, data) => { assert.equal(name, "market"); return markets.get(data); } } } },
    send: {
      swap: async (market, direction, amountIn, minOut) => { sdk.swaps.push({ market: market.toBase58(), direction, amountIn, minOut }); return sdk.sendIxs([ix]); },
      createMarket: async () => ({ marketPda: kp.publicKey.toBase58(), marketId: 7, signature: await sdk.sendIxs([initIx]) }),
      resolveMarket: async () => sdk.sendIxs([ix]),
      claimLpResiduals: async () => sdk.sendIxs([ix]),
      claimWinnings: async () => sdk.sendIxs([ix]),
    },
  };
  return sdk;
}

function countingSigner(kp = Keypair.generate(), { sign = true } = {}) {
  const inner = keypairSigner(kp);
  const s = { publicKey: kp.publicKey, signs: 0, signTransaction: async (tx) => { s.signs++; return sign ? inner.signTransaction(tx) : tx; }, signAllTransactions: inner.signAllTransactions };
  return s;
}

const make = (over = {}) => {
  const markets = over.markets ?? new Map();
  const connection = over.connection ?? stubConnection({ markets });
  const sdk = over.sdk ?? stubSdk(markets);
  const signer = over.signer ?? countingSigner();
  const journal = over.journal ?? createJournal(memoryStore());
  const chain = createChain({ connection, signer, journal, client: sdk, nowS: () => NOW, sleep: async () => {}, ...(over.chainOpts ?? {}) });
  return { chain, connection, sdk, signer, journal };
};
const SWAP = { pda: Keypair.generate().publicKey.toBase58(), direction: "usdcToYes", amountIn: 5 * USDC, minOut: 1, intentId: "intent-a" };

test("a signer that returns no signature throws before anything is sent", async () => {
  const { chain, connection, journal } = make({ signer: countingSigner(undefined, { sign: false }) });
  await assert.rejects(chain.swap(SWAP), /no signature/);
  assert.equal(connection.sends, 0);
  assert.equal(journal.has(SWAP.intentId), false);
});

test("an SDK call that returns no signature throws", async () => {
  const { chain, sdk } = make();
  sdk.send.resolveMarket = async () => undefined;
  await assert.rejects(chain.resolve(SWAP.pda, "no", "r"), /resolve returned no signature/);
  sdk.send.createMarket = async () => ({ marketPda: SWAP.pda, marketId: 1 });
  await assert.rejects(chain.createMarket({ name: "x", durationSecs: 420, seedBps: 3000, depositUsdc: 50, intentId: "c" }), /createMarket returned no signature/);
});

test("a mainnet or non-devnet RPC URL is refused when the chain is made", () => {
  for (const endpoint of ["https://api.mainnet-beta.solana.com", "https://mainnet.helius-rpc.com/?api-key=x", "https://rpc.example.com", "http://devnet.example.com", "not a url"]) {
    assert.throws(() => make({ connection: stubConnection({ endpoint }) }), /refused/, endpoint);
  }
  for (const endpoint of ["https://api.devnet.solana.com", "https://devnet.rpc.orbitflare.com", "https://mercatrix.vercel.app/api/rpc"]) {
    assert.doesNotThrow(() => make({ connection: stubConnection({ endpoint }) }), endpoint);
  }
});

test("a non-devnet genesis hash is refused before signing or sending", async () => {
  const { chain, connection, signer } = make({ connection: stubConnection({ genesis: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" }) });
  await assert.rejects(chain.swap(SWAP), /genesis hash is not devnet/);
  await assert.rejects(chain.resolve(SWAP.pda, "yes", "r"), /genesis hash is not devnet/);
  assert.equal(signer.signs, 0);
  assert.equal(connection.sends, 0);
});

test("restart: an intent sent before a crash is resolved by its signature, never sent twice", async () => {
  const lines = [];
  const killed = { load: () => lines.slice(), append: (l) => { lines.push(l); if (JSON.parse(l).status === "sent") throw new Error("killed"); } };
  const first = make({ journal: createJournal(killed) });
  await assert.rejects(first.chain.swap(SWAP), /killed/);
  assert.equal(first.connection.sends, 1);
  const signature = JSON.parse(lines[0]).signature;

  const statuses = new Map([[signature, { confirmationStatus: "confirmed", err: null }]]);
  const second = make({ connection: stubConnection({ statuses }), journal: createJournal(memoryStore(lines)) });
  const r = await second.chain.swap(SWAP);
  assert.deepEqual(r, { signature, status: "confirmed", sent: false });
  const again = await second.chain.swap(SWAP);
  assert.equal(again.signature, signature);
  assert.equal(second.connection.sends, 0);
  assert.equal(second.signer.signs, 0);
});

test("restart: a signed intent that never landed expires and is not resent", async () => {
  const lines = [JSON.stringify({ id: SWAP.intentId, status: "signed", signature: "5".repeat(88), lastValidBlockHeight: 100 })];
  const { chain, connection, journal } = make({ connection: stubConnection({ height: 200 }), journal: createJournal(memoryStore(lines)) });
  await assert.rejects(chain.swap(SWAP), (e) => e.status === "expired" && e.signature === "5".repeat(88));
  assert.equal(journal.get(SWAP.intentId).status, "expired");
  await assert.rejects(chain.swap(SWAP), /expired; not resent/);
  assert.equal(connection.sends, 0);
});

test("the same intent sent twice at once goes out once", async () => {
  const { chain, connection } = make();
  const [a, b] = await Promise.all([chain.swap(SWAP), chain.swap(SWAP)]);
  assert.equal(connection.sends, 1);
  assert.equal(a.signature, b.signature);
  assert.deepEqual([a.sent, b.sent], [true, false]);
});

test("readPools reads many pools in one RPC call", async () => {
  const pdas = [0, 1, 2].map(() => Keypair.generate().publicKey.toBase58());
  const pool = seedPool({ price: 0.3, depositRaw: 50 * USDC, nowS: NOW, endTs: NOW + 420 });
  const markets = new Map(pdas.slice(0, 2).map((p) => [p, marketAccount(pool)]));
  const { chain, connection } = make({ markets });
  const pools = await chain.readPools(pdas);
  assert.equal(connection.calls.filter((c) => c === "getMultipleAccountsInfo").length, 1);
  assert.equal(pools[2], null);
  assert.equal(pools[0].pda, pdas[0]);
  assert.equal(pools[0].name, "BTC test");
  assert.ok(Math.abs(pools[0].reserveYes - pool.reserveYes) < 1e-3);
  assert.equal(pools[0].endTs, NOW + 420);
});

test("swap without minOut sets it to 99% of the curve quote", async () => {
  const pda = Keypair.generate().publicKey.toBase58();
  const pool = seedPool({ price: 0.3, depositRaw: 50 * USDC, nowS: NOW, endTs: NOW + 420 });
  const { chain, sdk } = make({ markets: new Map([[pda, marketAccount(pool)]]) });
  const [read] = await chain.readPools([pda]);
  const expected = Math.floor(quoteSwap(read, "usdcToNo", 5 * USDC, NOW).out * 0.99);
  const r = await chain.swap({ pda, direction: "usdcToNo", amountIn: 5 * USDC, intentId: "q" });
  assert.equal(sdk.swaps[0].minOut, expected);
  assert.equal(r.minOut, expected);
  assert.ok(expected > 0);
});

test("swap refuses unknown directions and a missing intent id", async () => {
  const { chain } = make();
  await assert.rejects(chain.swap({ ...SWAP, direction: "yesToUsdc" }), /unknown swap direction/);
  await assert.rejects(chain.swap({ ...SWAP, intentId: undefined }), /needs an intentId/);
});

test("recentSignatures falls back to public devnet on -32011 and names the fee payer", async () => {
  const payer = Keypair.generate().publicKey;
  const noHistory = Object.assign(new Error("failed to get signatures: -32011"), { code: -32011 });
  const connection = stubConnection();
  connection.getSignaturesForAddress = async () => { throw noHistory; };
  const pub = {
    getSignaturesForAddress: async () => [
      { signature: "new", err: null, blockTime: NOW },
      { signature: "failed", err: { x: 1 }, blockTime: NOW },
      { signature: "old", err: null, blockTime: NOW - 100 },
    ],
    getTransactions: async (sigs) => sigs.map(() => ({ transaction: { message: { staticAccountKeys: [payer] } } })),
  };
  const chain = createChain({ connection, signer: countingSigner(), journal: createJournal(memoryStore()), client: stubSdk(), publicConnection: () => pub });
  assert.deepEqual(await chain.recentSignatures(SWAP.pda, NOW - 10), [{ signature: "new", signer: payer.toBase58(), blockTime: NOW }]);
});

const sendError = (rpcMessage) => Object.assign(new Error(`Simulation failed. \nMessage: ${rpcMessage}. \n`), { name: "SendTransactionError", transactionMessage: rpcMessage });
const throwingSend = (connection, err, { land }) => {
  const send = connection.sendRawTransaction;
  connection.sendRawTransaction = async (wire) => { if (land) await send(wire); else { connection.sends++; } throw err; };
  return connection;
};

test("send error after the tx went out (proxy timeout): settles by polling, not failed", async () => {
  const connection = throwingSend(stubConnection(), new Error("fetch failed: 504 gateway timeout"), { land: true });
  const { chain, journal } = make({ connection });
  const r = await chain.swap(SWAP);
  assert.equal(r.status, "confirmed");
  assert.equal(journal.get(SWAP.intentId).status, "confirmed");
});

test("send error 'already processed' with a status on chain: confirmed, not failed", async () => {
  const connection = throwingSend(stubConnection(), sendError("Transaction simulation failed: This transaction has already been processed"), { land: true });
  const { chain, journal } = make({ connection });
  assert.equal((await chain.swap(SWAP)).status, "confirmed");
  assert.equal(journal.get(SWAP.intentId).status, "confirmed");
});

test("a preflight refusal with no status on chain ends expired once its blockhash passes, never failed", async () => {
  const connection = throwingSend(stubConnection({ landSends: false, height: 200 }), sendError("Transaction simulation failed: Error processing Instruction 1: custom program error: 0x1771"), { land: false });
  const { chain, journal } = make({ connection });
  await assert.rejects(chain.swap(SWAP), (e) => e.status === "expired");
  assert.equal(journal.get(SWAP.intentId).status, "expired");
  assert.equal(journal.get(SWAP.intentId).error, undefined);
});

test("a simulation error from a proxy retry, after the first upstream forwarded the tx, settles confirmed", async () => {
  const statuses = new Map();
  const connection = throwingSend(stubConnection({ statuses }), sendError("Transaction simulation failed: Error processing Instruction 0: custom program error: 0x1771"), { land: true });
  const real = connection.getSignatureStatuses;
  let lookups = 0;
  connection.getSignatureStatuses = async (sigs) => (++lookups === 1 ? { value: [null] } : real(sigs));
  const { chain, journal } = make({ connection });
  assert.equal((await chain.swap(SWAP)).status, "confirmed");
  assert.equal(journal.get(SWAP.intentId).status, "confirmed");
  assert.equal(connection.sends, 1);
});

test("an unknown send error with no status keeps the intent open until its blockhash expires", async () => {
  const connection = throwingSend(stubConnection({ landSends: false, height: 200 }), new Error("fetch failed: socket hang up"), { land: false });
  const { chain, journal } = make({ connection });
  await assert.rejects(chain.swap(SWAP), (e) => e.status === "expired");
  assert.equal(journal.get(SWAP.intentId).status, "expired");
});

test("expired only past lastValidBlockHeight + 32: a height from another node may lag the status node", async () => {
  for (const [height, want] of [[100, "unknown"], [132, "unknown"], [133, "expired"]]) {
    const { chain, journal } = make({ connection: stubConnection({ landSends: false, height }) });
    await assert.rejects(chain.swap(SWAP), (e) => (want === "expired" ? e.status === "expired" : /confirmation unknown/.test(e.message)), `height ${height}`);
    assert.equal(journal.get(SWAP.intentId).status, want === "expired" ? "expired" : "sent", `height ${height}`);
  }
});

test("a second lookup that says processed keeps polling until confirmed", async () => {
  const connection = stubConnection({ landSends: false, height: 200 });
  const seen = [null, { confirmationStatus: "processed", err: null }, null, { confirmationStatus: "confirmed", err: null }];
  let lookups = 0;
  connection.getSignatureStatuses = async () => ({ value: [seen[Math.min(lookups++, seen.length - 1)]] });
  const { chain, journal } = make({ connection });
  assert.equal((await chain.swap(SWAP)).status, "confirmed");
  assert.equal(journal.get(SWAP.intentId).status, "confirmed");
  assert.equal(lookups, 4);
});

test("a -32011 error with only the message (no code) also falls back to public devnet", async () => {
  const connection = stubConnection({ landSends: false });
  connection.getSignatureStatuses = async () => { throw new Error("failed to get signature status: Transaction history is not available from this node (-32011)"); };
  const pub = { getSignatureStatuses: async () => ({ value: [{ confirmationStatus: "finalized", err: null }] }) };
  const chain = createChain({ connection, signer: countingSigner(), journal: createJournal(memoryStore()), client: stubSdk(), publicConnection: () => pub, sleep: async () => {} });
  assert.equal(typeof (await chain.swap(SWAP)).signature, "string");
});

test("swap without minOut floors 99% of the quote (fraction .7 rounds down)", async () => {
  const pda = Keypair.generate().publicKey.toBase58();
  const pool = seedPool({ price: 0.3, depositRaw: 50 * USDC, nowS: NOW, endTs: NOW + 420 });
  const { chain, sdk } = make({ markets: new Map([[pda, marketAccount(pool)]]) });
  const [read] = await chain.readPools([pda]);
  let amountIn = 5 * USDC;
  const frac = (a) => { const x = quoteSwap(read, "usdcToYes", a, NOW).out * 0.99; return x - Math.trunc(x); };
  while (!(frac(amountIn) > 0.65 && frac(amountIn) < 0.75)) amountIn++;
  const scaled = quoteSwap(read, "usdcToYes", amountIn, NOW).out * 0.99;
  await chain.swap({ pda, direction: "usdcToYes", amountIn, intentId: "floor" });
  assert.equal(sdk.swaps[0].minOut, Math.trunc(scaled));
  assert.ok(scaled - sdk.swaps[0].minOut > 0.6, "rounding would have gone up");
});

test("restart: a status that appears on the lookup after blockhash expiry is confirmed, not expired", async () => {
  const sig = "5".repeat(88);
  const lines = [JSON.stringify({ id: SWAP.intentId, status: "sent", signature: sig, lastValidBlockHeight: 100 })];
  const connection = stubConnection({ height: 200 });
  let lookups = 0;
  connection.getSignatureStatuses = async () => ({ value: [++lookups === 2 ? { confirmationStatus: "confirmed", err: null } : null] });
  const { chain, journal } = make({ connection, journal: createJournal(memoryStore(lines)) });
  const r = await chain.swap(SWAP);
  assert.deepEqual(r, { signature: sig, status: "confirmed", sent: false });
  assert.equal(journal.get(SWAP.intentId).status, "confirmed");
  assert.equal(connection.sends, 0);
});

test("readPools and balances check the genesis hash before reading", async () => {
  const connection = stubConnection({ genesis: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" });
  connection.getBalance = async () => { connection.calls.push("getBalance"); return 0; };
  const { chain } = make({ connection });
  await assert.rejects(chain.readPools([SWAP.pda]), /genesis hash is not devnet/);
  await assert.rejects(chain.balances(), /genesis hash is not devnet/);
  assert.deepEqual(connection.calls.filter((c) => c !== "getGenesisHash"), []);
});

const killAtFirstSent = (lines) => {
  let killed = false;
  return { load: () => lines.slice(), append: (l) => { lines.push(l); if (!killed && JSON.parse(l).status === "sent") { killed = true; throw new Error("killed"); } } };
};
const confirmedAll = (lines) => new Map(lines.map((l) => [JSON.parse(l).signature, { confirmationStatus: "confirmed", err: null }]));
const CREATE = { name: "BTC test", durationSecs: 420, seedBps: 3000, depositUsdc: 50, intentId: "create-1" };

test("restart: createMarket sent before a crash returns the first signature and pda, no second market", async () => {
  const lines = [];
  const first = make({ journal: createJournal(killAtFirstSent(lines)) });
  await assert.rejects(first.chain.createMarket(CREATE), /killed/);
  const signature = JSON.parse(lines[0]).signature;
  const second = make({ connection: stubConnection({ statuses: confirmedAll(lines) }), journal: createJournal(memoryStore(lines)) });
  const r = await second.chain.createMarket(CREATE);
  assert.deepEqual([r.signature, r.pda, r.sent], [signature, first.sdk.marketPda, false]);
  assert.equal(second.connection.sends, 0);
  assert.equal(second.signer.signs, 0);
});

test("createMarket and resolve refuse a missing intent id", async () => {
  const { chain, connection } = make();
  await assert.rejects(chain.createMarket({ ...CREATE, intentId: undefined }), /needs an intentId/);
  await assert.rejects(chain.resolve(SWAP.pda, "no"), /needs an intentId/);
  await assert.rejects(chain.claimAll(SWAP.pda), /needs an intentId/);
  assert.equal(connection.sends, 0);
});

test("restart: resolve sent before a crash is not sent again", async () => {
  const lines = [];
  const first = make({ journal: createJournal(killAtFirstSent(lines)) });
  await assert.rejects(first.chain.resolve(SWAP.pda, "no", "resolve-1"), /killed/);
  const second = make({ connection: stubConnection({ statuses: confirmedAll(lines) }), journal: createJournal(memoryStore(lines)) });
  assert.equal(await second.chain.resolve(SWAP.pda, "no", "resolve-1"), JSON.parse(lines[0]).signature);
  assert.equal(second.connection.sends, 0);
});

test("restart: claimAll killed after the LP claim resends only the winnings claim", async () => {
  const lines = [];
  const first = make({ journal: createJournal(killAtFirstSent(lines)) });
  await assert.rejects(first.chain.claimAll(SWAP.pda, "claim-1"), /killed/);
  const lpSig = JSON.parse(lines[0]).signature;
  const second = make({ connection: stubConnection({ statuses: confirmedAll(lines) }), journal: createJournal(memoryStore(lines)) });
  const sigs = await second.chain.claimAll(SWAP.pda, "claim-1");
  assert.equal(sigs.length, 2);
  assert.equal(sigs[0], lpSig);
  assert.equal(second.connection.sends, 1);
  const again = await second.chain.claimAll(SWAP.pda, "claim-1");
  assert.deepEqual(again, sigs);
  assert.equal(second.connection.sends, 1);
});

test("recentSignatures looks up transactions in batches of at most 10 and finds every signer", async () => {
  const payer = Keypair.generate().publicKey;
  const connection = stubConnection();
  connection.getSignaturesForAddress = async () => Array.from({ length: 25 }, (_, i) => ({ signature: `sig${24 - i}`, err: null, blockTime: NOW }));
  const batches = [];
  connection.getTransactions = async (sigs) => { batches.push(sigs.length); return sigs.map(() => ({ transaction: { message: { staticAccountKeys: [payer] } } })); };
  const { chain } = make({ connection });
  const seen = await chain.recentSignatures(SWAP.pda, NOW - 10);
  assert.equal(batches.length, 3);
  assert.ok(batches.every((n) => n <= 10), String(batches));
  assert.equal(seen.length, 25);
  assert.deepEqual(seen.map((s) => s.signature), Array.from({ length: 25 }, (_, i) => `sig${i}`));
  assert.ok(seen.every((s) => s.signer === payer.toBase58()));
});

test("a swap journals its pool, direction, amount and burner on the signed record", async () => {
  const { chain, journal, signer } = make();
  await chain.swap(SWAP);
  const rec = journal.get(SWAP.intentId);
  assert.equal(rec.pda, SWAP.pda);
  assert.equal(rec.direction, SWAP.direction);
  assert.equal(rec.amountIn, SWAP.amountIn);
  assert.equal(rec.burner, signer.publicKey.toBase58());
});

test("recentSignatures pages back with before while a page is full and still inside the window", async () => {
  const payer = Keypair.generate().publicKey;
  const connection = stubConnection();
  const all = Array.from({ length: 250 }, (_, i) => ({ signature: `sig${249 - i}`, err: null, blockTime: NOW }));
  const calls = [];
  connection.getSignaturesForAddress = async (_pda, opts) => {
    calls.push(opts);
    const at = opts.before ? all.findIndex((s) => s.signature === opts.before) + 1 : 0;
    return all.slice(at, at + Math.min(opts.limit, 100));
  };
  const batches = [];
  connection.getTransactions = async (sigs) => { batches.push(sigs.length); return sigs.map(() => ({ transaction: { message: { staticAccountKeys: [payer] } } })); };
  const { chain } = make({ connection, chainOpts: { signaturePage: 100 } });
  const seen = await chain.recentSignatures(SWAP.pda, NOW - 10);
  assert.equal(calls.length, 3);
  assert.equal(calls[1].before, "sig150");
  assert.equal(seen.length, 250);
  assert.deepEqual(seen.map((s) => s.signature), Array.from({ length: 250 }, (_, i) => `sig${i}`));
  assert.ok(batches.every((n) => n <= 10));
});

test("recentSignatures stops paging once a full page reaches back before the window", async () => {
  const connection = stubConnection();
  const all = Array.from({ length: 300 }, (_, i) => ({ signature: `sig${299 - i}`, err: null, blockTime: i >= 250 ? NOW - 500 : NOW }));
  let calls = 0;
  connection.getSignaturesForAddress = async (_pda, opts) => {
    calls++;
    const at = opts.before ? all.findIndex((s) => s.signature === opts.before) + 1 : 0;
    return all.slice(at, at + 100);
  };
  connection.getTransactions = async (sigs) => sigs.map(() => ({ transaction: { message: { staticAccountKeys: [Keypair.generate().publicKey] } } }));
  const { chain } = make({ connection, chainOpts: { signaturePage: 100 } });
  const seen = await chain.recentSignatures(SWAP.pda, NOW - 10);
  assert.equal(calls, 3);
  assert.equal(seen.length, 250);
});

test("balances reads the LP claim from the position and market, as claimLpResiduals mints it", async () => {
  const shares = 56294995342131200000000n; // 200e6 shares
  const connection = stubConnection();
  connection.getBalance = async () => 1;
  const sdk = stubSdk();
  const half = (BigInt(100e6) << 48n).toString(); // half the shares: the reserve share is half the reserve
  sdk.fetchMarket = async () => ({
    yesMint: Keypair.generate().publicKey, noMint: Keypair.generate().publicKey, vault: Keypair.generate().publicKey,
    cumYesPerShare: "248499702741967", cumNoPerShare: "313775589532940", totalLpShares: shares.toString(),
    reserveYes: fixed(0), reserveNo: fixed(1000), resolved: true, winningSide: 1, endTs: { toString: () => String(NOW) },
  });
  sdk.fetchLpPosition = async () => ({ shares: shares.toString(), yesPerShareCheckpoint: "0", noPerShareCheckpoint: "0", excessYes: "2249198", excessNo: "0" });
  const { chain } = make({ connection, sdk });
  const b = await chain.balances(SWAP.pda);
  assert.equal(b.lpYes, 178818856); // A6 seeded: "Claimed: yes=178818856, no=222950965"
  assert.equal(b.lpNo, 222950965 + 1000);
  sdk.fetchLpPosition = async () => ({ shares: half, yesPerShareCheckpoint: "0", noPerShareCheckpoint: "0", excessYes: "0", excessNo: "0" });
  assert.equal((await chain.balances(SWAP.pda)).lpNo, Math.floor(222950965 / 2) + 500);
  sdk.fetchLpPosition = async () => null;
  assert.deepEqual([(await chain.balances(SWAP.pda)).lpYes, (await chain.balances(SWAP.pda)).lpNo], [0, 0]);
});
