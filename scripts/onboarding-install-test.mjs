import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

const [assetRoot, apps] = process.argv.slice(2).map((path) => resolve(path));
assert.ok(assetRoot, "Supply a staged release directory with its HTTP asset server running.");
const scratch = await mkdtemp(join(tmpdir(), "s99-onboarding-"));
const profile = join(scratch, "profile");
const credentials = join(scratch, "home");
await mkdir(profile);
await mkdir(credentials);
const env = {
  HOME: credentials, PATH: process.env.PATH,
  SIGNAL99_START_HOME: profile,
  SIGNAL99_RELEASE_MANIFEST: join(assetRoot, "release.json"),
  ...(process.env.SIGNAL99_CODEX_BIN ? { SIGNAL99_CODEX_BIN: process.env.SIGNAL99_CODEX_BIN } : {}),
};
const run = (command, args, envOverride = env) => execFileSync(command, args, {
  env: envOverride, encoding: "utf8", timeout: 180_000, stdio: ["ignore", "pipe", "inherit"],
}).trim();
run("tar", ["-xzf", join(assetRoot, "signal99-skill.tar.gz"), "-C", scratch]);
const script = (name) => join(scratch, "skills", "signal99", "scripts", name);
const installed = [];
const project = join(scratch, "project");
for (const host of ["kiro", "claude", "codex"]) {
  const args = [script("install-skill.mjs"), host, project];
  const { destination, next } = JSON.parse(run(process.execPath, args));
  assert.equal(JSON.parse(run(process.execPath, args)).next, next);
  assert.equal(await readFile(join(destination, "SKILL.md"), "utf8"), await readFile(join(scratch, "skills/signal99/SKILL.md"), "utf8"));
  installed.push(next);
}
const call = (name, ...args) => run(process.execPath, [installed[0], name, ...args]);
const request = (url, options = {}) => fetch(url, { ...options,
  headers: { ...options.headers, connection: "close" },
});

async function verifyNativeReceive(apps, bundle, channel, consoleUrl) {
  const executable = join(apps, "Signal99Pager.app", "Contents", "MacOS", "Signal99Pager");
  // App Translocation can change the process path after the system launch.
  // Limit process discovery to this test candidate's bundle identifier.
  assert.match(bundle, /^live\.left\.signal99\.pager\.candidate\.[A-Za-z0-9.-]+$/);
  const installedPids = () => JSON.parse(execFileSync("/usr/bin/osascript", ["-l", "JavaScript", "-e", `
    function run(args) {
      ObjC.import("AppKit");
      const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier($(args[0]));
      const pids = [];
      for (let i = 0; i < apps.count; i++) pids.push(apps.objectAtIndex(i).processIdentifier);
      return JSON.stringify(pids);
    }
  `, bundle], { encoding: "utf8" }));
  assert.equal(installedPids().length, 1, "Expected a single installed candidate after system launch.");
  for (const pid of installedPids()) process.kill(pid, "SIGTERM");
  for (let i = 0; i < 30 && installedPids().length; i++) await delay(100);
  assert.deepEqual(installedPids(), []);
  const child = spawn(executable, [], { stdio: ["ignore", "ignore", "pipe"] });
  const exited = once(child, "exit");
  let log = "";
  child.stderr.on("data", (chunk) => { log += chunk; });
  async function waitForLog(message) {
    for (let i = 0; i < 100 && !log.includes(message) && child.exitCode === null; i++) await delay(100);
    assert.ok(log.includes(message), "Native Receiver log missing " + message);
  }
  try {
    await waitForLog("sse connect /api/stream/" + channel);
    await waitForLog("receiver live ready");
    const { id } = JSON.parse(call("test-page", "--confirmed"));
    await waitForLog("page id=" + id + " code=200");
    await waitForLog("ring code=200 play=true");
    const ack = await request(new URL("/api/pages/" + channel + "/" + id + "/ack", consoleUrl), { method: "POST" });
    assert.ok(ack.ok);
    console.log(JSON.stringify({ nativeChannel: channel, page: id, audio: "played", ack: "accepted" }));
  } finally {
    child.kill();
    await exited;
    await writeFile(join(apps, "native-receiver.log"), log);
  }
}
try {
  const initial = JSON.parse(call("start"));
  for (const entry of installed) {
    const status = JSON.parse(run(process.execPath, [entry, "start"]));
    assert.equal(status.channel, initial.channel);
    assert.equal(status.pager, initial.pager);
  }
  call("configure", "Only verified releases.");
  assert.equal(JSON.parse(call("triage-client", "codex")).ai.client, "codex");
  if (process.env.SIGNAL99_CODEX_BIN) {
    const { ai } = JSON.parse(call("verify-triage"));
    assert.equal(ai.setup, "login");
    const { handoff } = JSON.parse(call("triage-login", "codex", "--prepare"));
    assert.match(handoff, /Connect SIGNAL-99 Codex CLI\.command$/);
    assert.equal((await stat(handoff)).mode & 0o777, 0o700);
    assert.match(await readFile(handoff, "utf8"), /'triage-login' 'codex' '--foreground'/);
    console.log("Signed-out Codex verified; dedicated native handoff prepared.");
  }
  const ordinary = await request(new URL("/api/signal/" + initial.channel, initial.console), {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ source: "fixture", content: "This ordinary event must remain pending." }),
  }).then((response) => response.json());
  assert.equal(ordinary.triage.decision, "PENDING");
  const { id } = JSON.parse(call("test-page", "--confirmed"));
  const pages = new URL("/api/pages/" + initial.channel, initial.console);
  const before = await request(pages).then((response) => response.json());
  assert.equal(before.pages.find((page) => page.signalId === id).state, "ringing");
  const ack = new URL(pages.pathname + "/" + id + "/ack", pages);
  const response = await request(ack, { method: "POST" });
  assert.ok(response.ok, "ACK HTTP " + response.status);
  assert.equal(JSON.parse(call("check")).ackedPending, 0);
  call("stop");
  const restarted = JSON.parse(call("start"));
  assert.equal(restarted.channel, initial.channel);
  assert.equal(restarted.rules.directive, "Only verified releases.");
  assert.equal(restarted.ai.client, "codex");
  const pending = await request(new URL("/api/signals/" + restarted.channel + "/" + ordinary.id, restarted.console))
    .then((response) => response.json());
  assert.equal(pending.triage.decision, "PENDING");
  assert.equal(pending.page, null);
  assert.equal(JSON.parse(call("triage-client", "kiro")).ai.client, "kiro");
  console.log(JSON.stringify({ hostSkillInstalls: 3, revision: initial.revision, channel: initial.channel, page: id,
    ack: "persisted", receiver: initial.pager, profile }));
  if (apps) {
    const macEnv = { ...env, HOME: process.env.HOME, SIGNAL99_CANDIDATE_APPLICATIONS: apps };
    const incorrect = JSON.parse(await readFile(env.SIGNAL99_RELEASE_MANIFEST, "utf8"));
    const plist = (key) => run("/usr/bin/defaults", ["read", incorrect.mac.bundle, key], macEnv);
    const install = (dan) => {
      const receipt = run(process.execPath, [installed[0], "install-mac", "--confirmed", dan], macEnv);
      console.log(receipt);
      assert.match(receipt, /已连接：Mac Receiver 已收到当前频道的初始化。/);
      assert.equal(plist("signal99.connectedInstallAttempt"), plist("signal99.installAttempt"));
    };
    install("show");
    assert.equal(plist("signal99.serverBaseURL"), new URL(restarted.console).origin);
    assert.equal(plist("signal99.channelId"), restarted.channel);
    assert.match(plist("signal99.showDan"), /^(1|true)$/);
    install("hide");
    assert.match(plist("signal99.showDan"), /^(0|false)$/);
    for (const assets of Object.values(incorrect.mac.assets)) {
      for (const artifact of Object.values(assets)) artifact.sha256 = "0".repeat(64);
    }
    const badManifest = join(scratch, "incorrect-mac-digest.json");
    await writeFile(badManifest, JSON.stringify(incorrect));
    assert.throws(() => run(process.execPath, [installed[0], "install-mac", "--confirmed", "hide"],
      { ...macEnv, SIGNAL99_RELEASE_MANIFEST: badManifest }));
    assert.equal(plist("signal99.channelId"), restarted.channel);
    console.log("Mac checksum mismatch refused and existing preferences preserved.");
    if (process.env.SIGNAL99_VERIFY_NATIVE_RECEIVE === "1") {
      await verifyNativeReceive(apps, incorrect.mac.bundle, restarted.channel, restarted.console);
    }
    await writeFile(join(apps, "test-receiver.json"), JSON.stringify(restarted));
  }
} finally { call("stop"); }
