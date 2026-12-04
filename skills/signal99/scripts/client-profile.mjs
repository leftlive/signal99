import { execFile } from "node:child_process";
import { accessSync, constants, lstatSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";

export const claudeArgs = [
  "--safe-mode", "--tools", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
  "--settings", '{"disableAllHooks":true}', "--no-session-persistence", "--max-turns", "1",
  "--print", "--verbose", "--output-format", "stream-json",
];

export const codexAuth = ['-c', 'cli_auth_credentials_store="file"'];
const codexModels = process.env.SIGNAL99_CREW_SKILL
  ? join(process.env.SIGNAL99_CREW_SKILL, "scripts", "codex-models.json")
  : fileURLToPath(new URL("./codex-models.json", import.meta.url));
export const codexConfig = [
  ...codexAuth,
  ...["shell_tool", "apps", "plugins", "hooks", "remote_plugin", "agent_message_board_mcp",
    "incremental_tools", "incremental_tools_legacy", "sleep_tool", "view_image", "multi_agent",
    "multi_agent_v2", "goals", "code_mode", "js_repl", "deferred_executor", "request_permissions_tool",
    "tool_suggest", "current_time_reminder", "token_budget", "send_message_to_user_async", "memories",
  ].flatMap((feature) => ["--disable", feature]),
  "-c", 'approval_policy="never"',
  "-c", "tools.experimental_request_user_input.enabled=false",
  "-c", "tools.update_plan.enabled=false",
  "-c", 'web_search="disabled"',
  "-c", 'tools.web_search.mode="disabled"',
  "-c", "mcp_servers={}",
  "-c", "analytics.enabled=false",
  "-c", "feedback.enabled=false",
  "-c", "project_doc_max_bytes=0",
  "-c", "project_root_markers=[]",
  "-c", 'model_provider="openai"',
  "-c", "model_catalog_json=" + JSON.stringify(codexModels),
];
export const codexArgs = [
  ...codexConfig,
  "exec", "--strict-config", "--ignore-user-config", "--ignore-rules", "--ephemeral", "--skip-git-repo-check",
  "--sandbox", "read-only", "--json", "-m", "gpt-5.4-mini", "-",
];

export function supportedClientVersion(client, version) {
  return client === "codex" ? version.trim() === "codex-cli 0.173.0" : /^2\.1\.335\s/.test(version);
}

/** Read configuration without opening a thread or starting MCP discovery. */
export function codexConfigIsToolFree(bin, cwd, env, overrides = []) {
  return new Promise((resolve) => {
    const replies = new Map();
    const child = execFile(bin, [...overrides, ...codexConfig, "app-server", "--strict-config", "--stdio"],
      { cwd, env, timeout: 4000, killSignal: "SIGKILL", maxBuffer: 1024 * 1024 }, (error) => {
        const config = replies.get(2)?.config;
        const layers = replies.get(2)?.layers;
        const requirements = replies.get(3)?.requirements;
        // Administrator layers and requirements can change the effective tool
        // set. The pinned invocation is qualified with default host settings.
        resolve(Boolean(!error && Array.isArray(layers) &&
          layers.every((layer) => layer?.name?.type === "system"
            ? Object.keys(layer.config ?? {}).length === 0
            : ["packagedDefaults", "user", "project", "sessionFlags"].includes(layer?.name?.type)) &&
          requirements === null && config?.cli_auth_credentials_store === "file" &&
          config.model_catalog_json === codexModels && config.model_provider === "openai" &&
          config.web_search === "disabled" &&
          config.mcp_servers && Object.keys(config.mcp_servers).length === 0));
      });
    const send = (method, id, params) => child.stdin.write(JSON.stringify({ method, id, params }) + "\n");
    child.stdin.on("error", () => {});
    createInterface({ input: child.stdout }).on("line", (line) => {
      try {
        const { id, result } = JSON.parse(line);
        if (id === 1 && result) {
          send("initialized");
          send("config/read", 2, { cwd, includeLayers: true });
          send("configRequirements/read", 3);
        }
        if (id === 2 || id === 3) replies.set(id, result);
        if (replies.size === 2) child.stdin.end();
      } catch { child.kill("SIGKILL"); }
    });
    send("initialize", 1, { clientInfo: { name: "signal99", version: "0.1.0" } });
  });
}

export function clientProfile(client) {
  const name = client === "claude" ? "claude" : "codex";
  const owner = homedir();
  const profile = join(owner, ".local", "share", "signal99-" + name);
  const override = process.env["SIGNAL99_" + name.toUpperCase() + "_BIN"];
  const folders = [join(owner, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin",
    ...(process.env.PATH ?? "").split(delimiter).filter(isAbsolute)];
  const bin = (override ? [override] : folders.map((dir) => join(dir, name))).find((path) => {
    try { if (isAbsolute(path)) { accessSync(path, constants.X_OK); return true; } }
    catch { /* check the next path */ }
    return false;
  });
  return { profile, bin };
}

function privateDirectory(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const info = lstatSync(path);
  if (!info.isDirectory() || (info.mode & 0o077) || (process.getuid && info.uid !== process.getuid())) {
    throw new Error("The SIGNAL-99 client profile must be an owned private directory.");
  }
}

export function clientEnvironment(client, profile, workspace) {
  privateDirectory(profile);
  if (client === "codex") privateDirectory(join(profile, "codex"));
  return {
    HOME: profile, PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin", TMPDIR: workspace,
    XDG_CONFIG_HOME: join(profile, "config"), XDG_CACHE_HOME: join(profile, "cache"),
    XDG_DATA_HOME: join(profile, "data"), XDG_STATE_HOME: join(profile, "state"),
    CLAUDE_CONFIG_DIR: join(profile, "claude"),
    CODEX_HOME: join(profile, "codex"),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    OPENVIKING_BYPASS_SESSION: "1", OPENVIKING_NO_AUTO_INJECT: "1",
  };
}
