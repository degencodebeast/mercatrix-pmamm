"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const { createJoinChain, main, USAGE } = require("../join-and-keep.cjs");
const { USDC, T0, recordedFeed, fakeClock, memoryRunStore } = require("../../../keeper/test/helpers/replay-fakes.cjs");
const { seedPool } = require("../../../keeper/src/curve.cjs");

const MARKET = "11111111111111111111111111111112";
const DEVNET_URL = "https://api.devnet.solana.com";
const MAINNET_URL = "https://api.mainnet-beta.solana.com";

function joinedPool(endTsS) {
  return {
    pda: MARKET,
    name: "joined",
    authority: "CreatorAuthority111111111111111111111111111",
    ...seedPool({ price: 0.5, depositRaw: 200 * USDC, nowS: T0 / 1000, endTs: endTsS }),
    resolved: false,
    winningSide: 0,
  };
}

const capture = () => {
  const out = [];
  const err = [];
  return { io: { log: (l) => out.push(l), err: (l) => err.push(l) }, out, err };
};

test("dry run adopts the joined market and sends nothing", async () => {
  const { io, out, err } = capture();
  const clock = fakeClock();
  const chain = createJoinChain({ marketPda: MARKET, readPools: async (pdas) => pdas.map((p) => (p === MARKET ? joinedPool(T0 / 1000 + 25 * 60) : null)) });
  const code = await main(["--rpc", DEVNET_URL, "--market", MARKET, "--steps", "4"], {
    io, clock, feed: recordedFeed(clock), chain, store: memoryRunStore(),
  });
  assert.equal(code, 0, err.join("\n"));
  assert.equal(chain.adopted.length, 1);
  assert.equal(chain.adopted[0].market, MARKET);
  assert.equal(chain.planned.swaps.length, 0);
  assert.equal(chain.planned.claims.length, 0);
  assert.equal(chain.blocked.length, 0);
  const text = out.join("\n");
  assert.match(text, new RegExp(`adopted market ${MARKET}`));
  assert.match(text, /decision: joined/);
  assert.match(text, /dry run done: nothing was sent/);
});

test("settle blocks resolve as authority-only and plans the claims", async () => {
  const { io, out, err } = capture();
  const clock = fakeClock();
  const chain = createJoinChain({ marketPda: MARKET, readPools: async (pdas) => pdas.map((p) => (p === MARKET ? joinedPool(Math.ceil((T0 / 1000 + 150) / 60) * 60) : null)) });
  const code = await main(["--rpc", DEVNET_URL, "--market", MARKET, "--steps", "999"], {
    io, clock, feed: recordedFeed(clock), chain, store: memoryRunStore(),
  });
  assert.equal(code, 0, err.join("\n"));
  assert.ok(chain.blocked.some((b) => b.kind === "resolve" && /authority/.test(b.reason)), "resolve is blocked with the authority reason");
  assert.equal(chain.planned.claims.length, 1);
  assert.equal(chain.planned.claims[0].pda, MARKET);
  const text = out.join("\n");
  assert.match(text, /resolve refused: authority-only/);
  assert.match(text, /dry run done: nothing was sent/);
});

test("a mainnet rpc host is refused before any read", async () => {
  const { io, out } = capture();
  let reads = 0;
  const code = await main(["--rpc", MAINNET_URL, "--market", MARKET], {
    io, readPools: async () => { reads++; return []; },
  });
  assert.equal(code, 2);
  assert.equal(reads, 0);
  assert.match(out.join("\n"), /mainnet/);
});

test("a missing market is a usage error", async () => {
  const { io, err } = capture();
  const code = await main(["--rpc", DEVNET_URL], { io });
  assert.notEqual(code, 0);
  assert.match(err.join("\n"), new RegExp(USAGE.split("\n")[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
});
