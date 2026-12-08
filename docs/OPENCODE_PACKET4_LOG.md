# OpenCode packet 4 log (third-party LP probe)

Run 8 Dec 2026, started about 13:20Z, worktree `wt/opencode-lp-probe`, branch
`opencode/lp-probe` from `pmamm-p0` at 8453197. All times UTC. Stop after the last task.

## Task 1. tools/lp-probe (commit b063e31)

TDD: the test file was written first and failed red with
`Error: Cannot find module '../lp-probe.cjs'` (the module did not exist), then the
implementation made it green. One fixture fix on the way: web3.js validates that the
secret key's last 32 bytes match the seed's derived public key, so the fake key file was
rebuilt from a fixed patterned seed (bytes (i*7+13) mod 256) with its derived public half;
no `Keypair.generate()`, nothing random, never used on chain.

Test command: `node --test 'tools/lp-probe/test/*.test.cjs'`
Summary: tests 8, pass 8, fail 0.

## Task 2. docs/THIRD_PARTY_LP.md (commit c39667a)

Sources read: `@pm-amm/sdk` README.md, llms.txt, dist/index.d.ts, dist/index.cjs, src/idl
(the IDL, not the docs, settles the shares format), docs/PRODUCT_FRAME.md,
docs/probes/PROBE_1C.md, docs/probes/SIM_DANGEROUS_CLAIM.md at the repo root.
35 lines. Every statement carries an SDK DOCS, CODE, DEVNET or UNTESTED label.
The lead's facts were verified and hold; one doc disagreement is recorded in the
findings and in the questions file (llms.txt says Q64.64 shares, the SDK's own
i80f48ToNumber uses 48 fractional bits, the IDL says u128).

## Task 3 (time remained). prototypes/join-and-keep (commit b9ea997)

TDD as in task 1: red first (`Cannot find module '../join-and-keep.cjs'`), then green.
The wrapper requires keeper/src/run.cjs and never edits keeper/src. Two test corrections
during the red-green cycle, both in the test, not the implementation: the keeper
correctly skips when the pool sits at fair with a zero wallet (assertion loosened to
what the test proves), and the stub feed rejects candle windows that are not minute
aligned, so the joined pool fixture endTs was aligned to the minute.

Test command: `node --test 'prototypes/join-and-keep/test/*.test.cjs'`
Summary: tests 4, pass 4, fail 0.

## Final state

- `git status --short`: empty.
- No live transactions, no key generation, no RPC calls from this packet: every test
  uses stubs, and no CLI was run against a real URL.
- `keeper/node_modules` is a local symlink to `../b15-durations/keeper/node_modules`
  (identical package-lock), ignored through `.git/info/exclude`; no tracked file under
  `keeper/` was touched and no npm install was run.
