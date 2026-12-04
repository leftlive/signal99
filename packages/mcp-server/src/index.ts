import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { pageUserToolDefinition, handlePageUser } from "./page-user.js";
import { deliverWebhook, postToWebhook } from "./webhook.js";
import { checkPageToolDefinition, handleCheckPage, readOperatorToken, startPresence } from "./check-page.js";
import { randomBytes } from "node:crypto";

import { isAbsolute } from "node:path";
import { crewTransport } from "./crew-transport.js";
import { requireCrewNode } from "../../../crew-app/runtime.mjs";

const args = process.argv.slice(2);
let crew: ReturnType<typeof crewTransport> | undefined;
if (args.includes("--crew")) {
  requireCrewNode();
  const [mode, data, channel] = args;
  if (mode !== "--crew" || args.length !== 3 || !data || !isAbsolute(data) || !/^[A-Za-z0-9_-]{1,64}$/.test(channel ?? "")) {
    throw new Error("Usage: mcp.mjs --crew <absolute app data directory> <channel>");
  }
  crew = crewTransport(data, channel!);
}

const crewPage = {
  ...pageUserToolDefinition,
  description: "Push an urgent/important telegram (≤36 chars + 3-digit code = ≤40 chars) directly to the local SIGNAL-99 pager. PASS confirms delivery; duplicate dedup_key returns the original signal ID.",
  inputSchema: {
    ...pageUserToolDefinition.inputSchema,
    properties: {
      ...pageUserToolDefinition.inputSchema.properties,
      urgency_hint: {
        ...pageUserToolDefinition.inputSchema.properties.urgency_hint,
        description: "Page code: 911 outage/emergency, 404 blocked human decision, 200 milestone ready, 001 general reminder (default).",
      },
    },
  },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};

const crewGetShiftRules = {
  name: "get_shift_rules",
  description: "Read the active shift preset and natural-language noise-filtering rules on this SIGNAL-99 channel.",
  inputSchema: { type: "object" as const, properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};

const crewSetShiftRules = {
  name: "set_shift_rules",
  description: "Update the channel shift preset (DEEP, RELEASE, ON-CALL, AFTER HOURS) or custom natural-language triage rule, persisting it and syncing the sidebar in real time.",
  inputSchema: {
    type: "object" as const,
    properties: {
      preset: {
        type: "string",
        description: "Preset shift name: DEEP, RELEASE, ON-CALL, or AFTER HOURS.",
      },
      directive: {
        type: "string",
        description: "Custom natural-language rule describing what should page vs what should be dropped (1–2048 chars).",
      },
      active: {
        type: "boolean",
        description: "Whether the saved rule is active (defaults to true).",
      },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};

const crewListSignals = {
  name: "list_signals",
  description: "List recent incoming signals (including PASS pages and blocked DROP noise with reasons) and pending pager queue (ringing / acked) for shift briefings.",
  inputSchema: {
    type: "object" as const,
    properties: {
      limit: {
        type: "number",
        description: "Maximum recent signals to return (1–50, default 20).",
      },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};

const crewSubmitForTriage = {
  name: "submit_for_triage",
  description: "Record a dropped noise event (decision='DROP' with brief reason, silent without ringing) or submit an event to the channel triage pipeline.",
  inputSchema: {
    type: "object" as const,
    properties: {
      content: { type: "string", description: "Event text or summary being triaged." },
      source: { type: "string", description: "Source label (e.g. ci, pr, alert, dan-triage)." },
      urgency_hint: { type: "string", enum: ["911", "404", "200", "001"], description: "Optional urgency code." },
      dedup_key: { type: "string", description: "Optional idempotency key." },
    },
    required: ["content"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};

const crewResolvePage = {
  name: "resolve_page",
  description: "Acknowledge (ack), archive/log (log), or mark done (done) a pager message on this channel. Defaults to the latest pending page.",
  inputSchema: {
    type: "object" as const,
    properties: {
      signal_id: {
        type: "string",
        description: "Target signal ID, or 'latest' to target the most recent ringing/acked page (default 'latest').",
      },
      action: {
        type: "string",
        enum: ["ack", "log", "done"],
        description: "Action to perform: 'ack' silences ring and keeps pending, 'log' archives, 'done' marks completed (default 'log').",
      },
    },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};

const crewHandoff = {
  name: "read_pending_handoff",
  description: "Read the real counts of pages awaiting acknowledgment and acknowledged but still pending on this Crew channel. Does not send or change any page.",
  inputSchema: { type: "object" as const, properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};

const crewSessionWatch = {
  name: "session_watch",
  description: "Control the SIGNAL-99 watch over the user's Crew sessions. The app reads the session list itself and sends only sessions that start waiting on the user (approval, question, error, idle reply, stall) to triage, once per wait, and resolves the page when the session stops waiting. `status` returns watched count, binned count, ignored names and the sessions currently tracked with their verdicts. `ignore` / `unignore` take `session` (a title, a word from titles, or a session key). `off` stops watching, `on` resumes.",
  inputSchema: {
    type: "object" as const,
    properties: {
      action: { type: "string", enum: ["status", "ignore", "unignore", "on", "off"] },
      session: { type: "string", description: "Title, a word from titles, or a session key, for ignore and unignore." },
    },
    required: ["action"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};

const crewStartShift = {
  name: "start_shift",
  description: "Put SIGNAL-99 on duty and return the facts for the one on-duty message: triage client state, shift, watched session count, sessions already waiting on the user with their verdicts, installed coding tools (Codex CLI, Claude Code), whether this is an upgrade from 0.2.1, and the drill result. It runs a labelled DRILL (one routine event, one blocker) only when triage is ready, no real session is waiting and no drill ran before, waits up to 25 s for both verdicts and returns them in drill.results; the drill page clears itself on ACK.",
  inputSchema: {
    type: "object" as const,
    properties: { project: { type: "string", description: "Optional absolute project root used to check coding tool hooks." } },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};

const crewWebhookInfo = {
  name: "get_webhook_info",
  description: "Return this app's webhook address for the channel, a ready curl command and a CI step. Events posted there go through triage like any other. Reads only; changes nothing.",
  inputSchema: { type: "object" as const, properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
};

const crewCodingToolHooks = {
  name: "coding_tool_hooks",
  description: "Inspect, install or remove the SIGNAL-99 approval hook of Codex CLI or Claude Code, so a pending approval in that tool pages as 404. `inspect` reads state and writes nothing. `install` and `revoke` write the client's hook file and require `confirmed: true`, which you may set only when the user asked in this chat to connect or remove that client. Project scope needs `project`, the absolute path of the project root.",
  inputSchema: {
    type: "object" as const,
    properties: {
      action: { type: "string", enum: ["inspect", "install", "revoke"] },
      client: { type: "string", enum: ["codex", "claude"], description: "Required for install and revoke." },
      project: { type: "string", description: "Absolute path of the project root, for project scope." },
      scope: { type: "string", enum: ["project", "user"], description: "Defaults to project. Use user only when the user asked for a global hook." },
      confirmed: { type: "boolean", description: "True only after the user confirmed the client, scope and project." },
    },
    required: ["action"],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};

const server = new Server(
  { name: "signal99-mcp", version: "0.2.0" },
  { capabilities: { tools: {} } }
);


const pi = process.argv.indexOf("--presence");
const operator = pi !== -1 && process.argv[pi + 1] === "operator";

const postPage: typeof postToWebhook = (params) => {
  if (!operator || !params.urgencyHint) return postToWebhook(params);
  const target = new URL(params.url);
  const channel = /^\/api\/signal\/([A-Za-z0-9_-]{1,64})\/?$/.exec(target.pathname)?.[1];
  const loopback = target.hostname === "127.0.0.1" || target.hostname === "localhost" || target.hostname === "[::1]";
  if (!loopback || !channel || target.username || target.password || target.search || target.hash) {
    return postToWebhook(params);
  }
  const token = readOperatorToken();
  if (!token) throw new Error("signal99-mcp: explicit local operator pages require the configured operator token.");
  target.pathname = `/api/operator/page/${channel}`;
  return deliverWebhook({ ...params, url: target.href }, token);
};

server.setRequestHandler(ListToolsRequestSchema, async () => {
  const pageUser = operator ? {
    ...pageUserToolDefinition,
    inputSchema: {
      ...pageUserToolDefinition.inputSchema,
      properties: {
        ...pageUserToolDefinition.inputSchema.properties,
        urgency_hint: { ...pageUserToolDefinition.inputSchema.properties.urgency_hint,
          description: "Explicit urgency code for a local operator page. Advisory for external webhooks." },
      },
    },
    description: "With an urgency_hint and a local SIGNAL-99 server, send an explicit authenticated operator page. " +
      "Without a code, or with an external webhook, submit an event for ordinary triage.",
  } : pageUserToolDefinition;
  return {
    tools: crew
      ? [crewGetShiftRules, crewSetShiftRules, crewListSignals, crewPage, crewSubmitForTriage, crewResolvePage, crewHandoff, crewStartShift, crewSessionWatch, crewWebhookInfo, crewCodingToolHooks]
      : [pageUser, checkPageToolDefinition],
  };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const name = request.params.name;
  const toolArgs = (request.params.arguments ?? {}) as Record<string, unknown>;

  if (crew && name === crewGetShiftRules.name) {
    try {
      if (Object.keys(toolArgs).length) throw new Error("This tool takes no arguments.");
      return { content: [{ type: "text", text: JSON.stringify(await crew.getShiftRules()) }], isError: false };
    } catch (error) {
      return { content: [{ type: "text", text: error instanceof Error ? error.message : "Could not read shift rules." }], isError: true };
    }
  }

  if (crew && name === crewSetShiftRules.name) {
    try {
      const preset = typeof toolArgs.preset === "string" ? toolArgs.preset : undefined;
      const directive = typeof toolArgs.directive === "string" ? toolArgs.directive : undefined;
      const active = typeof toolArgs.active === "boolean" ? toolArgs.active : undefined;
      if (!preset && !directive) throw new Error("Provide either `preset` or `directive`.");
      return { content: [{ type: "text", text: JSON.stringify(await crew.setShiftRules({ preset, directive, active })) }], isError: false };
    } catch (error) {
      return { content: [{ type: "text", text: error instanceof Error ? error.message : "Could not update shift rules." }], isError: true };
    }
  }

  if (crew && name === crewListSignals.name) {
    try {
      const limit = typeof toolArgs.limit === "number" ? toolArgs.limit : 20;
      return { content: [{ type: "text", text: JSON.stringify(await crew.listSignals(limit)) }], isError: false };
    } catch (error) {
      return { content: [{ type: "text", text: error instanceof Error ? error.message : "Could not list signals." }], isError: true };
    }
  }

  if (crew && name === crewSubmitForTriage.name) {
    try {
      if (typeof toolArgs.content !== "string" || !toolArgs.content.trim()) throw new Error("`content` is required.");
      const result = await crew.submitForTriage({
        content: toolArgs.content,
        source: typeof toolArgs.source === "string" ? toolArgs.source : undefined,
        decision: toolArgs.decision === "DROP" || toolArgs.decision === "PASS" ? toolArgs.decision : undefined,
        reason: typeof toolArgs.reason === "string" ? toolArgs.reason : undefined,
        urgency_hint: typeof toolArgs.urgency_hint === "string" ? toolArgs.urgency_hint : undefined,
        dedup_key: typeof toolArgs.dedup_key === "string" ? toolArgs.dedup_key : undefined,
      });
      return { content: [{ type: "text", text: JSON.stringify(result) }], isError: false };
    } catch (error) {
      return { content: [{ type: "text", text: error instanceof Error ? error.message : "Could not submit signal for triage." }], isError: true };
    }
  }

  if (crew && name === crewResolvePage.name) {
    try {
      const signalId = typeof toolArgs.signal_id === "string" && toolArgs.signal_id.trim() ? toolArgs.signal_id.trim() : "latest";
      const action = toolArgs.action === "ack" || toolArgs.action === "done" ? toolArgs.action : "log";
      return { content: [{ type: "text", text: JSON.stringify(await crew.resolvePage(signalId, action)) }], isError: false };
    } catch (error) {
      return { content: [{ type: "text", text: error instanceof Error ? error.message : "Could not resolve page." }], isError: true };
    }
  }

  if (crew && name === crewSessionWatch.name) {
    try {
      const action = typeof toolArgs.action === "string" ? toolArgs.action : "";
      if (!["status", "ignore", "unignore", "on", "off"].includes(action)) throw new Error("`action` must be status, ignore, unignore, on or off.");
      const session = typeof toolArgs.session === "string" ? toolArgs.session : undefined;
      if ((action === "ignore" || action === "unignore") && !session?.trim()) throw new Error("Name the session to " + action + ".");
      return { content: [{ type: "text", text: JSON.stringify(await crew.sessionWatch(action, session)) }], isError: false };
    } catch (error) {
      return { content: [{ type: "text", text: error instanceof Error ? error.message : "Could not change the session watch." }], isError: true };
    }
  }

  if (crew && name === crewStartShift.name) {
    try {
      const project = typeof toolArgs.project === "string" && toolArgs.project.startsWith("/") ? toolArgs.project : undefined;
      return { content: [{ type: "text", text: JSON.stringify(await crew.startShift(project)) }], isError: false };
    } catch (error) {
      return { content: [{ type: "text", text: error instanceof Error ? error.message : "Could not start the shift." }], isError: true };
    }
  }

  if (crew && name === crewWebhookInfo.name) {
    try {
      if (Object.keys(toolArgs).length) throw new Error("This tool takes no arguments.");
      return { content: [{ type: "text", text: JSON.stringify(await crew.webhookInfo()) }], isError: false };
    } catch (error) {
      return { content: [{ type: "text", text: error instanceof Error ? error.message : "Could not read the webhook address." }], isError: true };
    }
  }

  if (crew && name === crewCodingToolHooks.name) {
    try {
      const action = toolArgs.action;
      if (action !== "inspect" && action !== "install" && action !== "revoke") throw new Error("`action` must be inspect, install or revoke.");
      const client = toolArgs.client === "codex" || toolArgs.client === "claude" ? toolArgs.client : undefined;
      const scope = toolArgs.scope === "user" ? "user" : "project";
      const project = typeof toolArgs.project === "string" ? toolArgs.project : undefined;
      if (action !== "inspect" && !client) throw new Error("`client` (codex or claude) is required.");
      if (action !== "inspect" && toolArgs.confirmed !== true) {
        throw new Error("Ask the user to confirm the client, scope and project first, then call again with confirmed: true.");
      }
      if (scope === "project" && (!project || !project.startsWith("/"))) throw new Error("`project` must be the absolute path of the project root.");
      return { content: [{ type: "text", text: JSON.stringify(await crew.codingToolHooks({ action, client, scope, project, confirmed: toolArgs.confirmed === true })) }], isError: false };
    } catch (error) {
      return { content: [{ type: "text", text: error instanceof Error ? error.message : "Could not update the coding tool hook." }], isError: true };
    }
  }

  if (name === crewHandoff.name && crew) {
    try {
      if (Object.keys(toolArgs).length) throw new Error("This tool takes no arguments.");
      return { content: [{ type: "text", text: JSON.stringify(await crew.readPendingHandoff()) }], isError: false };
    } catch (error) {
      return { content: [{ type: "text", text: error instanceof Error ? error.message : "Could not read pending pages." }], isError: true };
    }
  }
  if (name === "page_user") {
    try {
      return await handlePageUser(request.params.arguments, crew?.post ?? postPage, crew?.resolveUrl);
    } catch (err) {
      const message = err instanceof Error ? err.message : "unknown error";
      return {
        content: [{ type: "text", text: message }],
        isError: true,
      };
    }
  }

  if (name === "check_page" && !crew) {
    return await handleCheckPage(request.params.arguments);
  }

  // Unknown tool
  return {
    content: [{ type: "text", text: `Unknown tool: ${name}` }],
    isError: true,
  };
});

const transport = new StdioServerTransport();
await server.connect(transport);

console.error("signal99-mcp server started (stdio transport)");

// Spec 05 REQ-98: `--presence operator` makes this process the operator's heartbeat.
if (!crew && operator) {
  const instance = `op-${process.pid}-${randomBytes(3).toString("hex")}`;
  const ms = Number(process.env.SIGNAL99_PRESENCE_MS ?? 15000);
  startPresence(instance, Number.isFinite(ms) && ms >= 1000 ? ms : 15000);
  console.error(`signal99-mcp presence on as ${instance}`);
  // The heartbeat timer is unref'd; stdio keeps the process alive. Exit with the session.
  process.stdin.on("end", () => process.exit(0));
}
