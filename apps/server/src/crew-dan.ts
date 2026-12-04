import type { Hono } from "hono";
import { CHANNEL_ID_RE } from "./evidence-route.js";

// The webhook address Dead-Line Dan hands out. The route sits under /api/crew/*,
// which crew-delivery.ts guards with the connection token.

/** The webhook addresses Dan hands to the user. The Crew app origin survives a backend restart. */
export function webhookInfo(channel: string, port: number, env: NodeJS.ProcessEnv = process.env) {
  let appOrigin: string | null = null;
  try {
    const gateway = env.KIROCREW_GATEWAY_ORIGIN ? new URL(env.KIROCREW_GATEWAY_ORIGIN) : null;
    if (gateway && /^127\.0\.0\.1$|^localhost$/.test(gateway.hostname) && gateway.port) {
      appOrigin = `${gateway.protocol}//signal99.apps.localhost:${gateway.port}`;
    }
  } catch { /* leave null */ }
  const path = `/api/signal/${channel}`;
  const url = `${appOrigin ?? `http://127.0.0.1:${port}`}${path}`;
  const curl = [
    `curl -fsS -X POST '${url}' \\`,
    `  -H 'Content-Type: application/json' \\`,
    `  -d '{"source":"my-script","content":"Nightly backup failed on db-1","dedup_key":"backup-2026-01-01"}'`,
  ].join("\n");
  const githubActions = [
    "- name: Tell SIGNAL-99 when the build breaks",
    "  if: failure()",
    "  run: |",
    `    curl -fsS -X POST "$SIGNAL99_WEBHOOK_URL" -H 'Content-Type: application/json' \\`,
    `      -d "{\\"source\\":\\"ci\\",\\"content\\":\\"Build failed on $GITHUB_REPOSITORY $GITHUB_REF_NAME\\",\\"dedup_key\\":\\"ci-$GITHUB_RUN_ID\\"}"`,
  ].join("\n");
  return {
    channel,
    url,
    directUrl: `http://127.0.0.1:${port}${path}`,
    stable: appOrigin !== null,
    reach: "This address answers only on this machine. A hosted CI runner cannot reach it; use a self-hosted runner, a local script or a tunnel you control.",
    body: { source: "required, a short label", content: "required, 1-4096 chars", urgency_hint: "optional 911|404|200|001, advisory", dedup_key: "optional, makes retries return the original signal" },
    curl,
    githubActions,
    note: "Events sent here go through the same triage as everything else. The shift rules decide what pages.",
  };
}

export function mountCrewDan(app: Hono, getPort: () => number): void {
  app.get("/api/crew/webhook/:channelId", (c) => {
    const channel = c.req.param("channelId");
    if (!CHANNEL_ID_RE.test(channel)) return c.json({ error: "bad_channel" }, 400);
    return c.json(webhookInfo(channel, getPort()));
  });
}
