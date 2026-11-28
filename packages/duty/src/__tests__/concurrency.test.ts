// REQ-86: budget and readiness decisions are atomic across processes.
// Real parallel OS processes running the built CLI (dist/cli.js).
import { wdirOf } from "./wdir.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "dist", "cli.js");
let repo: string;
let env: NodeJS.ProcessEnv;

function cli(args: string[]): Promise<{ code: number; body: Record<string, any> }> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [CLI, ...args], { cwd: repo, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("close", (code) => {
      const body = JSON.parse(out || "{}");
      if (args[0] === "dispatch" && typeof body.token === "string") env.SIGNAL99_DUTY_TOKEN = body.token;
      resolve({ code: code ?? -1, body });
    });
  });
}

async function setup(id: string, budget: number, check = "process.exit(1)"): Promise<void> {
  mkdirSync(join(repo, "work"), { recursive: true });
  // Slow failing check (300 ms) widens the race window.
  writeFileSync(join(wdirOf(repo, "work"), "check.cjs"), `const t=Date.now();while(Date.now()-t<300){}${check}`);
  writeFileSync(join(wdirOf(repo, "work"), "src.txt"), "v1\n");
  const init = await cli([
    "init", "--duty", id, "--label", "T", "--task", "t", "--workdir", "work",
    "--check", "node check.cjs", "--channel", "ch", "--source", "s",
    "--page-ready", "immediately", "--page-blocked", "immediately",
    "--delegate", `rerun-check=${budget}`, "--evidence-base", "http://localhost:8799/evidence",
  ]);
  expect(init.code, JSON.stringify(init.body)).toBe(0);
  expect((await cli(["dispatch", "--duty", id])).code).toBe(0);
  writeFileSync(join(wdirOf(repo, "work"), "src.txt"), "v2\n");
}

const ledger = (id: string) =>
  readFileSync(join(repo, ".signal99", "duties", id, "ledger.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));

beforeEach(() => {
  repo = realpathSync(mkdtempSync(join(tmpdir(), "duty-race-")));
  env = { ...process.env, SIGNAL99_DUTY_KEY_FILE: join(repo, ".key", "duty.key") };
  delete env.SIGNAL99_DUTY_DIR;
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe.skipIf(!existsSync(CLI))("concurrent budget (REQ-86, built CLI)", () => {
  it("8 parallel reruns with budget 2: exactly 2 run, 6 refused, ledger verifies", async () => {
    await setup("race-a", 2);
    expect((await cli(["check", "--duty", "race-a"])).code).toBe(1);
    const results = await Promise.all(Array.from({ length: 8 }, () => cli(["rerun", "--duty", "race-a"])));
    const ran = results.filter((r) => r.body.command === "rerun");
    const refused = results.filter((r) => r.code === 3);
    expect(ran).toHaveLength(2);
    expect(refused).toHaveLength(6);
    for (const r of refused) expect(r.body.message).toMatch(/budget used up \(2\/2\)/);
    expect(ran.map((r) => r.body.attempt).sort()).toEqual([2, 3]);
    const checks = ledger("race-a").filter((e) => e.type === "check");
    expect(checks.map((e) => e.kind)).toEqual(["initial", "rerun", "rerun"]);
    const s = await cli(["status", "--duty", "race-a"]);
    expect(s.code).toBe(0); // chain + head verify after the race
    expect(s.body.rerun).toEqual({ max: 2, used: 2, remaining: 0 });
  }, 60_000);

  it("6 parallel initial checks: exactly 1 runs", async () => {
    await setup("race-b", 0, "process.exit(0)");
    const results = await Promise.all(Array.from({ length: 6 }, () => cli(["check", "--duty", "race-b"])));
    expect(results.filter((r) => r.body.command === "check")).toHaveLength(1);
    expect(results.filter((r) => r.code === 3)).toHaveLength(5);
    expect(ledger("race-b").filter((e) => e.type === "check")).toHaveLength(1);
    expect((await cli(["status", "--duty", "race-b"])).code).toBe(0);
  }, 60_000);

  it("status during parallel reruns never sees a torn ledger", async () => {
    await setup("race-c", 3);
    await cli(["check", "--duty", "race-c"]);
    const all = await Promise.all([
      ...Array.from({ length: 3 }, () => cli(["rerun", "--duty", "race-c"])),
      ...Array.from({ length: 6 }, () => cli(["status", "--duty", "race-c"])),
    ]);
    for (const r of all) expect(r.code).not.toBe(4);
  }, 60_000);

  it("kill -9 mid-rerun: the reserved attempt stays spent, shows as interrupted, lock is recovered", async () => {
    await setup("crash-k", 1, "process.exit(1)");
    expect((await cli(["check", "--duty", "crash-k"])).code).toBe(1);
    // Make the pinned check hang so the rerun is in flight when we kill it.
    const p = spawn(process.execPath, [CLI, "rerun", "--duty", "crash-k"], { cwd: repo, env, stdio: "ignore" });
    const ledgerFile = join(repo, ".signal99", "duties", "crash-k", "ledger.jsonl");
    for (let i = 0; i < 200 && !readFileSync(ledgerFile, "utf8").includes('"kind":"rerun","attempt":2'); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    p.kill("SIGKILL");
    await new Promise((r) => p.on("close", r));
    // Fail closed: the dead holder's lock is refused, not taken over.
    const lockFile = join(repo, ".signal99", "duties", "crash-k", "lock");
    const blocked = await cli(["status", "--duty", "crash-k"]);
    expect(blocked.code).toBe(3);
    expect(blocked.body.kind).toBe("stale-lock");
    expect(existsSync(lockFile)).toBe(true);
    rmSync(lockFile); // the human recovery step
    const s = await cli(["status", "--duty", "crash-k"]);
    expect(s.code).toBe(0); // ledger verifies
    expect(s.body.attempts.map((a: { attempt: number; exitCode: number }) => [a.attempt, a.exitCode])).toEqual([[1, 1], [2, -2]]);
    expect(s.body.rerun).toEqual({ max: 1, used: 1, remaining: 0 });
    const again = await cli(["rerun", "--duty", "crash-k"]);
    expect(again.code, JSON.stringify(again.body)).toBe(3);
    expect(again.body.message).toMatch(/budget used up \(1\/1\)/);
  }, 60_000);

  it("a stale lock (dead pid) is refused and left in place; parallel waiters never delete it", async () => {
    await setup("race-d", 1);
    const lockFile = join(repo, ".signal99", "duties", "race-d", "lock");
    writeFileSync(lockFile, "999999:deadbeef");
    const rs = await Promise.all(Array.from({ length: 6 }, () => cli(["status", "--duty", "race-d"])));
    for (const r of rs) expect(r.body.kind).toBe("stale-lock");
    expect(readFileSync(lockFile, "utf8")).toBe("999999:deadbeef");
  }, 30_000);

  it("status during parallel reruns: every call succeeds or waits, none fails", async () => {
    await setup("race-e", 2);
    await cli(["check", "--duty", "race-e"]);
    const all = await Promise.all([
      ...Array.from({ length: 2 }, () => cli(["rerun", "--duty", "race-e"])),
      ...Array.from({ length: 6 }, () => cli(["status", "--duty", "race-e"])),
    ]);
    expect(all.filter((r) => r.body.command === "status").every((r) => r.code === 0)).toBe(true);
    expect(all.filter((r) => r.body.command === "rerun")).toHaveLength(2);
  }, 60_000);
});
