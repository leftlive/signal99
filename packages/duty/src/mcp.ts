#!/usr/bin/env node
// signal99-duty-mcp (spec 04, REQ-85): the duty CLI as typed MCP tools, so
// the agents need no shell at all. Kiro strips shell redirections before
// matching permission rules (see SPEC04-VERIFICATION.md, AC-10), so a shell
// allow-list cannot stop `allowed-cmd > file`. Typed tools can: arguments
// are schema-checked and the CLI runs via spawn with an argv array.
//
// The role is fixed by the launch command, not by the caller:
//   node packages/duty/dist/mcp.js --role worker    → duty_check
//   node packages/duty/dist/mcp.js --role operator  → duty_status, duty_dispatch,
//                                                     duty_rerun, duty_page_plan, duty_evidence
// No role exposes init or accept. Run from the repo root (Kiro launches MCP
// servers there).

import { spawnSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DUTY_ID_RE, NEED_RE } from "./contract.js";

type JsonSchema = { type: "object"; properties: Record<string, unknown>; required: string[]; additionalProperties: false };
type Tool = {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  argv: (a: Record<string, unknown>) => string[];
  /** Arguments passed to the CLI out of band (token via env, content via stdin), never as argv. */
  token?: boolean;
  stdin?: string;
};

const duty = { type: "string", pattern: DUTY_ID_RE.source, description: "Duty id" };
const token = { type: "string", pattern: "^[0-9a-f]{32}$", description: "Lease token from the dispatch brief" };
const one = (name: string, description: string, sub: string): Tool => ({
  name,
  description,
  inputSchema: { type: "object", properties: { duty }, required: ["duty"], additionalProperties: false },
  argv: (a) => [sub, "--duty", String(a.duty)],
});

export const TOOLS: Record<"worker" | "operator", Tool[]> = {
  worker: [
    {
      name: "duty_check",
      description: "Run the duty's sandboxed check once (initial check). Needs the lease token from your brief.",
      inputSchema: {
        type: "object",
        properties: { duty, token },
        required: ["duty", "token"],
        additionalProperties: false,
      },
      argv: (a) => ["check", "--duty", String(a.duty)],
      token: true,
    },
    {
      name: "duty_write",
      description:
        "Write one file (full content) in the leased workdir. `path` is relative to the workdir. Needs the lease token from your brief. This is the only way to change duty files.",
      inputSchema: {
        type: "object",
        properties: {
          duty,
          token,
          path: { type: "string", pattern: "^(?![\\/])(?!.*(^|\\/)\\.\\.?(\\/|$))[A-Za-z0-9._\\/-]{1,240}$" },
          content: { type: "string", maxLength: 1048576 },
        },
        required: ["duty", "token", "path", "content"],
        additionalProperties: false,
      },
      argv: (a) => ["write", "--duty", String(a.duty), "--path", String(a.path)],
      token: true,
      stdin: "content",
    },
  ],
  operator: [
    one("duty_status", "Read the duty's sealed contract summary, state, attempts, rerun budget and next steps.", "status"),
    one("duty_dispatch", "Open the single work lease for this duty: its files move to the only writable workdir. Fails if another duty still holds the lease.", "dispatch"),
    one("duty_release", "End this duty's lease after the worker session has finished: files move back home, nothing is writable until the next dispatch.", "release"),
    {
      name: "duty_rerun",
      description: "Rerun the failed check once, if the sealed contract delegates rerun-check and budget remains.",
      inputSchema: {
        type: "object",
        properties: { duty, reason: { type: "string", maxLength: 500 } },
        required: ["duty"],
        additionalProperties: false,
      },
      argv: (a) => ["rerun", "--duty", String(a.duty), ...(a.reason ? ["--reason", String(a.reason)] : [])],
    },
    {
      name: "duty_page_plan",
      description:
        "Get the page plan. kind=ready (200 when ready for acceptance), blocked (404; needs `need` and `detail`), update (never pages). Call page_user with exactly the returned page_user object when action is page.",
      inputSchema: {
        type: "object",
        properties: {
          duty,
          kind: { type: "string", enum: ["ready", "blocked", "update"] },
          need: { type: "string", pattern: NEED_RE.source, description: "≤12 chars, A-Z a-z 0-9 space" },
          detail: { type: "string", maxLength: 2000 },
        },
        required: ["duty", "kind"],
        additionalProperties: false,
      },
      argv: (a) => [
        "page-plan",
        "--duty",
        String(a.duty),
        String(a.kind),
        ...(a.kind === "blocked" ? ["--need", String(a.need ?? ""), "--detail", String(a.detail ?? "")] : []),
      ],
    },
    one("duty_evidence", "Regenerate the evidence page and return its URL.", "evidence"),
    {
      name: "duty_profile",
      description:
        "Read the user's saved, verified duty profile for this project (sources, page timing, delegations, channel). Read-only. Offer it to the user for reuse; only the user can apply it with init --profile.",
      inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
      argv: () => ["profile"],
    },
  ],
};

/** Validate against the tool's schema subset (types, enum, pattern, maxLength, required, no extras). */
export function validate(tool: Tool, args: unknown): string | null {
  if (typeof args !== "object" || args === null || Array.isArray(args)) return "arguments must be an object";
  const a = args as Record<string, unknown>;
  const props = tool.inputSchema.properties as Record<string, { type: string; enum?: string[]; pattern?: string; maxLength?: number }>;
  for (const k of Object.keys(a)) if (!(k in props)) return `unknown argument "${k}"`;
  for (const k of tool.inputSchema.required) if (!(k in a)) return `missing argument "${k}"`;
  for (const [k, v] of Object.entries(a)) {
    const p = props[k]!;
    if (typeof v !== "string") return `"${k}" must be a string`;
    if (p.enum && !p.enum.includes(v)) return `"${k}" must be one of ${p.enum.join(", ")}`;
    if (p.pattern && !new RegExp(p.pattern).test(v)) return `"${k}" does not match ${p.pattern}`;
    if (p.maxLength && v.length > p.maxLength) return `"${k}" is longer than ${p.maxLength}`;
  }
  return null;
}

export function callTool(role: "worker" | "operator", name: string, args: unknown, repoRoot = process.cwd()) {
  const tool = TOOLS[role].find((t) => t.name === name);
  if (!tool) return { isError: true, text: `tool ${name} is not available to the ${role} role` };
  const bad = validate(tool, args ?? {});
  if (bad) return { isError: true, text: `invalid arguments: ${bad}` };
  const cli = join(dirname(fileURLToPath(import.meta.url)), "cli.js");
  const a = args as Record<string, unknown>;
  const env: NodeJS.ProcessEnv = { ...process.env, SIGNAL99_DUTY_CALLER: `${role}-mcp` };
  delete env.SIGNAL99_DUTY_TOKEN;
  if (tool.token) env.SIGNAL99_DUTY_TOKEN = String(a.token);
  const r = spawnSync(process.execPath, [cli, ...tool.argv(a)], {
    cwd: repoRoot,
    encoding: "utf8",
    shell: false,
    input: tool.stdin ? String(a[tool.stdin]) : "",
    env,
    timeout: 180_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  const exit = typeof r.status === "number" ? r.status : -1;
  return { isError: exit !== 0 && exit !== 1, text: `${(r.stdout ?? "").trim()}\n(exit ${exit})` };
}

// ---------------------------------------------------------------- stdio JSON-RPC (MCP subset)
// Newline-delimited JSON-RPC 2.0: initialize, tools/list, tools/call, ping.
// Kept dependency-free so packages/duty stays without runtime deps.

async function serve(role: "worker" | "operator"): Promise<void> {
  const { createInterface } = await import("node:readline");
  const send = (msg: unknown) => process.stdout.write(JSON.stringify(msg) + "\n");
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let req: { id?: number | string; method?: string; params?: Record<string, unknown> };
    try {
      req = JSON.parse(line);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
      return;
    }
    const reply = (result: unknown) => req.id !== undefined && send({ jsonrpc: "2.0", id: req.id, result });
    switch (req.method) {
      case "initialize":
        reply({
          protocolVersion: (req.params?.protocolVersion as string) ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: `signal99-duty-mcp (${role})`, version: "0.1.0" },
        });
        break;
      case "ping":
        reply({});
        break;
      case "tools/list":
        reply({ tools: TOOLS[role].map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
        break;
      case "tools/call": {
        const r = callTool(role, String(req.params?.name ?? ""), req.params?.arguments);
        reply({ content: [{ type: "text", text: r.text }], isError: r.isError });
        break;
      }
      default:
        if (req.id !== undefined) send({ jsonrpc: "2.0", id: req.id, error: { code: -32601, message: `method not found: ${req.method}` } });
    }
  });
  console.error(`signal99-duty-mcp started (role ${role})`);
}

// npm runs the binary through a symlink whose filename is the public command.
const entrypoint = process.argv[1];
const isMain = entrypoint && existsSync(entrypoint) && realpathSync(entrypoint) === fileURLToPath(import.meta.url);
if (isMain) {
  const i = process.argv.indexOf("--role");
  const role = process.argv[i + 1];
  if (role !== "worker" && role !== "operator") {
    console.error("usage: mcp.js --role worker|operator");
    process.exit(2);
  }
  void serve(role);
}
