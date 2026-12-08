"use strict";
// Append-only file store for intents.createJournal. Each line is fsynced before the send it records.
// The store holds `<file>.lock` (our pid) until close(), so two processes cannot both send one intent. close() also
// runs on process exit and on SIGINT/SIGTERM; only a hard kill leaves a stale lock, which the next store takes over.
const fs = require("fs");
const path = require("path");

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
};

// link() is atomic and fails if the lock exists, and the pid is written before it: a lock is never seen empty.
const tryLink = (tmp, lockFile) => {
  try { fs.linkSync(tmp, lockFile); return true; } catch (e) { if (e.code === "EEXIST") return false; throw e; }
};

function lock(lockFile) {
  const tmp = `${lockFile}.${process.pid}`;
  const fd = fs.openSync(tmp, "w");
  try { fs.writeSync(fd, String(process.pid)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try {
    if (tryLink(tmp, lockFile)) return;
    // Takeover only under `<lock>.takeover`, re-reading the lock there: a rival that took over first is alive and wins.
    const takeover = `${lockFile}.takeover`;
    let held;
    try { held = fs.openSync(takeover, "wx"); } catch (e) {
      if (e.code !== "EEXIST") throw e;
      throw new Error(`journal: another process is taking over ${lockFile}; if no keeper runs, remove ${takeover}`);
    }
    try {
      let text = null;
      try { text = fs.readFileSync(lockFile, "utf8").trim(); } catch (e) { if (e.code !== "ENOENT") throw e; }
      if (text !== null) {
        const pid = Number(text);
        if (!Number.isInteger(pid) || pid <= 0) throw new Error(`journal: ${lockFile} holds no pid; if no keeper runs, remove it`);
        if (alive(pid)) throw new Error(`journal: ${lockFile} is locked by pid ${pid}`);
        fs.rmSync(lockFile, { force: true }); // its owner is dead
      }
      if (!tryLink(tmp, lockFile)) throw new Error(`journal: ${lockFile} is locked by another process`);
    } finally { fs.closeSync(held); fs.rmSync(takeover, { force: true }); }
  } finally { fs.rmSync(tmp, { force: true }); }
}

function fileStore(file) {
  const lockFile = `${file}.lock`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  lock(lockFile);
  let open = true;
  // Close, then let the signal do its default (end the process) unless someone else handles it.
  const onSignal = (sig) => { close(); if (process.listenerCount(sig) === 0) process.kill(process.pid, sig); };
  function close() {
    if (!open) return;
    open = false;
    process.off("exit", close).off("SIGINT", onSignal).off("SIGTERM", onSignal);
    fs.rmSync(lockFile, { force: true });
  }
  process.on("exit", close).on("SIGINT", onSignal).on("SIGTERM", onSignal);
  return {
    load: () => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter((l) => l.trim()) : []),
    append(line) {
      if (!open) throw new Error("journal: store is closed");
      const fd = fs.openSync(file, "a+");
      try {
        // A crash mid-write leaves a torn last line with no newline; end it so this record stays on its own line.
        const { size } = fs.fstatSync(fd);
        const last = Buffer.alloc(1);
        const torn = size > 0 && fs.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a;
        fs.writeSync(fd, `${torn ? "\n" : ""}${line}\n`);
        fs.fsyncSync(fd);
      } finally { fs.closeSync(fd); }
    },
    close,
  };
}

module.exports = { fileStore };
