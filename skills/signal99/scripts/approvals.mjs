import { spawnSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { access, lstat, mkdir, readFile, readdir, realpath, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

const clients = { codex: "codex", claude: "claude" };
const event = "PermissionRequest";
const marker = "approval-send.mjs";
const managedClaude = process.platform === "darwin" ? "/Library/Application Support/ClaudeCode" : "/etc/claude-code";
const quote = (arg) => "'" + arg.replaceAll("'", "'\"'\"'") + "'";
const object = (value) => value && typeof value === "object" && !Array.isArray(value);

async function optional(path) {
  try { return await readFile(path, "utf8"); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

export async function executable(name) {
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (!directory) continue;
    const path = resolve(directory, name);
    if (await access(path, constants.X_OK).then(() => true, () => false) &&
        await lstat(await realpath(path)).then((entry) => entry.isFile(), () => false)) return path;
  }
}

export async function projectRoot(selection) {
  const cwd = selection ? await realpath(selection) : process.cwd();
  const git = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8", timeout: 1500 });
  const root = await realpath(git.status === 0 ? git.stdout.trimEnd() : cwd);
  if (selection) {
    const entry = await lstat(root);
    if (root !== cwd || !entry.isDirectory() || entry.uid !== process.getuid?.()) {
      throw new Error("Select the root of a project owned by this local user.");
    }
  }
  return root;
}

async function configHome(path) {
  const parent = dirname(path);
  try { return join(await realpath(parent), basename(path)); }
  catch (error) { if (error.code === "ENOENT") return path; throw error; }
}

function versionSupported(client, version) {
  const [major, minor, patch] = version.split(".").map(Number);
  // Scope writes to the documented client series verified for this installer.
  return client === "codex" ? major === 0 && (minor === 172 || minor === 173) :
    major === 2 && minor === 1 && patch >= 334;
}

async function readConfig(path) {
  const entry = await lstat(path).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (entry && (!entry.isFile() || entry.uid !== process.getuid?.() || (entry.mode & 0o022))) {
    throw new Error("Configuration must be an owned regular file without group or public write access");
  }
  const parent = dirname(path);
  const canonical = await realpath(parent).catch((error) => {
    if (error.code === "ENOENT") return parent;
    throw error;
  });
  if (canonical !== parent) throw new Error("Configuration directory is redirected");
  const text = await optional(path);
  let data;
  try { data = text === null ? {} : JSON.parse(text); }
  catch { throw new Error("Configuration is not valid JSON"); }
  if (!object(data) || ("hooks" in data && !object(data.hooks)) ||
      (event in (data.hooks ?? {}) && (!Array.isArray(data.hooks[event]) ||
        data.hooks[event].some((group) => !object(group) || !Array.isArray(group.hooks))))) {
    throw new Error("Unsupported hooks configuration shape");
  }
  return { text, data, mode: entry ? entry.mode & 0o777 : 0o600 };
}

async function policy(client, home, project) {
  if (client === "codex") {
    const requirements = await optional("/etc/codex/requirements.toml");
    if (requirements && /(?:^|\n)\s*(?:allow_managed_hooks_only\s*=\s*true|(?:features\.)?(?:codex_)?hooks\s*=\s*false)\b/.test(requirements)) {
      return "Codex managed policy disables unmanaged hooks";
    }
    for (const directory of [home, join(project, ".codex")]) {
      if (/(?:^|\n)\s*(?:features\.)?(?:codex_)?hooks\s*=\s*false\b/.test(await optional(join(directory, "config.toml")) ?? "")) {
        return "Hooks disabled in Codex configuration";
      }
    }
  } else {
    const dropins = join(managedClaude, "managed-settings.d");
    const fragments = await readdir(dropins).catch((error) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const path of [join(managedClaude, "managed-settings.json"),
      ...fragments.filter((name) => name.endsWith(".json")).map((name) => join(dropins, name)),
      join(home, "settings.json"), join(project, ".claude", "settings.json"),
      join(project, ".claude", "settings.local.json")]) {
      const settings = JSON.parse(await optional(path) ?? "{}");
      if (settings?.allowManagedHooksOnly === true || settings?.disableAllHooks === true) {
        return path.startsWith(managedClaude) ? "Claude managed policy restricts hooks" : "Hooks disabled or restricted in Claude settings";
      }
    }
  }
  return null;
}

export async function inspect(client, project) {
  const binary = await executable(clients[client]);
  const defaultHome = join(await realpath(homedir()), client === "codex" ? ".codex" : ".claude");
  const home = await configHome(resolve((client === "codex" ? process.env.CODEX_HOME : process.env.CLAUDE_CONFIG_DIR) || defaultHome));
  const layers = client === "codex"
    ? { project: join(project, ".codex", "hooks.json"), user: join(home, "hooks.json") }
    : { project: join(project, ".claude", "settings.local.json"), user: join(home, "settings.json") };
  let status = "ready";
  let version;
  if (!binary) status = "not_installed";
  else {
    const result = spawnSync(binary, ["--version"], { encoding: "utf8", timeout: 2000, maxBuffer: 16_384 });
    const match = /^(?:codex-cli\s+)?(\d+\.\d+\.\d+)(?: \(Claude Code\))?$/.exec(result.stdout?.trim());
    version = result.status === 0 && match ? match[1] : null;
    if (!version || !versionSupported(client, version)) status = "unsupported_version";
  }
  let reason;
  if (status === "ready") {
    try { reason = await policy(client, home, project); if (reason) status = "hooks_disabled"; }
    catch { status = "configuration_unreadable"; reason = "Unable to read an applicable client settings or policy file"; }
  }
  const scopes = {};
  for (const [scope, path] of Object.entries(layers)) {
    const managed = client === "codex" ? await configHome("/etc/codex") : managedClaude;
    if (path.startsWith(managed + "/")) {
      scopes[scope] = { path, status: "managed_layer" };
      continue;
    }
    try {
      const { text } = await readConfig(path);
      scopes[scope] = { path, status: text === null ? "creatable" : "available" };
    } catch {
      scopes[scope] = { path, status: "configuration_unreadable" };
    }
  }
  return { client, binary, version, status, reason, scopes };
}

function candidates(data, command) {
  return (data.hooks?.[event] ?? []).flatMap((group) => group.hooks
    .filter((handler) => handler?.command === command).map((handler) => ({ group, handler })));
}

function verify(data, grant) {
  const matches = candidates(data, grant.handler.command);
  const match = matches[0];
  if (matches.length !== 1 || !isDeepStrictEqual(match.handler, grant.handler) ||
      !isDeepStrictEqual(Object.fromEntries(Object.entries(match.group).filter(([key]) => key !== "hooks")), {})) {
    throw new Error("The recorded hook is missing, duplicated or locally modified");
  }
  return match;
}

async function probe(root, client, grant) {
  try {
    await access(grant.node, constants.X_OK);
    await access(join(root, marker), constants.R_OK);
  } catch { return "sender_unavailable"; }
  try {
    const connection = JSON.parse(await optional(join(root, "approval-connection.json")));
    if (!connection || connection.channel !== grant.channel) return "offline";
    const token = createHmac("sha256", grant.secret).update(connection.nonce).digest("hex");
    const response = await fetch(`http://127.0.0.1:${connection.port}/local/approval/${grant.channel}/${client}`, {
      redirect: "error", signal: AbortSignal.timeout(1500),
      headers: { authorization: `Bearer ${token}` },
    });
    return response.ok && (await response.json()).event === event ? "passed" : `HTTP ${response.status}`;
  } catch { return "offline"; }
}

export async function approvals(action, args, { root, info, saveJson, saveFile, health, request, withLock, projectSelection }) {
  const project = await projectRoot(projectSelection);
  if (action === "detect" && args.length === 0) {
    return { project, defaultScope: "project", clients: await Promise.all(Object.keys(clients).map((client) => inspect(client, project))) };
  }
  const [client, scope = "project", ...rest] = args;
  if (!Object.hasOwn(clients, client) || !["project", "user"].includes(scope) ||
      ((action === "test" || (scope === "user" && ["install", "revoke"].includes(action)))
        ? rest.length !== 1 || rest[0] !== "--confirmed" : rest.length)) {
    throw new Error("Use approvals detect, or approvals install|status|revoke|test codex|claude [project|user]; test and user-level writes require --confirmed after scope");
  }
  const grantPath = join(root, `approval-${client}.json`);
  const readGrant = async () => JSON.parse(await optional(grantPath));
  const selected = await inspect(client, project);
  const path = selected.scopes[scope].path;
  const receiptPath = join(root, `approval-${client}-receipt.json`);
  const state = async (grant) => {
    if (!grant) return { client, path, configuration: "absent" };
    if (grant.path !== path || grant.scope !== scope) {
      return { client, configuration: "installed_elsewhere", path: grant.path, scope: grant.scope };
    }
    let configuration = "written";
    try { verify((await readConfig(path)).data, grant); } catch { configuration = "conflict"; }
    const receipts = JSON.parse(await optional(receiptPath)) ?? [];
    return { client, scope, path, configuration, clientStatus: selected.status,
      trust: client === "codex" ? "review_in_/hooks" : "verify_in_client",
      selfCheck: grant.secret ? await probe(root, client, grant) : "revoked",
      lastEvent: receipts[0] ? { id: receipts[0].id, duplicate: receipts[0].duplicate,
        receivedAt: new Date(receipts[0].at).toISOString() } : null };
  };
  if (action === "status") return state(await readGrant());
  if (!["install", "revoke", "test"].includes(action)) throw new Error("Unknown approvals command");
  if (selected.scopes[scope].status === "managed_layer") throw new Error("The target is a managed configuration layer");
  return withLock(async () => {
    let grant = await readGrant();
    if (action === "install" && !grant) {
      for (const name of await readdir(root)) {
        if (!/^watch-[a-f0-9]{32}\.json$/.test(name)) continue;
        const watch = JSON.parse(await optional(join(root, name)));
        if (watch?.host === client && watch.secret && watch.events.includes(event) &&
            (scope === "user" || watch.project === project)) {
          throw new Error("The project watch already observes this client's approvals");
        }
      }
    }
    if (grant && (grant.path !== path || grant.scope !== scope)) {
      throw new Error("Client is already registered at " + grant.path + ". Revoke it from its original scope first");
    }
    if (action === "revoke") {
      if (!grant) return { client, configuration: "absent" };
      const { secret, ...ownership } = grant;
      await saveJson(grantPath, ownership);
      const current = await readConfig(path);
      let owned;
      try { owned = verify(current.data, grant); }
      catch (error) { throw new Error("Authorization revoked. " + error.message); }
      const { group, handler } = owned;
      group.hooks = group.hooks.filter((candidate) => candidate !== handler);
      if (group.hooks.length === 0) current.data.hooks[event] = current.data.hooks[event].filter((candidate) => candidate !== group);
      if (grant.createdEvent && current.data.hooks[event].length === 0) delete current.data.hooks[event];
      if (grant.createdHooks && Object.keys(current.data.hooks).length === 0) delete current.data.hooks;
      if (await optional(path) !== current.text) throw new Error("Configuration changed while revoking; authorization revoked, retry removal");
      if (grant.createdFile && Object.keys(current.data).length === 0) await rm(path);
      else await saveFile(path, JSON.stringify(current.data, null, 2) + "\n", current.mode);
      await rm(grantPath);
      await rm(receiptPath, { force: true });
      return { client, configuration: "removed", authorization: "revoked" };
    }
    if (!info) throw new Error("Start SIGNAL-99 before connecting clients");
    await health(info);
    if (action === "test") {
      const installed = await state(grant);
      if (installed.configuration !== "written" || installed.selfCheck !== "passed") {
        throw new Error("Install the selected client first");
      }
      const response = await request(info, "/api/operator/page/" + info.channel, {
        method: "POST", headers: { authorization: `Bearer ${info.token}`, "content-type": "application/json" },
        body: JSON.stringify({ source: "signal99-test", urgency_hint: "200", demonstration: true, content: `TEST ${client.toUpperCase()} RECEIVER` }),
      });
      return { test: "receiver_only", id: (await response.json()).id };
    }
    if (selected.status !== "ready" || !["available", "creatable"].includes(selected.scopes[scope].status)) {
      throw new Error(selected.reason ?? `Cannot install ${client}: ${selected.status}, ${selected.scopes[scope].status}`);
    }
    const current = await readConfig(path);
    if (grant) {
      verify(current.data, grant);
      if (!grant.secret) throw new Error("Finish removing the previous registration before installing");
      const result = await state(grant);
      if (result.selfCheck !== "passed") throw new Error("Existing hook read back, but the non-paging self-check failed");
      return result;
    }
    if ((current.data.hooks?.[event] ?? []).some((group) => group.hooks.some((handler) => handler?.command?.includes?.(marker)))) {
      throw new Error("Existing SIGNAL-99 hook has no matching ownership record");
    }
    const sender = join(root, marker);
    await saveFile(sender, await readFile(new URL("./" + marker, import.meta.url), "utf8"));
    const handler = { type: "command",
      command: `${quote(process.execPath)} ${quote(sender)} ${client} >/dev/null 2>&1 || :`, timeout: 2 };
    grant = { channel: info.channel, secret: randomBytes(32).toString("hex"), path, scope, handler, node: process.execPath,
      createdFile: current.text === null, createdHooks: !current.data.hooks, createdEvent: !current.data.hooks?.[event] };
    current.data.hooks ??= {};
    current.data.hooks[event] ??= [];
    current.data.hooks[event].push({ hooks: [handler] });
    const updated = JSON.stringify(current.data, null, 2) + "\n";
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    if ((await readConfig(path)).text !== current.text) throw new Error("Configuration changed while installing");
    await saveJson(grantPath, grant);
    try {
      await saveFile(path, updated, current.mode);
      const result = await state(grant);
      if (result.configuration !== "written" || result.selfCheck !== "passed") {
        throw new Error("Read-back or non-paging self-check failed");
      }
      return result;
    } catch (error) {
      if (await optional(path) === updated) {
        if (current.text === null) await rm(path);
        else await saveFile(path, current.text, current.mode);
      } else if (await optional(path) !== current.text) {
        const { secret, ...ownership } = grant;
        await saveJson(grantPath, ownership);
        throw new Error("Concurrent configuration edit prevented rollback; authorization revoked, inspect the owned hook");
      }
      await rm(grantPath);
      throw error;
    }
  });
}
