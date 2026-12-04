import { execFile } from "node:child_process";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { open, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { DAN_CREW_CHANNEL } from "../../../crew-app/channel.mjs";
import { approvals } from "../../../skills/signal99/scripts/approvals.mjs";
import { clientProfile } from "../../../skills/signal99/scripts/client-profile.mjs";
import { kiroProfile } from "../../../skills/signal99/scripts/kiro-profile.mjs";
import { macArguments, macCommand, macConfirm } from "../../../skills/signal99/scripts/mac.mjs";
import { releaseManifest } from "../../../skills/signal99/scripts/release.mjs";
import { inspectSetup } from "../../../skills/signal99/scripts/setup.mjs";
import { readQueuedSignal } from "./analysis-queue.js";
import { cliState, refreshCli } from "./cli-triage.js";
import { canConnectTool } from "./coding-tools.js";
import { createWatch, mountCrewWatchAgent, mountCrewWatchOwner, mountCrewWatchSummary } from "./crew-watch.js";
import { currentProfile, profileStatus, refreshKiroProfile } from "./kiro-status.js";
import { checkOperatorAuth } from "./operator-auth.js";
import { finishRing, listPages, reserveRing } from "./pages.js";
import { ingestSignal } from "./signal-ingest.js";
import { broadcast, channels, getOrCreateChannel } from "./store.js";
import { shiftPresetIndex, shiftPresets } from "./shift-presets.js";
import {
  aiStatus,
  effectiveMode,
  isTriageClient,
  selectTriageClient,
  verifyTriageClient,
  type TriageClient,
} from "./triage.js";

const execFileAsync = promisify(execFile);

type CrewSetupContext = {
  dataDir: string;
  token: string;
  approvalNonce: string;
  upgradedFrom021: boolean;
  getPort: () => number;
  healthBrief: () => { mode: ReturnType<typeof effectiveMode>; ai: ReturnType<typeof aiStatus> };
};

function crewOwnerAuth(token: string, getPort: () => number) {
  const seen = new Map<string, number>();
  return async (c: Context): Promise<boolean> => {
    const host = c.req.header("host") ?? "";
    const port = getPort();
    if (!/^127\.0\.0\.1(:\d+)?$/.test(host) || (port && host !== `127.0.0.1:${port}`)) return false;
    if (checkOperatorAuth(c.req.header("authorization"), token)) return true;
    const secret = process.env.KIROCREW_PROXY_SECRET;
    const header = c.req.header("x-kirocrew-principal");
    const [, encoded, signature] = header?.match(/^([A-Za-z0-9_-]{1,3600})\.([a-f0-9]{64})$/) ?? [];
    if (!secret || !encoded || !signature) return false;
    try {
      const claim = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
      const time = Math.floor(Date.now() / 1000);
      if (claim.version !== 1 || claim.kind !== "owner-session" ||
          !["local-app", "local-startup"].includes(claim.ownerId) ||
          !Number.isSafeInteger(claim.issuedAt) || Math.abs(time - claim.issuedAt) > 60 ||
          typeof claim.requestId !== "string" || !/^[a-f0-9]{32}$/.test(claim.requestId)) return false;
      const url = new URL(c.req.url);
      const bytes = await c.req.arrayBuffer();
      const digest = createHash("sha256").update(Buffer.from(bytes)).digest("hex");
      const message = ["kirocrew-proxy-principal-v1", claim.issuedAt, c.req.method, url.pathname + url.search, digest, encoded].join("\n");
      const expected = createHmac("sha256", secret).update(message).digest();
      if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return false;
      for (const [id, expiry] of seen) if (expiry < time) seen.delete(id);
      if (seen.has(claim.requestId) || seen.size >= 4096) return false;
      seen.set(claim.requestId, claim.issuedAt + 60);
      return true;
    } catch { return false; }
  };
}

function broadcastHealth(healthBrief: CrewSetupContext["healthBrief"]) {
  const health = healthBrief();
  for (const ch of channels.values()) {
    void broadcast(ch, { type: "health", health });
  }
  return health;
}

function summarizeClients(currentAi: ReturnType<typeof aiStatus>) {
  const kiroInstalled = Boolean(currentProfile().bin || kiroProfile().bin);
  const claudeInstalled = Boolean(clientProfile("claude").bin);
  const codexInstalled = Boolean(clientProfile("codex").bin);

  const statusFor = (id: TriageClient) => {
    if (currentAi.client === id) return currentAi.setup ?? "checking";
    if (id === "kiro") {
      if (!kiroInstalled) return "missing";
      return profileStatus();
    }
    if (id === "claude") return claudeInstalled ? cliState("claude") : "missing";
    return codexInstalled ? cliState("codex") : "missing";
  };

  return [
    { id: "kiro" as const, name: "Kiro CLI", installed: kiroInstalled, setup: statusFor("kiro"), active: currentAi.client === "kiro" },
    { id: "claude" as const, name: "Claude Code", installed: claudeInstalled, setup: statusFor("claude"), active: currentAi.client === "claude" },
    { id: "codex" as const, name: "Codex CLI", installed: codexInstalled, setup: statusFor("codex"), active: currentAi.client === "codex" },
  ];
}

async function inspectMacStatus(skillDir: string | undefined) {
  const platform = process.platform;
  const manifest = skillDir ? await releaseManifest(join(skillDir, "release.json")).catch(() => null) : null;
  const bundle = manifest?.mac?.bundle ?? "live.left.signal99.pager";
  const applicationDir = bundle.startsWith("live.left.signal99.pager.candidate.")
    ? join(homedir(), "Applications", "SIGNAL-99 Candidate") : join(homedir(), "Applications");
  const installPath = join(applicationDir, "Signal99Pager.app");
  const installed = platform === "darwin" && existsSync(installPath) && await execFileAsync(
    "/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleIdentifier", join(installPath, "Contents", "Info.plist")],
  ).then(({ stdout }) => stdout.trim() === bundle, () => false);
  const architecture = platform === "darwin" && (await execFileAsync(
    "/usr/sbin/sysctl", ["-n", "hw.optional.arm64"],
  ).then(({ stdout }) => stdout.trim() === "1", () => false)) ? "arm64" : process.arch === "x64" ? "x86_64" : process.arch;
  const read = (key: string) => execFileAsync("/usr/bin/defaults", [
    "read", join(homedir(), "Library", "Preferences", bundle), key,
  ], { timeout: 2000 }).then(({ stdout }) => stdout.trim(), () => "");
  const [dan, attempt, receipt, version] = installed ? await Promise.all([
    "signal99.showDan", "signal99.installAttempt", "signal99.connectedInstallAttempt", "signal99.connectedInstallVersion",
  ].map(read)) : [];
  const waitingApproval = existsSync(join(applicationDir, `.signal99-pending-${bundle}`, "awaiting-approval"));
  const connected = Boolean(attempt && receipt === attempt && version === manifest?.mac?.version);
  return {
    platform, architecture, installed, waitingApproval, connected,
    installPath: installed ? installPath : null,
    hasRelease: (architecture === "arm64" || architecture === "x86_64") && Boolean(manifest?.mac?.assets?.[architecture]),
    showDan: dan !== "0" && dan !== "false",
    confirmation: macConfirm,
  };
}

async function saveFileAtomic(path: string, contents: string, mode = 0o600) {
  const temp = `${path}.${randomBytes(6).toString("hex")}`;
  try {
    await writeFile(temp, contents, { flag: "wx", mode });
    await rename(temp, path);
  } finally {
    await rm(temp, { force: true });
  }
}

async function saveJsonAtomic(path: string, value: unknown) {
  return saveFileAtomic(path, JSON.stringify(value));
}

async function withSetupLock<T>(root: string, action: () => Promise<T>): Promise<T> {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const lockPath = join(root, "setup.lock");
  const lock = await open(lockPath, "wx", 0o600).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST") throw new Error("Another setup operation is in progress. Try again shortly.");
    throw error;
  });
  try {
    await lock.writeFile(String(process.pid));
    return await action();
  } finally {
    await lock.close();
    await rm(lockPath, { force: true });
  }
}

function makeApprovalContext(app: Hono, ctx: CrewSetupContext) {
  const port = ctx.getPort();
  const base = `http://127.0.0.1:${port}`;
  const info = port > 0
    ? { port, url: base, channel: DAN_CREW_CHANNEL, token: ctx.token }
    : null;
  const request = async (_info: unknown, path: string, options: RequestInit = {}) => {
    const response = await app.request(`${base}${path}`, {
      ...options,
      headers: { ...(options.headers as Record<string, string> | undefined), host: `127.0.0.1:${port}` },
    });
    if (!response.ok) throw new Error(`${path} returned HTTP ${response.status}`);
    return response;
  };
  const health = async () => {
    const res = await request(info, "/api/health");
    return res.json();
  };
  return {
    root: ctx.dataDir,
    info,
    saveJson: saveJsonAtomic,
    saveFile: saveFileAtomic,
    health,
    request,
    withLock: <T>(action: () => Promise<T>) => withSetupLock(ctx.dataDir, action),
  };
}

async function inspectApprovals(
  app: Hono, ctx: CrewSetupContext, scope: "user" | "project" = "project", projectSelection?: string,
) {
  const approvalCtx = { ...makeApprovalContext(app, ctx), projectSelection };
  try {
    const detected = await approvals("detect", [], approvalCtx) as {
      clients: Array<{
        client: "codex" | "claude";
        binary?: string;
        version?: string | null;
        status: string;
        reason?: string | null;
        scopes: Record<string, { path: string; status: string }>;
      }>;
    };
    const items = await Promise.all(detected.clients.map(async (entry) => {
      const readback = await approvals("status", [entry.client, scope], approvalCtx) as {
        configuration: string;
        scope?: string;
        path?: string;
        selfCheck?: string;
        trust?: string;
        lastEvent?: { id: string; receivedAt: string } | null;
      };
      const connected = readback.configuration === "written";
      const canInstall = readback.configuration === "absent" && entry.status === "ready" &&
        (scope === "user" || Boolean(projectSelection)) &&
        ["available", "creatable"].includes(entry.scopes[scope]?.status ?? "");
      return {
        client: entry.client,
        name: entry.client === "codex" ? "Codex CLI" : "Claude Code",
        installed: Boolean(entry.binary),
        version: entry.version ?? null,
        clientStatus: entry.status,
        reason: null,
        connected,
        configuration: readback.configuration,
        scope: readback.scope ?? scope,
        trust: readback.trust ?? null,
        selfCheck: readback.selfCheck ?? null,
        canInstall,
        lastEvent: readback.lastEvent ?? null,
      };
    }));
    return { items };
  } catch {
    return {
      items: [
        { client: "codex", name: "Codex CLI", installed: false, version: null, clientStatus: "unavailable", reason: null, connected: false, configuration: "absent", scope: "user", path: null, selfCheck: null, canInstall: false, lastEvent: null },
        { client: "claude", name: "Claude Code", installed: false, version: null, clientStatus: "unavailable", reason: null, connected: false, configuration: "absent", scope: "user", path: null, selfCheck: null, canInstall: false, lastEvent: null },
      ],
      error: "Could not detect local coding tools.",
    };
  }
}

export function publishCrewApprovalConnection(dataDir: string, port: number, nonce: string): void {
  const path = join(dataDir, "approval-connection.json");
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify({ port, channel: DAN_CREW_CHANNEL, nonce }), { mode: 0o600, flag: "wx" });
  renameSync(temp, path);
}

export function mountCrewSetup(app: Hono, ctx: CrewSetupContext): void {
  const authorized = crewOwnerAuth(ctx.token, ctx.getPort);
  const guard = async (c: Context, next: () => Promise<void>) => {
    if (!await authorized(c)) {
      return c.json({ error: "unauthorized" }, 401);
    }
    await next();
  };
  app.use("/api/setup/*", bodyLimit({ maxSize: 16_384 }), guard);
  app.use("/api/demo/*", bodyLimit({ maxSize: 4096 }), guard);

  const desktopFile = join(ctx.dataDir, "desktop-settings.json");
  type DesktopSettings = { receiver: boolean; dan: boolean; openRequest?: string; audioOwner: "crew" | "mac" };
  let desktop: DesktopSettings = { receiver: true, dan: true, audioOwner: "crew" };
  try { desktop = { ...desktop, ...JSON.parse(readFileSync(desktopFile, "utf8")) }; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  let hostSeen = 0;
  const soundDirectory = process.env.SIGNAL99_CREW_SKILL ? join(process.env.SIGNAL99_CREW_SKILL, "..", "..", "sounds") : null;
  const systemAudio = process.platform === "darwin" && Boolean(soundDirectory && existsSync(join(soundDirectory, "404.wav")));
  type Playback = { id: string; outcome: "playing" | "played" | "failed" };
  let playback: Playback | null = null;
  const desktopStatus = () => ({ ...desktop, host: Date.now() - hostSeen < 10_000, systemAudio, playback });

  async function playDesktopPages() {
    if (!systemAudio || !soundDirectory || desktop.audioOwner !== "crew" || playback?.outcome === "playing") return;
    const cutOff = Date.now() - 60_000;
    for (const page of listPages(DAN_CREW_CHANNEL).reverse()) {
      if (desktop.audioOwner !== "crew" || Date.now() - hostSeen >= 10_000) return;
      if (page.state !== "ringing" || Date.parse(page.ringingAt ?? page.receivedAt) < cutOff ||
          !/^(911|404|200|001)$/.test(page.code)) continue;
      const reservation = reserveRing(DAN_CREW_CHANNEL, page.signalId);
      if (!reservation) continue;
      const receipt: Playback = { id: page.signalId, outcome: "playing" };
      playback = receipt;
      try {
        await execFileAsync("/usr/bin/afplay", [join(soundDirectory, page.code + ".wav")], { timeout: 2500, maxBuffer: 4096 });
        receipt.outcome = "played";
      } catch {
        receipt.outcome = "failed";
      }
      finishRing(DAN_CREW_CHANNEL, page.signalId, reservation, receipt.outcome === "played");
    }
  }

  app.get("/api/desktop/settings", (c) => c.json(desktopStatus()));
  app.post("/api/desktop/heartbeat", bodyLimit({ maxSize: 4096 }), guard, (c) => {
    hostSeen = Date.now();
    void playDesktopPages().catch(() => console.error("[desktop] system audio state could not be persisted"));
    return c.json(desktopStatus());
  });
  app.post("/api/setup/desktop", async (c) => {
    const body = await c.req.json().catch(() => null);
    const next: DesktopSettings = { ...desktop };
    if (typeof body?.receiver === "boolean") next.receiver = body.receiver;
    if (typeof body?.dan === "boolean") next.dan = body.dan;
    if (body?.audioOwner === "mac" && !(await inspectMacStatus(process.env.SIGNAL99_CREW_SKILL)).connected) {
      return c.json({ error: "mac_not_connected", message: "The separate Mac pager app has not confirmed its connection yet." }, 409);
    }
    if (body?.audioOwner === "crew" || body?.audioOwner === "mac") next.audioOwner = body.audioOwner;
    if (body?.open === true && next.receiver) next.openRequest = randomBytes(12).toString("hex");
    const tmp = desktopFile + "." + randomBytes(6).toString("hex");
    writeFileSync(tmp, JSON.stringify(next), { mode: 0o600, flag: "wx" });
    renameSync(tmp, desktopFile);
    desktop = next;
    return c.json(desktopStatus());
  });

  let login: { id: string; client: TriageClient; deadline: number } | undefined;
  function nativeLoginStatus() {
    if (!login) return;
    try {
      const receipt = JSON.parse(readFileSync(join(ctx.dataDir, `login-${login.id}.json`), "utf8"));
      if (receipt.status !== "waiting") return { client: login.client, status: receipt.status };
    } catch {}
    return { client: login.client, status: Date.now() > login.deadline ? "timeout" : "waiting" };
  }

  // ---------------------------------------------------------------- setup status
  app.get("/api/setup/status", async (c) => {
    try {
      const skillDir = process.env.SIGNAL99_CREW_SKILL;
      const [{ ai, channel, rules, receiver, mode }, mac] = await Promise.all([
        inspectSetup(
          "http://127.0.0.1",
          DAN_CREW_CHANNEL,
          (url) => Promise.resolve(app.request(url.toString(), { headers: { host: "127.0.0.1" } })),
        ),
        inspectMacStatus(skillDir),
      ]);
      const currentAi = aiStatus();
      // Proactively verify a signed-in client in background so status converges to ready.
      if (currentAi.setup === "unverified") {
        void verifyTriageClient().then(() => broadcastHealth(ctx.healthBrief)).catch(() => {});
      }
      return c.json({
        ai,
        mode,
        channel,
        rules,
        receiver,
        clients: summarizeClients(currentAi),
        mac,
        login: nativeLoginStatus(),
        webhook: {
          channel,
          path: `/api/signal/${channel}`,
        },
      });
    } catch {
      return c.json({ error: "Could not verify the Exchange, shift rules, and pager for this channel." }, 503);
    }
  });

  // ---------------------------------------------------------------- switch triage client
  app.post("/api/setup/triage-client", bodyLimit({ maxSize: 4096 }), async (c) => {
    const body = await c.req.json().catch(() => null);
    if (!isTriageClient(body?.client)) {
      return c.json({ error: "Choose a valid triage client (kiro, claude, or codex)." }, 400);
    }
    selectTriageClient(body.client);
    const probed = await (body.client === "kiro" ? refreshKiroProfile() : refreshCli(body.client, true)).catch(() => "failed");
    if (probed === "unverified") {
      void verifyTriageClient().then(() => broadcastHealth(ctx.healthBrief)).catch(() => {});
    }
    const health = broadcastHealth(ctx.healthBrief);
    return c.json({
      ...health,
      clients: summarizeClients(health.ai),
    });
  });

  // ---------------------------------------------------------------- authorize / verify triage client
  app.post("/api/setup/triage-authorize", bodyLimit({ maxSize: 4096 }), async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const requested = aiStatus().client;
    if (body?.client !== requested) return c.json({ error: "client_selection_changed", message: "The AI filter changed. Refresh and try again." }, 409);
    if (nativeLoginStatus()?.status === "waiting") return c.json({ status: "authorizing", message: "Finish signing in, in the Terminal window." }, 202);
    const probed = await (requested === "kiro" ? refreshKiroProfile() : refreshCli(requested, true)).catch(() => "failed");
    if (probed === "missing") {
      const label = requested === "kiro" ? "Kiro CLI" : requested === "claude" ? "Claude Code" : "Codex CLI";
      return c.json({ error: "client_missing", message: `Install ${label} on this computer first.` }, 400);
    }
    if (probed === "restricted") {
      const label = requested === "claude" ? "Claude Code" : "Codex CLI";
      return c.json({ error: "client_restricted", message: `This ${label} version or setup cannot be used as the AI filter here.` }, 400);
    }
    if (probed === "unverified" || aiStatus().setup === "ready") {
      await verifyTriageClient();
      const health = broadcastHealth(ctx.healthBrief);
      return c.json({
        status: health.ai.setup ?? "failed",
        ...health,
        clients: summarizeClients(health.ai),
        message: health.ai.setup === "ready" ? "Connected. The AI filter is ready." : "You are signed in, but the check did not pass. Try again.",
      });
    }
    if (probed === "login") {
      const skillDir = process.env.SIGNAL99_CREW_SKILL;
      const startScript = skillDir ? join(skillDir, "scripts", "start.mjs") : null;
      if (process.platform === "darwin" && startScript && existsSync(startScript)) {
        try {
          const selected = requested === "kiro" ? currentProfile() : clientProfile(requested);
          if (!selected.bin) throw new Error("Selected client is unavailable");
          const kiroHome = requested === "kiro" ? currentProfile().home : undefined;
          const id = randomBytes(12).toString("hex");
          login = { id, client: requested, deadline: Date.now() + 330_000 };
          await execFileAsync(process.execPath,
            [startScript, "--crew", ctx.dataDir, "triage-login", requested, "--launch-native", id],
            {
              timeout: 12_000, maxBuffer: 4096,
              env: {
                ...process.env,
                ["SIGNAL99_" + requested.toUpperCase() + "_BIN"]: selected.bin,
                ...(kiroHome ? { SIGNAL99_KIRO_HOME: kiroHome } : {}),
              },
            });
          const health = broadcastHealth(ctx.healthBrief);
          return c.json({
            status: "authorizing",
            ...health,
            clients: summarizeClients(health.ai),
            message: "A Terminal window is open for signing in. This page updates when you finish.",
          }, 202);
        } catch {
          login = undefined;
          return c.json({
            error: "authorize_launch_failed",
            message: "Could not open Terminal for the sign-in. Sign in from a terminal on the computer that runs Crew.",
          }, 500);
        }
      }
      return c.json({
        error: "manual_login_required",
        message: "Sign in from a terminal on the computer that runs Crew, then refresh.",
      }, 400);
    }
    const health = broadcastHealth(ctx.healthBrief);
    return c.json({
      status: health.ai.setup ?? "failed",
      ...health,
      clients: summarizeClients(health.ai),
      message: "Could not check the tool. Make sure it runs in a terminal, then try again.",
    }, 400);
  });

  // ---------------------------------------------------------------- mac setup (remote command fallback)
  app.get("/api/setup/mac", async (c) => {
    try {
      const skill = process.env.SIGNAL99_CREW_SKILL!;
      const manifest = await releaseManifest(join(skill, "release.json"));
      const gateway = c.req.query("gateway") || "local";
      if (gateway !== "local" && gateway !== "remote") return c.json({ error: "Invalid gateway parameter." }, 400);
      const base = gateway === "local" ? `http://127.0.0.1:${ctx.getPort()}` : (c.req.query("base") ?? "");
      const dan = c.req.query("dan") || "show";
      const args = macArguments(manifest, base, DAN_CREW_CHANNEL, dan, manifest?.candidate === true);
      return c.json({ command: await macCommand(join(skill, "scripts/install-mac.sh"), args), confirmation: macConfirm });
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : "This version has no remote Mac installer." }, 400);
    }
  });

  // ---------------------------------------------------------------- one-click local mac install / configure
  app.post("/api/setup/install-mac", bodyLimit({ maxSize: 4096 }), async (c) => {
    if (process.platform !== "darwin") {
      return c.json({ error: "not_macos", message: "The Mac pager app can only be installed from a Mac that runs Crew." }, 400);
    }
    const body = await c.req.json().catch(() => ({}));
    const showDan = typeof body?.showDan === "boolean" ? body.showDan : true;
    const dan = showDan ? "show" : "hide";
    const base = `http://127.0.0.1:${ctx.getPort()}`;
    const skill = process.env.SIGNAL99_CREW_SKILL;

    const manifest = skill ? await releaseManifest(join(skill, "release.json")).catch(() => null) : null;
    if (!manifest?.mac || !skill) {
      return c.json({ error: "asset_unavailable", message: "This package has no separate Mac pager app. Use the desktop pager from Crew, or open the pager in a browser tab." }, 409);
    }
    try {
      const args = macArguments(manifest, base, DAN_CREW_CHANNEL, dan, manifest.candidate === true);
      const { stdout } = await execFileAsync("/bin/sh", [join(skill, "scripts", "install-mac.sh"), ...args], {
        timeout: 200_000, maxBuffer: 32_000,
      });
      const connected = stdout.split("\n").includes("status=connected");
      const mac = await inspectMacStatus(skill);
      return c.json({
        status: connected ? "connected" : "waiting_approval", mac,
        message: connected ? "The separate Mac pager app is connected." : macConfirm,
      });
    } catch {
      return c.json({ error: "install_failed", message: "The Mac pager app could not be installed or connected. The previous version was put back. Check the macOS prompts and try again." }, 500);
    }
  });

  // ---------------------------------------------------------------- coding tool approval hooks
  app.post("/api/setup/approvals/:action", bodyLimit({ maxSize: 4096 }), async (c) => {
    const action = c.req.param("action");
    if (!["inspect", "install", "revoke"].includes(action)) return c.json({ error: "bad_request" }, 400);
    const body = await c.req.json().catch(() => null);
    const client = body?.client;
    const scope = body?.scope === "user" ? "user" : "project";
    const project = typeof body?.project === "string" && isAbsolute(body.project) ? body.project : undefined;
    if ((!project && scope === "project") || (action !== "inspect" && body?.confirmed !== true)) {
      return c.json({ error: "target_confirmation_required", message: "Choose a project folder and tick the box that allows the change." }, 400);
    }
    if (action !== "inspect" && client !== "codex" && client !== "claude") return c.json({ error: "bad_client" }, 400);
    const approvalCtx = { ...makeApprovalContext(app, ctx), projectSelection: project };
    try {
      if (action !== "inspect") {
        await approvals(action, [client, scope, ...(scope === "user" ? ["--confirmed"] : [])], approvalCtx);
      }
      return c.json({ ok: true, approvals: await inspectApprovals(app, ctx, scope, project) });
    } catch (error) {
      const detail = error instanceof Error ? error.message.replace(/\s+/g, " ").slice(0, 300) : "";
      return c.json({ error: "approval_hook_failed", message: "Could not check or change the coding tool connection. Check the tool's version and settings." + (detail ? ` (${detail})` : "") }, 400);
    }
  });

  // ---------------------------------------------------------------- Crew session watch and the on-duty brief
  const watch = createWatch(ctx.dataDir, DAN_CREW_CHANNEL, ctx.upgradedFrom021);
  mountCrewWatchOwner(app, watch);
  mountCrewWatchAgent(app, watch);
  mountCrewWatchSummary(app, watch, DAN_CREW_CHANNEL);

  // Facts for Dan's one on-duty message. Runs a labelled drill only when no real
  // session is waiting and no drill ran before, so the first ring is real when it can be.
  app.post("/api/crew/shift/start/:channelId", bodyLimit({ maxSize: 4096 }), async (c) => {
    const channelId = DAN_CREW_CHANNEL;
    const body = await c.req.json().catch(() => ({})) as { project?: unknown };
    const before = watch.status();
    const upgrade = before.announced === false && before.upgradedFrom021 === true;
    if (!before.on) watch.control("on");
    if (aiStatus().setup === "unverified") await verifyTriageClient().catch(() => {});
    const ai = aiStatus();
    const ch = getOrCreateChannel(channelId);
    const index = shiftPresetIndex(ch.directive);
    const shift = index >= 0 ? shiftPresets[index]!.label : "Custom";
    const project = typeof body?.project === "string" && isAbsolute(body.project) ? body.project : undefined;
    const tools = await inspectApprovals(app, ctx, "project", project).then(
      // canConnect: the client can take the hook or already has it. An installed client
      // outside the installer's supported versions is listed but not offered. No project is
      // known yet, so a ready client counts; the install itself asks for the project.
      ({ items }) => items.filter((item) => item.installed).map((item) => ({
        client: item.client, name: item.name, connected: item.connected,
        canConnect: canConnectTool(item), status: item.clientStatus,
      })),
      () => [],
    );
    type DrillResult = { event: string; decision: string; telegram?: string; reason: string };
    let drill: { ran: boolean; ids?: string[]; reason?: string; results?: DrillResult[] } = { ran: false };
    const waitingPage = watch.pendingSessionPages()[0];
    const drillFile = join(ctx.dataDir, "drill.json");
    const drilled = existsSync(drillFile);
    if (before.upgradedFrom021) {
      drill = { ran: false, reason: "upgrade" };
    } else if (ai.setup !== "ready") {
      drill = { ran: false, reason: "triage_not_ready" };
    } else if (!waitingPage && !drilled && before.sessions.every((session) => session.decision !== "PASS")) {
      const run = randomBytes(8).toString("hex");
      const ids: string[] = [];
      for (const [key, content] of [
        ["routine", "DRILL: a scheduled progress check completed normally. No action needed."],
        ["blocker", "DRILL: a release is blocked until the operator chooses one of two rollback options."],
      ]) {
        const result = await ingestSignal(channelId, {
          source: "drill/" + key, sender: "crew:drill", content, dedup_key: `demo:drill:${run}:${key}`,
        }, "ordinary", true);
        if (result.status === 202) ids.push((result.body as { id: string }).id);
      }
      await saveJsonAtomic(drillFile, { at: new Date().toISOString(), ids });
      // Wait for the real verdicts (up to 25 s) so Dan reports what happened under
      // the current shift instead of assuming the blocker rang.
      const deadline = Date.now() + 25_000;
      const verdicts = () => ids.map((id) => readQueuedSignal(channelId, id));
      while (Date.now() < deadline && verdicts().some((signal) => !signal || signal.triage.decision === "PENDING")) {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      drill = {
        ran: true, ids,
        results: verdicts().map((signal, index) => ({
          event: index === 0 ? "routine" : "blocker",
          decision: signal?.triage.decision ?? "PENDING",
          ...(signal?.triage.decision === "PASS" ? { telegram: `${signal.triage.urgency_code} ${signal.triage.pager_text}` } : {}),
          reason: signal?.triage.reason ?? "",
        })),
      };
    }
    watch.control("announce");
    const status = watch.status();
    return c.json({
      upgrade,
      triage: { client: ai.client, setup: ai.setup },
      shift,
      watching: status.watching,
      binned: status.binned,
      waiting: status.sessions.filter((session) => session.page && session.page !== "resolved"),
      tools,
      drill,
    });
  });

  app.post("/api/demo/try-once", bodyLimit({ maxSize: 4096 }), async (c) => {
    const body = await c.req.json().catch(() => null);
    if (typeof body?.run !== "string" || !/^[a-f0-9-]{36}$/.test(body.run)) {
      return c.json({ error: "invalid_demo_id" }, 400);
    }
    const channelId = DAN_CREW_CHANNEL;
    const ids: string[] = [];
    for (const [key, content] of [
      ["routine", "CI heartbeat: the scheduled progress check completed normally. No action needed."],
      ["blocked", "Production release is blocked: both rollback options require the on-call operator to choose one now."],
    ]) {
      const result = await ingestSignal(channelId, {
        source: "demo/" + key,
        sender: "crew:try-once",
        content,
        dedup_key: "demo:" + body.run + ":" + key,
      }, "ordinary", true);
      if (result.status !== 202) return c.json(result.body, result.status);
      ids.push(result.body.id);
    }
    return c.json({ channelId, ids }, 202);
  });

  // ---------------------------------------------------------------- quick 404 test signal from settings
  app.post("/api/demo/test-404", bodyLimit({ maxSize: 4096 }), async (c) => {
    const channelId = DAN_CREW_CHANNEL;

    const paged = await ingestSignal(channelId, {
      source: "demo/receiver-check",
      sender: "crew:setup-test",
      content: "BLOCKED: NEED HUMAN DECISION",
      urgency_hint: "404",
    }, "crew", true);
    if (paged.status !== 202) {
      return c.json(paged.body, paged.status);
    }
    return c.json({ ok: true, channelId, paged: paged.body }, 202);
  });
}
