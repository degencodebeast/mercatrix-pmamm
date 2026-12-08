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
