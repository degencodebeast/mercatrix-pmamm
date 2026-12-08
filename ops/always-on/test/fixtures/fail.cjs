"use strict";
// Failing cycle: eight long stderr lines, then exit 1.
for (let i = 1; i <= 8; i++) {
  process.stderr.write(`E${i} ` + "x".repeat(300) + "\n");
}
process.exit(1);
