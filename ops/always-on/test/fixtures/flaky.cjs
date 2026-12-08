"use strict";
// Fails on the first call, succeeds on later calls. argv[2] is a marker file path.
const fs = require("node:fs");
const marker = process.argv[2];
if (fs.existsSync(marker)) {
  console.log(JSON.stringify({ event: "cycle", marketsCreated: 1, settledOnTime: 0, held: 1 }));
} else {
  fs.writeFileSync(marker, "1");
  process.stderr.write("not ready yet\n");
  process.exit(1);
}
