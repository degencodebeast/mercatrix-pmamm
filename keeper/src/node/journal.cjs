"use strict";
// Append-only file store for intents.createJournal. Each line is fsynced before the send it records.
// The store holds `<file>.lock` (our pid) until close(), so two processes cannot both send one intent. close() also
// runs on process exit and on SIGINT/SIGTERM. Only the owner ever removes a lock: Node has no kernel file lock, so
// any remove-then-create takeover lets two live processes hold it. A hard kill leaves the lock for a human to delete.
const fs = require("fs");
const path = require("path");

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
};

const readLock = (lockFile) => {
  try { return fs.readFileSync(lockFile, "utf8").trim(); } catch (e) { if (e.code === "ENOENT") return null; throw e; }
};

const describeHolder = (lockFile) => {
  const text = readLock(lockFile);
  if (text === null) return "was released while we checked it; start again";
  const pid = Number(text);
  if (!Number.isInteger(pid) || pid <= 0) return "holds no pid; if no keeper is running, delete this file and start again";
  return `is held by pid ${pid}, which is ${alive(pid) ? "alive" : "not running"}; if no keeper is running, delete this file and start again`;
};

// link() is atomic and fails if the lock exists, and the pid is written before it: a lock is never seen empty.
function lock(lockFile) {
  const tmp = `${lockFile}.${process.pid}`;
  const fd = fs.openSync(tmp, "w");
  try { fs.writeSync(fd, String(process.pid)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try {
    fs.linkSync(tmp, lockFile);
    return;
  } catch (e) {
    if (e.code !== "EEXIST") throw e;
  } finally { try { fs.rmSync(tmp, { force: true }); } catch { /* a leftover temp file holds only our pid */ } }
  throw new Error(`journal: ${lockFile} ${describeHolder(lockFile)}`);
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
    if (readLock(lockFile) === String(process.pid)) fs.rmSync(lockFile, { force: true });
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
