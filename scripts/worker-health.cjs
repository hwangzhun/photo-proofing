/* eslint-disable @typescript-eslint/no-require-imports -- Standalone Node container health probe. */
const fs = require("node:fs");
try {
  const heartbeat = Number(
    fs.readFileSync("/tmp/photo-proofing-worker-health", "utf8"),
  );
  if (!Number.isFinite(heartbeat) || Date.now() - heartbeat > 45_000)
    process.exitCode = 1;
} catch {
  process.exitCode = 1;
}
