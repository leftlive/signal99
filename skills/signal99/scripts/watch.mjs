import { spawnSync } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { executable, inspect, projectRoot } from "./approvals.mjs";

export const hosts = {
  kiro: { file: ".kiro/hooks/signal99-duty.json", events: ["SessionStart", "SessionEnd", "PromptSubmit", "AgentStop", "PermissionRequest", "PostToolUse"] },
  codex: { file: ".codex/hooks.json", events: ["SessionStart", "SessionEnd", "UserPromptSubmit", "Stop", "PermissionRequest", "PostToolUse"] },
  claude: { file: ".claude/settings.local.json", events: ["SessionStart", "SessionEnd", "UserPromptSubmit", "Stop", "StopFailure", "PermissionRequest", "PostToolUse", "PostToolUseFailure"] },
};
const marker = "watch-send.mjs";
const shellQuote = (arg) => "'" + arg.replaceAll("'", "'\"'\"'") + "'";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const object = (value) => value && typeof value === "object" && !Array.isArray(value);
const own = (entry) => entry.uid === process.getuid?.() && !(entry.mode & 0o022);

async function optional(path) {
  try { return await readFile(path, "utf8"); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

async function readConfig(path) {
  const entry = await lstat(path).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (entry && (!entry.isFile() || !own(entry))) throw new Error("Hook configuration is not an owned regular file");
  for (let parent = dirname(path); ; parent = dirname(parent)) {
    const folder = await lstat(parent).catch((error) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (folder) {
      if (!folder.isDirectory() || !own(folder) || await realpath(parent) !== parent) {
        throw new Error("Hook configuration directory is redirected or not owned");
      }
      break;
    }
  }
  const text = await optional(path);
  const data = JSON.parse(text ?? "{}");
  if (!object(data)) throw new Error("Hook configuration must be a JSON object");
  return { text, data, mode: entry ? entry.mode & 0o777 : 0o600 };
}

async function target(host, project) {
  if (host === "kiro") {
    if (process.env.KIRO_AGENT_CONFIG_DIR || process.env.KIRO_RUNTIME_DIR) {
      throw new Error("This Kiro configuration uses a separate agent or runtime directory");
    }
    const path = await executable("kiro-cli");
    if (!path) throw new Error("Kiro CLI is unavailable");
    const output = spawnSync(path, ["--version"], { encoding: "utf8", timeout: 2000, maxBuffer: 8192 });
    if (output.status !== 0 || !/^kiro-cli 3\.8\.\d+\s*$/.test(output.stdout)) throw new Error("Kiro CLI V3 3.8 is required");
    // A workspace hook also loads in IDE. Its sender separately checks the CLI origin.
    return "waiting_for_session";
  }
  const available = await inspect(host, project);
  if (available.status !== "ready" || !["available", "creatable"].includes(available.scopes.project.status)) {
    throw new Error(available.reason ?? available.status + " / " + available.scopes.project.status);
  }
  if (host === "codex" && !/^0\.173\./.test(available.version)) throw new Error("Codex CLI 0.173 is required for session hooks");
  return host === "codex" ? "waiting_for_project_or_hook_trust" : "waiting_for_session";
}

function ownedHooks(data, grant) {
  if (grant.host === "kiro") return isDeepStrictEqual(data, grant.document);
  return object(data.hooks) && grant.events.every((event) => {
    const groups = data.hooks[event];
    if (!Array.isArray(groups)) return false;
    const matching = groups.filter((group) => group.hooks?.some((hook) => hook.command === grant.handler.command));
    return matching.length === 1 && isDeepStrictEqual(matching[0], { hooks: [grant.handler] });
  });
}

function compose(current, grant) {
  if (grant.host === "kiro") {
    if (current.text !== null) throw new Error("The SIGNAL-99 Kiro hook file already exists without a matching grant");
    return grant.document;
  }
  const data = current.data;
  if (data.hooks !== undefined && !object(data.hooks)) throw new Error("Unsupported hooks configuration");
  data.hooks ??= {};
  for (const event of grant.events) {
    const groups = data.hooks[event] ?? [];
    if (!Array.isArray(groups) || groups.some((group) => !Array.isArray(group?.hooks) ||
        group.hooks.some((hook) => hook?.command?.includes?.(marker)))) throw new Error("Conflicting SIGNAL-99 or unsupported hook group");
    data.hooks[event] = [...groups, { hooks: [grant.handler] }];
  }
  return data;
}

export async function watch(action, host, selection, { root, info, request, saveJson, saveFile }) {
  if (!Object.hasOwn(hosts, host)) throw new Error("Choose the current host: kiro, codex or claude");
  const project = await projectRoot(selection);
  if (project === await realpath(homedir()) || project === root || project.startsWith(root + "/")) {
    throw new Error("Choose your current project outside the managed SIGNAL-99 instance");
  }
  const profilePath = host === "codex" ? process.env.CODEX_HOME || join(homedir(), ".codex")
    : host === "claude" ? process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude") : process.env.KIRO_HOME || join(homedir(), ".kiro");
  const profile = hash(await realpath(profilePath).catch(() => resolve(profilePath)));
  const id = hash(host + "\0" + project).slice(0, 32);
  const grantPath = join(root, "watch-" + id + ".json");
  const path = join(project, hosts[host].file);
  const old = JSON.parse(await optional(grantPath));
  if (old && old.profile !== profile) throw new Error("This project hook belongs to another host profile");
  const selfCheck = async (grant) => {
    if (!info) return { status: "offline" };
    const token = createHmac("sha256", grant.secret).update(info.approvalNonce).digest("hex");
    return (await request(info, "/local/watch/" + id, { headers: { authorization: "Bearer " + token } })).json();
  };
  if (action === "revoke") {
    if (!old) return { host, status: "absent" };
    const { secret, ...ownership } = old;
    await saveJson(grantPath, { ...ownership, disabled: true });
    const current = await readConfig(path);
    if (current.text === null || old.removed) {
      await saveJson(grantPath, { ...ownership, disabled: true, removed: true });
      return { host, status: "revoked" };
    }
    if (!ownedHooks(current.data, old)) throw new Error("Grant revoked. Edited hooks were preserved");
    if (await optional(path) !== current.text) throw new Error("Grant revoked. The hook configuration changed concurrently");
    if (host === "kiro") await rm(path);
    else {
      for (const event of old.events) {
        current.data.hooks[event] = current.data.hooks[event].filter((group) =>
          !isDeepStrictEqual(group, { hooks: [old.handler] }));
        if (!current.data.hooks[event].length && old.createdEvents.includes(event)) delete current.data.hooks[event];
      }
      if (old.createdHooks && !Object.keys(current.data.hooks).length) delete current.data.hooks;
      if (old.createdFile && !Object.keys(current.data).length) await rm(path);
      else await saveFile(path, JSON.stringify(current.data, null, 2) + "\n", current.mode);
    }
    await saveJson(grantPath, { ...ownership, disabled: true, removed: true });
    return { host, status: "revoked" };
  }
  if (old?.disabled && (action !== "install" || !old.removed)) return { host, status: "disabled" };
  if (!old && action === "status") return { host, status: "absent" };
  const waiting = await target(host, project);
  const current = await readConfig(path);
  if (old && !old.disabled) {
    if (!ownedHooks(current.data, old)) throw new Error("The recorded hook is missing, duplicated or edited");
    const state = await selfCheck(old);
    return { host, capabilities: old.events, legacyApproval: old.legacyApproval, ...state,
      status: state.status === "waiting" ? waiting : state.status };
  }
  if (!info) throw new Error("Start SIGNAL-99 first");

  const legacy = host === "kiro" ? null : JSON.parse(await optional(join(root, "approval-" + host + ".json")));
  const events = hosts[host].events.filter((event) => event !== "PermissionRequest" || !legacy);
  const sender = join(root, marker);
  const command = `${shellQuote(process.execPath)} ${shellQuote(sender)} ${id} >/dev/null 2>&1 || :`;
  const handler = { type: "command", command, timeout: 2 };
  const grant = { host, profile, project, channel: info.channel, events, handler,
    secret: randomBytes(32).toString("hex"), legacyApproval: Boolean(legacy?.secret),
    createdFile: current.text === null, createdHooks: !current.data.hooks,
    createdEvents: events.filter((event) => !Object.hasOwn(current.data.hooks ?? {}, event)),
    ...(host === "kiro" ? { document: { version: "v1", hooks: events.map((trigger) =>
      ({ name: "SIGNAL-99 " + trigger, trigger, action: { type: "command", command } })) } } : {}) };
  const updated = JSON.stringify(compose(current, grant), null, 2) + "\n";
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  if ((await readConfig(path)).text !== current.text) throw new Error("Hook configuration changed while installing");
  await saveFile(sender, await readFile(new URL("./" + marker, import.meta.url), "utf8"));
  await saveJson(grantPath, grant);
  try {
    await saveFile(path, updated, current.mode);
    if (!ownedHooks((await readConfig(path)).data, grant)) throw new Error("Hook readback failed");
    const state = await selfCheck(grant);
    if (!["waiting", "connected"].includes(state.status)) throw new Error("Loopback source self-check failed");
    return { host, capabilities: events, legacyApproval: grant.legacyApproval, ...state, status: state.status === "waiting" ? waiting : state.status };
  } catch (error) {
    const written = await optional(path);
    if (written === updated) {
      if (current.text === null) await rm(path);
      else await saveFile(path, current.text, current.mode);
    } else if (written !== current.text) {
      const { secret, ...ownership } = grant;
      await saveJson(grantPath, { ...ownership, disabled: true });
      throw new Error("Grant revoked. Concurrent hook edits prevented rollback");
    }
    if (old) await saveJson(grantPath, old);
    else await rm(grantPath);
    throw error;
  }
}
