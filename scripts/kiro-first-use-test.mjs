// Zero-override first-use regression. Uses the named ACP test substitute;
// pass --real-bin /absolute/path to exercise the installed CLI signed-out probe.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, stat, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

const repo = process.cwd();
const rev = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const root = await mkdtemp(join(await realpath(tmpdir()), "signal99-first-use-"));
const home = join(root, "home");
const managed = join(root, "managed");
const binDir = join(home, ".local", "bin");
const cli = join(binDir, "kiro-cli");
const dedicated = join(home, ".local", "share", "signal99-kiro");
const launcher = resolve(".kiro/skills/signal99-start/scripts/start.mjs");
const realBin = process.argv[2] === "--real-bin" ? process.argv[3] : undefined;
const env = {
  HOME: home,
  PATH: [dirname(process.execPath), "/usr/local/bin", "/usr/bin", "/bin"].join(delimiter),
  SIGNAL99_START_HOME: managed, SIGNAL99_START_SOURCE: repo, SIGNAL99_START_REV: rev,
};
await mkdir(binDir, { recursive: true, mode: 0o700 });
const run = (...args) => execFileSync(process.execPath, [launcher, ...args], { env, encoding: "utf8", timeout: 180_000 });
const info = (...args) => JSON.parse(run(...args).trim().split("\n").at(-1));

async function waitForState(base, wanted) {
  for (let i = 0; i < 35; i++) {
    const live = await fetch(base + "/api/health").then((result) => result.json());
    if (live.ai.setup === wanted) return live;
    await delay(500);
  }
  throw new Error(`Kiro state did not reach ${wanted}`);
}

let crew;
try {
  const initial = info("start");
  const base = new URL(initial.console).origin;
  await waitForState(base, "missing");
  assert.equal((await fetch(base + "/local/kiro/verify", { method: "POST" })).status, 401);
  await mkdir(dedicated, { recursive: true, mode: 0o700 });
  if (realBin) await symlink(realBin, cli);
  else {
    await writeFile(join(dedicated, "mode"), "signed-out", { mode: 0o600 });
    await writeFile(cli, `#!/bin/sh\nexec "${process.execPath}" "${join(repo, "scripts/fixtures/kiro-acp.mjs")}" "$@"\n`, { mode: 0o700 });
  }
  await waitForState(base, "login");
  assert.equal((await stat(join(dedicated, ".kiro"))).mode & 0o777, 0o700);
  assert.equal(info("status").kiroConnect.command, "kiro-login");
  assert.equal((await fetch(base + "/api/signal/" + initial.channel, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source: "test", content: "Synthetic pending event" }),
  }).then((response) => response.json())).triage.decision, "PENDING");

  if (realBin) {
    console.log("Real CLI discovered with zero Kiro overrides. Dedicated profile requires native authorization.");
  } else {
    const terminal = [
      "import errno, os, pty, sys",
      "pid, master = pty.fork()",
      "if not pid: os.execv(sys.argv[1], sys.argv[1:])",
      "while True:",
      "  try: data = os.read(master, 4096)",
      "  except OSError as error:",
      "    if error.errno == errno.EIO: break",
      "    raise",
      "  if not data: break",
      "  os.write(1, data)",
      "sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))",
    ].join("\n");
    const output = execFileSync("python3", ["-c", terminal, process.execPath, launcher, "kiro-login"],
      { env, encoding: "utf8", timeout: 40_000 });
    assert.match(output, /"setup":"ready"/);
    assert.doesNotMatch(output, /"account"/);
    await waitForState(base, "ready");
    run("configure", "Only page a checked release.");
    run("stop");
    const restarted = info("start");
    assert.equal(restarted.channel, initial.channel);
    await waitForState(new URL(restarted.console).origin, "unverified");
    assert.equal(info("settings").directive, "Only page a checked release.");
    assert.equal(JSON.parse(run("kiro-login").trim()).kiro.setup, "ready");

    // The installed Crew entry is a bundle. It independently discovers the
    // same application-owned profile from the same host HOME.
    const crewRoot = join(root, "crew");
    crew = spawn(process.execPath, [resolve("crew-app/dist/dan-prototype/signal99/backend.mjs")], {
      env: { HOME: home, PATH: env.PATH, PORT: "0", KIROCREW_HOME: crewRoot, KIROCREW_APP_NAME: "signal99" },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const crewBase = await new Promise((done, reject) => {
      crew.once("exit", () => reject(new Error("Crew backend exited")));
      crew.stdout.on("data", (chunk) => {
        const url = /server listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(chunk.toString())?.[1];
        if (url) done(url);
      });
    });
    await waitForState(crewBase, "unverified");
    const hooks = join(dedicated, ".kiro", "hooks");
    await mkdir(hooks, { mode: 0o700 });
    await writeFile(join(hooks, "fixture.json"), '{"hooks":[]}', { mode: 0o600 });
    await Promise.all([waitForState(crewBase, "failed"), waitForState(new URL(restarted.console).origin, "failed")]);
    console.log("ACP test substitute verified no overrides, missing CLI, sign-in, native terminal command handoff, ready, restart, durable rules, Crew profile sharing and rejection of global hooks.");
  }
} finally {
  if (crew?.exitCode === null && crew.signalCode === null) {
    const stopped = once(crew, "exit");
    crew.kill();
    await stopped;
  }
  try { run("stop"); } catch { /* preserve the primary test failure */ }
}
