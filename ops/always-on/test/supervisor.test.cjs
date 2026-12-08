"use strict";

const { test, mock } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync, spawn } = require("node:child_process");

const { createSupervisor } = require("../supervisor.cjs");
const { handle } = require("../server.cjs");

const NODE = process.execPath;
const FIXTURES = path.join(__dirname, "fixtures");
const STATE_ROOT = path.join(__dirname, "tmp-state");

const okCmd = () => [NODE, path.join(FIXTURES, "ok.cjs")];
const failCmd = () => [NODE, path.join(FIXTURES, "fail.cjs")];
const hangCmd = () => [NODE, path.join(FIXTURES, "hang.cjs")];
const slowOkCmd = () => [NODE, path.join(FIXTURES, "slow-ok.cjs")];
const plainCmd = () => [NODE, path.join(FIXTURES, "plain.cjs")];
const flakyCmd = (marker) => [NODE, path.join(FIXTURES, "flaky.cjs"), marker];

function tmpStateDir(name) {
  const dir = path.join(
    STATE_ROOT,
    `${name}-${Date.now()}-${Math.floor(Math.random() * 1e9)}`
  );
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

async function waitUntil(fn, label, ms = 10_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(`timed out waiting for ${label}`);
}

test("a run whose last line is the cycle JSON adds to totals, and two runs add up", async () => {
  const stateDir = tmpStateDir("totals");
  try {
    const sup = createSupervisor({ cmd: okCmd(), intervalMs: 3_600_000, stateDir });
    const first = await sup.runOnce();
    assert.equal(first.skipped, false);
    assert.equal(first.ok, true);
    assert.equal(first.exit, 0);
    let st = sup.status();
    assert.equal(st.runs, 1);
    assert.deepEqual(st.totals, { marketsCreated: 1, settledOnTime: 1, held: 0 });
    assert.deepEqual(st.lastSummary, {
      event: "cycle",
      marketsCreated: 1,
      settledOnTime: 1,
      held: 0,
    });
    await sup.runOnce();
    st = sup.status();
    assert.equal(st.runs, 2);
    assert.deepEqual(st.totals, { marketsCreated: 2, settledOnTime: 2, held: 0 });
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a last line that is not the cycle JSON keeps the totals and sets lastSummary to null", async () => {
  const stateDir = tmpStateDir("plain");
  try {
    const a = createSupervisor({ cmd: okCmd(), stateDir });
    await a.runOnce();
    const b = createSupervisor({ cmd: plainCmd(), stateDir });
    const r = await b.runOnce();
    assert.equal(r.ok, true);
    const st = b.status();
    assert.equal(st.runs, 2);
    assert.deepEqual(st.totals, { marketsCreated: 1, settledOnTime: 1, held: 0 });
    assert.equal(st.lastSummary, null);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a run that exits 1 counts a failure, sets consecutiveFailures; a later success resets it", async () => {
  const stateDir = tmpStateDir("flaky");
  const marker = path.join(stateDir, "marker");
  try {
    const sup = createSupervisor({ cmd: flakyCmd(marker), stateDir });
    const bad = await sup.runOnce();
    assert.equal(bad.ok, false);
    assert.equal(bad.exit, 1);
    let st = sup.status();
    assert.equal(st.runs, 1);
    assert.equal(st.failures, 1);
    assert.equal(st.consecutiveFailures, 1);
    const good = await sup.runOnce();
    assert.equal(good.ok, true);
    st = sup.status();
    assert.equal(st.failures, 1);
    assert.equal(st.consecutiveFailures, 0);
    assert.deepEqual(st.totals, { marketsCreated: 1, settledOnTime: 0, held: 1 });
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a failed run is retried after retryMs; after 3 retries in a row the interval wins", async () => {
  const stateDir = tmpStateDir("retry");
  const intervalMs = 18_000_000;
  const retryMs = 300_000;
  mock.timers.enable({ apis: ["setTimeout"] });
  let sup;
  try {
    sup = createSupervisor({ cmd: failCmd(), intervalMs, retryMs, stateDir });
    sup.start();
    await waitUntil(() => sup.status().runs === 1, "the first run");
    // retry 1 at +retryMs
    mock.timers.tick(retryMs - 1);
    assert.equal(sup.status().runs, 1);
    mock.timers.tick(1);
    await waitUntil(() => sup.status().runs === 2, "retry 1");
    // retry 2 at +retryMs
    mock.timers.tick(retryMs - 1);
    assert.equal(sup.status().runs, 2);
    mock.timers.tick(1);
    await waitUntil(() => sup.status().runs === 3, "retry 2");
    // retry 3 at +retryMs
    mock.timers.tick(retryMs);
    await waitUntil(() => sup.status().runs === 4, "retry 3");
    assert.equal(sup.status().consecutiveFailures, 4);
    // four failures in a row: the next wait is a full interval, not retryMs
    mock.timers.tick(retryMs);
    assert.equal(sup.status().runs, 4);
    mock.timers.tick(intervalMs - retryMs - 1);
    assert.equal(sup.status().runs, 4);
    mock.timers.tick(1);
    await waitUntil(() => sup.status().runs === 5, "the interval run");
  } finally {
    // stop first: after reset() the supervisor would arm a REAL 5-hour timer
    if (sup) await sup.stop();
    mock.timers.reset();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a run that hangs is killed at timeoutMs and counts a timeout", async () => {
  const stateDir = tmpStateDir("hang");
  try {
    const sup = createSupervisor({ cmd: hangCmd(), intervalMs: 3_600_000, timeoutMs: 300, stateDir });
    const r = await sup.runOnce();
    assert.equal(r.ok, false);
    assert.equal(r.timedOut, true);
    const st = sup.status();
    assert.equal(st.timeouts, 1);
    assert.equal(st.failures, 0);
    assert.equal(st.lastExit, null);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a second runOnce while one is active is skipped, not started", async () => {
  const stateDir = tmpStateDir("skip");
  try {
    const sup = createSupervisor({ cmd: slowOkCmd(), stateDir });
    const first = sup.runOnce();
    const second = await sup.runOnce();
    assert.equal(second.skipped, true);
    assert.equal(sup.status().runs, 0);
    assert.equal(sup.status().skipped, 1);
    await first;
    const st = sup.status();
    assert.equal(st.runs, 1);
    assert.equal(st.skipped, 1);
    assert.deepEqual(st.totals, { marketsCreated: 0, settledOnTime: 1, held: 0 });
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("status.json has the pinned shape and no tmp file is left behind", async () => {
  const stateDir = tmpStateDir("shape");
  try {
    const sup = createSupervisor({ cmd: okCmd(), stateDir });
    await sup.runOnce();
    const file = path.join(stateDir, "status.json");
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.deepEqual(Object.keys(saved).sort(), [
      "consecutiveFailures",
      "failures",
      "intervalS",
      "lastDurationS",
      "lastErrorTail",
      "lastExit",
      "lastRunAt",
      "lastSummary",
      "runs",
      "skipped",
      "startedAt",
      "timeouts",
      "totals",
    ]);
    assert.deepEqual(Object.keys(saved.totals).sort(), ["held", "marketsCreated", "settledOnTime"]);
    assert.equal(saved.intervalS, 3600);
    assert.equal(saved.runs, 1);
    assert.equal(saved.lastExit, 0);
    assert.equal(saved.startedAt, sup.status().startedAt);
    assert.equal(saved.lastRunAt, sup.status().lastRunAt);
    assert.ok(!fs.existsSync(path.join(stateDir, "status.json.tmp")));
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a restart keeps the public record from status.json", async () => {
  const stateDir = tmpStateDir("restart");
  try {
    const a = createSupervisor({ cmd: okCmd(), stateDir, now: () => 1_700_000_000_000 });
    await a.runOnce();
    await a.runOnce();
    const b = createSupervisor({ cmd: failCmd(), stateDir, now: () => 1_700_000_600_000 });
    const st = b.status();
    assert.equal(st.runs, 2);
    assert.equal(st.failures, 0);
    assert.deepEqual(st.totals, { marketsCreated: 2, settledOnTime: 2, held: 0 });
    assert.equal(st.startedAt, new Date(1_700_000_600_000).toISOString());
    assert.equal(st.lastRunAt, null);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a corrupt status.json is renamed to status.json.bad-<ms> and a fresh record starts", async () => {
  const stateDir = tmpStateDir("corrupt");
  try {
    fs.writeFileSync(path.join(stateDir, "status.json"), "{not json");
    const sup = createSupervisor({ cmd: okCmd(), stateDir, now: () => 1_700_001_000_000 });
    let st = sup.status();
    assert.equal(st.runs, 0);
    assert.deepEqual(st.totals, { marketsCreated: 0, settledOnTime: 0, held: 0 });
    assert.ok(fs.existsSync(path.join(stateDir, "status.json.bad-1700001000000")));
    await sup.runOnce();
    st = sup.status();
    assert.equal(st.runs, 1);
    assert.ok(fs.existsSync(path.join(stateDir, "status.json")));
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("stop sends SIGTERM to a running child, writes status.json and resolves", async () => {
  const stateDir = tmpStateDir("stop");
  try {
    const sup = createSupervisor({ cmd: hangCmd(), stateDir });
    const run = sup.runOnce();
    await new Promise((resolve) => setTimeout(resolve, 150));
    await sup.stop();
    const r = await run;
    assert.equal(r.ok, false);
    assert.equal(r.timedOut, false);
    assert.ok(fs.existsSync(path.join(stateDir, "status.json")));
    const st = sup.status();
    assert.equal(st.runs, 0);
    assert.equal(st.timeouts, 0);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("lastErrorTail never holds more than 5 stderr lines of at most 200 characters", async () => {
  const stateDir = tmpStateDir("tail");
  try {
    const sup = createSupervisor({ cmd: failCmd(), stateDir });
    await sup.runOnce();
    const st = sup.status();
    assert.equal(st.lastErrorTail.length, 5);
    for (const line of st.lastErrorTail) assert.ok(line.length <= 200);
    assert.equal(st.lastErrorTail[0].slice(0, 3), "E4 ");
    assert.equal(st.lastErrorTail[4].slice(0, 3), "E8 ");
    const saved = JSON.parse(fs.readFileSync(path.join(stateDir, "status.json"), "utf8"));
    assert.equal(saved.lastErrorTail.length, 5);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a hung grandchild is killed with its process group; the next runOnce starts", async () => {
  const stateDir = tmpStateDir("grandchild");
  try {
    const sup = createSupervisor({
      cmd: ["sh", "-c", "sleep 20; true"],
      intervalMs: 3_600_000,
      timeoutMs: 300,
      stateDir,
    });
    const t0 = Date.now();
    const first = await sup.runOnce();
    const elapsed = Date.now() - t0;
    assert.equal(first.timedOut, true);
    assert.ok(elapsed < 2_000, `the run took ${elapsed} ms; the grandchild locked the supervisor`);
    const st = sup.status();
    assert.equal(st.timeouts, 1);
    assert.equal(st.runs, 1);
    // the supervisor is free again: the next runOnce starts at once
    const second = await sup.runOnce();
    assert.equal(second.skipped, false);
    assert.equal(second.timedOut, true);
    assert.equal(sup.status().timeouts, 2);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("lastErrorTail redacts RPC_URL, *_KEY, *_SECRET env values and api-key query values", async () => {
  const stateDir = tmpStateDir("redact");
  const secrets = {
    RPC_URL: "https://fake.example.devnet/rpc-path-xyz",
    RPC_KEY: "fake-rpc-key-value-1234567890",
    DEMO_SECRET: "fake-demo-secret-value-9876543210",
    OTHER_KEY: "fake-other-key-value-5555555555",
  };
  const before = {};
  for (const [name, value] of Object.entries(secrets)) {
    before[name] = process.env[name];
    process.env[name] = value;
  }
  try {
    const sup = createSupervisor({
      cmd: [NODE, path.join(FIXTURES, "secret-stderr.cjs")],
      stateDir,
    });
    await sup.runOnce();
    const st = sup.status();
    const text = st.lastErrorTail.join("\n");
    for (const value of Object.values(secrets)) {
      assert.ok(!text.includes(value), `stderr value leaked into lastErrorTail: ${value}`);
    }
    assert.ok(text.includes("[redacted]"), "a redaction marker appears");
    assert.ok(!text.includes("abcdef123456"), "api-key query value leaked");
    assert.match(text, /api-key=\[redacted\]/);
    assert.match(text, /api_key=\[redacted\]/);

    const saved = fs.readFileSync(path.join(stateDir, "status.json"), "utf8");
    for (const value of Object.values(secrets)) {
      assert.ok(!saved.includes(value), `value leaked into status.json: ${value}`);
    }
    assert.ok(!saved.includes("abcdef123456"), "api-key value leaked into status.json");

    // and what /status serves from this record
    const res = handle(
      { method: "GET", path: "/status" },
      { status: st, nowMs: Date.now(), intervalMs: 3_600_000 }
    );
    for (const value of Object.values(secrets)) {
      assert.ok(!res.body.includes(value), `value leaked into the /status body: ${value}`);
    }
    assert.ok(!res.body.includes("abcdef123456"), "api-key value leaked into the /status body");
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("INTERVAL_S and RETRY_S must be finite numbers of at least 120; 1h still works", async () => {
  const script = path.join(__dirname, "..", "supervisor.cjs");
  const stateDir = tmpStateDir("interval-ok");
  let live;
  try {
    const baseEnv = {
      KEEPER_CMD: JSON.stringify(okCmd()),
      INTERVAL_S: "3600",
      RETRY_S: "300",
      PORT: "0",
    };
    for (const patch of [
      { INTERVAL_S: "0" },
      { INTERVAL_S: "60" },
      { INTERVAL_S: "abc" },
      { RETRY_S: "0" },
      { RETRY_S: "60" },
      { RETRY_S: "abc" },
    ]) {
      const bad = spawnSync(NODE, [script], {
        encoding: "utf8",
        timeout: 3_000,
        env: { ...baseEnv, ...patch, STATE_DIR: stateDir },
      });
      assert.equal(bad.status, 2, `expected exit 2 for ${JSON.stringify(patch)}`);
      assert.match(bad.stderr, /INTERVAL_S|RETRY_S/);
    }

    // a full hour is accepted and the CLI runs end to end
    live = spawn(NODE, [script], {
      env: { ...baseEnv, STATE_DIR: stateDir },
      stdio: "ignore",
    });
    await waitUntil(
      () => {
        try {
          const saved = JSON.parse(fs.readFileSync(path.join(stateDir, "status.json"), "utf8"));
          return saved.runs >= 1 && saved.intervalS === 3600;
        } catch {
          return false;
        }
      },
      "the first run with INTERVAL_S=3600"
    );
    live.kill("SIGTERM");
    const exitCode = await new Promise((resolve) => live.once("exit", resolve));
    assert.equal(exitCode, 0);
  } finally {
    if (live && live.exitCode === null) live.kill("SIGKILL");
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("the CLI exits 2 with a clear message when KEEPER_CMD is missing or malformed", () => {
  const script = path.join(__dirname, "..", "supervisor.cjs");
  const missing = spawnSync(NODE, [script], { encoding: "utf8", env: {} });
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /KEEPER_CMD/);

  const notAnArray = spawnSync(NODE, [script], { encoding: "utf8", env: { KEEPER_CMD: "node" } });
  assert.equal(notAnArray.status, 2);
  assert.match(notAnArray.stderr, /KEEPER_CMD/);

  const notStrings = spawnSync(NODE, [script], {
    encoding: "utf8",
    env: { KEEPER_CMD: JSON.stringify(["node", 5]) },
  });
  assert.equal(notStrings.status, 2);
  assert.match(notStrings.stderr, /KEEPER_CMD/);
});

test("MIN_INTERVAL_S covers the cycle's worst-case in-cycle settle, recomputed from its constants", () => {
  const { MIN_INTERVAL_S } = require("../supervisor.cjs");
  const c = require("../../../keeper/scripts/always-on-cycle.cjs").CONSTANTS;
  const retryS = 300;
  const timeToEnd = c.END_MARGIN_S + retryS + c.END_ROUNDING_S;
  const need = timeToEnd - c.SAMPLE_LEAD_S + c.SETTLE_TAIL_S + c.TIMEOUT_MARGIN_S + 60;
  assert.ok(MIN_INTERVAL_S >= need, `MIN_INTERVAL_S ${MIN_INTERVAL_S} < needed ${need}`);
});

test("the supervisor refuses to start when INTERVAL_S is below MIN_INTERVAL_S", () => {
  const { MIN_INTERVAL_S } = require("../supervisor.cjs");
  const run = (s) =>
    spawnSync(NODE, [path.join(__dirname, "..", "supervisor.cjs")], {
      env: { ...process.env, KEEPER_CMD: JSON.stringify(okCmd()), INTERVAL_S: String(s), STATE_DIR: tmpStateDir("minint"), PORT: "0" },
      encoding: "utf8",
      timeout: 1500,
    });
  const bad = run(MIN_INTERVAL_S - 1);
  assert.notEqual(bad.status, 0);
  assert.notEqual(bad.status, null);
  assert.match(bad.stderr, /INTERVAL_S.*at least 1500/);
  assert.equal(bad.stderr.trim().split("\n").length, 1);
});
