// Spec 04: optional link + dedup_key on page_user, and spec 03 compatibility
// (REQ-74, REQ-77, REQ-78). Uses the real postToWebhook with a mocked fetch so
// the exact JSON on the wire is asserted.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { handlePageUser, pageUserToolDefinition } from '../page-user.js';
import { postToWebhook } from '../webhook.js';

const triage = {
  decision: 'PASS',
  urgency_code: '200',
  pager_text: 'FIX-SLUG DONE - TESTS PASS REVIEW',
  reason: 'Local rule: 200.',
  mode: 'local-fallback',
};

function mockFetch(body: Record<string, unknown>, status = 202) {
  const fn = vi.fn().mockResolvedValue(
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  );
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}

function sentBody(fn: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const init = fn.mock.calls[0]![1] as RequestInit;
  return JSON.parse(init.body as string) as Record<string, unknown>;
}

describe('page_user link + dedup_key (spec 04)', () => {
  beforeEach(() => {
    process.env.SIGNAL99_WEBHOOK_URL = 'http://localhost:8799/api/signal/test';
  });

  it('REQ-78: a summary-only call sends the spec 03 body and returns the spec 03 fields', async () => {
    const fn = mockFetch({ id: 'sig_1', channelId: 'test', queued: true, triage });
    const r = await handlePageUser({ summary: 'Build green' }, postToWebhook);
    expect(r.isError).toBe(false);
    expect(sentBody(fn)).toEqual({ source: 'mcp', content: 'Build green', sender: 'mcp:page_user' });
    const data = JSON.parse(r.content[0]!.text);
    expect(Object.keys(data).sort()).toEqual(
      ['channel', 'decision', 'mode', 'pager_text', 'reason', 'signal_id', 'urgency_code'].sort()
    );
  });

  it('REQ-74/77: forwards link and dedup_key, echoes link', async () => {
    const fn = mockFetch({ id: 'sig_2', channelId: 'test', queued: true, triage });
    const link = 'http://localhost:8799/evidence/d1/#ready';
    const r = await handlePageUser(
      { summary: 'FIX-SLUG done - tests pass, review', urgency_hint: '200', link, dedup_key: 'duty:d1:ready:abc' },
      postToWebhook
    );
    expect(r.isError).toBe(false);
    expect(sentBody(fn)).toMatchObject({ link, dedup_key: 'duty:d1:ready:abc', urgency_hint: '200' });
    const data = JSON.parse(r.content[0]!.text);
    expect(data.link).toBe(link);
    expect(data.pager_text).not.toContain('HTTP');
    expect(data).not.toHaveProperty('duplicate');
  });

  it('REQ-77: surfaces duplicate: true from the server', async () => {
    mockFetch({ id: 'sig_2', channelId: 'test', queued: false, duplicate: true, triage });
    const r = await handlePageUser({ summary: 'x', dedup_key: 'k1' }, postToWebhook);
    expect(JSON.parse(r.content[0]!.text).duplicate).toBe(true);
  });

  it.each(['javascript:alert(1)', 'file:///etc/passwd', 'not a url', 'http://x/' + 'a'.repeat(2100)])(
    'REQ-74: rejects link %s before any network call',
    async (link) => {
      const fn = mockFetch({});
      const r = await handlePageUser({ summary: 'x', link }, postToWebhook);
      expect(r.isError).toBe(true);
      expect(r.content[0]!.text).toContain('link');
      expect(fn).not.toHaveBeenCalled();
    }
  );

  it('REQ-77: rejects a malformed dedup_key before any network call', async () => {
    const fn = mockFetch({});
    const r = await handlePageUser({ summary: 'x', dedup_key: 'has space' }, postToWebhook);
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toContain('dedup_key');
    expect(fn).not.toHaveBeenCalled();
  });

  it('tool definition keeps summary as the only required field', () => {
    expect(pageUserToolDefinition.inputSchema.required).toEqual(['summary']);
    expect(Object.keys(pageUserToolDefinition.inputSchema.properties)).toEqual(
      expect.arrayContaining(['summary', 'urgency_hint', 'source', 'link', 'dedup_key'])
    );
  });
});
