// Spec 05 REQ-94 / REQ-98 (mocked fetch).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { channelBase, handleCheckPage, startPresence } from '../check-page.js';

const resp = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('check_page', () => {
  beforeEach(() => {
    process.env.SIGNAL99_WEBHOOK_URL = 'http://localhost:8799/api/signal/duty';
  });

  it('derives the channel API base from the webhook URL', () => {
    expect(channelBase('http://h:1/api/signal/duty')).toEqual({ origin: 'http://h:1', channel: 'duty' });
    expect(channelBase('https://h/p/api/signal/c-1/')).toEqual({ origin: 'https://h/p', channel: 'c-1' });
    expect(() => channelBase('http://h/other')).toThrow(/api\/signal/);
  });

  it('one page by id', async () => {
    const f = vi.fn().mockResolvedValue(resp({ page: { signalId: 'sig_a_1', state: 'acked' }, liveness: { pending: 1 } }));
    const r = await handleCheckPage({ signal_id: 'sig_a_1' }, f as unknown as typeof fetch);
    expect(f.mock.calls[0]![0]).toBe('http://localhost:8799/api/pages/duty?id=sig_a_1');
    expect(JSON.parse(r.content[0]!.text)).toEqual({ channel: 'duty', page: { signalId: 'sig_a_1', state: 'acked' }, pending: 1 });
  });

  it('pending list without id excludes resolved', async () => {
    const f = vi.fn().mockResolvedValue(
      resp({ pages: [{ signalId: 'sig_a_1', state: 'ringing' }, { signalId: 'sig_a_2', state: 'resolved' }], liveness: { pending: 1 } }),
    );
    const j = JSON.parse((await handleCheckPage({}, f as unknown as typeof fetch)).content[0]!.text);
    expect(j.pending).toBe(1);
    expect(j.pages.map((p: { signalId: string }) => p.signalId)).toEqual(['sig_a_1']);
  });

  it('errors: bad id (no network), 404, unreachable', async () => {
    const f = vi.fn();
    expect((await handleCheckPage({ signal_id: '../x' }, f as unknown as typeof fetch)).isError).toBe(true);
    expect(f).not.toHaveBeenCalled();
    const g = vi.fn().mockResolvedValue(resp({ error: 'not_found', message: 'no such page' }, 404));
    expect((await handleCheckPage({ signal_id: 'sig_a_9' }, g as unknown as typeof fetch)).content[0]!.text).toMatch(/HTTP 404/);
    const h = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    expect((await handleCheckPage({}, h as unknown as typeof fetch)).content[0]!.text).toMatch(/unreachable/);
  });
});

describe('presence heartbeat', () => {
  it('posts role=operator immediately and on an interval, with the operator token', async () => {
    process.env.SIGNAL99_WEBHOOK_URL = 'http://localhost:8799/api/signal/duty';
    process.env.SIGNAL99_OPERATOR_TOKEN = 'o'.repeat(40);
    vi.useFakeTimers();
    const f = vi.fn().mockResolvedValue(resp({}));
    const stop = startPresence('op-1', 1000, f as unknown as typeof fetch);
    vi.advanceTimersByTime(2500);
    stop();
    vi.useRealTimers();
    expect(f).toHaveBeenCalledTimes(3);
    expect(f.mock.calls[0]![0]).toBe('http://localhost:8799/api/presence/duty');
    expect(JSON.parse((f.mock.calls[0]![1] as RequestInit).body as string)).toEqual({ role: 'operator', instance: 'op-1' });
    expect(((f.mock.calls[0]![1] as RequestInit).headers as Record<string, string>).Authorization).toBe(`Bearer ${'o'.repeat(40)}`);
    delete process.env.SIGNAL99_OPERATOR_TOKEN;
  });

  it('skips the beat (no request) when no operator token is available', () => {
    process.env.SIGNAL99_WEBHOOK_URL = 'http://localhost:8799/api/signal/duty';
    process.env.SIGNAL99_OPERATOR_TOKEN_FILE = '/nonexistent/operator.token';
    const f = vi.fn();
    const stop = startPresence('op-1', 1000, f as unknown as typeof fetch);
    stop();
    expect(f).not.toHaveBeenCalled();
    delete process.env.SIGNAL99_OPERATOR_TOKEN_FILE;
  });
});
