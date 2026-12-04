#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));
const server = join(repo, "apps/server/dist/index.js");
const web = join(repo, "apps/web/dist/index.html");
if (!existsSync(server) || !existsSync(web)) {
  console.error("Build the workspaces first: npm run build --workspaces");
  process.exit(1);
}

const { shiftPresets } = await import("../apps/server/dist/shift-presets.js");

const port = Number(process.argv[2] ?? "8796");
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  console.error("Usage: node scripts/v4-demo.mjs [port 1024–65535]");
  process.exit(1);
}

const run = mkdtempSync(join(tmpdir(), "signal99-v4-demo-"));
const evidenceDir = join(run, "evidence");
const sample = join(evidenceDir, "demo", "slug-fix-sample");
mkdirSync(sample, { recursive: true });
copyFileSync(join(repo, "scripts/fixtures/v4-sample-evidence.html"), join(sample, "index.html"));
const child = spawn(process.execPath, [server], {
  cwd: run,
  // Fresh state and an ephemeral token. The live demo uses only an explicitly configured dedicated Kiro profile.
  env: {
    HOST: "127.0.0.1",
    SIGNAL99_KIRO_BIN: process.env.SIGNAL99_KIRO_BIN,
    SIGNAL99_KIRO_HOME: process.env.SIGNAL99_KIRO_HOME,
    PORT: String(port),
    SIGNAL99_STATE_FILE: join(run, "pages.json"),
    SIGNAL99_EVIDENCE_DIR: evidenceDir,
    SIGNAL99_OPERATOR_TOKEN: randomBytes(32).toString("hex"),
  },
  stdio: ["ignore", "pipe", "inherit"],
});
console.log(`Demo server PID: ${child.pid} · scratch: ${run}`);
let output = "";
const print = async (chunk) => {
  process.stdout.write(chunk);
  output += chunk.toString();
  if (output.includes("[signal99] server listening")) {
    child.stdout.off("data", print);
    child.stdout.pipe(process.stdout);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/rules/demo`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ directive: shiftPresets[1].directive, active: true }),
        signal: AbortSignal.timeout(2500),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    } catch (error) {
      console.error("Could not set the judge demo to Release:", error);
      child.kill();
      return;
    }
    console.log(`Judge demo: http://127.0.0.1:${port}/?channel=demo&demo=1`);
  }
};
child.stdout.on("data", print);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal);
  });
}
child.on("error", (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
child.on("exit", (code, signal) => {
  process.exitCode = code ?? (signal === "SIGINT" || signal === "SIGTERM" ? 0 : 1);
});
