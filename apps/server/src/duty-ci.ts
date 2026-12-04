import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getConnInfo } from "@hono/node-server/conninfo";
import { bodyLimit } from "hono/body-limit";
import type { Hono } from "hono";
import { checkOperatorAuth } from "./operator-auth.js";
import { ingestSignal } from "./signal-ingest.js";

const outcomes = {
  failed: "A CI run failed. Deployment or production impact is unconfirmed.",
  blocked: "A CI run is blocked and requires a human decision.",
  deployed: "CI reports a verified deployment milestone.",
} as const;

export function mountDutyCi(app: Hono, root: string, channel: string, port: number | (() => number), paused: () => boolean) {
  const portNow = () => (typeof port === "function" ? port() : port);
  const route = "/local/duty-ci/:source";
  app.use(route, async (c, next) => {
    const source = c.req.param("source");
    if (getConnInfo(c).remote.address !== "127.0.0.1" || c.req.header("host") !== "127.0.0.1:" + portNow() ||
        !/^[a-z0-9][a-z0-9-]{0,47}$/.test(source)) return c.json({ error: "unauthorized" }, 401);
    try {
      const grant = JSON.parse(readFileSync(join(root, "ci-" + source + ".json"), "utf8"));
      if (grant.channel !== channel || !checkOperatorAuth(c.req.header("authorization"), grant.secret)) {
        return c.json({ error: "unauthorized" }, 401);
      }
    } catch { return c.json({ error: "unauthorized" }, 401); }
    await next();
  });
  app.get(route, (c) => c.json({ ready: true, source: c.req.param("source") }));
  app.post(route, bodyLimit({ maxSize: 500 }), async (c) => {
    const source = c.req.param("source");
    const body = await c.req.json().catch(() => null);
    if (typeof body?.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(body.id) ||
        typeof body.outcome !== "string" || !Object.hasOwn(outcomes, body.outcome) || Object.keys(body).length !== 2) {
      return c.json({ error: "invalid_event" }, 400);
    }
    if (paused()) return c.json({ accepted: false, paused: true }, 202);
    const key = createHash("sha256").update(source + "\0" + body.id + "\0" + body.outcome).digest("hex");
    const result = await ingestSignal(channel, {
      source, content: outcomes[body.outcome as keyof typeof outcomes], dedup_key: "ci:" + key,
    }, "ci");
    return c.json(result.body, result.status);
  });
}
