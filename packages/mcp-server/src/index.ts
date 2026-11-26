import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { pageUserToolDefinition, handlePageUser } from "./page-user.js";
import { postToWebhook } from "./webhook.js";

const server = new Server(
  { name: "signal99-mcp", version: "0.1.0" },
  { capabilities: { tools: {} } }
);


server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools: [pageUserToolDefinition] };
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

  // Unknown tool
  return {
    content: [{ type: "text", text: `Unknown tool: ${name}` }],
    isError: true,
  };
});

const transport = new StdioServerTransport();
await server.connect(transport);

console.error("signal99-mcp server started (stdio transport)");
