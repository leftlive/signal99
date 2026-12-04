import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeArgs, clientEnvironment, clientProfile, codexArgs, codexAuth, codexConfigIsToolFree, supportedClientVersion } from "../../../skills/signal99/scripts/client-profile.mjs";
import { KiroError } from "./kiro-acp.js";

type CliClient = "claude" | "codex";
type CliSetup = "missing" | "login" | "unverified" | "failed" | "restricted";
type Probe = { state: CliSetup; checked: number; pending?: Promise<CliSetup> };
const probes: Record<CliClient, Probe> = {
  claude: { state: "missing", checked: 0 },
  codex: { state: "missing", checked: 0 },
};

function invoke(bin: string, args: string[], cwd: string, env: NodeJS.ProcessEnv, input?: string) {
  return new Promise<{ stdout: string; stderr: string; status: number }>((resolve, reject) => {
    const child = execFile(bin, args, {
      cwd, env, timeout: input ? 22_000 : 4000, maxBuffer: 1024 * 1024, killSignal: "SIGKILL",
    }, (error, stdout, stderr) => {
      if (error && typeof error.code !== "number") reject(new KiroError(error.killed ? "timeout" : "offline"));
      else resolve({ stdout, stderr, status: Number(error?.code ?? 0) });
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

async function inProfile<T>(client: CliClient, action: (bin: string, directory: string, env: NodeJS.ProcessEnv) => Promise<T>) {
  const config = clientProfile(client);
  if (!config.bin) throw new KiroError("offline");
  const cwd = mkdtempSync(join(tmpdir(), "signal99-" + client + "-"));
  try { return await action(config.bin, cwd, clientEnvironment(client, config.profile, cwd)); }
  finally { rmSync(cwd, { recursive: true, force: true }); }
}

export function cliState(client: CliClient) { return probes[client].state; }

export function refreshCli(client: CliClient, force = false): Promise<CliSetup> {
  const probe = probes[client];
  if (probe.pending) return probe.pending;
  if (!force && Date.now() - probe.checked < 10_000) return Promise.resolve(probe.state);
  if (!clientProfile(client).bin) { probe.state = "missing"; return Promise.resolve(probe.state); }
  probe.pending = inProfile<CliSetup>(client, async (bin, cwd, env) => {
    const { stdout, status } = await invoke(bin, ["--version"], cwd, env);
    if (status !== 0 || !supportedClientVersion(client, stdout)) return "restricted";
    if (client === "codex") {
      if (!await codexConfigIsToolFree(bin, cwd, env)) return "restricted";
      const auth = await invoke(bin, ["login", ...codexAuth, "status"], cwd, env);
      if (auth.status === 0 && /^Logged in using ChatGPT$/m.test(auth.stderr)) return "unverified";
      if (auth.status === 1 && /^Not logged in$/m.test(auth.stderr)) return "login";
      return "failed";
    }
    const auth = await invoke(bin, ["auth", "status", "--json"], cwd, env);
    return (auth.status === 0 && JSON.parse(auth.stdout).loggedIn === true) ? "unverified" : "login";
  }).catch(() => "failed" as const).then((next) => {
    probe.state = next;
    probe.checked = Date.now();
    return next;
  }).finally(() => { probe.pending = undefined; });
  return probe.pending;
}

export function parseClaudeTurn(output: string): string {
  const records = output.trim().split("\n").map((line) => JSON.parse(line));
  const init = records.filter((event) => event.type === "system" && event.subtype === "init");
  const results = records.filter((event) => event.type === "result");
  if (init.length !== 1 || !Array.isArray(init[0].tools) || init[0].tools.length ||
      !Array.isArray(init[0].mcp_servers) || init[0].mcp_servers.length ||
      records.some((event) => /hook/.test(event.subtype ?? "") || event.type === "user" ||
        (Array.isArray(event.message?.content) && event.message.content.some((block: { type: string }) => block.type !== "text" && block.type !== "thinking")))) {
    throw new KiroError("invalid");
  }
  if (results.length !== 1 || results[0].subtype !== "success" ||
      results[0].is_error !== false || results[0].num_turns !== 1 || typeof results[0].result !== "string") {
    throw new KiroError("invalid");
  }
  return results[0].result;
}

export function parseCodexTurn(output: string): string {
  const records = output.trim().split("\n").map((line) => JSON.parse(line));
  if (records[0]?.type !== "thread.started" || records[1]?.type !== "turn.started" ||
      records.at(-1)?.type !== "turn.completed") throw new KiroError("invalid");
  const items = records.slice(2, -1);
  if (items.some((event) =>
    !["item.started", "item.updated", "item.completed"].includes(event.type) ||
    !["agent_message", "reasoning"].includes(event.item?.type))) throw new KiroError("invalid");
  const messages = items.filter((event) => event.type === "item.completed" && event.item.type === "agent_message");
  if (messages.length !== 1 || typeof messages[0].item.text !== "string") throw new KiroError("invalid");
  return messages[0].item.text;
}

export async function promptCli(client: CliClient, prompt: string) {
  if (await refreshCli(client) !== "unverified") throw new KiroError("offline");
  return inProfile(client, async (bin, cwd, env) => {
    const version = await invoke(bin, ["--version"], cwd, env);
    if (version.status !== 0 || !supportedClientVersion(client, version.stdout)) throw new KiroError("offline");
    if (client === "codex" && !await codexConfigIsToolFree(bin, cwd, env)) {
      probes.codex.state = "restricted";
      throw new KiroError("offline");
    }
    const turn = await invoke(bin, client === "claude" ? claudeArgs : codexArgs, cwd, env, prompt);
    if (turn.status !== 0) throw new KiroError("offline");
    return (client === "claude" ? parseClaudeTurn : parseCodexTurn)(turn.stdout);
  });
}
