// Run after building all workspaces. Uses disposable profiles and no hosted provider.
import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const repo = process.cwd();
const temp = await mkdtemp(join(await realpath(tmpdir()), "signal99-watch-test-"));
const project = join(temp, "project with 'quotes'");
const root = join(temp, "receiver");
const home = join(temp, "home");
const bin = join(temp, "bin");
const kiroHome = join(temp, "triage");
const env = {
  PATH: [bin, dirname(process.execPath), "/usr/local/bin", "/usr/bin", "/bin"].join(":"),
  HOME: home, CODEX_HOME: join(temp, "codex"), CLAUDE_CONFIG_DIR: join(temp, "claude"),
  SIGNAL99_START_SOURCE: repo, SIGNAL99_START_HOME: root,
  SIGNAL99_KIRO_BIN: join(bin, "kiro-cli"), SIGNAL99_KIRO_HOME: kiroHome,
};
const launcher = join(repo, "skills/signal99/scripts/start.mjs");
const run = async (...args) => JSON.parse((await exec(process.execPath, [launcher, ...args], {
  cwd: project, env, timeout: 120_000,
})).stdout.trim().split("\n").at(-1));
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const put = async (path, value) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value));
};
const codexPath = join(project, ".codex/hooks.json");
const claudePath = join(project, ".claude/settings.local.json");
const kiroPath = join(project, ".kiro/hooks/signal99-duty.json");
const existing = { hooks: { Stop: [{ hooks: [{ type: "command", command: ":" }] }] } };
const seed = { session_id: "old-session", cwd: project };
let base, channel;
const pages = async () => (await (await fetch(base + "/api/pages/" + channel)).json()).pages;
const pageAction = async (page, action, body) => {
  const result = await fetch(base + "/api/pages/" + channel + "/" + page.signalId + "/" + action, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  assert.equal(result.status, 200);
  return (await result.json()).page;
};
const until = async (check) => {
  for (let i = 0; i < 75; ++i) {
    const result = await check();
    if (result) return result;
    await delay(100);
  }
  throw new Error("Condition did not become true");
};
async function emit(path, event, fields = {}, overrides = {}) {
  const { command } = (await json(path)).hooks[event].at(-1).hooks[0];
  const p = spawn("/bin/sh", ["-c", command], { env: { ...env, ...overrides }, cwd: project });
  let stdout = "", stderr = "";
  p.stdout.on("data", (chunk) => { stdout += chunk; });
  p.stderr.on("data", (chunk) => { stderr += chunk; });
  const done = new Promise((resolve) => p.once("exit", resolve));
  p.stdin.end(JSON.stringify({ ...seed, hook_event_name: event, ...fields }));
  assert.equal(await done, 0);
  assert.equal(stdout + stderr, "");
}
async function wire(grantId, packet) {
  const grant = await json(join(root, "watch-" + grantId + ".json"));
  const runtime = await json(join(root, "runtime.json"));
  const signed = createHmac("sha256", grant.secret).update(runtime.approvalNonce).digest("hex");
  return fetch(base + "/local/watch/" + grantId, {
    method: "POST", headers: { authorization: "Bearer " + signed, "content-type": "application/json" },
    body: JSON.stringify({ observedAt: Date.now(), ...packet }),
  });
}
const approval = { tool_name: "Bash", tool_input: { command: "PRIVATE_COMMAND_SHOULD_NEVER_LEAVE_HOOK" }, turn_id: "turn-1" };
const keyFor = (host, directory) => createHash("sha256").update(host + "\0" + directory).digest("hex").slice(0, 32);
try {
  for (const dir of [project, home, bin, kiroHome, env.CODEX_HOME, env.CLAUDE_CONFIG_DIR]) await mkdir(dir, { mode: 0o700 });
  execFileSync("git", ["init", "-q"], { cwd: project, env });
  await writeFile(join(bin, "codex"), "#!/bin/sh\nprintf 'codex-cli 0.173.0\\n'\n", { mode: 0o700 });
  await writeFile(join(bin, "claude"), "#!/bin/sh\nprintf '2.1.335 (Claude Code)\\n'\n", { mode: 0o700 });
  await writeFile(join(bin, "kiro-cli"),
    '#!/bin/sh\nexec "' + process.execPath + '" "' + join(repo, "scripts/fixtures/kiro-acp.mjs") + '" "$@"\n', { mode: 0o700 });
  await writeFile(join(kiroHome, "mode"), "valid\n", { mode: 0o600 });
  await put(codexPath, existing);
  // Populate the fixture instance with the local build, without using a release or doing a network install.
  const runtime = join(root, "app");
  await mkdir(runtime, { recursive: true });
  for (const file of ["apps/server/dist", "apps/web/dist", "apps/server/package.json",
    "crew-app/runtime.mjs", "crew-app/channel.mjs", "crew-app/version.mjs", "skills/signal99/scripts", ".kiro/agents"]) {
    await mkdir(dirname(join(runtime, file)), { recursive: true });
    await cp(join(repo, file), join(runtime, file), { recursive: true });
  }
  await symlink(join(repo, "node_modules"), join(runtime, "node_modules"));
  await put(join(root, "installed.json"), { source: repo, revision: "fixture" });

  const starts = await Promise.all([run("start", "codex"), run("start", "codex"), run("start", "codex")]);
  assert.equal(new Set(starts.map((start) => start.channel)).size, 1);
  assert.equal(starts.filter((start) => start.firstRing.drill === "sent").length, 1);
  const first = starts[0];
  channel = first.channel;
  base = new URL(first.console).origin;
  assert.equal(first.coverage.status, "waiting_for_project_or_hook_trust");
  assert.match(first.rules.directive, /Drop routine updates and completions/);
  assert.deepEqual((await json(codexPath)).hooks.Stop[0], existing.hooks.Stop[0]);
  assert.equal((await json(codexPath)).hooks.SessionStart.length, 1);
  const drill = (await pages())[0];
  assert.equal(drill.demonstration, true);
  assert.match(drill.text, /^DRILL /);
  assert.equal((await pageAction(drill, "ack", {})).state, "resolved");

  // The first event from a session that predates setup can arrive after SessionStart.
  await emit(codexPath, "UserPromptSubmit", { turn_id: "turn-1", prompt: "PRIVATE_OLD_PROMPT" });
  await emit(codexPath, "SessionStart", { session_id: "new-session" });
  await emit(codexPath, "Stop", { session_id: "new-session", last_assistant_message: "The ordinary build is complete." });
  assert.equal((await run("watch", "status", "codex")).status, "connected");
  assert.equal((await run("watch", "sessions")).sessions.length, 2);
  assert.equal((await pages()).length, 1);

  await Promise.all([emit(codexPath, "PermissionRequest", approval), emit(codexPath, "PermissionRequest", approval)]);
  let real = (await pages()).filter((page) => !page.demonstration);
  assert.equal(real.length, 1);
  assert.equal(real[0].code, "404");
  assert.match(await (await fetch(real[0].link)).text(), /Codex CLI\nSession old-session/);
  await pageAction(real[0], "ack", {});
  await emit(codexPath, "SessionEnd");
  assert.equal((await pages()).find((page) => page.signalId === real[0].signalId).state, "acked");
  await exec(process.execPath, [launcher, "stop"], { cwd: project, env });
  await emit(codexPath, "PermissionRequest", { ...approval, session_id: "offline-session" });
  const restarted = await run("start", "codex");
  assert.equal(restarted.channel, channel);
  assert.equal((await pages()).length, 2);
  assert.equal(restarted.coverage.status, "waiting_for_project_or_hook_trust");
  await emit(codexPath, "PostToolUse", { ...approval, tool_use_id: "call-completed" });
  // With no native ID, identical observations may each have been a request.
  // Finishing the exact turn establishes resolution even in that case.
  await emit(codexPath, "Stop", { turn_id: "turn-1", last_assistant_message: "The command finished." });
  assert.equal((await pages()).find((page) => page.signalId === real[0].signalId).resolution, "logged");
  await emit(codexPath, "SessionStart");
  await emit(codexPath, "PermissionRequest", { ...approval, turn_id: "turn-2" });
  real = (await pages()).filter((page) => !page.demonstration);
  assert.equal(real.length, 2, "The same arguments can need approval again after a positive resolution");

  await emit(codexPath, "PermissionRequest", { ...approval, session_id: "new-session" }, { CODEX_HOME: join(temp, "foreign") });
  await emit(codexPath, "PermissionRequest", { ...approval, session_id: "new-session", cwd: temp });
  await emit(codexPath, "PermissionRequest", { ...approval, session_id: "new-session" }, { SIGNAL99_WATCH_EXCLUDE: "1" });
  assert.equal((await pages()).filter((page) => !page.demonstration).length, 2);
  const alias = join(temp, "alias project");
  await mkdir(alias, { mode: 0o700 });
  execFileSync("git", ["init", "-q"], { cwd: alias, env });
  const aliasFile = join(alias, ".codex/hooks.json");
  await put(aliasFile, existing);
  const savedRuntime = await json(join(root, "runtime.json"));
  const testFailure = `
    import { writeFile } from "node:fs/promises";
    import { watch } from ${JSON.stringify(join(repo, "skills/signal99/scripts/watch.mjs"))};
    import assert from "node:assert/strict";
    const [project, root, channel] = process.argv.slice(1);
    const saveFile = (path, contents, mode) => writeFile(path, contents, { mode });
    await assert.rejects(watch("install", "codex", project, { root, info: { channel, approvalNonce: "fixture" },
      saveFile, saveJson: (path, value) => saveFile(path, JSON.stringify(value), 0o600),
      request: async () => { throw new Error("fixture unavailable"); }
    }), /fixture unavailable/);
  `;
  await exec(process.execPath, ["--input-type=module", "-e", testFailure, alias, root, savedRuntime.channel], { cwd: alias, env });
  assert.deepEqual(await json(aliasFile), existing);
  await run("start", "codex", alias);
  const shared = { ...approval, session_id: "aliased-session", tool_use_id: "shared-request" };
  const beforeAlias = (await pages()).length;
  await Promise.all([emit(codexPath, "PermissionRequest", shared), emit(aliasFile, "PermissionRequest", { ...shared, cwd: alias })]);
  assert.equal((await pages()).length, beforeAlias + 1);
  await emit(aliasFile, "PostToolUse", { ...shared, cwd: alias });

  const startedClaude = await run("start", "claude");
  assert.equal(startedClaude.coverage.status, "waiting_for_session");
  await emit(claudePath, "SessionStart", { session_id: "claude-fixture" });
  await emit(claudePath, "PermissionRequest", { ...approval, session_id: "claude-fixture", tool_use_id: "claude-request" });
  await emit(claudePath, "PostToolUse", { ...approval, session_id: "claude-fixture", tool_use_id: "another-request" });
  const own = (await pages()).find((page) => page.source === "Claude Code");
  assert.equal(own.state, "ringing");
  await emit(claudePath, "PostToolUse", { ...approval, session_id: "claude-fixture", tool_use_id: "claude-request" });
  assert.equal((await pages()).find((page) => page.signalId === own.signalId).state, "resolved");

  const startedKiro = await run("start", "kiro");
  assert.equal(startedKiro.coverage.status, "waiting_for_session");
  assert.equal((await json(kiroPath)).hooks.find((hook) => hook.trigger === "PermissionRequest").action.type, "command");
  // Exercise the event rail with Kiro's grant. An actual Kiro parent process is an independent adapter requirement.
  const kiroGrant = keyFor("kiro", project);
  assert.equal((await wire(kiroGrant, { session: "kiro-fixture", kind: "approval", exact: true, correlation: "a".repeat(64) })).status, 202);
  assert.equal((await wire(kiroGrant, { session: "kiro-fixture", kind: "candidate", category: "error" })).status, 400);

  await emit(codexPath, "UserPromptSubmit", { session_id: "new-session", turn_id: "semantic-turn" });
  await emit(codexPath, "Stop", { session_id: "new-session", turn_id: "semantic-turn",
    last_assistant_message: "Please confirm the rollback. TOKEN=PRIVATE_ASSISTANT_FRAGMENT" });
  const decision = await until(async () => (await pages()).find((page) => page.text === "APPROVAL BLOCKED"));
  await emit(codexPath, "UserPromptSubmit", { session_id: "new-session", turn_id: "next-turn" });
  assert.equal((await pages()).find((page) => page.signalId === decision.signalId).state, "ringing");
  await emit(codexPath, "Stop", { session_id: "new-session", turn_id: "next-turn",
    last_assistant_message: "The chosen rollback is prepared." });
  assert.equal((await pages()).find((page) => page.signalId === decision.signalId).resolution, "logged");
  const ignored = (await run("watch", "sessions")).sessions.find((session) => session.session === "new-session");
  await run("watch", "ignore", ignored.key);
  await run("watch", "pause");
  const count = (await pages()).length;
  await emit(codexPath, "PermissionRequest", { ...approval, session_id: "paused-session" });
  assert.equal((await pages()).length, count);
  await run("watch", "resume");
  await emit(codexPath, "PermissionRequest", { ...approval, session_id: "new-session" });
  assert.equal((await pages()).length, count);

  const ci = await run("ci", "connect", "fixture-ci");
  assert.equal(ci.status, "listener_verified");
  const headers = { authorization: "Bearer " + (await readFile(ci.credential, "utf8")).trim(), "content-type": "application/json" };
  assert.equal((await fetch(ci.url, { method: "POST", headers, body: JSON.stringify({ id: "run-1", outcome: "blocked" }) })).status, 202);
  assert.equal((await run("ci", "revoke", "fixture-ci")).status, "revoked");
  assert.equal((await fetch(ci.url, { headers })).status, 401);

  const custom = "Preserve this operator policy.";
  await exec(process.execPath, [launcher, "configure", custom], { cwd: project, env });
  assert.equal((await run("watch", "revoke", "codex")).status, "revoked");
  assert.deepEqual(await json(codexPath), existing);
  assert.equal((await run("start", "codex")).coverage.status, "disabled");
  assert.equal((await run("settings")).directive, custom);
  assert.equal((await run("watch", "install", "codex")).status, "waiting_for_project_or_hook_trust");
  const raw = await Promise.all(["session-watch.json", "pages.json", "pages.json.analysis", "server.log"]
    .map((name) => readFile(join(root, name), "utf8")));
  assert.ok(raw.every((text) => !/PRIVATE_(COMMAND|OLD_PROMPT|ASSISTANT_FRAGMENT)/.test(text)));
  console.log("Scoped Codex, Claude and Kiro grant fixtures passed. Pager " + first.pager);
  if (process.env.SIGNAL99_KEEP_TEST_STATE) {
    console.log("Fixture root " + temp);
    console.log("Receipt " + real[0].link);
  }
} finally {
  if (!process.env.SIGNAL99_KEEP_TEST_STATE) {
    await exec(process.execPath, [launcher, "stop"], { cwd: project, env }).catch(() => {});
    await rm(temp, { recursive: true, force: true });
  }
}
