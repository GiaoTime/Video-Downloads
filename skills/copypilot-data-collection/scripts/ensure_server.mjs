import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.COPY_PILOT_API_PORT || 8787);
const base = process.env.COPY_PILOT_API_BASE || `http://localhost:${port}`;

if (await isHealthy(base)) {
  console.log(JSON.stringify({ ok: true, base, started: false }));
  process.exit(0);
}

const serverScript = path.join(__dirname, "copypilot_api_server.mjs");
const logDir = path.join(process.cwd(), "work", "copypilot-data-collection");
fs.mkdirSync(logDir, { recursive: true });
const out = fs.openSync(path.join(logDir, "api-server.log"), "a");
const child = spawn(process.execPath, [serverScript], {
  env: { ...process.env, COPY_PILOT_API_PORT: String(port) },
  detached: true,
  stdio: ["ignore", out, out]
});
child.unref();

for (let i = 0; i < 30; i += 1) {
  await sleep(500);
  if (await isHealthy(base)) {
    console.log(JSON.stringify({ ok: true, base, started: true, pid: child.pid }));
    process.exit(0);
  }
}

console.error(JSON.stringify({ ok: false, message: `Failed to start API server at ${base}` }));
process.exit(1);

async function isHealthy(url) {
  try {
    const response = await fetch(`${url}/health`);
    const json = await response.json();
    return response.ok && json.ok;
  } catch {
    return false;
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
