import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { mountShowcaseRoute } from "../showcase-route.js";

let dist: string;
beforeAll(() => {
  dist = mkdtempSync(join(tmpdir(), "webdist-showcase-"));
  writeFileSync(join(dist, "index.html"), "<!doctype html><div id=root></div>");
});
afterAll(() => rmSync(dist, { recursive: true, force: true }));

describe("/showcase route", () => {
  it("serves index.html for /showcase and /showcase/ with query params", async () => {
    const app = new Hono();
    mountShowcaseRoute(app, dist);
    for (const path of ["/showcase", "/showcase/", "/showcase?channel=judge-abc123"]) {
      const r = await app.request(path);
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toContain("text/html");
      expect(r.headers.get("cache-control")).toBe("no-store");
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("x-signal99-receiver")).toBeNull();
      expect(await r.text()).toContain("id=root");
    }
  });

  it("returns 404 when the web app is not built", async () => {
    const app = new Hono();
    mountShowcaseRoute(app, join(dist, "missing"));
    const r = await app.request("/showcase");
    expect(r.status).toBe(404);
  });
});
