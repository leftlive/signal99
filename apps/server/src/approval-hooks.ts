import { createHmac, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getConnInfo } from "@hono/node-server/conninfo";
import { checkOperatorAuth } from "./operator-auth.js";
import { ingestSignal } from "./signal-ingest.js";

const messages = { codex: "CODEX NEEDS APPROVAL", claude: "CLAUDE NEEDS APPROVAL" } as const;
const route = "/local/approval/:channel/:source";
type Receipt = { key: string; at: number; id: string; duplicate: boolean };

// Only the managed loopback launcher supplies this route's instance parameters.
export function mountApprovalHooks(app: Hono, root: string, channel: string, nonce: string, port: number | (() => number),
  watch?: { paused: () => boolean; approval: () => void }) {
  const recent = new Map<string, { at: number; key: string }>();
  app.use(route, async (c, next) => {
    const expectedPort = typeof port === "function" ? port() : port;
    if (getConnInfo(c).remote.address !== "127.0.0.1" ||
        c.req.header("host") !== `127.0.0.1:${expectedPort}`) return c.json({ error: "loopback_required" }, 403);
    const source = c.req.param("source");
    if (c.req.param("channel") !== channel || (source !== "codex" && source !== "claude")) {
      return c.json({ error: "unauthorized" }, 401);
    }
    try {
      const grant = JSON.parse(readFileSync(join(root, `approval-${source}.json`), "utf8"));
      const token = createHmac("sha256", grant.secret).update(nonce).digest("hex");
      if (grant.channel !== channel || !checkOperatorAuth(c.req.header("authorization"), token)) {
        return c.json({ error: "unauthorized" }, 401);
      }
    } catch {
      return c.json({ error: "unauthorized" }, 401);
    }
    await next();
  });
  app.get(route, (c) => c.json({ event: "PermissionRequest" }));
  app.post(route, bodyLimit({ maxSize: 512 }), async (c) => {
    const source = c.req.param("source") as keyof typeof messages;
    const body = await c.req.json().catch(() => null);
    if (body?.event !== "PermissionRequest" || typeof body.key !== "string" ||
        !/^[a-f0-9]{64}$/.test(body.key) || typeof body.fallback !== "boolean" ||
        Object.keys(body).length !== 3) return c.json({ error: "invalid_event" }, 400);
    if (watch?.paused()) return c.json({ paused: true }, 202);

    const now = Date.now();
    let key = `ext:${source}:${body.key}`;
    if (body.fallback) {
      for (const [candidate, value] of recent) if (now - value.at >= 2500) recent.delete(candidate);
      const entry = recent.get(key);
      if (entry) key = entry.key;
      else {
        if (recent.size >= 512) return c.json({ error: "rate_limited" }, 429);
        const unique = `${key}:${randomUUID()}`;
        recent.set(key, { at: now, key: unique });
        key = unique;
      }
    }
    const path = join(root, `approval-${source}-receipt.json`);
    let history: Receipt[] = [];
    try { history = JSON.parse(readFileSync(path, "utf8")); } catch { /* no receipt yet */ }
    const previous = history.find((receipt) => receipt.key === key);
    const result = previous ? null : await ingestSignal(channel, {
      source, content: messages[source], urgency_hint: "404", dedup_key: key,
    }, "approval");
    if (result && result.status !== 202) return c.json(result.body, result.status);
    if (result && !result.body.duplicate) watch?.approval();

    // Read again after broadcast so independent concurrent events retain their receipts.
    try { history = JSON.parse(readFileSync(path, "utf8")); } catch { /* first receipt */ }
    const receipt = { key, at: now, id: previous?.id ?? result!.body.id,
      duplicate: Boolean(previous || result?.body.duplicate) };
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify([receipt, ...history.filter((item) => item.key !== key)].slice(0, 128)), { mode: 0o600 });
    renameSync(tmp, path);
    return c.json({ id: receipt.id, duplicate: receipt.duplicate }, 202);
  });
}
