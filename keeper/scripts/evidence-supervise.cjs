#!/usr/bin/env node
"use strict";
// Usage: evidence-supervise.cjs <runId> [-- command args...]
// Runs the command (default: evidence-run.cjs --resume <runId>) again 5 s after any exit that is not a finished run.
// A finished run exits 0 (PASS) or 1 after printing a "PASS" or "FAIL" step; both end the loop.
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");

const RESTART_MS = Number(process.env.SUPERVISE_RESTART_MS ?? 5000);

function supervise({ command, args, onLine = () => {}, log, restartMs = RESTART_MS, maxRestarts = Infinity }) {
  return new Promise((resolve) => {
    let restarts = 0;
    const launch = () => {
      let done = false;
      const child = spawn(command, args, { stdio: ["ignore", "pipe", "inherit"] });
      let buf = "";
      child.stdout.on("data", (d) => {
        process.stdout.write(d);
        buf += d;
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (/"step":"(PASS|FAIL)"/.test(line)) done = true;
          onLine(line);
        }
      });
      child.on("error", (e) => log({ step: "supervise spawn error", error: e.message }));
      child.on("close", (code, signal) => {
        if (done) { log({ step: "supervise done", code, restarts }); return resolve({ code, restarts }); }
        restarts++;
        if (restarts > maxRestarts) { log({ step: "supervise gave up", restarts }); return resolve({ code, restarts, gaveUp: true }); }
        log({ step: "supervise restart", n: restarts, exitCode: code, signal, inMs: restartMs, at: new Date().toISOString() });
        setTimeout(launch, restartMs);
      });
    };
    launch();
  });
}

if (require.main === module) {
  const [runId, ...rest] = process.argv.slice(2);
  if (!runId) { console.error("usage: evidence-supervise.cjs <runId> [-- command args...]"); process.exit(2); }
  const cmd = rest[0] === "--" ? rest.slice(1) : [process.execPath, `--env-file=${process.env.EVIDENCE_ENV_FILE ?? ".env"}`, path.join(__dirname, "evidence-run.cjs"), "--resume", runId];
  const logFile = path.join(__dirname, "..", "runs", "evidence", runId, "restarts.log");
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const log = (o) => { const l = JSON.stringify(o); console.log(l); fs.appendFileSync(logFile, `${l}\n`); };
  supervise({ command: cmd[0], args: cmd.slice(1), log }).then((r) => process.exit(r.code ?? 1));
}

module.exports = { supervise };
