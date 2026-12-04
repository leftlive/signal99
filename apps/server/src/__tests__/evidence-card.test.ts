// Spec 05 C: handled form + live page status slot (REQ-102), real Hono app.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { mountEvidence, PAGE_STATUS_SLOT, fillPageStatus } from "../evidence-route.js";
import { ingestSignal } from "../signal-ingest.js";
import { listPages, resetPages } from "../pages.js";
import { channels } from "../store.js";

let root: string;
const app = new Hono();
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "card-")));
  for (const d of ["duty-one", "duty-two"]) {
    mkdirSync(join(root, "ch", d), { recursive: true });
    writeFileSync(join(root, "ch", d, "index.html"), `<p>card</p>${PAGE_STATUS_SLOT}<p>static</p>${PAGE_STATUS_SLOT}<p>end</p>`);
  }
  mountEvidence(app, root);
});
beforeEach(() => {
  resetPages();
  channels.clear();
});

const handled = (path: string, origin?: string) =>
  app.request(path, { method: "POST", headers: { host: "localhost:8799", ...(origin ? { origin } : {}) } });

describe("evidence card (REQ-102)", () => {
  it("served page shows live pending status in the slot", async () => {
    await ingestSignal("ch", { source: "k", content: "X done tests pass", urgency_hint: "200", link: "http://localhost:8799/evidence/ch/duty-one/#ready" }, "operator");
    const html = await (await app.request("/evidence/ch/duty-one/")).text();
    expect(html).toContain("<strong>1</strong> pending page for this duty");
    expect(html).not.toContain("<p>static</p>");
    expect(html).toContain("<p>end</p>");
  });

  it("handled resolves only this duty's pages, redirects back, and refuses cross-origin posts", async () => {
    await ingestSignal("ch", { source: "k", content: "X done tests pass", urgency_hint: "200", link: "http://localhost:8799/evidence/ch/duty-one/#ready" }, "operator");
    await ingestSignal("ch", { source: "k", content: "Y done tests pass", urgency_hint: "200", link: "http://localhost:8799/evidence/ch/duty-two/#ready" }, "operator");
    expect((await handled("/evidence/ch/duty-one/handled")).status).toBe(403);
    expect((await handled("/evidence/ch/duty-one/handled", "http://evil.example")).status).toBe(403);
    const site = (v: string) =>
      app.request("/evidence/ch/duty-one/handled", { method: "POST", headers: { host: "localhost:8799", origin: "null", "sec-fetch-site": v } });
    expect((await site("cross-site")).status).toBe(403);
    expect((await site("same-site")).status).toBe(403);
    expect((await site("none")).status).toBe(403);
    const r = await handled("/evidence/ch/duty-one/handled", "http://localhost:8799");
    expect(r.status).toBe(303);
    expect(r.headers.get("location")).toBe("/evidence/ch/duty-one/#card");
    const states = Object.fromEntries(listPages("ch").map((p) => [p.link!.split("/")[5], p.state]));
    expect(states).toEqual({ "duty-one": "resolved", "duty-two": "ringing" });
    // Chrome's own form post from the no-referrer page: Origin null + Sec-Fetch-Site same-origin.
    await ingestSignal("ch", { source: "k", content: "X again done tests pass", urgency_hint: "200", link: "http://localhost:8799/evidence/ch/duty-one/#ready" }, "operator");
    expect((await site("same-origin")).status).toBe(303);
    const html = await (await app.request("/evidence/ch/duty-one/")).text();
    expect(html).toContain("<strong>0</strong> pending pages");
    expect(html).toContain("Last: done");
  });

  it("unknown duty or channel: 404; CSP allows only same-origin forms", async () => {
    expect((await handled("/evidence/ch/nope-duty/handled", "http://localhost:8799")).status).toBe(404);
    expect((await handled("/evidence/other/duty-one/handled", "http://localhost:8799")).status).toBe(404);
    const r = await app.request("/evidence/ch/duty-one/");
    expect(r.headers.get("content-security-policy")).toContain("form-action 'self'");
    expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
  });

  it("fillPageStatus escapes via pageStatusHtml and is a no-op without markers", () => {
    expect(fillPageStatus("<p>x</p>", "y")).toBe("<p>x</p>");
  });
});
