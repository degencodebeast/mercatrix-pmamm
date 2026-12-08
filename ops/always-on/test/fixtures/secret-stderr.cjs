"use strict";
// Prints env-supplied FAKE secrets and an api-key query to stderr, then fails.
const lines = [];
for (const name of ["RPC_URL", "RPC_KEY", "DEMO_SECRET", "OTHER_KEY"]) {
  if (process.env[name]) lines.push(`${name}=${process.env[name]}`);
}
lines.push("bad call api-key=abcdef123456&x=1 and api_key=zzz999zzz999");
process.stderr.write(lines.join("\n") + "\n");
process.exit(1);
