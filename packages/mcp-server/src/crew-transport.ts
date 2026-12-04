import type { PostToWebhookFn, WebhookResponse } from "./page-user.js";
import { readCrewConnection } from "../../../crew-app/runtime.mjs";
import { AGENT_VERSION_HEADER, SIGNAL99_VERSION } from "../../../crew-app/version.mjs";
import { ConfigError, WebhookError } from "./errors.js";

export function crewTransport(data: string, channel: string) {
  async function authedJson(path: string, init: RequestInit = {}) {
    const { base, token } = readCrewConnection(data);
    const response = await fetch(`${base}${path}`, {
      ...init,
      headers: {
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        Authorization: `Bearer ${token}`,
        // Lets the backend tell an agent that still runs tools from before an in-place update.
        [AGENT_VERSION_HEADER]: SIGNAL99_VERSION,
        ...init.headers,
      },
      redirect: "error",
      signal: init.signal ?? AbortSignal.timeout(5000),
    });
    const text = await response.text();
    let parsed: Record<string, unknown> | null = null;
    try { parsed = text ? JSON.parse(text) as Record<string, unknown> : null; } catch { /* non-JSON */ }
    if (!response.ok) {
      const msg = (parsed?.message as string | undefined) ?? (parsed?.error as string | undefined) ?? `HTTP ${response.status}`;
      throw new Error(msg);
    }
    return parsed ?? {};
  }

  async function readPendingHandoff() {
    return authedJson(`/api/crew/handoff/${channel}`);
  }

  async function getShiftRules() {
    return authedJson(`/api/crew/rules/${channel}`);
  }

  async function setShiftRules(input: { preset?: string; directive?: string; active?: boolean }) {
    return authedJson(`/api/crew/rules/${channel}`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async function listSignals(limit = 20) {
    const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.min(50, Math.floor(limit))) : 20;
    return authedJson(`/api/crew/signals/${channel}?limit=${safeLimit}`);
  }

  async function submitForTriage(input: {
    content: string;
    source?: string;
    decision?: "DROP" | "PASS";
    reason?: string;
    urgency_hint?: string;
    dedup_key?: string;
  }) {
    return authedJson(`/api/crew/triage/${channel}`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async function resolvePage(signalId = "latest", action: "ack" | "log" | "done" = "log") {
    const target = encodeURIComponent(signalId || "latest");
    return authedJson(`/api/crew/pages/${channel}/${target}/resolve`, {
      method: "POST",
      body: JSON.stringify({ action }),
    });
  }

  async function sessionWatch(action: string, value?: string) {
    return authedJson(`/api/crew/watch-control/${channel}`, {
      method: "POST",
      body: JSON.stringify({ action, ...(value ? { value } : {}) }),
    });
  }

  async function startShift(project?: string) {
    return authedJson(`/api/crew/shift/start/${channel}`, {
      method: "POST",
      body: JSON.stringify(project ? { project } : {}),
      signal: AbortSignal.timeout(45_000),
    });
  }

  async function webhookInfo() {
    return authedJson(`/api/crew/webhook/${channel}`);
  }

  async function codingToolHooks(input: {
    action: "inspect" | "install" | "revoke";
    client?: "codex" | "claude";
    project?: string;
    scope?: "project" | "user";
    confirmed?: boolean;
  }) {
    return authedJson(`/api/setup/approvals/${input.action}`, {
      method: "POST",
      body: JSON.stringify({
        client: input.client,
        scope: input.scope ?? "project",
        project: input.project,
        confirmed: input.confirmed === true,
      }),
    });
  }

  const resolveUrl = () => {
    try {
      return `${readCrewConnection(data).base}/api/crew/page/${channel}`;
    } catch {
      throw new ConfigError("The SIGNAL-99 App is unavailable. Enable it and check its health.");
    }
  };
  const post: PostToWebhookFn = async ({ url, source, content, urgencyHint, link, dedupKey }) => {
    try {
      const { base, token } = readCrewConnection(data);
      if (url !== `${base}/api/crew/page/${channel}`) {
        throw new Error("Connection changed.");
      }
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, [AGENT_VERSION_HEADER]: SIGNAL99_VERSION },
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        body: JSON.stringify({
          source, content, sender: "crew:page_user", urgency_hint: urgencyHint, link, dedup_key: dedupKey,
        }),
      });
      if (response.status === 400) {
        const body = await response.json() as { message?: string; error: string };
        throw new WebhookError(`Page rejected: ${body.message ?? body.error}`);
      }
      if (response.status === 401) {
        throw new WebhookError("Crew delivery denied. Check App health and the agent's MCP attachment.");
      }
      if (response.status !== 202) throw new Error(`HTTP ${response.status}`);
      const receipt = await response.json() as WebhookResponse;
      if (receipt.channelId !== channel || typeof receipt.id !== "string" ||
          receipt.triage?.decision !== "PASS" || (!receipt.queued && !receipt.duplicate)) {
        throw new Error("Invalid delivery receipt.");
      }
      return { signalId: receipt.id, channel, triage: receipt.triage, duplicate: receipt.duplicate };
    } catch (error) {
      if (error instanceof WebhookError) throw error;
      throw new Error("Crew could not confirm delivery. Check App health and retry with the same dedup_key.");
    }
  };
  return {
    post,
    resolveUrl,
    readPendingHandoff,
    getShiftRules,
    setShiftRules,
    listSignals,
    submitForTriage,
    resolvePage,
    sessionWatch,
    startShift,
    webhookInfo,
    codingToolHooks,
  };
}
