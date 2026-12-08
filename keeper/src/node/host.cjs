"use strict";
// Node wiring for run.cjs: env RPC connection, keypair signer, file journal, live feed, run folder. The run folder
// holds run.json (resume point), journal.jsonl, forecast.json (write-once), settlement-samples.json and state.json.
const fs = require("fs");
const path = require("path");
const { createChain } = require("../chain.cjs");
const { createJournal } = require("../intents.cjs");
const { createRun } = require("../run.cjs");
const { fileStore } = require("./journal.cjs");
const { loadKeypairSigner } = require("./keypair.cjs");
const { connectionFromEnv } = require("./connection.cjs");
const { liveFeed } = require("./feed.cjs");
const { writeAtomic, writeOnce, readText } = require("./files.cjs");
const { walletAudit } = require("./walletdelta.cjs");

const SAMPLES = "settlement-samples.json";

function runFolderStore(runDir) {
  const at = (name) => path.join(runDir, name);
  const json = (name) => { const t = readText(at(name)); return t === null ? null : JSON.parse(t); };
  return {
    samplesFile: SAMPLES,
    loadRun: () => json("run.json"),
    saveRun: (run) => writeAtomic(at("run.json"), JSON.stringify(run)),
    loadSamples: () => json(SAMPLES),
    saveSamples: (samples) => writeAtomic(at(SAMPLES), JSON.stringify(samples)),
    readCommit: () => readText(at("forecast.json")),
    writeCommit: (text) => writeOnce(at("forecast.json"), text),
    writeState: (state) => writeAtomic(at("state.json"), `${JSON.stringify(state, null, 2)}\n`),
  };
}

const realClock = { nowMs: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

// A stale journal lock throws here (journal.cjs refuses it); the caller prints the error and stops.
async function runInFolder(config, { runDir, keyFile, env = process.env, hooks, chains, log }) {
  fs.mkdirSync(runDir, { recursive: true });
  const { connection } = connectionFromEnv(env);
  const journalStore = fileStore(path.join(runDir, "journal.jsonl"));
  try {
    const chain = createChain({ connection, signer: loadKeypairSigner(keyFile), journal: createJournal(journalStore) });
    const audit = walletAudit(chain.publicKey);
    const stopFile = path.join(runDir, "stop");
    const run = createRun(config, {
      clock: realClock, feed: liveFeed({ asset: config.asset ?? "BTC" }), chain, chains, hooks, log,
      store: runFolderStore(runDir), stopRequested: () => fs.existsSync(stopFile), usdcChanges: audit.changes,
    });
    return { run: await run.start(), chain };
  } finally {
    journalStore.close();
  }
}

module.exports = { runFolderStore, runInFolder, realClock };
