// Spec 05: check_page tool (REQ-94) and operator presence heartbeat (REQ-98).
// Both reuse the page_user webhook configuration: the channel API base is
// derived from SIGNAL99_WEBHOOK_URL (…/api/signal/<channel>).

import { z } from 'zod';
import { resolveOperatorToken } from './operator-token.js';
import { ConfigError } from './errors.js';
import { resolveWebhookUrl } from './config.js';

export function channelBase(webhookUrl: string): { origin: string; channel: string } {
  const u = new URL(webhookUrl);
  const m = /^(.*)\/api\/signal\/([A-Za-z0-9_-]{1,64})\/?$/.exec(u.pathname);
  if (!m) throw new ConfigError('signal99-mcp: SIGNAL99_WEBHOOK_URL must end with /api/signal/<channel> for check_page and presence.');
  return { origin: `${u.origin}${m[1]}`, channel: m[2]! };
}

export const checkPageInputSchema = z.object({
  signal_id: z.string().regex(/^(sig|sim)_[a-z0-9]+_\d+$/, 'signal_id must look like sig_<id>_<n>').optional(),
});

export const checkPageToolDefinition = {
  name: 'check_page',
  description:
    "Read the pager state on the server. With signal_id: that page's state (ringing, acked, resolved) and resolution. Without: the channel's pending pages and count. ACK only means the user saw it; it never means acceptance.",
  inputSchema: {
    type: 'object' as const,
    properties: {
      signal_id: { type: 'string', description: 'The signal_id returned by page_user. Optional.' },
    },
    required: [],
  },
};

type Fetch = typeof fetch;

export async function handleCheckPage(input: unknown, fetchFn: Fetch = fetch) {
  const parsed = checkPageInputSchema.safeParse(input ?? {});
  if (!parsed.success) {
    return { content: [{ type: 'text' as const, text: `Invalid check_page input: ${parsed.error.issues.map((i) => i.message).join('; ')}` }], isError: true };
  }
  let base: { origin: string; channel: string };
  try {
    base = channelBase(resolveWebhookUrl());
  } catch (err) {
    return { content: [{ type: 'text' as const, text: (err as Error).message }], isError: true };
  }
  const q = parsed.data.signal_id ? `?id=${encodeURIComponent(parsed.data.signal_id)}` : '';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const r = await fetchFn(`${base.origin}/api/pages/${base.channel}${q}`, { signal: ctrl.signal });
    const j = (await r.json()) as Record<string, unknown>;
    if (!r.ok) return { content: [{ type: 'text' as const, text: `check_page failed (HTTP ${r.status}): ${String(j.message ?? j.error ?? '')}` }], isError: true };
    const live = j.liveness as { pending: number } | undefined;
    const pages = (j.pages as Array<Record<string, unknown>> | undefined)?.filter((p) => p.state !== 'resolved');
    const out = j.page
      ? { channel: base.channel, page: j.page, pending: live?.pending }
      : { channel: base.channel, pending: live?.pending ?? pages?.length ?? 0, pages: pages ?? [] };
    return { content: [{ type: 'text' as const, text: JSON.stringify(out) }], isError: false };
  } catch (err) {
    const msg = (err as Error).name === 'AbortError' ? 'timed out after 5s' : (err as Error).message;
    return { content: [{ type: 'text' as const, text: `check_page: server unreachable (${msg})` }], isError: true };
  } finally {
    clearTimeout(timer);
  }
}

/** REQ-98a: read-only resolution with the shared file-boundary checks (never creates). */
export function readOperatorToken(env: Record<string, string | undefined> = process.env): string | null {
  const r = resolveOperatorToken(env, { create: false });
  return r.ok ? r.token : null;
}

/**
 * REQ-98: while this MCP process lives (= the operator's Kiro session), post
 * a presence heartbeat every intervalMs. Errors are logged to stderr only.
 */
export function startPresence(instance: string, intervalMs = 15_000, fetchFn: Fetch = fetch): () => void {
  let base: { origin: string; channel: string };
  try {
    base = channelBase(resolveWebhookUrl());
  } catch (err) {
    console.error(`signal99-mcp: presence disabled: ${(err as Error).message}`);
    return () => {};
  }
  let warned = false;
  const beat = () => {
    const token = readOperatorToken();
    if (!token) {
      if (!warned) {
        const r = resolveOperatorToken(process.env, { create: false });
        console.error(`signal99-mcp: presence skipped: ${r.ok ? 'no token' : r.reason}`);
      }
      warned = true;
      return;
    }
    fetchFn(`${base.origin}/api/presence/${base.channel}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ role: 'operator', instance }),
      signal: AbortSignal.timeout(5000),
    }).catch((e: Error) => console.error(`signal99-mcp: presence heartbeat failed: ${e.message}`));
  };
  beat();
  const t = setInterval(beat, intervalMs);
  t.unref?.();
  return () => clearInterval(t);
}
