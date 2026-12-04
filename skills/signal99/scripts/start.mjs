#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { cp, mkdir, readFile, writeFile, rename, open, rm, stat, lstat, mkdtemp } from "node:fs/promises";
import { createServer, createConnection } from "node:net";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { approvals } from "./approvals.mjs";
import { hosts, watch } from "./watch.mjs";
import { kiroProfile, kiroEnvironment, probeKiro } from "./kiro-profile.mjs";
import { inspectSetup, setupLinks } from "./setup.mjs";
import { downloadVerified, releaseAsset, releaseManifest } from "./release.mjs";
import { macArguments } from "./mac.mjs";
import { clientEnvironment, clientProfile, codexAuth, codexConfigIsToolFree, supportedClientVersion } from "./client-profile.mjs";

const entry = fileURLToPath(import.meta.url);
const root = resolve(process.env.SIGNAL99_START_HOME ?? join(homedir(), ".local", "share", "signal99"));
const project = join(root, "app");
const runtime = join(root, "runtime.json");
const approvalConnection = join(root, "approval-connection.json");
const legacyProfile = join(root, "shift.json");
const rulesFile = join(root, "pages.json.rules");
const source = process.env.SIGNAL99_START_SOURCE ?? "https://github.com/leftlive/signal99.git";
const deepWork = "Page urgent production incidents (911), including outages, payment failures, and active security incidents, and blockers that need a human decision (404). Drop routine updates and completions.";

async function readJson(path) {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

async function saveJson(path, value) {
  return saveFile(path, JSON.stringify(value));
}

async function saveFile(path, contents, mode = 0o600) {
  const temp = path + "." + randomBytes(6).toString("hex");
  try {
    await writeFile(temp, contents, { flag: "wx", mode });
    await rename(temp, path);
  } finally { await rm(temp, { force: true }); }
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    env: { ...process.env, PATH: dirname(process.execPath) + delimiter + process.env.PATH },
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const error = new Error(command + " failed (" + (result.signal ?? result.status) + ")");
    if (result.signal === "SIGINT" || result.status === 130) error.code = "CANCELLED";
    throw error;
  }
  return result.stdout?.trim();
}

function environment(info) {
  const { SIGNAL99_OPERATOR_TOKEN_FILE, ...parent } = process.env;
  return {
    ...parent, PATH: dirname(process.execPath) + delimiter + parent.PATH, HOST: "127.0.0.1", PORT: String(info.port),
    SIGNAL99_SERVER_URL: info.url, SIGNAL99_CHANNEL: info.channel,
    SIGNAL99_WEBHOOK_URL: `${info.url}/api/signal/${info.channel}`,
    SIGNAL99_OPERATOR_TOKEN: info.token,
    SIGNAL99_STATE_FILE: join(root, "pages.json"),
    SIGNAL99_EVIDENCE_DIR: join(project, ".signal99", "evidence"),
  };
}

function control(info, command) {
  if (!info) return Promise.resolve(false);
  return new Promise((resolve) => {
    const connection = createConnection(info.socket);
    let response = "";
    connection.setTimeout(1500);
    connection.on("connect", () => connection.write(command + "\n"));
    connection.on("data", (data) => { response += data; });
    connection.once("end", () => resolve(response === "ok\n"));
    connection.once("error", () => resolve(false));
    connection.once("timeout", () => { connection.destroy(); resolve(false); });
  });
}

async function request(info, path, options = {}) {
  const response = await fetch(info.url + path, { signal: AbortSignal.timeout(2500), ...options });
  if (!response.ok) throw new Error(path + " returned HTTP " + response.status);
  return response;
}

async function health(info) {
  let result = await (await request(info, "/api/health")).json();
  for (let attempt = 0; result.ai?.setup === "checking" && attempt < 12; attempt++) {
    await delay(250);
    result = await (await request(info, "/api/health")).json();
  }
  if (result.status !== "ok") throw new Error("SIGNAL-99 health check did not return ok");
  await request(info, "/?channel=" + info.channel);
  const receiver = await request(info, "/pager?ch=" + info.channel);
  if (receiver.headers.get("x-signal99-receiver") !== "1") throw new Error("The receiver route did not identify itself");
  return result;
}

async function details(info, result) {
  const setup = await inspectSetup(info.url, info.channel);
  const kiro = !result.ai?.client || result.ai.client === "kiro";
  return { ...setup, workspace: project, revision: info.revision, ...(kiro ? { kiro: result.ai } : {}),
    // Triage uses the user's own Kiro login. Only a signed-out user is asked to sign in.
    ...(kiro && result.ai?.setup === "login" ? {
      kiroConnect: { command: "kiro-login", instruction: "Kiro is signed out. Ask the signal99-start Skill to sign in to your Kiro account." },
    } : {}),
    firstUse: "Open the receiver. Ask Dan to ignore a session, change shifts, pause watching, or connect local CI." };
}

function watchRequest(info, body) {
  return request(info, "/local/watch-control", {
    headers: { authorization: "Bearer " + info.token, "content-type": "application/json" },
    ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
  }).then((response) => response.json());
}

async function connectKiro(info, args) {
  const [option] = args;
  if (args.length > 1 || (option && !["--device", "--foreground", "--prepare"].includes(option))) {
    throw new Error("Usage: kiro-login [--device|--prepare]");
  }
  const current = (await health(info)).ai?.client;
  if (current && current !== "kiro") throw new Error("Select Kiro as the triage client before connecting it.");
  const config = kiroProfile();
  if (!config.bin) throw new Error(config.state === "missing"
    ? "Kiro CLI is not installed. Install Kiro CLI V3 from kiro.dev, then ask the Skill to connect again."
    : "The configured Kiro executable or profile is invalid.");
  if (option === "--prepare") {
    const terminal = await nativeLoginEntry("Kiro", ["kiro-login", "--foreground"], info);
    console.log(JSON.stringify({ handoff: terminal }));
    return;
  }
  const workspace = await mkdtemp(join(tmpdir(), "s99-kiro-login-"));
  try {
    for (const name of ["global-agents", "kiro-runtime"]) await mkdir(join(workspace, name), { mode: 0o700 });
    const observed = await probeKiro(config, workspace);
    if (observed === "failed") throw new Error("Kiro CLI V3 status check failed.");
    if (observed === "login") {
      if (!process.stdin.isTTY) {
        if (option === "--foreground" || process.platform !== "darwin") {
          throw new Error("Open a visible host terminal and run this Skill's kiro-login command there. Use --device for remote sign-in.");
        }
        // The launcher contains paths to this installation only. Device
        // codes and credentials stay in Kiro's terminal/browser flow.
        const terminal = await nativeLoginEntry("Kiro", ["kiro-login", option === "--device" ? "--device" : "--foreground"], info);
        run("/usr/bin/open", ["-a", "Terminal", terminal]);
        console.log(JSON.stringify({ setup: "login", handoff: "Requested Terminal. Complete native Kiro authorization there." }));
        return;
      }
      // Only the foreground login holds the setup lock. Terminal may start
      // its launcher before /usr/bin/open returns to the headless caller.
      await withLock(async () => {
        if (await probeKiro(config, workspace) !== "login") return;
        run(config.bin, ["login", ...(option === "--device" ? ["--use-device-flow"] : [])], {
          cwd: workspace, timeout: 300_000, killSignal: "SIGKILL", env: { ...kiroEnvironment(config.home, workspace), TERM: process.env.TERM ?? "xterm-256color",
            ...(process.env.DISPLAY ? { DISPLAY: process.env.DISPLAY } : {}),
            ...(process.env.WAYLAND_DISPLAY ? { WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY } : {}),
            ...(process.env.XDG_RUNTIME_DIR ? { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR } : {}),
          },
        });
      }, info.crew ?? root);
      if (await probeKiro(config, workspace) !== "unverified") throw new Error("Kiro did not confirm the sign-in.");
    }
    // The daemon may still have a cached signed-out status. Wait for the
    // normal refresh to observe this profile before asking it to verify ACP.
    let state;
    for (let attempt = 0; attempt < 18; attempt++) {
      state = (await (await request(info, "/api/health")).json()).ai?.setup;
      if (!["login", "checking"].includes(state)) break;
      await delay(1000);
    }
    if (["login", "checking", "missing"].includes(state)) {
      throw new Error("The running service could not see the dedicated sign-in. Check its profile override and restart the managed service.");
    }
    const verification = await fetch(info.url + "/local/kiro/verify", {
      method: "POST", headers: { authorization: "Bearer " + info.token }, signal: AbortSignal.timeout(35_000),
    });
    if (!verification.ok) throw new Error("Could not verify Kiro through the local SIGNAL-99 service.");
    const { ai } = await verification.json();
    console.log(JSON.stringify({ kiro: ai, console: info.url + "/?channel=" + info.channel }));
    if (ai?.client !== "kiro" || ai?.setup !== "ready") throw new Error("Sign-in completed, but the restricted Kiro Agent did not pass the connection check.");
  } finally { await rm(workspace, { recursive: true, force: true }); }
}

async function nativeLoginEntry(label, args, info) {
  const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  const receipt = await mkdtemp(join(tmpdir(), "s99-connect-"));
  const terminal = join(receipt, "Connect SIGNAL-99 " + label + ".command");
  const client = args[0] === "kiro-login" ? "kiro" : args[1];
  const selected = client === "kiro" ? kiroProfile() : clientProfile(client);
  if (!selected.bin) throw new Error("The selected sign-in client is no longer available.");
  const settings = {
    HOME: homedir(),
    SIGNAL99_START_HOME: root,
    ["SIGNAL99_" + client.toUpperCase() + "_BIN"]: selected.bin,
    ...(client === "kiro" && selected.home ? { SIGNAL99_KIRO_HOME: selected.home } : {}),
  };
  const command = ["/usr/bin/env", ...Object.entries(settings).map(([key, value]) => key + "=" + value),
    process.execPath, entry, ...(info.crew ? ["--crew", info.crew] : []), ...args].map(quote).join(" ");
  await writeFile(terminal, "#!/bin/sh\nexec " + command + "\n", { mode: 0o700 });
  return terminal;
}

async function triageSetup(info, action, client, option) {
  const auth = { authorization: "Bearer " + info.token };
  if (action === "triage-client") {
    if (!["kiro", "claude", "codex"].includes(client) || option) throw new Error("Usage: triage-client kiro|claude|codex");
    const response = await request(info, "/local/triage/client", {
      method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ client }),
    });
    console.log(JSON.stringify(await response.json()));
    return;
  }
  if (action === "verify-triage") {
    const response = await request(info, "/local/triage/verify", {
      method: "POST", headers: auth, signal: AbortSignal.timeout(35_000),
    });
    const result = await response.json();
    console.log(JSON.stringify(result));
    return result;
  }
  const current = (await health(info)).ai?.client;
  if (current !== client) throw new Error("Select this triage client first.");
  if (client === "kiro") { await connectKiro(info, option ? [option] : []); return; }
  if (client !== "claude" && client !== "codex") throw new Error("Usage: triage-login kiro|claude|codex");
  const label = client === "claude" ? "Claude Code" : "Codex CLI";
  const config = clientProfile(client);
  if (!config.bin) throw new Error("Install " + label + " and rerun triage-login.");
  if (option === "--prepare" || !process.stdin.isTTY) {
    const terminal = await nativeLoginEntry(label, ["triage-login", client, "--foreground"], info);
    console.log(JSON.stringify({ handoff: terminal, instruction: "Open the command on the authorized gateway/CLI host to sign in." }));
    return;
  }
  const workspace = await mkdtemp(join(tmpdir(), "s99-" + client + "-login-"));
  try {
    const options = { cwd: workspace, env: { ...clientEnvironment(client, config.profile, workspace), TERM: process.env.TERM ?? "xterm-256color" } };
    const version = run(config.bin, ["--version"], { ...options, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    if (!supportedClientVersion(client, version)) throw new Error("This " + label + " version has not passed the tool-free probe.");
    if (client === "codex" && !await codexConfigIsToolFree(config.bin, workspace, options.env)) {
      throw new Error("Codex CLI could not confirm the dedicated tool-free configuration.");
    }
    run(config.bin, client === "claude" ? ["auth", "login"] : ["login", ...codexAuth], { ...options, timeout: 300_000, killSignal: "SIGKILL" });
    const result = await triageSetup(info, "verify-triage");
    if (result.ai?.client !== client || result.ai?.setup !== "ready") throw new Error("The selected client did not pass verification.");
  } finally { await rm(workspace, { recursive: true, force: true }); }
}

async function applyDirective(info, settings) {
  await request(info, "/api/rules/" + info.channel, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ directive: settings.directive, active: true }),
  });
}

async function availablePort(preferred = 0) {
  const probe = createServer();
  const bound = await new Promise((resolve, reject) => {
    probe.once("error", reject);
    probe.listen({ host: "127.0.0.1", port: preferred }, resolve);
  }).then(() => true, (error) => {
    if (preferred && error.code === "EADDRINUSE") return false;
    throw error;
  });
  if (!bound) return availablePort();
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function daemon(info) {
  const child = spawn(process.execPath, ["apps/server/dist/index.js"], {
    cwd: project, env: { ...environment(info), SIGNAL99_APPROVAL_ROOT: root, SIGNAL99_APPROVAL_NONCE: info.approvalNonce },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const socket = createServer((client) => {
    client.setTimeout(1500, () => client.destroy());
    client.once("data", (data) => {
      const command = data.toString().trim();
      client.end(command === "status" || command === "stop" ? "ok\n" : "error\n");
      if (command === "stop") child.kill("SIGTERM");
    });
  });
  child.once("error", (error) => { console.error(error.message); process.exit(1); });
  child.once("exit", (code) => {
    if (socket.listening) socket.close(() => process.exit(code ?? 0));
    else process.exit(code ?? 1);
  });
  socket.once("error", (error) => { console.error(error.message); child.kill(); });
  let line = "";
  const observe = (chunk) => {
    line = (line + chunk).slice(-2048);
    if (line.includes("[signal99] server listening on " + info.url)) {
      child.stdout.off("data", observe);
      socket.listen(info.socket);
    }
  };
  child.stdout.on("data", observe);
  child.stdout.pipe(process.stdout);
  process.once("SIGTERM", () => child.kill("SIGTERM"));
  process.once("SIGINT", () => child.kill("SIGINT"));
}

async function installRuntime(manifest, previousApp) {
  const scratch = await mkdtemp(join(root, "release-"));
  try {
    const digest = releaseAsset(manifest.runtime, manifest.candidate === true || Boolean(process.env.SIGNAL99_RELEASE_MANIFEST));
    const archive = join(scratch, "runtime.tar.gz");
    await downloadVerified(digest, archive);
    const checkout = join(scratch, "app");
    await mkdir(checkout);
    run("tar", ["-xzf", archive, "-C", checkout]);
    for (const required of ["apps/server/dist/index.js", "apps/web/dist/index.html",
      "packages/mcp-server/dist/index.js", ".kiro/agents/signal99-operator.json"]) {
      await stat(join(checkout, required));
    }
    const receipt = await readJson(join(checkout, "signal99-build.json"));
    if (receipt?.revision !== manifest.revision || receipt?.version !== manifest.version) {
      throw new Error("Runtime package metadata does not match its release");
    }
    if (previousApp) {
      const savedState = join(previousApp, ".signal99");
      const previous = await lstat(savedState).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (previous && !previous.isDirectory()) throw new Error("The old runtime state directory needs manual recovery.");
      if (previous) await cp(savedState, join(checkout, ".signal99"), {
        recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true,
      });
    }
    await rename(checkout, project);
  } finally { await rm(scratch, { recursive: true, force: true }); }
}

async function packagedRelease() {
  if (process.env.SIGNAL99_START_SOURCE || process.env.SIGNAL99_START_REV) return null;
  const manifest = await releaseManifest();
  if (manifest) releaseAsset(manifest.runtime, manifest.candidate === true || Boolean(process.env.SIGNAL99_RELEASE_MANIFEST));
  return manifest;
}

async function checkRuntimeRelease(manifest, info) {
  if (!manifest) return;
  const installed = await readJson(join(root, "installed.json"));
  const build = await readJson(join(project, "signal99-build.json"));
  const matches = (receipt) => receipt?.revision === manifest.revision && receipt?.version === manifest.version;
  if (!matches(installed) || !matches(build) || (info && info.revision !== manifest.revision) ||
      (installed.sha256 && installed.sha256 !== manifest.runtime.sha256)) {
    throw new Error("The installed runtime does not match this Skill. Run stop, then upgrade-runtime, then start with this Skill. Your channel and records stay in the instance directory.");
  }
}

async function upgradeRuntime() {
  const manifest = await packagedRelease();
  if (!manifest) throw new Error("Install the matching packaged Skill before upgrading.");
  if (await control(await readJson(runtime), "status")) throw new Error("Run stop before upgrading the managed runtime.");
  const installedPath = join(root, "installed.json");
  const backup = join(root, "app.before-" + manifest.revision);
  const installed = await readJson(installedPath);
  const priorBuild = await readJson(join(project, "signal99-build.json"));
  const matches = priorBuild?.revision === manifest.revision && priorBuild?.version === manifest.version;
  const nextReceipt = { revision: manifest.revision, version: manifest.version, sha256: manifest.runtime.sha256 };
  if (matches && installed?.sha256 === nextReceipt.sha256) return;
  const backupExists = await lstat(backup).then(() => true, (error) => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
  if (backupExists) {
    if (matches) {
      // The checked-out runtime and its copied state were moved into place
      // together before the interrupted process could write the receipt.
      await saveJson(installedPath, nextReceipt);
      return;
    }
    const current = await lstat(project).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (current) throw new Error("Previous runtime backup already exists. Inspect it before trying again.");
    await rename(backup, project);
  }
  const previous = await rename(project, backup).then(() => true, (error) => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
  try {
    await installRuntime(manifest, previous ? backup : undefined);
    await saveJson(installedPath, nextReceipt);
  } catch (error) {
    await rm(project, { recursive: true, force: true });
    if (previous) await rename(backup, project);
    throw error;
  }
}

async function provision() {
  const requestedRef = process.env.SIGNAL99_START_REV;
  if (requestedRef && !/^[0-9a-f]{40}$/i.test(requestedRef)) throw new Error("SIGNAL99_START_REV must be a full commit SHA");
  const manifest = await packagedRelease();
  let info = await readJson(runtime);
  if (await control(info, "status")) {
    if (requestedRef && requestedRef !== info.revision) throw new Error("Stop the running instance before choosing another revision");
    await checkRuntimeRelease(manifest, info);
    return details(info, await health(info));
  }
  const installed = await readJson(join(root, "installed.json"));
  if (installed && ((process.env.SIGNAL99_START_SOURCE && installed.source !== source) ||
      (requestedRef && requestedRef !== installed.revision))) {
    throw new Error("Use a separate SIGNAL99_START_HOME to install a different release");
  }
  if (installed) await checkRuntimeRelease(manifest);
  let revision = installed?.revision;
  if (!installed && !process.env.SIGNAL99_START_SOURCE && !requestedRef) {
    if (!manifest) throw new Error("This Skill has no packaged release metadata. Install it from a SIGNAL-99 release bundle.");
    const prior = await readJson(join(project, "signal99-build.json"));
    if (prior && (prior.revision !== manifest.revision || prior.version !== manifest.version)) {
      throw new Error("Managed runtime does not match this release. Use a separate SIGNAL99_START_HOME.");
    }
    if (!prior) await installRuntime(manifest);
    revision = manifest.revision;
    await saveJson(join(root, "installed.json"), { revision, version: manifest.version, sha256: manifest.runtime.sha256 });
  } else if (!installed) {
    const hasCheckout = await stat(join(project, ".git")).then(() => true, () => false);
    if (!hasCheckout) run("git", ["clone", "--no-checkout", "--", source, project]);
    if (run("git", ["remote", "get-url", "origin"], { cwd: project, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }) !== source) {
      throw new Error("Managed checkout has an unexpected origin");
    }
    run("git", ["fetch", "origin", requestedRef ?? "main"], { cwd: project });
    revision = run("git", ["rev-parse", "FETCH_HEAD"], { cwd: project, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    if (requestedRef && revision !== requestedRef) throw new Error("Fetched revision does not match requested SHA");
    run("git", ["checkout", "--detach", revision], { cwd: project });
    const webEntry = await readFile(join(project, "apps/web/src/main.tsx"), "utf8");
    if (!webEntry.includes('"/pager"')) throw new Error("This release does not yet provide /pager. Use a release that includes the shared pager.");
    await stat(join(project, ".kiro/agents/signal99-operator.json"));
    run("npm", ["ci"], { cwd: project, stdio: ["ignore", 2, 2] });
    run("npm", ["run", "build", "--workspaces"], { cwd: project, stdio: ["ignore", 2, 2] });
    await saveJson(join(root, "installed.json"), { source, revision });
  }
  const firstInstance = !info;
  const port = await availablePort(info?.port);
  const socketDir = await mkdtemp(join(tmpdir(), "s99-"));
  info = { port, url: "http://127.0.0.1:" + port, socket: join(socketDir, "s"),
    channel: info?.channel ?? "s99-" + randomBytes(6).toString("hex"),
    token: info?.token ?? randomBytes(32).toString("hex"), approvalNonce: randomBytes(32).toString("hex"), revision };
  // Import the old skill-only directive once. The server rules file owns
  // all later edits, regardless of whether they come from the panel or Skill.
  if (!await stat(rulesFile).then(() => true, (error) => {
    if (error.code === "ENOENT") return false;
    throw error;
  })) {
    const legacy = await readJson(legacyProfile);
    if (legacy?.directive) await saveJson(rulesFile, { [info.channel]: { directive: legacy.directive, active: true } });
    else if (firstInstance) await saveJson(rulesFile, { [info.channel]: { directive: deepWork, active: true } });
  }
  await saveJson(runtime, info);
  const log = await open(join(root, "server.log"), "a", 0o600);
  const child = spawn(process.execPath, [entry, "_serve"], {
    detached: true, stdio: ["ignore", log.fd, log.fd],
  });
  let launchError;
  child.once("error", (error) => { launchError = error; });
  child.unref();
  await log.close();
  try {
    let result;
    for (let attempt = 0; attempt < 50; attempt++) {
      if (launchError) throw launchError;
      if (child.exitCode !== null) break;
      if (await control(info, "status")) {
        result = await health(info).catch(() => null);
        if (result) break;
      }
      await delay(200);
    }
    if (!result) throw new Error("Server did not become ready. See " + join(root, "server.log"));
    await saveJson(approvalConnection, { port, channel: info.channel, nonce: info.approvalNonce });
    return details(info, result);
  } catch (error) {
    await control(info, "stop");
    throw error;
  }
}

async function recoverSetupLock(path) {
  const uid = process.getuid?.();
  if (uid === undefined) return false;
  const parent = await lstat(dirname(path));
  if (!parent.isDirectory() || parent.uid !== uid || (parent.mode & 0o022)) return false;

  // An exclusive recovery marker keeps concurrent reclaimers from removing
  // a replacement lock between the owner check and the unlink.
  const recoveryPath = path + ".recovery";
  const recovery = await open(recoveryPath, "wx", 0o600).catch((error) => {
    if (error.code === "EEXIST") return null;
    throw error;
  });
  if (!recovery) return false;
  let stale;
  try {
    stale = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const owner = await stale.stat();
    if (!owner.isFile() || owner.uid !== uid || owner.nlink !== 1 ||
        (owner.mode & 0o022) || owner.size < 1 || owner.size > 16) return false;
    const recorded = (await stale.readFile("utf8")).trim();
    if (!/^[1-9]\d{0,9}$/.test(recorded)) return false;
    const pid = Number(recorded);
    if (pid <= 1 || pid > 0x7fffffff) return false;
    try { process.kill(pid, 0); }
    catch (error) {
      if (error.code !== "ESRCH") return false;
      const current = await lstat(path);
      if (current.dev !== owner.dev || current.ino !== owner.ino) return false;
      await rm(path);
      return true;
    }
    return false;
  } catch (error) {
    if (error.code === "ENOENT") return true;
    if (error.code === "ELOOP" || error.code === "EACCES") return false;
    throw error;
  } finally {
    await stale?.close();
    await recovery.close();
    await rm(recoveryPath, { force: true });
  }
}

async function withLock(action, location = root, wait = false) {
  await mkdir(location, { recursive: true, mode: 0o700 });
  const path = join(location, "setup.lock");
  let lock;
  const deadline = Date.now() + 90_000;
  while (!lock) {
    try { lock = await open(path, "wx", 0o600); }
    catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (await recoverSetupLock(path)) continue;
      if (!wait || Date.now() >= deadline) throw new Error("Another setup is running. Retry when it finishes.");
      await delay(150);
    }
  }
  try { await lock.writeFile(String(process.pid)); return await action(); }
  finally { await lock.close(); await rm(path, { force: true }); }
}

/** `--crew <data> watch install|status|revoke <host> [project]` and `watch sessions|pause|resume|ignore <key>`. */
async function crewWatch(info, args) {
  const data = info.crew;
  const approval = await readJson(join(data, "approval-connection.json"));
  if (!approval?.nonce || approval.port !== Number(new URL(info.url).port)) throw new Error("Open SIGNAL-99 in Crew once, then try again.");
  const live = { ...info, approvalNonce: approval.nonce };
  const [action, target, selection, ...extra] = args;
  if (extra.length) throw new Error("Too many watch arguments");
  if (action === "sessions" && !target) return watchRequest(live);
  if (["pause", "resume"].includes(action) && !target) return watchRequest(live, { action });
  if (action === "ignore" && target && !selection) return watchRequest(live, { action, key: target });
  if (!["install", "status", "revoke"].includes(action) || !target) {
    throw new Error("Usage: --crew <data> watch install|status|revoke <host> [project] | sessions | pause | resume | ignore <session key>");
  }
  // The hook sender needs a stable key for its correlation hashes; the Crew server has no runtime.json.
  const key = join(data, "watch-key.json");
  if (!await readJson(key)) await saveJson(key, { token: randomBytes(32).toString("base64url") });
  return withLock(() => watch(action, target, selection, { root: data, info: live, request, saveJson, saveFile }), data);
}

async function main() {
  const argv = process.argv.slice(2);
  const [major, minor] = process.versions.node.split(".").map(Number);
  const crewHostRuntime = argv[0] === "--crew" && process.versions.node === "25.5.0";
  if (!crewHostRuntime && major !== 24 && (major !== 22 || minor < 12)) {
    throw new Error(`Node ${process.versions.node} selected. The launcher builds the workspaces with Node 24 or 22.12+ on the 22.x line. Run with npx --yes --package=node@24 -- node.`);
  }
  if (argv[0] === "--crew") {
    const [, data, command, ...args] = argv;
    if (!data || !["triage-client", "triage-login", "verify-triage", "watch"].includes(command)) {
      throw new Error("Usage: --crew /absolute/crew/apps/signal99/data triage-client|triage-login|verify-triage|watch");
    }
    const { port, token } = await readJson(join(resolve(data), "connection.json")) ?? {};
    if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[A-Za-z0-9_-]{43}$/.test(token ?? "")) throw new Error("Start the trusted SIGNAL-99 Crew App first.");
    const info = { url: "http://127.0.0.1:" + port, token, channel: "dan-prototype", crew: resolve(data) };
    if (command === "watch") {
      // A CLI host joins the Crew server: same queue, rules, pages and pager as Crew itself.
      console.log(JSON.stringify(await crewWatch(info, args)));
      return;
    }
    const [client, option, attempt] = args;
    if (command === "triage-login" && option === "--launch-native") {
      if (process.platform !== "darwin" || !/^[a-f0-9]{24}$/.test(attempt ?? "")) throw new Error("No supported native Terminal handoff.");
      const terminal = await nativeLoginEntry(client === "kiro" ? "Kiro" : client === "claude" ? "Claude" : "Codex",
        ["triage-login", client, "--foreground", attempt], info);
      run("/usr/bin/open", ["-a", "Terminal", terminal], { stdio: "ignore", timeout: 8000 });
    } else if (command === "triage-login" && option === "--foreground" && /^[a-f0-9]{24}$/.test(attempt ?? "")) {
      const receipt = join(info.crew, "login-" + attempt + ".json");
      const report = (status) => saveJson(receipt, { client, status });
      let cancelled = false;
      const interrupt = () => { cancelled = true; };
      const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
      for (const signal of signals) process.on(signal, interrupt);
      try {
        await report("waiting");
        await triageSetup(info, command, client, option);
        await report(cancelled ? "cancelled" : "verified");
      } catch (error) {
        await report(cancelled || error.code === "CANCELLED" ? "cancelled" : error.code === "ETIMEDOUT" ? "timeout" : "failed");
        throw new Error("Native sign-in or connection verification did not finish. Check the selected client and retry.");
      } finally {
        for (const signal of signals) process.off(signal, interrupt);
      }
    } else await triageSetup(info, command, ...args);
    return;
  }
  const [command = "start", ...args] = argv;
  if (command === "approvals") {
    const [action, ...options] = args;
    const info = action === "install" || action === "test" ? await readJson(runtime) : null;
    const live = info && await control(info, "status");
    if (live) await checkRuntimeRelease(await packagedRelease(), info);
    console.log(JSON.stringify(await approvals(action, options, {
      root, info: live ? info : null, saveJson, saveFile, health, request, withLock,
    })));
    return;
  }
  await mkdir(root, { recursive: true, mode: 0o700 });
  if (command === "upgrade-runtime") {
    await withLock(upgradeRuntime);
    console.log("Verified runtime installed. Run start to reconnect your existing instance.");
    return;
  }
  if (command === "start") {
    const [host, currentProject, ...extra] = args;
    if (extra.length || (host && !Object.hasOwn(hosts, host))) throw new Error("Usage: start [kiro|codex|claude [project]]");
    const result = await withLock(async () => {
      const details = await provision();
      if (!host) return details;
      const info = await readJson(runtime);
      let coverage;
      try { coverage = await watch("onboard", host, currentProject, { root, info, request, saveJson, saveFile }); }
      catch (error) { coverage = { host, status: "unavailable", reason: error.message }; }
      const eligible = ["connected", "waiting_for_session", "waiting_for_project_or_hook_trust"].includes(coverage.status);
      const firstRing = eligible ? await watchRequest(info, { action: "drill" }) : undefined;
      return { ...details, coverage, firstRing };
    }, root, true);
    console.log(JSON.stringify(result));
    return;
  }
  const info = await readJson(runtime);
  if (command === "_serve") { await daemon(info); return; }
  if (command === "stop") {
    const stopped = await withLock(async () => {
      await rm(approvalConnection, { force: true });
      if (!await control(info, "stop")) return false;
      for (let attempt = 0; attempt < 20; attempt++) {
        if (!await control(info, "status")) return true;
        await delay(200);
      }
      throw new Error("The managed service is still shutting down");
    });
    console.log(stopped ? "Stopped SIGNAL-99" : "No managed service running");
    return;
  }
  if (command === "watch" && ["status", "revoke"].includes(args[0])) {
    const [action, host, selection, ...extra] = args;
    if (extra.length || !host) throw new Error("Usage: watch status|revoke <host> [project]");
    const live = await control(info, "status");
    const result = await withLock(() => watch(action, host, selection, { root, info: live ? info : null, request, saveJson, saveFile }));
    console.log(JSON.stringify(result));
    return;
  }
  if (!await control(info, "status")) throw new Error("Run start first");
  await checkRuntimeRelease(await packagedRelease(), info);
  if (command === "watch") {
    const [action, target, selection, ...extra] = args;
    if (extra.length) throw new Error("Too many watch arguments");
    let result;
    if (action === "sessions" && !target) result = await watchRequest(info);
    else if (["pause", "resume"].includes(action) && !target) result = await watchRequest(info, { action });
    else if (action === "ignore" && target && !selection) result = await watchRequest(info, { action, key: target });
    else if (action === "install" && target) {
      result = await withLock(() => watch(action, target, selection, { root, info, request, saveJson, saveFile }));
    } else throw new Error("Usage: watch sessions|pause|resume|ignore <session key>|status|install|revoke <host> [project]");
    console.log(JSON.stringify(result));
    return;
  }
  if (["triage-client", "triage-login", "verify-triage"].includes(command)) {
    await triageSetup(info, command, ...args);
    return;
  }
  if (command === "ci") {
    const [action, name, ...extra] = args;
    if (!["connect", "revoke"].includes(action) || !/^[a-z0-9][a-z0-9-]{0,47}$/.test(name ?? "") || extra.length) {
      throw new Error("Usage: ci connect|revoke <local-source-slug>");
    }
    const result = await withLock(async () => {
      const location = join(root, "ci-" + name + ".json");
      const credential = join(root, "ci-" + name + ".token");
      if (action === "revoke") {
        await rm(location, { force: true });
        await rm(credential, { force: true });
        return { source: name, status: "revoked" };
      }
      const existing = await readJson(location);
      const grant = existing ?? { channel: info.channel, secret: randomBytes(32).toString("hex") };
      const path = "/local/duty-ci/" + name;
      try {
        if (!existing) await saveJson(location, grant);
        const check = await request(info, path, { headers: { authorization: "Bearer " + grant.secret } });
        if (!(await check.json()).ready) throw new Error("CI source self-check failed");
        await saveFile(credential, grant.secret + "\n");
        return { source: name, url: info.url + path, credential, status: "listener_verified" };
      } catch (error) {
        if (!existing) await rm(location, { force: true });
        throw error;
      }
    });
    console.log(JSON.stringify(result));
    return;
  }
  if (command === "kiro-login") { await connectKiro(info, args); return; }
  if (command === "status") { console.log(JSON.stringify(await details(info, await health(info)))); return; }
  if (command === "install-mac") {
    const cancel = args[2] === "--cancel-pending";
    if (args.length !== (cancel ? 3 : 2) || args[0] !== "--confirmed") {
      throw new Error("Usage: install-mac --confirmed show|hide [--cancel-pending]");
    }
    const manifest = await releaseManifest();
    const candidate = manifest?.candidate === true || Boolean(process.env.SIGNAL99_RELEASE_MANIFEST);
    const mac = macArguments(manifest, info.url, info.channel, args[1], candidate);
    const override = candidate && process.env.SIGNAL99_CANDIDATE_APPLICATIONS;
    if (override || cancel) mac.push(override ? resolve(override) : "");
    if (cancel) mac.push("--cancel-pending");
    run("/bin/sh", [fileURLToPath(new URL("./install-mac.sh", import.meta.url)), ...mac]);
    return;
  }
  if (command === "test-page") {
    if (args.length !== 1 || args[0] !== "--confirmed") throw new Error("A visible/audible test needs explicit user consent.");
    const result = await request(info, "/api/operator/page/" + info.channel, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + info.token },
      body: JSON.stringify({ source: "signal99-setup", content: "SIGNAL-99 READY", urgency_hint: "200", demonstration: true }),
    });
    console.log(JSON.stringify({ ...setupLinks(info.url, info.channel), ...await result.json() }));
    return;
  }
  if (command === "check") {
    const { pages } = await (await request(info, "/api/pages/" + info.channel)).json();
    const awaitingAck = pages.filter((page) => !page.demonstration && page.state === "ringing").length;
    console.log(JSON.stringify({
      channel: info.channel,
      pager: info.url + "/pager?ch=" + info.channel,
      awaitingAck,
      ackedPending: pages.filter((page) => !page.demonstration && page.state === "acked").length,
      ...(awaitingAck === 0 ? { optionalTest: "Ask the operator to send 200 SIGNAL-99 READY." } : {}),
    }));
    return;
  }
  if (command === "settings") {
    const { rules } = await (await request(info, "/api/rules/" + info.channel)).json();
    console.log(JSON.stringify(rules));
    return;
  }
  if (command === "configure") {
    const [directive, ...extra] = args;
    if (!directive?.trim() || directive.length > 2000 || extra.length) {
      throw new Error("Usage: configure 'confirmed filter directive' (1–2000 characters)");
    }
    const settings = { directive: directive.trim() };
    await withLock(() => applyDirective(info, settings));
    console.log("Filter configured for " + info.channel);
    return;
  }
  if (command === "operator") {
    const kiroArgs = ["chat", "--agent", "signal99-operator", ...args];
    run("kiro-cli", kiroArgs, { cwd: project, env: environment(info) });
    return;
  }
  throw new Error("Commands: start, status, check, settings, configure, upgrade-runtime, install-mac, test-page, kiro-login, operator, stop, approvals, watch, ci");
}

main().catch((error) => { console.error("SIGNAL-99: " + error.message); process.exitCode = 1; });
