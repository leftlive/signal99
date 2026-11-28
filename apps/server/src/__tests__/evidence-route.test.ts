// Spec 04 REQ-82: evidence is scoped to its channel. Real Hono app, real files.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { evidenceLinkChannelOk, mountEvidence, resolveEvidence } from "../evidence-route.js";
import { ingestSignal } from "../signal-ingest.js";

let root: string;
let outside: string;
const app = new Hono();

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "evidence-")));
  outside = realpathSync(mkdtempSync(join(tmpdir(), "outside-")));
  writeFileSync(join(outside, "secret.html"), "SECRET");
  for (const [ch, duty] of [["chan-a", "duty-a"], ["chan-b", "duty-b"]]) {
    mkdirSync(join(root, ch!, duty!), { recursive: true });
    writeFileSync(join(root, ch!, duty!, "index.html"), `<p>${duty} of ${ch}</p>`);
    writeFileSync(join(root, ch!, duty!, "check-1.log"), `log ${duty}`);
    writeFileSync(join(root, ch!, duty!, ".hidden.html"), "hidden");
  }
  writeFileSync(join(root, "top.html"), "top");
  writeFileSync(join(root, "chan-a", "chan.html"), "chan level");
  symlinkSync(join(outside, "secret.html"), join(root, "chan-a", "duty-a", "link.html"));
  symlinkSync(join(root, "chan-b", "duty-b"), join(root, "chan-a", "duty-x"));
  mountEvidence(app, root);
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

const get = async (path: string) => {
  const r = await app.request(path);
  return { status: r.status, body: await r.text(), type: r.headers.get("content-type"), csp: r.headers.get("content-security-policy") };
};

describe("evidence route: channel isolation", () => {
  it("serves a duty under its own channel, with CSP and nosniff", async () => {
    const a = await get("/evidence/chan-a/duty-a/");
    expect(a.status).toBe(200);
    expect(a.body).toBe("<p>duty-a of chan-a</p>");
    expect(a.type).toContain("text/html");
    expect(a.csp).toContain("default-src 'none'");
    expect((await get("/evidence/chan-a/duty-a/check-1.log")).body).toBe("log duty-a");
    expect((await get("/evidence/chan-b/duty-b/index.html")).status).toBe(200);
  });

  it.each([
    "/evidence/chan-a/duty-b/",
    "/evidence/chan-b/duty-a/",
    "/evidence/chan-a/duty-b/check-1.log",
    "/evidence/chan-a/duty-x/", // symlink to chan-b's duty
  ])("does not serve another channel's duty: %s", async (path) => {
    expect((await get(path)).status).toBe(404);
  });

  it.each([
    "/evidence/",
    "/evidence",
    "/evidence/chan-a/",
    "/evidence/top.html",
    "/evidence/chan-a/chan.html",
    "/evidence/chan-a/duty-a/.hidden.html",
    "/evidence/chan-a/duty-a/link.html", // symlink escaping the duty dir
    "/evidence/chan-a/duty-a/%2e%2e%2f%2e%2e%2fchan-b%2fduty-b%2findex.html",
    "/evidence/chan-a/..%2fchan-b/duty-b/",
    "/evidence/..%2f..%2f/x/y",
    "/evidence/chan-a/duty-a/sub/index.html",
    "/evidence/chan-a/Duty-A/",
    "/evidence/chan%20a/duty-a/",
    "/evidence/chan-a/duty-a/index.js",
  ])("refuses %s", async (path) => {
    const r = await get(path);
    expect(r.status).toBe(404);
    expect(r.body).not.toContain("SECRET");
    expect(r.body).not.toContain("duty-b");
  });

  it("a literal ../ is normalized by the URL parser to chan-b's own path, so it needs chan-b's id anyway", async () => {
    // new URL() resolves dot segments before routing: this is the chan-b URL, not a bypass.
    expect(new URL("http://x/evidence/chan-a/duty-a/../../chan-b/duty-b/").pathname).toBe("/evidence/chan-b/duty-b/");
  });

  it("resolveEvidence rejects bad ids before touching the filesystem", () => {
    expect(resolveEvidence(root, "../chan-b", "duty-b", "")).toEqual({ ok: false });
    expect(resolveEvidence(root, "chan-a", "../chan-b", "")).toEqual({ ok: false });
    expect(resolveEvidence(root, "chan-a", "duty-a", "../../top.html")).toEqual({ ok: false });
  });
});

describe("signal links: a channel may only link its own evidence", () => {
  it("evidenceLinkChannelOk", () => {
    expect(evidenceLinkChannelOk("http://h/evidence/chan-a/duty-a/#ready", "chan-a")).toBe(true);
    expect(evidenceLinkChannelOk("http://h/evidence/chan-b/duty-b/#ready", "chan-a")).toBe(false);
    expect(evidenceLinkChannelOk("http://h/evidence/chan%2Da/duty-a/", "chan-a")).toBe(true);
    expect(evidenceLinkChannelOk("https://github.com/o/r/pull/1", "chan-a")).toBe(true);
  });

  it("POST /api/signal rejects a link into another channel's evidence with 400", async () => {
    const r = await ingestSignal("chan-a", {
      source: "kiro-operator",
      content: "X done - tests pass, review",
      link: "http://localhost:8799/evidence/chan-b/duty-b/#ready",
    });
    expect(r.status).toBe(400);
    const ok = await ingestSignal("chan-a", {
      source: "kiro-operator",
      content: "X done - tests pass, review",
      link: "http://localhost:8799/evidence/chan-a/duty-a/#ready",
    });
    expect(ok.status).toBe(202);
  });
});
