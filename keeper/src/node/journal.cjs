"use strict";
// Append-only file store for intents.createJournal. Each line is fsynced before the send it records.
const fs = require("fs");
const path = require("path");

function fileStore(file) {
  return {
    load: () => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : []),
    append(line) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const fd = fs.openSync(file, "a");
      try { fs.writeSync(fd, `${line}\n`); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    },
  };
}

module.exports = { fileStore };
