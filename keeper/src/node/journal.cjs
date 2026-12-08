"use strict";
// Append-only file store for intents.createJournal. Each line is fsynced before the send it records.
// The store holds `<file>.lock` (our pid) until close(), so two processes cannot both send one intent. close() also
// runs on process exit and on SIGINT/SIGTERM; only a hard kill leaves a stale lock, which the next store takes over.
const fs = require("fs");
const path = require("path");

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
};

function lock(lockFile) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(lockFile, "wx");
      try { fs.writeSync(fd, String(process.pid)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      return;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    const text = fs.readFileSync(lockFile, "utf8").trim(); // empty: its owner crashed before writing the pid
    const pid = Number(text);
    if (attempt > 0 || (text !== "" && (!Number.isInteger(pid) || pid <= 0 || alive(pid)))) {
      throw new Error(`journal: ${lockFile} is locked by pid ${pid || "unknown"}`);
    }
    fs.rmSync(lockFile, { force: true }); // its owner is dead
  }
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
