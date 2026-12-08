"use strict";
// Append-only file store for intents.createJournal. Each line is fsynced before the send it records.
const fs = require("fs");
const path = require("path");

function fileStore(file) {
  return {
    load: () => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter((l) => l.trim()) : []),
    append(line) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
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
  };
}

module.exports = { fileStore };
