import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { pageUserToolDefinition, handlePageUser } from "./page-user.js";
import { postToWebhook } from "./webhook.js";
import { checkPageToolDefinition, handleCheckPage, startPresence } from "./check-page.js";
import { randomBytes } from "node:crypto";

const server = new Server(
  { name: "signal99-mcp", version: "0.1.0" },
  { capabilities: { tools: {} } }
);


server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools: [pageUserToolDefinition, checkPageToolDefinition] };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const name = request.params.name;
  const args = request.params.arguments;

  if (name === "page_user") {
    try {
      return await handlePageUser(args, postToWebhook);
    } catch (err) {
      const message = err instanceof Error ? err.message : "unknown error";
      return {
        content: [{ type: "text", text: message }],
        isError: true,
      };
    }
  }

  if (name === "check_page") {
    return await handleCheckPage(args);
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
const pi = process.argv.indexOf("--presence");
if (pi !== -1 && process.argv[pi + 1] === "operator") {
  const instance = `op-${process.pid}-${randomBytes(3).toString("hex")}`;
  const ms = Number(process.env.SIGNAL99_PRESENCE_MS ?? 15000);
  startPresence(instance, Number.isFinite(ms) && ms >= 1000 ? ms : 15000);
  console.error(`signal99-mcp presence on as ${instance}`);
  // The heartbeat timer is unref'd; stdio keeps the process alive. Exit with the session.
  process.stdin.on("end", () => process.exit(0));
}
