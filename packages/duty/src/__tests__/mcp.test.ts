// REQ-85: role-bound typed duty tools. Real stdio round-trips against the built mcp.js.
import { describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { TOOLS, validate } from "../mcp.js";

const dist = join(fileURLToPath(new URL(".", import.meta.url)), "..", "..", "dist", "mcp.js");

function rpc(role: string, msgs: object[]): Promise<Array<Record<string, any>>> {
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [dist, "--role", role], { stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    p.stdout.on("data", (d) => {
      out += d;
      const lines = out.trim().split("\n").filter(Boolean);
      if (lines.length >= msgs.length) {
        p.kill();
        resolve(lines.map((l) => JSON.parse(l)));
      }
    });
    p.on("error", reject);
    for (const m of msgs) p.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
    setTimeout(() => {
      p.kill();
      reject(new Error("timeout: " + out));
    }, 10_000);
  });
}

describe("role-bound tool sets", () => {
  it("worker can only check; operator has no init/accept; nobody has a shell-like tool", () => {
    expect(TOOLS.worker.map((t) => t.name)).toEqual(["duty_check", "duty_write"]);
    expect(TOOLS.operator.map((t) => t.name).sort()).toEqual(
      ["duty_dispatch", "duty_evidence", "duty_page_plan", "duty_profile", "duty_release", "duty_rerun", "duty_status"].sort(),
    );
    const all = [...TOOLS.worker, ...TOOLS.operator].map((t) => t.name).join(" ");
    expect(all).not.toMatch(/init|accept/);
  });

  it("schema rejects extra args, bad ids and injection-shaped values", () => {
    const check = TOOLS.worker[0]!;
    const token = "0123456789abcdef0123456789abcdef";
    expect(validate(check, { duty: "slug-fix-03", token })).toBeNull();
    expect(validate(check, { duty: "slug-fix-03" })).toMatch(/missing argument "token"/);
    expect(validate(check, { duty: "slug-fix-03", token: "x" })).toMatch(/does not match/);
    expect(validate(check, { duty: "a; rm -rf /", token })).toMatch(/does not match/);
    expect(validate(check, { duty: "slug-fix-03", token, out: "x" })).toMatch(/unknown argument/);
    expect(validate(check, { duty: "../x", token })).toMatch(/does not match/);
    const write = TOOLS.worker[1]!;
    expect(validate(write, { duty: "slug-fix-03", token, path: "src/a.mjs", content: "x" })).toBeNull();
    expect(validate(write, { duty: "slug-fix-03", token, path: "../a", content: "x" })).toMatch(/does not match/);
    expect(validate(write, { duty: "slug-fix-03", token, path: "/etc/x", content: "x" })).toMatch(/does not match/);
    const plan = TOOLS.operator.find((t) => t.name === "duty_page_plan")!;
    expect(validate(plan, { duty: "slug-fix-03", kind: "ready" })).toBeNull();
    expect(validate(plan, { duty: "slug-fix-03", kind: "accept" })).toMatch(/one of/);
    expect(validate(plan, { duty: "slug-fix-03", kind: "blocked", need: "X > ledger" })).toMatch(/does not match/);
  });
});

describe.skipIf(!existsSync(dist))("stdio server (built)", () => {
  it("worker lists only duty_check and refuses operator tools", async () => {
    const [init, list, call] = await rpc("worker", [
      { id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
      { id: 2, method: "tools/list" },
      { id: 3, method: "tools/call", params: { name: "duty_rerun", arguments: { duty: "slug-fix-03" } } },
    ]);
    expect(init!.result.capabilities.tools).toBeDefined();
    expect(list!.result.tools.map((t: { name: string }) => t.name)).toEqual(["duty_check", "duty_write"]);
    expect(call!.result.isError).toBe(true);
    expect(call!.result.content[0].text).toMatch(/not available to the worker role/);
  });

  it("invalid arguments never reach the CLI", async () => {
    const [, r] = await rpc("operator", [
      { id: 1, method: "initialize", params: {} },
      { id: 2, method: "tools/call", params: { name: "duty_status", arguments: { duty: "x$(id)" } } },
    ]);
    expect(r!.result.isError).toBe(true);
    expect(r!.result.content[0].text).toMatch(/invalid arguments/);
  });
});
