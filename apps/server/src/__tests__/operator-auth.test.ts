// REQ-98a: operator token resolution and file boundary (isolated temp HOME; no real secrets).
import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkOperatorAuth, loadOperatorToken } from "../operator-auth.js";
import { resolveOperatorToken, workspaceRoots } from "../operator-token.js";
import { geminiEndpoint } from "../triage.js";

const dirs: string[] = [];
function home(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "ophome-")));
  dirs.push(d);
  return d;
}
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const T = "a".repeat(64);
const bad = (r: ReturnType<typeof resolveOperatorToken>) => (r.ok ? "OK" : r.reason);

describe("operator token: default and env (REQ-98a)", () => {
  it("server creates a 700 root and a 600 file once, then reuses it", () => {
    const h = home();
    const a = loadOperatorToken({ HOME: h });
    expect(a.token).toMatch(/^[0-9a-f]{64}$/);
    expect(loadOperatorToken({ HOME: h }).token).toBe(a.token);
    expect((statSync(join(h, ".signal99")).mode & 0o777).toString(8)).toBe("700");
    expect((statSync(join(h, ".signal99", "operator.token")).mode & 0o777).toString(8)).toBe("600");
  });

  it("readers (MCP, hooks) never create", () => {
    const h = home();
    expect(bad(resolveOperatorToken({ HOME: h }, { create: false }))).toMatch(/does not exist/);
  });

  it("controlled env value wins; bad format refused", () => {
    expect(resolveOperatorToken({ SIGNAL99_OPERATOR_TOKEN: T })).toEqual({ ok: true, token: T, source: "env" });
    expect(bad(resolveOperatorToken({ SIGNAL99_OPERATOR_TOKEN: "short" }))).toMatch(/invalid format/);
  });
});

describe("explicit SIGNAL99_OPERATOR_TOKEN_FILE boundary (checked before read/create)", () => {
  function rootWithToken(h: string, name = "operator.token"): string {
    mkdirSync(join(h, ".signal99"), { mode: 0o700 });
    const f = join(h, ".signal99", name);
    writeFileSync(f, T + "\n", { mode: 0o600 });
    return f;
  }

  it("accepts a file directly in the controlled root", () => {
    const h = home();
    const f = rootWithToken(h, "op-2.token");
    expect(resolveOperatorToken({ HOME: h, SIGNAL99_OPERATOR_TOKEN_FILE: f })).toEqual({ ok: true, token: T, source: "file" });
  });

  it("refuses paths in the repo / workspace or elsewhere, without creating anything", () => {
    const h = home();
    rootWithToken(h);
    const repoFile = join(process.cwd(), "operator.token");
    expect(bad(resolveOperatorToken({ HOME: h, SIGNAL99_OPERATOR_TOKEN_FILE: repoFile }, { create: true }))).toMatch(/directly in/);
    expect(() => statSync(repoFile)).toThrow();
    const elsewhere = join(home(), "t");
    expect(bad(resolveOperatorToken({ HOME: h, SIGNAL99_OPERATOR_TOKEN_FILE: elsewhere }, { create: true }))).toMatch(/directly in/);
    expect(() => statSync(elsewhere)).toThrow();
    expect(bad(resolveOperatorToken({ HOME: h, SIGNAL99_OPERATOR_TOKEN_FILE: join(h, ".signal99", "sub", "t") }))).toMatch(/outside|directly in/);
    expect(bad(resolveOperatorToken({ HOME: h, SIGNAL99_OPERATOR_TOKEN_FILE: join(h, ".signal99", "..", ".signal99x", "t") }))).toMatch(/outside|directly in/);
  });

  it("refuses symlink and hard-link aliases of the token file", () => {
    const h = home();
    const real = join(home(), "real.token");
    writeFileSync(real, T + "\n", { mode: 0o600 });
    mkdirSync(join(h, ".signal99"), { mode: 0o700 });
    symlinkSync(real, join(h, ".signal99", "operator.token"));
    expect(bad(resolveOperatorToken({ HOME: h }))).toMatch(/symlink/);
    const h2 = home();
    mkdirSync(join(h2, ".signal99"), { mode: 0o700 });
    linkSync(real, join(h2, ".signal99", "operator.token"));
    expect(bad(resolveOperatorToken({ HOME: h2 }))).toMatch(/hard links/);
  });

  it("refuses a symlinked controlled root", () => {
    const h = home();
    const target = home();
    chmodSync(target, 0o700);
    symlinkSync(target, join(h, ".signal99"));
    writeFileSync(join(target, "operator.token"), T + "\n", { mode: 0o600 });
    expect(bad(resolveOperatorToken({ HOME: h }))).toMatch(/real directory/);
  });

  it("refuses wrong permissions on the root or the file (no chmod is done for you)", () => {
    const h = home();
    const f = rootWithToken(h);
    chmodSync(f, 0o644);
    expect(bad(resolveOperatorToken({ HOME: h }))).toMatch(/mode 600/);
    expect((statSync(f).mode & 0o777).toString(8)).toBe("644");
    chmodSync(f, 0o600);
    chmodSync(join(h, ".signal99"), 0o755);
    expect(bad(resolveOperatorToken({ HOME: h }))).toMatch(/chmod 700/);
  });

  it("refuses a controlled root that overlaps the workspace", () => {
    const h = home();
    rootWithToken(h);
    expect(bad(resolveOperatorToken({ HOME: h }, { cwd: join(h, ".signal99") }))).toMatch(/overlaps/);
    expect(bad(resolveOperatorToken({ HOME: h }, { cwd: h }))).toMatch(/overlaps/);
  });

  it("refusal reasons never contain the token", () => {
    const h = home();
    const f = rootWithToken(h);
    chmodSync(f, 0o640);
    const r = resolveOperatorToken({ HOME: h });
    expect(JSON.stringify(r)).not.toContain(T);
    expect(readFileSync(f, "utf8").trim()).toBe(T);
  });
});

describe("trusted workspace root (npm sub-package start)", () => {
  const repo = join(process.cwd(), "..", ".."); // vitest cwd = apps/server

  it("finds the repo root from the module's location and from a sub-package cwd", () => {
    const roots = workspaceRoots(join(repo, "apps", "server"));
    expect(roots).toContain(realpathSync(repo));
    expect(roots).toContain(realpathSync(join(repo, "apps", "server")));
    // From an unrelated cwd the module-anchored repo root is still included.
    expect(workspaceRoots(home())).toContain(realpathSync(repo));
  });

  it("a controlled root inside the repo is refused even when started from apps/server, before any read", () => {
    const r = resolveOperatorToken({ HOME: realpathSync(repo) }, { create: true, cwd: join(repo, "apps", "server") });
    expect(bad(r)).toMatch(/overlaps the workspace/);
    expect(() => statSync(join(repo, ".signal99", "operator.token"))).toThrow(); // nothing created
  });
});

describe("local credential I/O errors only disable operator writes", () => {
  it("unreadable token file → redacted reason, no throw", () => {
    const h = home();
    mkdirSync(join(h, ".signal99"), { mode: 0o700 });
    const f = join(h, ".signal99", "operator.token");
    writeFileSync(f, T + "\n", { mode: 0o600 });
    chmodSync(f, 0o000);
    const r = resolveOperatorToken({ HOME: h });
    expect(bad(r)).toBe("local operator credential unavailable (EACCES)");
    expect(JSON.stringify(r)).not.toContain(T);
    expect(loadOperatorToken({ HOME: h }).token).toBeNull();
    chmodSync(f, 0o600);
  });

  it("unusable root with create → redacted reason, no throw", () => {
    const h = home();
    mkdirSync(join(h, ".signal99"), { mode: 0o700 });
    chmodSync(join(h, ".signal99"), 0o000);
    expect(() => resolveOperatorToken({ HOME: h }, { create: true })).not.toThrow();
    expect(bad(resolveOperatorToken({ HOME: h }, { create: true }))).toMatch(/^local operator credential unavailable \(EACCES\)$|does not exist/);
    chmodSync(join(h, ".signal99"), 0o700);
  });

  it("with operator writes disabled, readers keep working and operator writes get 401", async () => {
    const { Hono } = await import("hono");
    const { mountPageRoutes } = await import("../page-routes.js");
    const { ingestSignal } = await import("../signal-ingest.js");
    const h = home();
    mkdirSync(join(h, ".signal99"), { mode: 0o700 });
    writeFileSync(join(h, ".signal99", "operator.token"), T + "\n", { mode: 0o600 });
    chmodSync(join(h, ".signal99", "operator.token"), 0o000);
    const app = new Hono();
    mountPageRoutes(app, loadOperatorToken({ HOME: h }).token);
    const r = await ingestSignal("io-ch", { source: "t", content: "Stripe 504 on prod" });
    if (r.status !== 202) throw new Error("ingest");
    expect((await app.request("/api/pages/io-ch")).status).toBe(200);
    expect((await app.request(`/api/pages/io-ch/${r.body.id}/ack`, { method: "POST" })).status).toBe(200);
    const pr = await app.request("/api/presence/io-ch", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${T}` },
      body: JSON.stringify({ role: "operator", instance: "i" }),
    });
    expect(pr.status).toBe(401);
    chmodSync(join(h, ".signal99", "operator.token"), 0o600);
  });
});

describe("shared resolver copies stay identical", () => {
  it("server and MCP operator-token.ts are byte-identical", () => {
    // Anchored to the package root (vitest cwd), so the compiled dist copy of this test works too.
    const a = readFileSync(join(process.cwd(), "src", "operator-token.ts"), "utf8");
    const b = readFileSync(join(process.cwd(), "..", "..", "packages", "mcp-server", "src", "operator-token.ts"), "utf8");
    expect(b).toBe(a);
  });
});

describe("checkOperatorAuth", () => {
  it("constant-time bearer check", () => {
    const t = "k".repeat(40);
    expect(checkOperatorAuth(`Bearer ${t}`, t)).toBe(true);
    expect(checkOperatorAuth(`Bearer ${t}`, null)).toBe(false);
    expect(checkOperatorAuth(undefined, t)).toBe(false);
    expect(checkOperatorAuth(`bearer ${t}`, t)).toBe(false);
    expect(checkOperatorAuth(`Bearer ${t.slice(1)}`, t)).toBe(false);
  });
});

describe("mock model endpoint is loopback only (REQ-107 test support)", () => {
  it("accepts only http loopback overrides", () => {
    expect(geminiEndpoint({})).toMatch(/^https:\/\/generativelanguage\.googleapis\.com\//);
    expect(geminiEndpoint({ SIGNAL99_GEMINI_ENDPOINT: "http://127.0.0.1:9911/m" })).toBe("http://127.0.0.1:9911/m");
    expect(() => geminiEndpoint({ SIGNAL99_GEMINI_ENDPOINT: "https://evil.example/m" })).toThrow();
  });
});
