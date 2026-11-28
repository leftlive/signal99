// Sandboxed check run (REQ-67, REQ-83).
//
// 1. Copy the workdir to a fresh run dir under <stateDir>/runs/ (outside the
//    worker's write area).
// 2. Overlay the trusted paths (check script, tests, …) from the baseline
//    taken at init, so the worker's edits to them have no effect on the run.
// 3. Run `node --permission` with fs read/write limited to the run dir: no
//    child processes, no worker threads, no native addons, no WASI. The
//    contract, ledger, evidence and other duties are unreadable and
//    unwritable from inside the check.
// 4. Minimal environment: no SIGNAL99_*, no NODE_OPTIONS, HOME/TMPDIR inside
//    the run dir.
// 5. Delete the run dir afterwards.

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { join, sep } from "node:path";
import type { Contract } from "./contract.js";

const SKIP = new Set(["node_modules", ".git", ".DS_Store"]);

export type SandboxRun = {
  exitCode: number;
  timedOut: boolean;
  durationMs: number;
  output: string;
  argv: string[];
};

export function runSandboxed(opts: {
  contract: Contract;
  workdir: string;
  baselineDir: string;
  runsDir: string;
  attempt: number;
  timeoutMs: number;
}): SandboxRun {
  const { contract: c } = opts;
  mkdirSync(opts.runsDir, { recursive: true });
  const runDir = join(
    realpathSync(opts.runsDir),
    `${c.dutyId}-${opts.attempt}-${randomBytes(4).toString("hex")}`,
  );
  try {
    cpSync(opts.workdir, runDir, {
      recursive: true,
      filter: (src) => !SKIP.has(src.split(sep).pop() ?? ""),
    });
    for (const t of c.trusted) {
      rmSync(join(runDir, t), { recursive: true, force: true });
      const pinned = join(opts.baselineDir, t);
      if (existsSync(pinned)) cpSync(pinned, join(runDir, t), { recursive: true });
    }
    mkdirSync(join(runDir, ".tmp"), { recursive: true });

    const argv = [
      process.execPath,
      "--permission",
      `--allow-fs-read=${runDir}`,
      `--allow-fs-write=${runDir}`,
      ...c.check.slice(1),
    ];
    const t0 = Date.now();
    const r = spawnSync(argv[0]!, argv.slice(1), {
      cwd: runDir,
      encoding: "utf8",
      timeout: opts.timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      shell: false,
      env: {
        PATH: "/usr/bin:/bin",
        HOME: runDir,
        TMPDIR: join(runDir, ".tmp"),
        LANG: "C",
        SIGNAL99_CHECK_ATTEMPT: String(opts.attempt),
      },
    });
    const durationMs = Date.now() - t0;
    const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
    return {
      exitCode: typeof r.status === "number" ? r.status : 124,
      timedOut,
      durationMs,
      output: `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `\n[spawn error] ${r.error.message}\n` : ""}`
        .split(runDir)
        .join("<run>"),
      argv: ["node", "--permission", "--allow-fs-read=<run>", "--allow-fs-write=<run>", ...c.check.slice(1)],
    };
  } finally {
    rmSync(runDir, { recursive: true, force: true });
  }
}
