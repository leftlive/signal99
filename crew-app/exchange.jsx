import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { appWebOrigin, useAppApi, useChatLauncher } from "@kirocrew/app-sdk";
import { DAN_CREW_CHANNEL as DEFAULT_CHANNEL } from "./channel.mjs";
import { setupLinks } from "../skills/signal99/scripts/setup.mjs";

const PAGER_AGENT = "signal99-pager-sender";
const PAGER_SLOT = "signal99-pager-dan-prototype";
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
  if (!connected) return { dot: "off", text: "Connecting…" };
  const name = triageClientLabel(ai?.client);
  if (ai?.setup === "ready") return { dot: "ok", text: `On duty · ${name} triage` };
  if (ai?.setup === "unverified") return { dot: "warn", text: `On duty · Verify ${name}` };
  return { dot: "warn", text: "On duty · Triage not connected" };
}

function formatClientSetupTag(setup) {
  switch (setup) {
    case "ready": return "Connected";
    case "unverified": return "Signed in";
    case "login": return "Authorization required";
    case "missing": return "Not installed";
    case "restricted": return "Unsupported configuration";
    case "checking": return "Checking";
    default: return "Not checked";
  }
}

function formatApprovalStatus(item) {
  if (item.connected) return { tone: "ok", label: "Configuration verified" };
  if (!item.installed) return { tone: "muted", label: "Not installed" };
  if (item.clientStatus === "unsupported_version") return { tone: "warn", label: `Unsupported version${item.version ? ` (${item.version})` : ""}` };
  if (item.clientStatus === "hooks_disabled") return { tone: "warn", label: "Hooks disabled by policy" };
  if (item.canInstall) return { tone: "ready", label: "Ready to connect" };
  return { tone: "muted", label: "Unavailable" };
}

export default function ExchangePage() {
  const api = useAppApi();
  const { createChat, openChat } = useChatLauncher();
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

  // Bridge messages from the embedded CrewConsole iframe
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
  }, [callGateway, origin]);

  async function openDanChat() {
    if (openingChat) return;
    setOpeningChat(true);
    setLaunchError("");
    try {
      if (typeof createChat !== "function") {
        throw new Error("Upgrade Kiro Crew to open Dead-Line Dan.");
      }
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
        throw new Error("Crew has not registered Dead-Line Dan. Re-enable SIGNAL-99 from the app page.");
      }
      const response = await fetch("/api/chat/slots", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: PAGER_SLOT,
          agent: PAGER_AGENT,
          app_launch: "signal99",
          embed_app: "signal99",
        }),
      });
      if (!response.ok) {
        throw new Error("Crew could not open the chat. Check the app's chat permissions and try again.");
      }
      const slot = await response.json();
      if (slot.key !== PAGER_SLOT || slot.agent !== PAGER_AGENT) {
        throw new Error("This chat is assigned to another agent. Select Dead-Line Dan in Crew.");
      }
      openChat({ slotKey: slot.key, autoSend: false });
    } catch (error) {
      setLaunchError(error instanceof Error ? error.message : "Could not open Dead-Line Dan.");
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
        setAuthMessage(`Verifying the ${triageClientLabel(nextClient)} connection…`);
      } else if (result.ai?.setup === "login") {
        setAuthMessage(`Switched to ${triageClientLabel(nextClient)}. Select Connect and authorize to sign in.`);
      }
    } catch (error) {
      setSetupError(error instanceof Error ? error.message : "Could not switch triage clients.");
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
          status === "failed" ? "Sign-in or verification failed. You can try again." : "Authorization timed out. You can try again.");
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
      setAuthMessage(result.message || "Authorization started.");
      if (result.status === "authorizing") {
        startAuthPolling();
      } else {
        setAuthorizing(false);
      }
    } catch (error) {
      setAuthorizing(false);
      setAuthMessage(error instanceof Error ? error.message : "Could not authorize the connection.");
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
      setMacMessage(result.message || "Desktop pager setup complete.");
    } catch (error) {
      setMacMessage(error instanceof Error ? error.message : "Desktop installation is unavailable.");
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
      if (action === "install") setToolMessage("Configuration verified. Review hook trust in the client.");
      if (action === "revoke") setToolMessage("Managed hook removed.");
    } catch (error) {
      setToolMessage(error instanceof Error ? error.message : "Could not update the coding tool connection.");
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
      setCopyWebhookState("Select the URL and copy it manually");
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
      setTest404Status("Sent a 404 to check pager delivery.");
    } catch (error) {
      setTest404Status(error instanceof Error ? error.message : "Could not send the test 404.");
    } finally {
      setSending404(false);
    }
  }

  const activeAi = liveAi || setup?.ai;
  const headerStatus = formatStatusText(Boolean(origin) && liveConnected, activeAi);
  const selectedClient = activeAi?.client || "kiro";
  const clientList = setup?.clients || [
    { id: "kiro", name: "Kiro CLI", installed: false, setup: "checking", active: selectedClient === "kiro" },
    { id: "claude", name: "Claude Code", installed: false, setup: "checking", active: selectedClient === "claude" },
    { id: "codex", name: "Codex CLI", installed: false, setup: "checking", active: selectedClient === "codex" },
  ];
  const isLocalMac = detectLocalHost() && detectMacBrowser() && (setup?.mac?.platform ? setup.mac.platform === "darwin" : true);
  const approvalItems = hookState?.items || [];

  return (
    <section aria-label="SIGNAL-99 Exchange" className="s99-crew-root">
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
            onClick={openDanChat}
          >
            {openingChat ? "Opening…" : "Dead-Line Dan"}
          </button>
          <button
            type="button"
            className={`s99-btn${setupOpen ? " active" : ""}`}
            aria-expanded={setupOpen}
            disabled={!origin}
            onClick={toggleSetup}
          >
            {setupOpen ? "Back to Exchange" : "Settings"}
          </button>
          {desktop?.host && desktop.receiver && (
            <button className="s99-btn" type="button" onClick={() => void updateDesktop({ open: true })}>Desktop pager</button>
          )}
          {receiverUrl && <a className="s99-btn" href={receiverUrl} target="_blank" rel="noopener noreferrer">Browser pager</a>}
        </div>
      </header>

      {launchError && (
        <div className="s99-banner-err" role="alert">
          <span>{launchError}</span>
          <button type="button" className="s99-banner-close" aria-label="Dismiss message" onClick={() => setLaunchError("")}>×</button>
        </div>
      )}

      {/* Settings drawer */}
      {setupOpen ? (
        <section className="s99-drawer" aria-label="SIGNAL-99 settings" data-testid="crew-settings-drawer">
          <div className="s99-drawer-head">
            <h2 className="s99-drawer-title">Exchange settings</h2>
            <span className="s99-badge">Channel · {DEFAULT_CHANNEL}</span>
          </div>

          {setupError && <p className="s99-card-note" role="alert" style={{ color: "#ff9a92" }}>{setupError}</p>}

          {/* Triage client */}
          <article className="s99-card" aria-label="Triage client">
            <div className="s99-card-head">
              <h3 className="s99-card-title">Triage client</h3>
              <span className={`s99-badge ${activeAi?.setup === "ready" ? "ok" : "warn"}`} data-testid="triage-brain-status">
                {activeAi?.setup === "ready"
                  ? `✓ ${triageClientLabel(selectedClient)} is connected`
                  : activeAi?.setup === "unverified"
                    ? `${triageClientLabel(selectedClient)} is signed in · Verification pending`
                    : loadingSetup
                      ? "Detecting local clients…"
                      : `${triageClientLabel(selectedClient)} · ${formatClientSetupTag(activeAi?.setup)}`}
              </span>
            </div>
            <p className="s99-card-note">
              The selected client decides which inbound events should page you. Kiro is the default.
            </p>
            <div className="s99-row">
              <select
                aria-label="Triage client"
                className="s99-select"
                value={selectedClient}
                disabled={switchingClient || authorizing}
                onChange={(event) => void handleClientChange(event.target.value)}
              >
                {clientList.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}（{formatClientSetupTag(item.setup)}）
                  </option>
                ))}
              </select>
              {activeAi?.setup !== "ready" && (
                <button
                  type="button"
                  className="s99-btn primary"
                  disabled={authorizing || switchingClient}
                  onClick={() => void handleAuthorize()}
                >
                  {authorizing ? "Waiting for authorization…" : "Connect and authorize"}
                </button>
              )}
            </div>
            {authMessage && <p className="s99-msg" role="status">{authMessage}</p>}
          </article>

          {/* Desktop pager and Dan */}
          <article className="s99-card" aria-label="macOS pager and Dan">
            <div className="s99-card-head">
              <h3 className="s99-card-title">macOS pager and Dan</h3>
              {setup?.mac?.installed && <span className="s99-badge ok">Installed</span>}
            </div>
            <label className="s99-check">
              <input type="checkbox" checked={desktop?.receiver === true} disabled={!desktop?.host}
                onChange={(event) => void updateDesktop({ receiver: event.target.checked })} />
              <span>Show the Crew desktop pager</span>
            </label>
            <label className="s99-check">
              <input type="checkbox" checked={desktop?.dan === true} disabled={!desktop?.host}
                onChange={(event) => void updateDesktop({ dan: event.target.checked })} />
              <span>Show Dead-Line Dan on the desktop</span>
            </label>
            {!desktop?.host && <p className="s99-card-note">The desktop host is disconnected. You can open the browser pager.</p>}
            {isLocalMac && setup?.mac?.hasRelease && (
              <details className="s99-fold">
                <summary>Standalone Mac pager</summary>
                <div className="s99-fold-body">
                  <p>{setup.mac.connected ? "Connected" : setup.mac.waitingApproval ? "Waiting for macOS approval" : setup.mac.installed ? "Installed" : "Ready to install"}</p>
                  <button type="button" className="s99-btn" disabled={installingMac}
                    onClick={() => void handleInstallMac()}>{installingMac ? "Verifying and installing…" : "Install or resume setup"}</button>
                  {setup.mac.connected && <button type="button" className="s99-btn"
                    onClick={() => void updateDesktop({ audioOwner: desktop?.audioOwner === "mac" ? "crew" : "mac" })}>
                    {desktop?.audioOwner === "mac" ? "Use Crew for sound" : "Use the standalone Mac pager for sound"}
                  </button>}
                </div>
              </details>
            )}
            {macMessage && <p className="s99-msg" role="status">{macMessage}</p>}
          </article>

          {/* Coding tools and webhooks */}
          <article className="s99-card" aria-label="Coding tools and webhooks">
            <div className="s99-card-head">
              <h3 className="s99-card-title">Coding tools &amp; webhooks</h3>
            </div>
            <p className="s99-card-note">
              When Codex CLI or Claude Code needs permission, the pager receives a 404.
            </p>
            <label>Hook scope <select value={hookScope} onChange={(event) => {
              setHookScope(event.target.value); setHookConfirm(false); setHookState(null);
            }}><option value="project">Project</option><option value="user">User</option></select></label>
            {hookScope === "project" && <label>Local project root
              <input value={hookProject} onChange={(event) => {
                setHookProject(event.target.value); setHookConfirm(false); setHookState(null);
              }} />
            </label>}
            <label className="s99-check"><input type="checkbox" checked={hookConfirm}
              onChange={(event) => setHookConfirm(event.target.checked)} />
              <span>{hookScope === "user" ? "Allow changes to my user hooks" : "Allow changes to this project's hooks"}</span></label>
            <button type="button" className="s99-btn" disabled={Boolean(busyTool) || (hookScope === "project" && !hookProject.trim())}
              onClick={() => void handleApproval(null, "inspect")}>Check clients and configuration</button>
            <div className="s99-tool-list">
              {approvalItems.map((item) => {
                const st = formatApprovalStatus(item);
                const isBusy = busyTool === item.client;
                return (
                  <div key={item.client} className="s99-tool-row">
                    <div className="s99-tool-meta">
                      <span className="s99-tool-name">{item.name}</span>
                      <span className={`s99-tool-sub ${st.tone}`}>{st.label}</span>
                      {item.connected && <span className="s99-tool-sub">Client trust · {item.client === "codex" ? "Check /hooks" : "Check Claude Code"}</span>}
                      {item.connected && <span className="s99-tool-sub">Live 404 · {item.lastEvent ? "Received" : "Waiting for first delivery"}</span>}
                    </div>
                    {item.connected ? (
                      <button
                        type="button"
                        className="s99-btn"
                        disabled={!hookConfirm || Boolean(busyTool)}
                        onClick={() => void handleApproval(item.client, "revoke")}
                      >
                        {isBusy ? "Working…" : "Disconnect"}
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
              <summary>Webhook URL and pager check</summary>
              <div className="s99-fold-body">
                <div className="s99-codebox" data-testid="webhook-url">{webhookUrl}</div>
                <div className="s99-row">
                  <button type="button" className="s99-btn" onClick={() => void handleCopyWebhook()}>
                    {copyWebhookState || "Copy webhook URL"}
                  </button>
                  <button
                    type="button"
                    className="s99-btn primary"
                    disabled={sending404}
                    onClick={() => void handleTest404()}
                  >
                    {sending404 ? "Sending…" : "Send test 404 (delivery only)"}
                  </button>
                </div>
                {test404Status && <p className="s99-msg" role="status">{test404Status}</p>}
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
            title="SIGNAL-99 Exchange dashboard"
            allow="clipboard-write; autoplay"
            className="s99-frame"
          />
        ) : (
          <p className="s99-offline" role="status">
            SIGNAL-99 is not ready. Check that the app is enabled in Crew and refresh.
          </p>
        )}
      </div>
    </section>
  );
}
