// Item #23: /pager is the shared 320x220 receiver. The built SPA decides
// the view from location.pathname, so the server returns index.html here.
// serveStatic only maps real files, so this route must be mounted before it.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";

export function mountPagerRoute(app: Hono, webDist: string): void {
  const file = join(webDist, "index.html");
  app.get("/pager", (c) => {
    if (!existsSync(file)) return c.json({ error: "receiver-not-built" }, 404);
    c.header("Cache-Control", "no-store");
    // Only the console (same origin) may frame the receiver: its ACK/LOG keys
    // must not be clickjackable from another site. WKWebView loads it top-level.
    c.header("Content-Security-Policy", "frame-ancestors 'self'");
    c.header("X-Content-Type-Options", "nosniff");
    // The Mac shell loads /pager only when this marker is present, so an
    // unrelated service on the configured port is never treated as the receiver.
    c.header("X-Signal99-Receiver", "1");
    return c.html(readFileSync(file, "utf8"));
  });
}
