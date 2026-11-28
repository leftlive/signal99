// Item #23: /pager returns the SPA document with a framing guard.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { mountPagerRoute } from "../pager-route.js";

let dist: string;
beforeAll(() => {
  dist = mkdtempSync(join(tmpdir(), "webdist-"));
  writeFileSync(join(dist, "index.html"), "<div id=root></div>");
});
afterAll(() => rmSync(dist, { recursive: true, force: true }));

describe("/pager route", () => {
  it("serves index.html with query params, no-store and frame-ancestors self", async () => {
    const app = new Hono();
    mountPagerRoute(app, dist);
    const r = await app.request("/pager?ch=duty&embed=1");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/html");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("content-security-policy")).toBe("frame-ancestors 'self'");
    expect(r.headers.get("x-signal99-receiver")).toBe("1");
    expect(await r.text()).toContain('id=root');
  });

  it("is 404 when the web app is not built, so the Mac shell falls back to its placeholder", async () => {
    const app = new Hono();
    mountPagerRoute(app, join(dist, "missing"));
    const r = await app.request("/pager?ch=demo");
    expect(r.status).toBe(404);
  });
});
