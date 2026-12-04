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
        description: "Preset shift name: DEEP (专注), RELEASE (发布), ON-CALL (值班), or AFTER HOURS (下班).",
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
      ? [crewGetShiftRules, crewSetShiftRules, crewListSignals, crewPage, crewSubmitForTriage, crewResolvePage, crewHandoff]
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
