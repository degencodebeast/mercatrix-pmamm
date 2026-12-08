# OpenCode packet 4 questions (unclear rules, simplest choice taken)

Rule 7 of the packet: unclear rules go here, with the simplest choice and a log entry.
None of these blocked the tasks; the controller can overrule any of them.

1. `--deposit <mUSDC>` units. The packet says mUSDC and "convert to raw units with the
   mint's decimals; read them, do not assume". The repo uses mUSDC for whole mock-USDC
   units ("three pools of 50 mUSDC", keeper/src/scripted/evidence.cjs), and the SDK's own
   send helpers take human USDC. Choice: `--deposit 10` means 10 whole mock USDC,
   converted with the decimals read from the market's collateral mint. If the lead
   meant micro-USDC, say so before the live run: the README states the unit.

2. `keeper/node_modules` does not exist in this worktree, and rule 3 says to require the
   packages from there with no npm installs. Choice: a local symlink
   `keeper/node_modules -> ../b15-durations/keeper/node_modules` (a sibling worktree with
   an identical package-lock hash), ignored via `.git/info/exclude`. No tracked file
   under `keeper/` changed. The probe requires the packages through
   `createRequire` anchored at `keeper/package.json`, which honors the SDK's exports map
   (a plain path require cannot load `@pm-amm/sdk/math`).

3. Genesis check timing. Rule 6 requires the devnet genesis check before any send. It is
   silent on a dry run. Choice: the probe checks the genesis right after the host guard
   and exits 2 before any market read, dry run or not. This is stricter than the rule.

4. Exit code for the signer-is-the-authority refusal. The packet assigns exit 2 to the
   mainnet and genesis guards and says only "refuse" for the authority case. Choice:
   exit 1, because it is an input problem, not a cluster guard.

5. Step lines. "Each prints one line" is read as one line per read or action, so a step
   that reads the market and four balances prints two lines. With `--json` one object
   still comes at the end.

6. Doc disagreement to flag (rule from the facts section: log any disagreement).
   llms.txt says withdrawLiquidity shares are Q64.64. The SDK's own i80f48ToNumber
   divides by 2^48, the IDL types shares as u128, and keeper/src/chain.cjs treats
   position shares as i80f48. Choice: the probe follows the code (48 fractional bits).

7. Join-and-keep scope (task 3). The packet does not define its CLI or guards. Choices:
   no `--keypair` argument (nothing is signed, balances are reported as zeros), a
   mainnet-host refusal like the probe but no genesis check (the prototype only reads),
   and the keeper's own dry-run mode supplies the never-trade behavior.

8. Task 3 ran because time remained: tasks 1 and 2 were committed by about 13:35Z
   against a 16:00Z deadline.
