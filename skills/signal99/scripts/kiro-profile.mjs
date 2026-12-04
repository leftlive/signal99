import { execFile } from "node:child_process";
import { accessSync, constants, lstatSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

const platformHome = homedir();

function privateDirectory(path, root = false) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const info = lstatSync(path);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & (root ? 0o077 : 0o022))) throw new Error("Unsafe Kiro directory");
}

// Global Kiro hooks can act before a session advertises its tools.
function checkRestrictedProfile(home) {
  for (const name of ["agents", "hooks", "skills", "steering", "powers", "workflows",
    "settings/mcp.json", "settings/permissions.yaml", "settings/sandbox.json"]) {
    try {
      const path = join(home, name);
      const info = lstatSync(path);
      if (!info.isDirectory() || readdirSync(path).length) throw new Error("Kiro profile contains global configuration");
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
}

function executable(path) {
  try {
    accessSync(path, constants.X_OK);
    return lstatSync(realpathSync(path)).isFile();
  } catch { return false; }
}

export function kiroProfile(env = process.env) {
  const override = env.SIGNAL99_KIRO_BIN;
  // Default: the user's own Kiro login, HOME and config. SIGNAL99_KIRO_HOME is an optional isolated profile.
  const home = env.SIGNAL99_KIRO_HOME;
  const cwd = process.cwd();
  const paths = (env.PATH ?? "").split(delimiter).filter((path) => {
    if (!isAbsolute(path)) return false;
    try {
      const real = realpathSync(path);
      const workspace = realpathSync(cwd);
      return real !== workspace && !real.startsWith(workspace + "/");
    } catch { return false; }
  });
  if ((home !== undefined && !isAbsolute(home)) || (override !== undefined && !isAbsolute(override))) return { state: "failed" };
  const candidates = [...paths, join(platformHome, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];
  const found = override ? [override] : [...new Set(candidates.map((path) => join(path, "kiro-cli")).filter(executable).map((path) => realpathSync(path)))];
  const [bin, ...alternatives] = found;
  if (!bin) return { state: "missing" };
  if (!executable(bin)) return { state: "failed" };
  if (home === undefined) return { state: "unverified", bin, home: undefined, alternatives };
  try {
    const actualHome = realpathSync(platformHome);
    // Kiro rejects HOME and ancestors as profile overrides. Protect user
    // directories and reject symlinked profile roots before opening them.
    if (home === "/" || actualHome === home || actualHome.startsWith(home + "/")) return { state: "failed" };
    try {
      const existing = realpathSync(home);
      if (existing === actualHome || actualHome.startsWith(existing + "/") ||
          existing === join(actualHome, ".kiro")) return { state: "failed" };
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    privateDirectory(home, true);
    for (const name of [".config", ".local", ".local/share", ".local/state", ".cache"]) {
      privateDirectory(join(home, name));
    }
    const kiroHome = join(home, ".kiro");
    privateDirectory(kiroHome);
    const settings = join(kiroHome, "settings");
    privateDirectory(settings);
    checkRestrictedProfile(kiroHome);
    try {
      writeFileSync(join(settings, "cli.json"), JSON.stringify({
        "chat.enableAutoAgentUpgrade": false, "app.disableAutoupdates": true, "telemetry.enabled": false,
      }), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const settingsFile = lstatSync(join(settings, "cli.json"));
      if (!settingsFile.isFile() || settingsFile.uid !== process.getuid?.() ||
          (settingsFile.mode & 0o022) || settingsFile.nlink !== 1) throw new Error("Unsafe Kiro settings file");
    }
    return { state: "unverified", bin, home, alternatives };
  } catch { return { state: "failed" }; }
}

export function kiroEnvironment(home, workspace) {
  const own = {
    KIRO_AGENT_CONFIG_DIR: join(workspace, "global-agents"), KIRO_RUNTIME_DIR: join(workspace, "kiro-runtime"),
    TMPDIR: workspace, NO_COLOR: "1",
  };
  if (home === undefined) {
    // The user's own login: keep their HOME and Kiro settings, pass nothing else along.
    const keep = {};
    for (const name of ["HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "KIRO_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME",
      "XDG_STATE_HOME", "XDG_CACHE_HOME", "XDG_RUNTIME_DIR", "DISPLAY", "WAYLAND_DISPLAY"]) {
      if (process.env[name]) keep[name] = process.env[name];
    }
    return { ...keep, HOME: keep.HOME ?? platformHome, PATH: "/usr/bin:/bin", ...own };
  }
  return {
    HOME: home, USERPROFILE: home, KIRO_HOME: join(home, ".kiro"),
    XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"), XDG_CACHE_HOME: join(home, ".cache"),
    PATH: "/usr/bin:/bin", ...own,
  };
}

function readCli(bin, args, cwd, env, timeout = 8000) {
  return new Promise((resolve) => {
    execFile(bin, args, { cwd, env, timeout, maxBuffer: 32_768, killSignal: "SIGKILL" },
      (error, stdout) => resolve({ code: error?.code ?? 0, stdout }));
  });
}

export async function probeKiro(profile, cwd) {
  if (!profile.bin) return profile.state;
  const env = kiroEnvironment(profile.home, cwd);
  let supported;
  for (const candidate of [profile.bin, ...profile.alternatives]) {
    const version = await readCli(candidate, ["--version"], cwd, env, 2500);
    if (version.code === 0 && /^kiro-cli 3\.\d+\.\d+(?:\s|$)/m.test(version.stdout)) {
      supported = candidate;
      break;
    }
  }
  if (!supported) return "failed";
  profile.bin = supported;
  const user = await readCli(supported, ["whoami", "--format", "json"], cwd, env);
  try {
    const data = JSON.parse(user.stdout);
    if (data.account === null && (user.code === 0 || user.code === 1)) return "login";
    // Kiro CLI V3 reports signed-out as account:null, while a real signed-in
    // CLI can return flat accountType/provider fields. Discard identity values.
    if (user.code === 0 && (
      (typeof data.accountType === "string" && data.accountType.trim() && typeof data.provider === "string" && data.provider.trim()) ||
      (data.account && ["object", "string"].includes(typeof data.account))
    )) return "unverified";
  } catch { /* discard identity output and native diagnostics */ }
  return "failed";
}
