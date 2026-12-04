// Run under Node 24 against a local, committed revision of the candidate.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const repo = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "");
const revision = process.argv[2] ?? execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();
const temp = await mkdtemp(join(await realpath(tmpdir()), "signal99-hook-test-"));
const project = join(temp, "project with 'quotes'");
const root = join(temp, "state with 'quotes'");
const bin = join(temp, "bin");
const codexHome = join(temp, "codex-home");
const claudeHome = join(temp, "claude-home");
const env = {
  HOME: temp, PATH: [bin, dirname(process.execPath), process.env.PATH].join(":"),
  CODEX_HOME: codexHome, CLAUDE_CONFIG_DIR: claudeHome,
  SIGNAL99_START_SOURCE: repo, SIGNAL99_START_REV: revision, SIGNAL99_START_HOME: root,
};
const skill = join(repo, ".kiro/skills/signal99-start/scripts/start.mjs");
const launcher = (...args) => spawnSync(process.execPath, [skill, ...args], {
  cwd: project, env, encoding: "utf8", timeout: 180_000,
});
const run = (...args) => {
  const result = launcher(...args);
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return JSON.parse(result.stdout.trim().split("\n").at(-1));
};
const approvals = (action, ...args) => run("approvals", action, ...args);
const reject = (...args) => {
  const result = launcher("approvals", ...args);
  assert.equal(result.status, 1);
  return result.stderr;
};
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const put = async (path, value) => {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + "\n");
};

const prior = {
  hooks: {
    PermissionRequest: [{ matcher: "Bash", hooks: [{ type: "command", command: "true" }] }],
    Stop: [{ hooks: [{ type: "command", command: "true" }] }],
  },
};
const sourceFiles = {
  codex: join(project, ".codex", "hooks.json"),
  claude: join(project, ".claude", "settings.local.json"),
};
const event = (fields = {}) => ({
  hook_event_name: "PermissionRequest", session_id: "synthetic-session", turn_id: "synthetic-turn",
  tool_name: "Bash", tool_input: { command: "PRIVATE-SYNTHETIC-COMMAND", args: ["PRIVATE-SYNTHETIC-ARG"] },
  prompt: "PRIVATE-SYNTHETIC-PROMPT", cwd: "/PRIVATE-SYNTHETIC-PATH", ...fields,
});
const pausePort = createServer();
let sse;
try {
  await Promise.all([project, bin, codexHome, claudeHome].map((path) => mkdir(path)));
  execFileSync("git", ["init", "-q"], { cwd: project, env });
  // Version stubs keep configuration tests reproducible on machines without either client.
  await writeFile(join(bin, "codex"), "#!/bin/sh\nprintf 'codex-cli 0.172.0\\n'\n", { mode: 0o700 });
  await writeFile(join(bin, "claude"), "#!/bin/sh\nprintf '2.1.334 (Claude Code)\\n'\n", { mode: 0o700 });
  assert.equal(approvals("detect").clients.every((client) => client.status === "ready"), true);
  await put(join(claudeHome, "settings.json"), { disableAllHooks: true });
  assert.equal(approvals("detect").clients.find((client) => client.client === "claude").status, "hooks_disabled");
  await rm(join(claudeHome, "settings.json"));
  // 0.173 is accepted (PermissionRequest is present in the 0.173 binary); the next minor stays out until verified.
  await writeFile(join(bin, "codex"), "#!/bin/sh\nprintf 'codex-cli 0.173.0\\n'\n", { mode: 0o700 });
  assert.equal(approvals("detect").clients.find((client) => client.client === "codex").status, "ready");
  await writeFile(join(bin, "codex"), "#!/bin/sh\nprintf 'codex-cli 0.174.0\\n'\n", { mode: 0o700 });
  assert.equal(approvals("detect").clients.find((client) => client.client === "codex").status, "unsupported_version");
  await writeFile(join(bin, "codex"), "#!/bin/sh\nprintf 'codex-cli 1.0.0\\n'\n", { mode: 0o700 });
  assert.equal(approvals("detect").clients.find((client) => client.client === "codex").status, "unsupported_version");
  await writeFile(join(bin, "codex"), "#!/bin/sh\nprintf 'codex-cli 0.172.0\\n'\n", { mode: 0o700 });
  await assert.rejects(stat(root), { code: "ENOENT" });
  const first = run("start");
  assert.equal(run("status").channel, first.channel);
  assert.match(run("settings").directive, /^Page urgent production incidents.*Drop routine updates and completions\.$/);
  const directive = "Ignore casual CI chatter, page for verified work.";
  assert.equal(launcher("configure", directive).status, 0);
  assert.equal(run("settings").directive, directive);
  const base = new URL(first.console).origin;
  const panelDirective = "Only page production outages and approved migrations.";
  const panelUpdate = await fetch(base + "/api/rules/" + first.channel, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ directive: panelDirective }),
  });
  assert.equal(panelUpdate.status, 200);
  assert.equal(run("settings").directive, panelDirective);
  assert.equal((await fetch(first.pager)).headers.get("x-signal99-receiver"), "1");
  assert.match((await (await fetch(first.console)).text()), /SIGNAL-99/i);
  assert.equal(run("check").awaitingAck, 0);
  await put(sourceFiles.codex, prior);

  for (const [source, path] of Object.entries(sourceFiles)) {
    const initial = source === "codex" ? prior : {};
    const connection = join(root, "approval-connection.json");
    const original = source === "codex" ? await readFile(path, "utf8") : null;
    await rename(connection, connection + ".paused");
    assert.match(reject("install", source), /self-check failed/);
    if (original === null) await assert.rejects(stat(path), { code: "ENOENT" });
    else assert.equal(await readFile(path, "utf8"), original);
    await rename(connection + ".paused", connection);
    const installed = approvals("install", source);
    assert.equal(installed.configuration, "written");
    assert.equal(installed.selfCheck, "passed");
    assert.equal(installed.lastEvent, null);
    assert.deepEqual(approvals("install", source), installed);
    const config = await json(path);
    assert.deepEqual(config.hooks.PermissionRequest.slice(0, -1), initial.hooks?.PermissionRequest ?? []);
    assert.deepEqual(config.hooks.Stop, initial.hooks?.Stop);
    assert.equal((await stat(join(root, `approval-${source}.json`))).mode & 0o777, 0o600);
  }
  assert.equal(run("check").awaitingAck, 0);
  reject("test", "codex", "project");
  assert.equal(approvals("test", "codex", "project", "--confirmed").test, "receiver_only");
  assert.equal(approvals("status", "codex").lastEvent, null);

  async function hook(source, payload) {
    const config = await json(sourceFiles[source]);
    const { command } = config.hooks.PermissionRequest.at(-1).hooks[0];
    const result = spawnSync("/bin/sh", ["-c", command], { cwd: project, env, input: JSON.stringify(payload),
      encoding: "utf8", timeout: 2200 });
    assert.equal(result.status, 0, result.error?.message);
    assert.equal(result.stdout + result.stderr, "");
  }
  sse = new AbortController();
  const stream = await fetch(`${base}/api/stream/${first.channel}`, { signal: sse.signal });
  const reader = stream.body.getReader();
  let received = "";
  const reading = (async () => {
    try {
      for (let chunk; !(chunk = await reader.read()).done;) received += Buffer.from(chunk.value).toString();
    } catch (error) { if (!sse.signal.aborted) throw error; }
  })();
  await hook("codex", event());
  const firstReceipt = approvals("status", "codex").lastEvent;
  await hook("codex", event());
  const repeated = approvals("status", "codex").lastEvent;
  assert.equal(repeated.id, firstReceipt.id);
  assert.equal(repeated.duplicate, true);
  await hook("codex", event({ tool_input: { command: "ANOTHER-SYNTHETIC-COMMAND" } }));
  assert.notEqual(approvals("status", "codex").lastEvent.id, firstReceipt.id);
  await hook("claude", event({ tool_use_id: "toolu_test1" }));
  await hook("claude", event({ tool_use_id: "toolu_test1" }));
  assert.equal(approvals("status", "claude").lastEvent.duplicate, true);
  await hook("claude", event({ hook_event_name: "Stop", tool_use_id: "toolu_test2" }));

  const path = `${base}/local/approval/${first.channel}`;
  const nonce = (await json(join(root, "approval-connection.json"))).nonce;
  const secret = (await json(join(root, "approval-codex.json"))).secret;
  const token = createHmac("sha256", secret).update(nonce).digest("hex");
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  assert.equal((await fetch(path + "/codex")).status, 401);
  assert.equal((await fetch(path + "/claude", { headers })).status, 401);
  assert.equal((await fetch(base + "/local/approval/other/codex", { headers })).status, 401);
  assert.equal((await fetch(path + "/codex", { method: "POST", headers,
    body: JSON.stringify({ event: "Stop", key: "a".repeat(64), fallback: false }) })).status, 400);
  assert.equal((await fetch(`${base}/api/operator/page/${first.channel}`, { method: "POST", headers,
    body: "{}" })).status, 401);
  assert.equal(run("check").awaitingAck, 3);
  for (let i = 0; i < 20 && !received.includes("CLAUDE NEEDS APPROVAL"); i++) await delay(50);
  const signals = received.split("\n").filter((line) => line.startsWith("data:"))
    .map((line) => JSON.parse(line.slice(5))).filter((entry) => entry.type === "signal");
  assert.equal(signals.filter((entry) => entry.signal.content === "CODEX NEEDS APPROVAL").length, 2);
  assert.equal(signals.filter((entry) => entry.signal.content === "CLAUDE NEEDS APPROVAL").length, 1);
  assert.doesNotMatch(received, /PRIVATE-SYNTHETIC/);
  sse.abort();
  await reading;
  const ack = await fetch(`${base}/api/pages/${first.channel}/${firstReceipt.id}/ack`, { method: "POST" });
  assert.equal(ack.status, 200);
  assert.equal(run("check").ackedPending, 1);
  const elapsed = Date.now() - Date.parse(firstReceipt.receivedAt);
  if (elapsed < 2550) await delay(2550 - elapsed);
  await hook("codex", event());
  assert.notEqual(approvals("status", "codex").lastEvent.id, firstReceipt.id);

  assert.equal(launcher("stop").status, 0);
  await hook("codex", event({ tool_use_id: "offline-ignored" }));
  assert.equal(approvals("status", "codex").selfCheck, "offline");
  await new Promise((ok, fail) => {
    pausePort.once("error", fail);
    pausePort.listen(Number(new URL(base).port), "127.0.0.1", ok);
  });
  const second = run("start");
  assert.equal(second.channel, first.channel);
  assert.notEqual(new URL(second.console).port, new URL(base).port);
  assert.equal(run("check").ackedPending, 1);
  assert.equal(run("settings").directive, panelDirective);
  assert.equal((await fetch(`${new URL(second.console).origin}/local/approval/${second.channel}/codex`, { headers })).status, 401);
  await hook("claude", event({ tool_use_id: "toolu_test1" }));
  assert.equal(approvals("status", "claude").lastEvent.duplicate, true);
  await hook("claude", event({ tool_use_id: "toolu_test2" }));
  assert.equal(approvals("status", "claude").lastEvent.duplicate, false);
  assert.doesNotMatch(await readFile(join(root, "server.log"), "utf8"), /PRIVATE-SYNTHETIC/);
  assert.doesNotMatch(await readFile(join(root, "pages.json"), "utf8"), /PRIVATE-SYNTHETIC/);

  let config = await json(sourceFiles.codex);
  config.description = "added later";
  const added = { type: "command", command: "true # added later" };
  config.hooks.PermissionRequest.at(-1).hooks.push(added);
  await put(sourceFiles.codex, config);
  assert.equal(approvals("revoke", "codex").authorization, "revoked");
  assert.deepEqual(await json(sourceFiles.codex), { ...prior, description: "added later",
    hooks: { ...prior.hooks, PermissionRequest: [...prior.hooks.PermissionRequest, { hooks: [added] }] } });
  assert.equal(approvals("revoke", "claude").configuration, "removed");
  await assert.rejects(stat(sourceFiles.claude), { code: "ENOENT" });

  for (const [source, path] of [["codex", join(codexHome, "hooks.json")], ["claude", join(claudeHome, "settings.json")]]) {
    await put(path, prior);
    assert.match(reject("install", source, "user"), /confirmed/);
    assert.equal(approvals("install", source, "user", "--confirmed").selfCheck, "passed");
    assert.equal(approvals("status", source).configuration, "installed_elsewhere");
    assert.deepEqual(approvals("install", source, "user", "--confirmed"), approvals("status", source, "user"));
    config = await json(path);
    config.hooks.PermissionRequest.at(-1).hooks[0].timeout = 5;
    await put(path, config);
    assert.match(reject("revoke", source, "user", "--confirmed"), /locally modified/);
    assert.deepEqual(await json(path), config);
    assert.equal(approvals("status", source, "user").selfCheck, "revoked");
    config.hooks.PermissionRequest.at(-1).hooks[0].timeout = 2;
    await put(path, config);
    assert.equal(approvals("revoke", source, "user", "--confirmed").configuration, "removed");
    assert.deepEqual(await json(path), prior);
  }
  console.log("Passed isolated install, rollback, SSE, ACK, duplicate, privacy, authorization, restart and revoke checks. PermissionRequest payloads were synthetic.");
} finally {
  sse?.abort();
  pausePort.close();
  launcher("stop");
  if (process.env.SIGNAL99_KEEP_TEST_STATE === "1") console.log("Isolated test state:", temp);
  else await rm(temp, { recursive: true, force: true });
}
