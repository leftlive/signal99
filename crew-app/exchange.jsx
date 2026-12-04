import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { appWebOrigin, useAppApi, useAppEvents, useChatLauncher, useNavigate } from "@kirocrew/app-sdk";
import { DAN_CREW_CHANNEL as DEFAULT_CHANNEL } from "./channel.mjs";
import { setupLinks } from "../skills/signal99/scripts/setup.mjs";
import { PAGER_AGENT, PAGER_SLOT, crewWebhookDetails, launchDan } from "./dan-chat.mjs";
import { startSessionWatch } from "./session-watch.mjs";

const CLIENT_NAMES = { kiro: "Kiro", claude: "Claude Code", codex: "Codex CLI" };

function detectLocalHost() {
  const host = (location.hostname || "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".localhost");
}

function detectMacBrowser() {
  const platform = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || "";
  return /Mac|iPhone|iPad/i.test(platform);
}

function triageClientLabel(id) {
  return CLIENT_NAMES[id] || "Kiro";
}

function formatStatusText(connected, ai) {
  if (!connected) return { dot: "off", text: "Connecting to SIGNAL-99…" };
  const name = triageClientLabel(ai?.client);
  if (ai?.setup === "ready") return { dot: "ok", text: `On duty · ${name} is filtering events` };
  // "Signed in" is enough: the first event is the real check. Do not ask a signed-in user to sign in again.
  if (ai?.setup === "unverified") return { dot: "ok", text: `On duty · ${name} is signed in and ready` };
  if (ai?.setup === "login") return { dot: "warn", text: `Not filtering yet · sign in to ${name}` };
  if (ai?.setup === "missing") return { dot: "warn", text: `Not filtering yet · ${name} is not installed` };
  if (ai?.setup === "checking") return { dot: "warn", text: `On duty · checking ${name}` };
  // Signed in, but the last answer failed or timed out. Events wait and are retried; no sign-in is needed.
  return { dot: "warn", text: `On duty · ${name} did not answer, retrying` };
}

function formatClientSetupTag(setup) {
  switch (setup) {
    case "ready": return "Connected";
    case "unverified": return "Connected";
    case "login": return "Sign-in needed";
    case "missing": return "Not installed";
    case "restricted": return "Can't be used here";
    case "checking": return "Checking";
    default: return "Not checked";
  }
}

function formatApprovalStatus(item) {
  if (item.connected) return { tone: "ok", label: "Connected and checked" };
  if (!item.installed) return { tone: "muted", label: "Not installed" };
  if (item.clientStatus === "unsupported_version") return { tone: "warn", label: `This version is not supported${item.version ? ` (${item.version})` : ""}` };
  if (item.clientStatus === "hooks_disabled") return { tone: "warn", label: "Blocked by the tool's own policy" };
  if (item.canInstall) return { tone: "ready", label: "Ready to connect" };
  return { tone: "muted", label: "Enter a project folder to connect" };
}

export default function ExchangePage() {
  const api = useAppApi();
  const { createChat, openChat } = useChatLauncher();
  const navigate = useNavigate();
  const origin = appWebOrigin("signal99");

  const exchangeUrl = useMemo(() => {
    if (!origin) return null;
    const url = new URL("/", origin);
    url.searchParams.set("ch", DEFAULT_CHANNEL);
    url.searchParams.set("embed", "1");
    url.searchParams.set("host", "crew");
    return url.href;
  }, [origin]);

  const receiverUrl = useMemo(() => {
    if (!origin) return null;
    const url = new URL(setupLinks(origin, DEFAULT_CHANNEL).pager);
    url.searchParams.set("host", "crew");
    return url.href;
  }, [origin]);

  const webhookUrl = useMemo(() => {
    if (!origin) return "";
    return new URL(`/api/signal/${DEFAULT_CHANNEL}`, origin).href;
  }, [origin]);

  const [openingChat, setOpeningChat] = useState(false);
  const [launchError, setLaunchError] = useState("");
  const [setupOpen, setSetupOpen] = useState(false);
  const [setup, setSetup] = useState(null);
  const [loadingSetup, setLoadingSetup] = useState(false);
  const [setupError, setSetupError] = useState("");

  // Live header status synced from setup + embedded iframe
  const [liveConnected, setLiveConnected] = useState(Boolean(origin));
  const [liveAi, setLiveAi] = useState(null);

  // Card 1: triage brain
  const [switchingClient, setSwitchingClient] = useState(false);
  const [authorizing, setAuthorizing] = useState(false);
  const [authMessage, setAuthMessage] = useState("");
  const pollRef = useRef(null);

  // Card 2: macOS desktop pager & Dan pet (default ON!)
  const [desktop, setDesktop] = useState(null);
  const [installingMac, setInstallingMac] = useState(false);
  const [macMessage, setMacMessage] = useState("");

  // Card 3: coding tools & webhook
  const [busyTool, setBusyTool] = useState("");
  const [toolMessage, setToolMessage] = useState("");
  const [hookProject, setHookProject] = useState("");
  const [hookScope, setHookScope] = useState("project");
  const [hookConfirm, setHookConfirm] = useState(false);
  const [hookState, setHookState] = useState(null);
  const [copyWebhookState, setCopyWebhookState] = useState("");
  const [sending404, setSending404] = useState(false);
  const [crewHook, setCrewHook] = useState(null);
  const [crewHookBusy, setCrewHookBusy] = useState(false);
  const [crewHookMessage, setCrewHookMessage] = useState("");
  const [test404Status, setTest404Status] = useState("");

  const iframeRef = useRef(null);

  const callGateway = useCallback(async (path, options = {}) => {
    const response = await fetch(path, {
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
      ...options,
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(options.headers || {}),
      },
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(result.message || result.error || `Request failed (HTTP ${response.status})`);
    }
    return result;
  }, []);

  // Watch the owner's Crew sessions while the sidebar is open. The Crew
  // background window runs the same loop when the sidebar is closed.
  const [watch, setWatch] = useState(null);
  const watcherRef = useRef(null);
  useEffect(() => {
    if (!origin) return;
    const watcher = startSessionWatch({
      listSlots: () => api.get("/api/chat/slots"),
      submit: (body) => callGateway("/apps/signal99/api/setup/watch/round", { method: "POST", body: JSON.stringify(body) }),
      origin: window.location.origin,
      onResult: (outcome) => setWatch((previous) => ({
        ...previous,
        accessDenied: !outcome.ok && outcome.error === "session_access",
        ...(outcome.ok ? { on: outcome.result.on, watching: outcome.result.watching } : {}),
      })),
    });
    watcherRef.current = watcher;
    const loadStatus = () => void callGateway("/apps/signal99/api/setup/watch")
      .then((status) => setWatch((previous) => ({ ...previous, ...status }))).catch(() => {});
    loadStatus();
    const timer = setInterval(loadStatus, 15_000);
    return () => { watcher.stop(); watcherRef.current = null; clearInterval(timer); };
  }, [api, callGateway, origin]);
  useAppEvents("slots", () => watcherRef.current?.poke());

  // After an in-place update Crew keeps Dan's old chat process and tools. Restart that process for
  // the user once (Crew's per-chat reload keeps the conversation). If Crew refuses, or Dan's tools
  // still answer from the old version, say in one line that Kiro Crew needs a restart.
  const [update, setUpdate] = useState(null);
  useEffect(() => {
    if (!origin) return;
    let stopped = false;
    const load = () => callGateway("/apps/signal99/api/setup/update").then((next) => { if (!stopped) setUpdate(next); return next; });
    void load().then(async (status) => {
      if (stopped || !status?.pending || status.reloaded) return;
      let reloaded = false;
      try { await api.post(`/api/chat/slots/${PAGER_SLOT}/reload`, {}); reloaded = true; }
      catch (error) { reloaded = error && typeof error === "object" && error.status === 404; }
      if (reloaded) await callGateway("/apps/signal99/api/setup/update/reloaded", { method: "POST", body: "{}" }).catch(() => {});
      else setUpdate((previous) => previous && { ...previous, reloadFailed: true });
      if (!stopped) await load().catch(() => {});
    }).catch(() => {});
    const timer = setInterval(() => void load().catch(() => {}), 15_000);
    return () => { stopped = true; clearInterval(timer); };
  }, [api, callGateway, origin]);
  const updateLine = !update?.pending ? "" : update.reloadFailed || update.staleSeen
    ? update.restartMessage
    : update.reloaded ? `SIGNAL-99 was updated to ${update.version}. Dan's chat was restarted on the new version.` : "";

  const refreshSetup = useCallback(async (silent = false) => {
    if (!origin) return null;
    if (!silent) {
      setLoadingSetup(true);
      setSetupError("");
    }
    try {
      const data = await callGateway("/apps/signal99/api/setup/status");
      setSetup(data);
      setLiveConnected(true);
      if (data.ai) setLiveAi(data.ai);
      return data;
    } catch (error) {
      if (!silent) setSetupError(error instanceof Error ? error.message : "Could not load settings.");
      return null;
    } finally {
      if (!silent) setLoadingSetup(false);
    }
  }, [callGateway, origin]);

  // Initial lightweight status load for top bar
  useEffect(() => {
    void refreshSetup(true);
  }, [refreshSetup]);

  useEffect(() => {
    if (!origin) return;
    const update = () => void callGateway("/apps/signal99/api/desktop/settings").then(setDesktop).catch(() => {});
    update();
    const timer = setInterval(update, 3000);
    return () => clearInterval(timer);
  }, [callGateway, origin]);

  async function updateDesktop(change) {
    try {
      setDesktop(await callGateway("/apps/signal99/api/setup/desktop", {
        method: "POST", body: JSON.stringify(change),
      }));
    } catch (error) {
      setMacMessage(error instanceof Error ? error.message : "Could not update desktop settings.");
    }
  }

  // Cleanup auth poll timer
  useEffect(() => () => {
    if (pollRef.current) clearInterval(pollRef.current);
  }, []);

  // Bridge messages from the embedded control panel
  useEffect(() => {
    if (!origin) return;
    const expectedOrigin = new URL(origin).origin;
    const onMessage = async (event) => {
      if (event.origin !== expectedOrigin || event.source !== iframeRef.current?.contentWindow) return;
      const data = event.data;
      if (!data || typeof data !== "object") return;
      if (data.type === "signal99:health") {
        setLiveConnected(Boolean(data.connected));
        if (data.health?.ai) setLiveAi(data.health.ai);
        return;
      }
      if (data.type === "signal99:open-session") {
        if (typeof data.key === "string" && /^[A-Za-z0-9._:-]{1,193}$/.test(data.key)) openChat({ slotKey: data.key });
        return;
      }
      if (data.type === "signal99:try-once") {
        try {
          const result = await callGateway("/apps/signal99/api/demo/try-once", {
            method: "POST",
            body: JSON.stringify({ run: data.run }),
          });
          iframeRef.current?.contentWindow?.postMessage(
            { type: "signal99:try-once-result", run: data.run, ids: result.ids },
            expectedOrigin,
          );
        } catch (error) {
          iframeRef.current?.contentWindow?.postMessage(
            {
              type: "signal99:try-once-result",
              run: data.run,
              error: error instanceof Error ? error.message : "Could not send the verification events.",
            },
            expectedOrigin,
          );
        }
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [callGateway, openChat, origin]);

  async function openDanChat() {
    if (openingChat) return;
    setOpeningChat(true);
    setLaunchError("");
    try {
      // Dan's MCP server must be registered before the chat can use his tools.
      const agent = await api.get(`/api/agents/detail/${PAGER_AGENT}`).catch(() => null);
      const server = agent?.mcpServers?.["signal99-pager"];
      if (
        agent?.name !== PAGER_AGENT ||
        server?.command !== "/bin/sh" ||
        !Array.isArray(server.args) ||
        !server.args[0]?.endsWith("/signal99/launch-mcp.sh") ||
        !server.args[1]?.endsWith("/signal99/data") ||
        server.args[2] !== DEFAULT_CHANNEL
      ) {
        throw new Error("Crew has not set up Dan, the on-call assistant. Turn SIGNAL-99 off and on again from its app page.");
      }
      const status = await callGateway("/apps/signal99/api/setup/watch").catch(() => null);
      await launchDan({
        announced: status?.announced !== false,
        createChat,
        openChat,
        listSlots: async () => {
          const response = await fetch("/api/chat/slots");
          if (!response.ok) throw new Error("Could not read chats.");
          return response.json();
        },
      });
    } catch (error) {
      setLaunchError(error instanceof Error ? error.message : "Could not open the chat with Dan.");
    } finally {
      setOpeningChat(false);
    }
  }

  function toggleSetup() {
    const next = !setupOpen;
    setSetupOpen(next);
    if (next) {
      setAuthMessage("");
      setMacMessage("");
      setToolMessage("");
      setTest404Status("");
      void refreshSetup(false);
    }
  }

  async function handleClientChange(nextClient) {
    if (switchingClient) return;
    setSwitchingClient(true);
    setAuthMessage("");
    setSetupError("");
    try {
      const result = await callGateway("/apps/signal99/api/setup/triage-client", {
        method: "POST",
        body: JSON.stringify({ client: nextClient }),
      });
      if (result.ai) setLiveAi(result.ai);
      setSetup((prev) => (prev ? { ...prev, ai: result.ai, mode: result.mode, clients: result.clients } : prev));
      if (result.ai?.setup === "ready") {
        setAuthMessage(`✓ ${triageClientLabel(nextClient)} is connected`);
      } else if (result.ai?.setup === "unverified") {
        setAuthMessage(`Checking that ${triageClientLabel(nextClient)} works…`);
      } else if (result.ai?.setup === "login") {
        setAuthMessage(`Switched to ${triageClientLabel(nextClient)}. Press Sign in to finish.`);
      }
    } catch (error) {
      setSetupError(error instanceof Error ? error.message : "Could not switch the AI filter.");
    } finally {
      setSwitchingClient(false);
    }
  }

  function startAuthPolling() {
    if (pollRef.current) clearInterval(pollRef.current);
    let ticks = 0;
    pollRef.current = setInterval(async () => {
      ticks += 1;
      const latest = await refreshSetup(true);
      const state = latest?.ai?.setup;
      if (state === "ready") {
        clearInterval(pollRef.current);
        pollRef.current = null;
        setAuthorizing(false);
        setAuthMessage(`✓ ${triageClientLabel(latest.ai.client)} is connected`);
      } else if (["cancelled", "timeout", "failed"].includes(latest?.login?.status) || ticks >= 134) {
        const status = latest?.login?.status;
        setAuthMessage(status === "cancelled" ? "Sign-in canceled. You can try again." :
          status === "failed" ? "Sign-in did not finish. You can try again." : "Sign-in timed out. You can try again.");
        clearInterval(pollRef.current);
        pollRef.current = null;
        setAuthorizing(false);
      }
    }, 2500);
  }

  async function handleAuthorize() {
    const currentClient = setup?.ai?.client || liveAi?.client || "kiro";
    setAuthorizing(true);
    setAuthMessage("");
    setSetupError("");
    try {
      const result = await callGateway("/apps/signal99/api/setup/triage-authorize", {
        method: "POST",
        timeoutMs: 38_000,
        body: JSON.stringify({ client: currentClient }),
      });
      if (result.ai) setLiveAi(result.ai);
      setSetup((prev) => (prev ? { ...prev, ai: result.ai, mode: result.mode, clients: result.clients } : prev));
      setAuthMessage(result.message || "Sign-in started.");
      if (result.status === "authorizing") {
        startAuthPolling();
      } else {
        setAuthorizing(false);
      }
    } catch (error) {
      setAuthorizing(false);
      setAuthMessage(error instanceof Error ? error.message : "Could not start the sign-in.");
    }
  }

  async function handleInstallMac() {
    setInstallingMac(true);
    setMacMessage("");
    try {
      const result = await callGateway("/apps/signal99/api/setup/install-mac", {
        method: "POST",
        timeoutMs: 205_000,
        body: JSON.stringify({ showDan: false }),
      });
      if (result.mac) {
        setSetup((prev) => (prev ? { ...prev, mac: result.mac } : prev));
      }
      setMacMessage(result.message || "The Mac pager app is set up.");
    } catch (error) {
      setMacMessage(error instanceof Error ? error.message : "The Mac pager app cannot be installed from here.");
    } finally {
      setInstallingMac(false);
    }
  }

  async function handleApproval(client, action) {
    if (busyTool) return;
    setBusyTool(client || "inspect");
    setToolMessage("");
    try {
      const result = await callGateway(`/apps/signal99/api/setup/approvals/${action}`, {
        method: "POST",
        body: JSON.stringify({ client, scope: hookScope, project: hookProject.trim(), confirmed: hookConfirm }),
      });
      if (result.approvals) {
        setHookState(result.approvals);
      }
      if (action === "install") setToolMessage("Connected and checked. Approve the new hook inside the coding tool the first time it asks.");
      if (action === "revoke") setToolMessage("Disconnected. SIGNAL-99 removed only its own hook.");
    } catch (error) {
      setToolMessage(error instanceof Error ? error.message : "Could not change the coding tool connection.");
    } finally {
      setBusyTool("");
    }
  }

  async function handleCopyWebhook() {
    if (!webhookUrl) return;
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setCopyWebhookState("Copied");
      setTimeout(() => setCopyWebhookState(""), 2000);
    } catch {
      setCopyWebhookState("Select the address and copy it yourself");
    }
  }

  async function handleCreateCrewWebhook() {
    if (crewHookBusy) return;
    setCrewHookBusy(true);
    setCrewHookMessage("");
    try {
      const result = await api.post("/api/webhooks/tokens", {
        label: "SIGNAL-99 · Dead-Line Dan",
        agent: PAGER_AGENT,
        require_signature: true,
      });
      setCrewHook(crewWebhookDetails(result, window.location.origin));
      setCrewHookMessage("Created. Copy the token and signing secret now. Crew shows them only once.");
    } catch (error) {
      const status = error && typeof error === "object" ? error.status : undefined;
      setCrewHookMessage(status === 403
        ? "Only the Crew owner can create this. Approve the new SIGNAL-99 permissions on its app page in Crew, then try again."
        : error instanceof Error ? error.message : "Crew did not create the link.");
    } finally {
      setCrewHookBusy(false);
    }
  }

  async function handleTest404() {
    if (sending404) return;
    setSending404(true);
    setTest404Status("");
    try {
      await callGateway("/apps/signal99/api/demo/test-404", {
        method: "POST",
        body: JSON.stringify({ channel: DEFAULT_CHANNEL }),
      });
      setTest404Status("Sent a test page. Watch the pager for a 404.");
    } catch (error) {
      setTest404Status(error instanceof Error ? error.message : "Could not send the test page.");
    } finally {
      setSending404(false);
    }
  }

  const activeAi = liveAi || setup?.ai;
  const baseStatus = formatStatusText(Boolean(origin) && liveConnected, activeAi);
  const headerStatus = baseStatus.dot === "ok" && watch?.on && typeof watch.watching === "number"
    ? { ...baseStatus, text: `On duty · Watching ${watch.watching} chat${watch.watching === 1 ? "" : "s"}${watch.binned ? ` · ${watch.binned} filtered out` : ""}` }
    : baseStatus;
  // Only a user who is really signed out (or whose Kiro cannot run) sees the sign-in card.
  const triageMissing = Boolean(origin) && liveConnected && activeAi && ["login", "missing"].includes(activeAi.setup);
  const selectedClient = activeAi?.client || "kiro";
  const clientList = setup?.clients || [
    { id: "kiro", name: "Kiro CLI", installed: false, setup: "checking", active: selectedClient === "kiro" },
    { id: "claude", name: "Claude Code", installed: false, setup: "checking", active: selectedClient === "claude" },
    { id: "codex", name: "Codex CLI", installed: false, setup: "checking", active: selectedClient === "codex" },
  ];
  const isLocalMac = detectLocalHost() && detectMacBrowser() && (setup?.mac?.platform ? setup.mac.platform === "darwin" : true);
  const approvalItems = hookState?.items || [];

  return (
    <section aria-label="SIGNAL-99" className="s99-crew-root">
      <style>{`
        .s99-crew-root{display:flex;flex-direction:column;flex:1;width:100%;min-width:0;min-height:0;overflow:hidden;background:#0f1216;color:#e6ebf2;font:13px/1.45 -apple-system,BlinkMacSystemFont,"PingFang SC","SF Pro Text",system-ui,sans-serif}
        .s99-crew-root *,.s99-crew-root *::before,.s99-crew-root *::after{box-sizing:border-box}
        .s99-topbar{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 12px;background:#141920;border-bottom:1px solid #252e3a;min-height:46px}
        .s99-status{display:flex;align-items:center;gap:7px;min-width:0;flex:1}
        .s99-dot{flex:none;width:8px;height:8px;border-radius:50%;background:#6b7788}
        .s99-dot.ok{background:#66d68f;box-shadow:0 0 7px rgba(102,214,143,.7)}
        .s99-dot.warn{background:#f0b754;box-shadow:0 0 6px rgba(240,183,84,.55)}
        .s99-status-text{font-size:12px;font-weight:600;color:#d6e0ec;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
        .s99-actions{display:flex;align-items:center;flex-wrap:wrap;justify-content:flex-end;gap:4px}
        @media(max-width:440px){
          .s99-topbar{align-items:stretch;flex-direction:column;padding:7px 10px}
          .s99-actions{justify-content:flex-start}
          .s99-actions .s99-btn{padding-inline:6px}
        }
        .s99-btn{display:inline-flex;align-items:center;justify-content:center;gap:5px;padding:5px 10px;border-radius:7px;border:1px solid #354252;background:#1d242e;color:#e6ebf2;font:inherit;font-size:12px;font-weight:600;text-decoration:none;cursor:pointer;white-space:nowrap}
        .s99-btn:hover:not(:disabled){background:#252f3d;border-color:#4b5d73}
        .s99-btn:disabled{opacity:.55;cursor:default}
        .s99-btn.primary{border-color:#539972;background:#214a35;color:#f1fcf5}
        .s99-btn.primary:hover:not(:disabled){background:#285c41}
        .s99-btn.active{border-color:#5f7996;background:#243140}
        .s99-icon-btn{width:30px;height:30px;padding:0;border-radius:7px;border:1px solid #303c4b;background:#1a2029;color:#b8c6d6;display:inline-flex;align-items:center;justify-content:center;text-decoration:none;cursor:pointer}
        .s99-icon-btn:hover{background:#252f3d;color:#f0f5fb}
        .s99-banner-err{flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:7px 12px;background:#2f1719;border-bottom:1px solid #5c2a2e;color:#ffb4ae;font-size:12px}
        .s99-banner-close{background:none;border:0;color:inherit;cursor:pointer;font-size:14px;padding:0 4px}
        .s99-drawer{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;padding:12px;display:flex;flex-direction:column;gap:10px;background:#0f1216}
        .s99-drawer-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding-bottom:4px}
        .s99-drawer-title{margin:0;font-size:15px;font-weight:700;color:#f0f5fb}
        .s99-card{display:flex;flex-direction:column;gap:9px;padding:12px;border-radius:10px;border:1px solid #26303d;background:#151a21}
        .s99-card-head{display:flex;align-items:center;justify-content:space-between;gap:8px}
        .s99-card-title{margin:0;font-size:13px;font-weight:700;color:#eef4fa}
        .s99-badge{font-size:11px;font-weight:600;padding:2px 8px;border-radius:999px;border:1px solid #354252;background:#1d2530;color:#b4c2d1}
        .s99-badge.ok{border-color:#3b7554;background:#152c1f;color:#8ee5aa}
        .s99-badge.warn{border-color:#6f5728;background:#2a2212;color:#f5c872}
        .s99-card-note{margin:0;font-size:12px;color:#99abc0;line-height:1.45;overflow-wrap:anywhere}
        .s99-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
        .s99-select{flex:1;min-width:160px;padding:6px 8px;border-radius:7px;border:1px solid #344152;background:#10151b;color:#eef4fa;font:inherit;font-size:12px}
        .s99-check{display:flex;align-items:flex-start;gap:8px;font-size:12.5px;color:#dce6f1;cursor:pointer}
        .s99-check input{margin-top:2px;accent-color:#62c288}
        .s99-tool-list{display:flex;flex-direction:column;gap:7px}
        .s99-tool-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-radius:8px;border:1px solid #232d3a;background:#11161c}
        .s99-tool-meta{display:flex;flex-direction:column;gap:2px;min-width:0}
        .s99-tool-name{font-size:12.5px;font-weight:600;color:#ebf1f7}
        .s99-tool-sub{font-size:11px;color:#8fa2b8}
        .s99-tool-sub.ok{color:#8ee5aa}
        .s99-tool-sub.warn{color:#f0be67}
        .s99-fold{border-top:1px solid #222b36;padding-top:8px}
        .s99-fold summary{cursor:pointer;font-size:12px;font-weight:600;color:#b8c7d8;user-select:none}
        .s99-fold-body{margin-top:8px;display:flex;flex-direction:column;gap:8px}
        .s99-codebox{width:100%;padding:7px 8px;border-radius:6px;border:1px solid #2c3745;background:#0c1015;color:#cfe2f6;font:11.5px/1.4 ui-monospace,"Menlo",monospace;word-break:break-all}
        .s99-msg{margin:0;font-size:12px;color:#a7d9b8;overflow-wrap:anywhere}
        .s99-frame-wrap{flex:1;min-height:0;display:flex;flex-direction:column}
        .s99-frame{display:block;border:0;width:100%;height:100%;flex:1;min-height:0;background:#0f1216}
        .s99-offline{padding:16px;font-size:13px;color:#c7d3e0}
      `}</style>

      {/* Status bar */}
      <header className="s99-topbar">
        <div className="s99-status" title={headerStatus.text}>
          <span className={`s99-dot ${headerStatus.dot}`} aria-hidden="true" />
          <span className="s99-status-text" data-testid="crew-status-text">{headerStatus.text}</span>
        </div>
        <div className="s99-actions">
          <button
            type="button"
            className="s99-btn primary"
            disabled={!origin || openingChat}
            title="Open a chat with Dead-Line Dan. He changes your rules, connects coding tools and answers questions."
            onClick={() => void openDanChat()}
          >
            {openingChat ? "Opening chat…" : "Chat with Dan, the on-call assistant"}
          </button>
          <button
            type="button"
            className={`s99-btn${setupOpen ? " active" : ""}`}
            aria-expanded={setupOpen}
            disabled={!origin}
            onClick={toggleSetup}
          >
            {setupOpen ? "Back to the panel" : "Setup & connections"}
          </button>
          {desktop?.host && desktop.receiver ? (
            <button className="s99-btn" type="button" title="Bring the pager window to the front of your desktop"
              onClick={() => void updateDesktop({ open: true })}>Show the desktop pager</button>
          ) : receiverUrl ? (
            <a className="s99-btn" href={receiverUrl} target="_blank" rel="noopener noreferrer"
              title="The Crew desktop app is not running, so open the pager in a browser tab">Open the pager in a browser tab</a>
          ) : null}
        </div>
      </header>

      {updateLine && (
        <div className="s99-card" role="status" data-testid="crew-update-line" style={{ margin: "8px 12px" }}>
          <p className="s99-card-note">{updateLine}</p>
        </div>
      )}

      {launchError && (
        <div className="s99-banner-err" role="alert">
          <span>{launchError}</span>
          <button type="button" className="s99-banner-close" aria-label="Dismiss message" onClick={() => setLaunchError("")}>×</button>
        </div>
      )}

      {!setupOpen && (triageMissing || watch?.accessDenied) && (
        <div className="s99-card" role="status" data-testid="crew-missing-card" style={{ margin: "8px 12px" }}>
          {triageMissing ? (
            <>
              <p className="s99-card-note">SIGNAL-99 needs you signed in to {triageClientLabel(activeAi?.client)} so it can decide which events deserve a page.</p>
              <button type="button" className="s99-btn primary" disabled={authorizing} onClick={() => void handleAuthorize()}>
                {authorizing ? "Waiting for you to finish signing in…" : `Sign in to ${triageClientLabel(activeAi?.client)}`}
              </button>
              {authMessage && <p className="s99-msg">{authMessage}</p>}
            </>
          ) : (
            <>
              <p className="s99-card-note">SIGNAL-99 cannot see your Crew chats yet, so it cannot tell when one is waiting for you.</p>
              <button type="button" className="s99-btn primary" onClick={() => navigate("/apps/detail/signal99")}>Allow SIGNAL-99 to see my chats</button>
            </>
          )}
        </div>
      )}

      {/* Settings drawer */}
      {setupOpen ? (
        <section className="s99-drawer" aria-label="SIGNAL-99 setup and connections" data-testid="crew-settings-drawer">
          <div className="s99-drawer-head">
            <h2 className="s99-drawer-title">Setup &amp; connections</h2>
          </div>

          {setupError && <p className="s99-card-note" role="alert" style={{ color: "#ff9a92" }}>{setupError}</p>}

          {/* Triage client */}
          <article className="s99-card" aria-label="Which AI filters events">
            <div className="s99-card-head">
              <h3 className="s99-card-title">Which AI filters events</h3>
              <span className={`s99-badge ${["ready", "unverified"].includes(activeAi?.setup) ? "ok" : "warn"}`} data-testid="triage-brain-status">
                {["ready", "unverified"].includes(activeAi?.setup)
                  ? `✓ ${triageClientLabel(selectedClient)} is connected`
                  : loadingSetup
                      ? "Looking for the AI tools on this computer…"
                      : `${triageClientLabel(selectedClient)} · ${formatClientSetupTag(activeAi?.setup)}`}
              </span>
            </div>
            <p className="s99-card-note">
              This assistant reads each incoming event and decides whether it is worth a page. Kiro is the default and uses your normal Kiro sign-in.
            </p>
            <div className="s99-row">
              <select
                aria-label="Which AI filters events"
                className="s99-select"
                value={selectedClient}
                disabled={switchingClient || authorizing}
                onChange={(event) => void handleClientChange(event.target.value)}
              >
                {clientList.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name} ({formatClientSetupTag(item.setup)})
                  </option>
                ))}
              </select>
              {!["ready", "unverified"].includes(activeAi?.setup) && (
                <button
                  type="button"
                  className="s99-btn primary"
                  disabled={authorizing || switchingClient}
                  onClick={() => void handleAuthorize()}
                >
                  {authorizing ? "Waiting for you to finish signing in…" : "Sign in"}
                </button>
              )}
            </div>
            {authMessage && <p className="s99-msg" role="status">{authMessage}</p>}
          </article>

          {/* Desktop pager and Dan */}
          <article className="s99-card" aria-label="Pager and Dan on your desktop">
            <div className="s99-card-head">
              <h3 className="s99-card-title">Pager and Dan on your desktop</h3>
              {setup?.mac?.installed && <span className="s99-badge ok">Installed</span>}
            </div>
            <label className="s99-check">
              <input type="checkbox" checked={desktop?.receiver === true} disabled={!desktop?.host}
                onChange={(event) => void updateDesktop({ receiver: event.target.checked })} />
              <span>Show the pager on my desktop</span>
            </label>
            <label className="s99-check">
              <input type="checkbox" checked={desktop?.dan === true} disabled={!desktop?.host}
                onChange={(event) => void updateDesktop({ dan: event.target.checked })} />
              <span>Show Dan on my desktop</span>
            </label>
            {!desktop?.host && <p className="s99-card-note">The Crew desktop app is not running, so these windows cannot show. You can open the pager in a browser tab instead.</p>}
            {isLocalMac && setup?.mac?.hasRelease && (
              <details className="s99-fold">
                <summary>Separate Mac pager app (optional)</summary>
                <div className="s99-fold-body">
                  <p>{setup.mac.connected ? "Connected" : setup.mac.waitingApproval ? "Waiting for you to allow it in macOS" : setup.mac.installed ? "Installed" : "Ready to install"}</p>
                  <button type="button" className="s99-btn" disabled={installingMac}
                    onClick={() => void handleInstallMac()}>{installingMac ? "Installing…" : "Install the Mac pager app"}</button>
                  {setup.mac.connected && <button type="button" className="s99-btn"
                    onClick={() => void updateDesktop({ audioOwner: desktop?.audioOwner === "mac" ? "crew" : "mac" })}>
                    {desktop?.audioOwner === "mac" ? "Play pager sounds from Crew" : "Play pager sounds from the Mac pager app"}
                  </button>}
                </div>
              </details>
            )}
            {macMessage && <p className="s99-msg" role="status">{macMessage}</p>}
          </article>

          {/* Coding tools and webhooks */}
          <article className="s99-card" aria-label="Coding tools and other sources">
            <div className="s99-card-head">
              <h3 className="s99-card-title">Coding tools and other sources</h3>
            </div>
            <p className="s99-card-note">
              When Codex or Claude Code stops to ask for permission, you get a page (code 404).
            </p>
            <label>Where to connect <select value={hookScope} onChange={(event) => {
              setHookScope(event.target.value); setHookConfirm(false); setHookState(null);
            }}><option value="project">One project</option><option value="user">All my projects</option></select></label>
            {hookScope === "project" && <label>Project folder
              <input value={hookProject} onChange={(event) => {
                setHookProject(event.target.value); setHookConfirm(false); setHookState(null);
              }} />
            </label>}
            <label className="s99-check"><input type="checkbox" checked={hookConfirm}
              onChange={(event) => setHookConfirm(event.target.checked)} />
              <span>{hookScope === "user" ? "OK to edit my coding-tool settings for all projects" : "OK to edit this project's coding-tool settings"}</span></label>
            <button type="button" className="s99-btn" disabled={Boolean(busyTool) || (hookScope === "project" && !hookProject.trim())}
              onClick={() => void handleApproval(null, "inspect")}>Check Codex and Claude Code</button>
            <div className="s99-tool-list">
              {approvalItems.map((item) => {
                const st = formatApprovalStatus(item);
                const isBusy = busyTool === item.client;
                return (
                  <div key={item.client} className="s99-tool-row">
                    <div className="s99-tool-meta">
                      <span className="s99-tool-name">{item.name}</span>
                      <span className={`s99-tool-sub ${st.tone}`}>{st.label}</span>
                      {item.connected && <span className="s99-tool-sub">Next step · {item.client === "codex" ? "approve the hook inside Codex (type /hooks)" : "approve the hook inside Claude Code"}</span>}
                      {item.connected && <span className="s99-tool-sub">Last test page · {item.lastEvent ? "received" : "none yet"}</span>}
                    </div>
                    {item.connected ? (
                      <button
                        type="button"
                        className="s99-btn"
                        disabled={!hookConfirm || Boolean(busyTool)}
                        onClick={() => void handleApproval(item.client, "revoke")}
                      >
                        {isBusy ? "Disconnecting…" : "Disconnect"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="s99-btn primary"
                        disabled={!hookConfirm || !item.canInstall || Boolean(busyTool)}
                        onClick={() => void handleApproval(item.client, "install")}
                      >
                        {isBusy ? "Connecting…" : "Connect"}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
            {toolMessage && <p className="s99-msg" role="status">{toolMessage}</p>}

            <details className="s99-fold">
              <summary>Send events from other tools (web address)</summary>
              <div className="s99-fold-body">
                <div className="s99-codebox" data-testid="webhook-url">{webhookUrl}</div>
                <div className="s99-row">
                  <button type="button" className="s99-btn" onClick={() => void handleCopyWebhook()}>
                    {copyWebhookState || "Copy the address"}
                  </button>
                  <button
                    type="button"
                    className="s99-btn primary"
                    disabled={sending404}
                    onClick={() => void handleTest404()}
                  >
                    {sending404 ? "Sending…" : "Send a test page"}
                  </button>
                </div>
                {test404Status && <p className="s99-msg" role="status">{test404Status}</p>}
              </div>
            </details>

            <details className="s99-fold">
              <summary>Let outside tools message Dan</summary>
              <div className="s99-fold-body">
                <p className="s99-card-note">
                  This creates a link that an outside tool can call to message Dan. Dan passes the message through the AI filter.
                </p>
                <button type="button" className="s99-btn" disabled={crewHookBusy || Boolean(crewHook)}
                  onClick={() => void handleCreateCrewWebhook()}>
                  {crewHookBusy ? "Creating…" : "Create a link for outside tools"}
                </button>
                {crewHook && (
                  <>
                    <div className="s99-codebox" data-testid="crew-webhook-token">{"Token: " + crewHook.token}</div>
                    {crewHook.secret && <div className="s99-codebox" data-testid="crew-webhook-secret">{"Signing secret: " + crewHook.secret}</div>}
                    <div className="s99-codebox" style={{ whiteSpace: "pre-wrap" }} data-testid="crew-webhook-curl">{crewHook.curl}</div>
                  </>
                )}
                {crewHookMessage && <p className="s99-msg" role="status">{crewHookMessage}</p>}
              </div>
            </details>
          </article>
        </section>
      ) : null}

      {/* Embedded Exchange */}
      <div className="s99-frame-wrap" hidden={setupOpen}>
        {exchangeUrl ? (
          <iframe
            ref={iframeRef}
            src={exchangeUrl}
            title="SIGNAL-99 control panel"
            allow="clipboard-write; autoplay"
            className="s99-frame"
          />
        ) : (
          <p className="s99-offline" role="status">
            SIGNAL-99 is not ready. Check that SIGNAL-99 is turned on in Crew, then refresh this page.
          </p>
        )}
      </div>
    </section>
  );
}
