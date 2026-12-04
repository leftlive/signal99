#!/usr/bin/env node
// Call page_user through the real signal99-mcp server over stdio (MCP SDK
// client). Used for the spec 04 AC-7 (retry dedup) and AC-8 (old call shape)
// checks. SIGNAL99_WEBHOOK_URL must be set.
//
//   node scripts/mcp-call.mjs '<json arguments>'

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const args = JSON.parse(process.argv[2] ?? "{}");
const transport = new StdioClientTransport({
  command: process.execPath,
  args: ["packages/mcp-server/dist/index.js", ...process.argv.slice(3)],
  env: { ...process.env },
  stderr: "ignore",
});
const client = new Client({ name: "spec04-check", version: "1.0.0" }, { capabilities: {} });
await client.connect(transport);
const r = await client.callTool({ name: "page_user", arguments: args });
console.log(JSON.stringify({ isError: r.isError, result: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) }));
await client.close();
