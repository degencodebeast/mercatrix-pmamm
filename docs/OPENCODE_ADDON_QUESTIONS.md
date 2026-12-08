# OpenCode add-on questions

Choices made where the packet did not specify a detail. Each got the simplest option.

1. **`node --test tools/test/` does not work on this machine's Node (v24.13.1).** Node treats a
   directory argument as a module to load and exits with `Cannot find module .../tools/test`.
   The packet's stated command cannot run as written. Choice: run
   `node --test 'tools/test/*.test.cjs'` (same file set, quoted glob). The SUMMARY quotes the
   working command's last line.
2. **Task 1, "the matched text"**: a rule can match several phrases on one line. Choice:
   `Finding.match` (and the printed `"..."`) is the whole trimmed line, so a judge can find it.
3. **Task 1, explicit file that cannot be read**: unspecified. Choice: print the error to
   stderr and exit 2 (a wrong path must not silently read as "0 findings").
4. **Task 1, tests spawn the real CLI** to assert process exit codes; that needs the Node
   built-in `node:child_process`, which is not in the packet's example list in rule 3 but is a
   Node 20+ built-in and needs no install. Choice: used it, tests only, never in the tools.
5. **Task 2, the forming-row guard**: the packet states "only when `now >= endTime`" for
   Kraken's last row. The same incompleteness applies to Coinbase's current-minute candle, so
   the guard is applied to both sources: with `nowMs < endMs` both candles count as absent and
   the result is `held` ("No coinbase candle ...", checked first). Same outcome the packet's
   test requires; nothing resolves before its minute has passed.
6. **Task 2, Kraken `result` key**: the response key is the pair name plus `last`. Choice: use
   the first key that is not `last`.

## Packet 2

1. **Task 1, "On start, if status.json exists, load it"**: `start()` begins scheduling and
   would make the restart test wait on a live run. Choice: load in `createSupervisor`,
   so `status()` shows the kept record before any `start()`; the CLI behavior is
   identical (it calls `createSupervisor` then `start`).
2. **Task 1, a run killed at `timeoutMs`**: the packet says "counts a timeout" only.
   Choice: `timeouts` grows and `failures` does not, but the run still counts as failed
   for `consecutiveFailures` and the 3-retry rule; a run killed by `stop()` touches no
   counter at all (the public record stays as it was).
3. **Task 1, the CLI needs task 2's server**: requiring `server.cjs` at module load would
   make the exit-2 test fail at the task-1 commit (the require throws before the env
   check can run). Choice: the CLI validates `KEEPER_CMD` first and requires
   `./server.cjs` only after, so a missing or malformed `KEEPER_CMD` exits 2 whether or
   not `server.cjs` exists yet.
4. **Task 2, "no run for `<n>` min"**: `n` is unspecified. Choice: `Math.floor` of the
   minutes since `lastRunAt`, or since `startedAt` when no run has finished yet.
5. **Task 1 tests, driving the schedule without real hours**: `node:test` mock timers are
   a Node built-in (no install) but behave differently from the docs I had in mind: on
   this Node (v24.13.1) the method is `reset()` (`disable()` does not exist), `apis`
   rejects `clearTimeout`, and a fixed poll-iteration budget expires in ~11 ms, before a
   real child finishes. Choice: a 10 s real-time `waitUntil`, and `stop()` before
   `reset()` in every `finally` (a live supervisor after `reset()` arms a REAL
   18_000_000 ms timer and hangs the test runner).

### Review fixes

6. **Fix 1, stop() also kills the process group**: the review mandated the group kill on
   timeout only. Spawning `detached: true` means an un-killed child would outlive the
   supervisor on stop. Choice: `stop()` uses the same group SIGTERM.
7. **Fix 1, 'exit' one turn later**: finishing the instant `'exit'` fires can miss a
   last stdout line still in the pipe. Choice: settle on `'exit'` after one
   `setImmediate` turn (which flushes the pending stream read) and keep `'close'` as the
   fast path; the settled guard takes whichever comes first, and no run ever waits on a
   grandchild's pipes.
8. **Fix 2, short env values**: a value like `1` from some `X_KEY` would replace every
   `1` in the text. Choice: env values shorter than 4 characters are not redacted;
   `api[-_]key=` matching is case-insensitive.
9. **Fix 3, the .dockerignore dance**: an excluded folder's contents cannot be
   re-included reliably. Choice: the git-style four-line form — exclude the folder's
   contents, re-include `fixtures`, exclude its contents, re-include only `ok.cjs` —
   which is correct under dockerignore's documented last-match-wins.
10. **Fix 4, the 120 floor is inclusive**: "below 120" rejected. Choice: 120 is valid;
    a missing or empty value still falls back to the default, only a present-but-bad
    value exits 2.
