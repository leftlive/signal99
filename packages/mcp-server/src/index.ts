import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const server = new Server(
  { name: "signal99-mcp", version: "0.1.0" },
  { capabilities: { tools: {} } }
);


server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools: [{ name: "page_user", description: "Page through SIGNAL-99.", inputSchema: { type: "object", properties: { summary: { type: "string" }, urgency_hint: { type: "string", enum: ["911","404","200","001"] }, source: { type: "string" } }, required: ["summary"] } }] };
});

server.setRequestHandler(CallToolRequestSchema, async () => {
  return { content: [{ type: "text", text: "signal99-mcp: not configured yet." }], isError: true };
});

const transport = new StdioServerTransport();
await server.connect(transport);

console.error("signal99-mcp server started (stdio transport)");
