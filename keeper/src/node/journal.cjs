"use strict";
// Append-only file store for intents.createJournal. Each line is fsynced before the send it records.
// The store holds `<file>.lock` (our pid) until close(), so two processes cannot both send one intent.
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
    const pid = Number(fs.readFileSync(lockFile, "utf8"));
    if (attempt > 0 || !Number.isInteger(pid) || pid <= 0 || alive(pid)) {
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
    close() {
      if (!open) return;
      open = false;
      fs.rmSync(lockFile, { force: true });
    },
  };
}

module.exports = { fileStore };
