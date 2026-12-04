import { spawnSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const [grantId] = process.argv.slice(2);
const observedAt = Date.now();
const deadline = setTimeout(() => process.exit(0), 950);
const safeId = (id) => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id);
const sha = (value) => createHash("sha256").update(value).digest("hex");

function fromKiroCli() {
  // Workspace hook files can be loaded by the IDE too. Read process names only.
  let pid = process.ppid;
  for (let i = 0; i < 8 && pid > 1; ++i) {
    const result = spawnSync("/bin/ps", ["-p", String(pid), "-o", "ppid=,comm="],
      { encoding: "utf8", timeout: 60, maxBuffer: 2048 });
    const match = /^\s*(\d+)\s+(.+)\s*$/.exec(result.stdout?.trim() ?? "");
    if (!match) return false;
    if (/^kiro-cli(?:-chat|-v3)?$/.test(basename(match[2]))) return true;
    pid = Number(match[1]);
  }
  return false;
}

function order(value) {
  if (Array.isArray(value)) return value.map(order);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, order(value[key])]));
  }
  return value;
}

function stopCategory(message) {
  if (typeof message !== "string" || message.length > 4000) return;
  // Only category labels may leave this process. No model-written text,
  // transcript paths, commands, environment values or arguments are sent.
  const tail = message.trim().split("\n").at(-1);
  if (/^(?:i(?:'m| am) (?:blocked|waiting)|this (?:task|change) is blocked)\b.{0,180}\b(?:your (?:decision|approval|confirmation|input)|a human decision)\b/i.test(tail)) return "decision";
  if (/^(?:please (?:confirm|choose|decide)|which option (?:should i|do you))\b.{0,160}$/i.test(tail)) return "decision";
  if (/^(?:production outage|payment failure|active security incident)\b/i.test(tail)) return "incident";
}

function normalize(event, grant, instanceKey) {
  const area = event.hook_event_name;
  const canonical = { agentSpawn: "SessionStart", userPromptSubmit: "PromptSubmit", promptSubmit: "PromptSubmit", agentStop: "AgentStop",
    sessionEnd: "SessionEnd", permissionRequest: "PermissionRequest", postToolUse: "PostToolUse" }[area] ?? area;
  if (!grant.events.includes(canonical) || !safeId(event.session_id) || event.agent_id || event.stop_hook_active ||
      ["signal99-operator", "signal99-triage", "signal99-fixture"].includes(event.agent_name)) return;
  const signal = { session: event.session_id, observedAt, ...(safeId(event.turn_id) ? { turn: event.turn_id } : {}) };
  if (canonical === "SessionStart") return { ...signal, kind: "present" };
  if (canonical === "SessionEnd") return { ...signal, kind: "ended" };
  if (canonical === "UserPromptSubmit" || canonical === "PromptSubmit") return { ...signal, kind: "prompt" };
  const exact = safeId(event.tool_use_id) ? event.tool_use_id : undefined;
  const key = (value) => createHmac("sha256", instanceKey).update(JSON.stringify(value)).digest("hex");
  const fallback = typeof event.tool_name === "string" && event.tool_input && typeof event.tool_input === "object"
    ? key(["fallback", event.tool_name, order(event.tool_input)]) : undefined;
  if (canonical === "PermissionRequest") {
    const request = exact ?? [event.permission_request_id, event.request_id].find(safeId);
    const correlation = request ? key(["request", request]) : fallback;
    if (correlation) return { ...signal, kind: "approval", correlation, exact: Boolean(request) };
    return;
  }
  if (canonical === "PostToolUse" || canonical === "PostToolUseFailure") {
    if (exact || fallback) return { ...signal, kind: "processed",
      ...(exact ? { correlation: key(["request", exact]) } : {}), ...(fallback ? { fallback } : {}) };
    return;
  }
  const category = canonical === "StopFailure" ? "error" : stopCategory(event.last_assistant_message);
  if (category) return { ...signal, kind: "candidate", category };
  if (canonical === "Stop" || canonical === "AgentStop") return { ...signal, kind: "observed" };
}

async function send() {
  if (!/^[a-f0-9]{32}$/.test(grantId ?? "") || process.env.SIGNAL99_WATCH_EXCLUDE || process.env.SIGNAL99_OPERATOR_TOKEN) return;
  const load = async (name) => JSON.parse(await readFile(join(root, name), "utf8"));
  const grant = await load("watch-" + grantId + ".json");
  const connection = await load("approval-connection.json");
  // The CLI server keeps its key in runtime.json. In the Crew data directory the installer writes watch-key.json.
  const runtime = await load("runtime.json").catch(() => load("watch-key.json"));
  if (!grant.secret || grant.disabled || grant.channel !== connection.channel ||
      !Number.isInteger(connection.port) || connection.port < 1 || connection.port > 65535) return;
  const profile = grant.host === "codex" ? process.env.CODEX_HOME || join(homedir(), ".codex")
    : grant.host === "claude" ? process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude") : process.env.KIRO_HOME || join(homedir(), ".kiro");
  if (sha(await realpath(profile).catch(() => resolve(profile))) !== grant.profile ||
      (grant.host === "kiro" && (process.env.KIRO_AGENT_CONFIG_DIR || process.env.KIRO_RUNTIME_DIR || !fromKiroCli()))) return;

  let input = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    input += chunk;
    if (input.length > 128 * 1024) return;
  }
  const event = JSON.parse(input);
  if (!event?.cwd || typeof event.cwd !== "string" || !event.cwd.startsWith("/") || event.cwd.length > 2048) return;
  const cwd = await realpath(event.cwd);
  if (cwd !== grant.project && !cwd.startsWith(grant.project + "/")) return;
  const signal = normalize(event, grant, runtime.token);
  if (!signal) return;
  const token = createHmac("sha256", grant.secret).update(connection.nonce).digest("hex");
  await fetch("http://127.0.0.1:" + connection.port + "/local/watch/" + grantId, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(650),
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify(signal),
  });
}

try { await send(); } catch { /* Observation must never make the host fail or print a decision. */ }
finally { clearTimeout(deadline); }
