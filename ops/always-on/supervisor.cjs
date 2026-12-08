"use strict";

// Hourly supervisor for the always-on devnet keeper. Runs one command on a
// schedule, forever, and keeps a public record in status.json that the status
// server (server.cjs) serves. The supervisor does not know what the command
// does; it never imports anything from keeper/.

const fs = require("node:fs");
const path = require("node:path");
const { spawn: defaultSpawn } = require("node:child_process");

// A cycle waits for its market and settles in-cycle only when
// (time-to-end - SAMPLE_LEAD_S) + SETTLE_TAIL_S + TIMEOUT_MARGIN_S <= INTERVAL_S - 60.
// With the cycle's constants and the default retry that is about 1290 s. The test
// recomputes the bound from the cycle's exported constants so this cannot drift.
const MIN_INTERVAL_S = 1500;

const SUMMARY_KEYS = ["marketsCreated", "settledOnTime", "held"];
const RETRY_LIMIT = 3;
const KILL_GRACE_MS = 10_000;
const STOP_WAIT_MS = 30_000;
const STDOUT_TAIL_BYTES = 8_192;
const ERROR_TAIL_LINES = 5;
const ERROR_LINE_MAX = 200;

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function parseCycleLine(line) {
  if (typeof line !== "string" || line === "") return null;
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj) || obj.event !== "cycle") return null;
  const summary = { event: "cycle" };
  for (const key of SUMMARY_KEYS) summary[key] = finiteNumber(obj[key]);
  return summary;
}

function lastNonEmptyLine(tail) {
  const lines = tail.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const trimmed = lines[i].trim();
    if (trimmed !== "") return trimmed;
  }
  return "";
}

// A command may echo its credentials. Before anything is stored, replace the
// values of RPC_URL, RPC_KEY and every *_KEY / *_SECRET env var, and any
// api-key= or api_key= query value, with "[redacted]". Values shorter than 4
// characters are skipped so a trivial env value cannot shred the text.
function redactLine(line) {
  let out = line;
  for (const name of Object.keys(process.env)) {
    if (
      name !== "RPC_URL" &&
      name !== "RPC_KEY" &&
      !name.endsWith("_KEY") &&
      !name.endsWith("_SECRET")
    ) {
      continue;
    }
    const value = process.env[name];
    if (typeof value !== "string" || value.length < 4) continue;
    out = out.split(value).join("[redacted]");
  }
  return out.replace(/(api[-_]key=)[^\s&"']*/gi, "$1[redacted]");
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createSupervisor(options) {
  const opts = options || {};
  if (
    !Array.isArray(opts.cmd) ||
    opts.cmd.length === 0 ||
    opts.cmd.some((a) => typeof a !== "string")
  ) {
    throw new TypeError("createSupervisor: cmd must be a non-empty array of strings");
  }
  if (typeof opts.stateDir !== "string" || opts.stateDir === "") {
    throw new TypeError("createSupervisor: stateDir is required");
  }
  const cmd = opts.cmd;
  const intervalMs = opts.intervalMs === undefined ? 3_600_000 : opts.intervalMs;
  const retryMs = opts.retryMs === undefined ? 300_000 : opts.retryMs;
  const timeoutMs = opts.timeoutMs === undefined ? intervalMs - 60_000 : opts.timeoutMs;
  const stateDir = opts.stateDir;
  const now = opts.now || Date.now;
  const spawn = opts.spawn || defaultSpawn;

  const statusFile = path.join(stateDir, "status.json");

  let startedAt = new Date(now()).toISOString();
  let lastRunAt = null;
  let lastExit = null;
  let lastDurationS = null;
  let runs = 0;
  let failures = 0;
  let consecutiveFailures = 0;
  let skipped = 0;
  let timeouts = 0;
  let totals = { marketsCreated: 0, settledOnTime: 0, held: 0 };
  let lastSummary = null;
  let lastErrorTail = [];

  let timer = null;
  let started = false;
  let stopped = false;
  let active = false;
  let currentRun = null;
  let killActive = null;

  function loadExisting() {
    let raw;
    try {
      raw = fs.readFileSync(statusFile, "utf8");
    } catch {
      return;
    }
    let obj;
    try {
      obj = JSON.parse(raw);
    } catch {
      const badPath = path.join(stateDir, `status.json.bad-${now()}`);
      try {
        fs.renameSync(statusFile, badPath);
      } catch {}
      console.error(`supervisor: could not parse ${statusFile}; moved it to ${badPath} and started fresh`);
      return;
    }
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return;
    runs = finiteNumber(obj.runs);
    failures = finiteNumber(obj.failures);
    if (obj.totals && typeof obj.totals === "object" && !Array.isArray(obj.totals)) {
      totals = {
        marketsCreated: finiteNumber(obj.totals.marketsCreated),
        settledOnTime: finiteNumber(obj.totals.settledOnTime),
        held: finiteNumber(obj.totals.held),
      };
    }
  }

  function buildStatus() {
    return {
      startedAt,
      lastRunAt,
      lastExit,
      lastDurationS,
      runs,
      failures,
      consecutiveFailures,
      skipped,
      timeouts,
      totals: {
        marketsCreated: totals.marketsCreated,
        settledOnTime: totals.settledOnTime,
        held: totals.held,
      },
      lastSummary,
      lastErrorTail: lastErrorTail.slice(),
      intervalS: Math.round(intervalMs / 1000),
    };
  }

  function writeStatus() {
    fs.mkdirSync(stateDir, { recursive: true });
    const tmp = `${statusFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(buildStatus(), null, 2) + "\n");
    fs.renameSync(tmp, statusFile);
  }

  function status() {
    return buildStatus();
  }

  function runOnce() {
    if (active) {
      skipped += 1;
      writeStatus();
      return Promise.resolve({ skipped: true });
    }
    active = true;
    const runStartedMs = now();
    return new Promise((resolve) => {
      let stdoutTail = "";
      let stderrTail = [];
      let stderrPartial = "";
      let killReason = null;
      let settled = false;
      let timeoutTimer = null;
      let graceTimer = null;

      let child;
      try {
        // detached: the child leads its own process group, so a timeout can
        // kill the whole group even if the command spawned children itself.
        child = spawn(cmd[0], cmd.slice(1), {
          stdio: ["ignore", "pipe", "pipe"],
          detached: true,
        });
      } catch (err) {
        active = false;
        resolve({ skipped: false, ok: false, exit: null, durationS: 0, timedOut: false });
        return;
      }

      const killGroup = (sig) => {
        if (child.pid) {
          try {
            process.kill(-child.pid, sig);
          } catch {}
        } else {
          try {
            child.kill(sig);
          } catch {}
        }
      };

      const finish = (exitCode) => {
        if (settled) return;
        settled = true;
        if (timeoutTimer) clearTimeout(timeoutTimer);
        if (graceTimer) clearTimeout(graceTimer);
        active = false;
        killActive = null;
        const endedMs = now();
        const durationS = Math.round(((endedMs - runStartedMs) / 1000) * 10) / 10;
        if (killReason !== "stop") {
          runs += 1;
          lastRunAt = new Date(endedMs).toISOString();
          lastExit = exitCode;
          lastDurationS = durationS;
          const summary = parseCycleLine(lastNonEmptyLine(stdoutTail));
          if (summary) {
            lastSummary = summary;
            for (const key of SUMMARY_KEYS) totals[key] += summary[key];
          } else {
            lastSummary = null;
          }
          lastErrorTail = stderrTail.slice(-ERROR_TAIL_LINES);
          if (killReason === "timeout") {
            timeouts += 1;
            consecutiveFailures += 1;
          } else if (exitCode === 0) {
            consecutiveFailures = 0;
          } else {
            failures += 1;
            consecutiveFailures += 1;
          }
          writeStatus();
        }
        resolve({
          skipped: false,
          ok: exitCode === 0 && killReason === null,
          exit: exitCode,
          durationS,
          timedOut: killReason === "timeout",
        });
      };

      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        stdoutTail = (stdoutTail + chunk).slice(-STDOUT_TAIL_BYTES);
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        stderrPartial += chunk;
        const parts = stderrPartial.split("\n");
        stderrPartial = parts.pop();
        for (const line of parts) stderrTail.push(redactLine(line).slice(0, ERROR_LINE_MAX));
        if (stderrTail.length > ERROR_TAIL_LINES) stderrTail = stderrTail.slice(-ERROR_TAIL_LINES);
      });
      child.on("error", (err) => {
        stderrTail.push(
          redactLine(String(err && err.message ? err.message : "spawn error")).slice(0, ERROR_LINE_MAX)
        );
        finish(null);
      });
      // A grandchild can hold the stdio pipes open after the child is gone, so
      // 'close' may never come. Finish on 'exit' (one turn later, so a last
      // stdout line still lands); 'close' settles the fast case first.
      child.on("exit", (code) => setImmediate(() => finish(code)));
      child.on("close", (code) => finish(code));

      killActive = (reason) => {
        if (settled) return;
        killReason = reason;
        killGroup("SIGTERM");
      };

      timeoutTimer = setTimeout(() => {
        killReason = "timeout";
        killGroup("SIGTERM");
        graceTimer = setTimeout(() => {
          killGroup("SIGKILL");
        }, KILL_GRACE_MS);
      }, timeoutMs);
    });
  }

  function nextDelayMs() {
    if (consecutiveFailures > 0 && consecutiveFailures <= RETRY_LIMIT) return retryMs;
    return intervalMs;
  }

  function armNext() {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(tick, nextDelayMs());
  }

  async function tick() {
    timer = null;
    if (stopped) return;
    if (active) {
      skipped += 1;
      writeStatus();
      armNext();
      return;
    }
    currentRun = runOnce();
    try {
      await currentRun;
    } finally {
      currentRun = null;
    }
    armNext();
  }

  function start() {
    if (started) return;
    started = true;
    writeStatus();
    currentRun = runOnce();
    Promise.resolve(currentRun).then(() => {
      currentRun = null;
      armNext();
    });
  }

  async function stop() {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (killActive) killActive("stop");
    if (currentRun) {
      await Promise.race([currentRun, sleep(STOP_WAIT_MS)]);
      currentRun = null;
    }
    writeStatus();
  }

  loadExisting();

  return { runOnce, start, stop, status };
}

function readSeconds(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 120) {
    console.error(
      `supervisor: ${name} must be a finite number of seconds, at least 120 (got "${raw}")`
    );
    process.exit(2);
  }
  return value;
}

function runCli() {
  const raw = process.env.KEEPER_CMD;
  const usage =
    'supervisor: KEEPER_CMD is required and must be a JSON array of strings, e.g. KEEPER_CMD=\'["node","keeper/bin/always-on-cycle.cjs"]\'';
  let cmd = null;
  if (raw !== undefined && raw !== "") {
    try {
      cmd = JSON.parse(raw);
    } catch {}
  }
  if (!Array.isArray(cmd) || cmd.length === 0 || cmd.some((a) => typeof a !== "string")) {
    console.error(usage);
    process.exit(2);
  }
  const intervalS = readSeconds("INTERVAL_S", 3600);
  if (intervalS < MIN_INTERVAL_S) {
    console.error(
      `supervisor: INTERVAL_S must be at least ${MIN_INTERVAL_S} (got ${intervalS}); a shorter interval holds every market`
    );
    process.exit(2);
  }
  const retryS = readSeconds("RETRY_S", 300);
  const stateDir = process.env.STATE_DIR || "/data";
  const port = Number(process.env.PORT || 8080);
  const intervalMs = intervalS * 1000;

  const supervisor = createSupervisor({
    cmd,
    intervalMs,
    retryMs: retryS * 1000,
    stateDir,
  });
  // server.cjs is task 2; it is required only after the env is validated.
  const { listen } = require("./server.cjs");
  const server = listen({ port, getStatus: supervisor.status, intervalMs, stateDir });

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    supervisor.stop().then(() => {
      server.close();
      process.exit(0);
    });
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  supervisor.start();
}

if (require.main === module) runCli();

module.exports = { MIN_INTERVAL_S, createSupervisor };
