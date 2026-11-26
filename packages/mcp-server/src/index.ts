import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { pageUserToolDefinition } from "./page-user.js";

const server = new Server(
  { name: "signal99-mcp", version: "0.1.0" },
  { capabilities: { tools: {} } }
);


server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools: [pageUserToolDefinition] };
});

server.setRequestHandler(CallToolRequestSchema, async () => {
  return { content: [{ type: "text", text: "signal99-mcp: tool handler not configured yet." }], isError: true };
});

const transport = new StdioServerTransport();
await server.connect(transport);

console.error("signal99-mcp server started (stdio transport)");
