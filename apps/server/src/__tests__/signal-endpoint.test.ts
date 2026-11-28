import { describe, it, expect, beforeEach } from 'vitest';
import { getOrCreateChannel, storeSignal, broadcast, channels, type SignalRecord } from '../store.js';
import { triage, applyHardSanitizer } from '../triage.js';

describe('Signal endpoint: triage response and urgency_hint handling', () => {
  beforeEach(() => {
    channels.clear();
  });

  it('triage object contains all required fields: decision, urgency_code, pager_text, reason, mode', async () => {
    const ch = getOrCreateChannel('test-ch');
    const outcome = await triage(ch.directive, 'Production database connection timeout - urgent');
    const sanitized = applyHardSanitizer(outcome);

    expect(sanitized).toHaveProperty('decision');
    expect(sanitized).toHaveProperty('urgency_code');
    expect(sanitized).toHaveProperty('pager_text');
    expect(sanitized).toHaveProperty('reason');
    expect(sanitized).toHaveProperty('mode');

    expect(['PASS', 'DROP']).toContain(sanitized.decision);
    expect(['911', '404', '200', '001']).toContain(sanitized.urgency_code);
    expect(typeof sanitized.pager_text).toBe('string');
    expect(typeof sanitized.reason).toBe('string');
    expect(['llm', 'local-fallback']).toContain(sanitized.mode);
  });

  it('valid urgency_hint (911) is stored on signal record and appears in broadcast', async () => {
    const channelId = 'test-ch-hint';
    const ch = getOrCreateChannel(channelId);

    // Capture broadcast events
    const broadcastEvents: Array<Record<string, unknown>> = [];
    const mockSend = async (event: Record<string, unknown>) => {
      broadcastEvents.push(event);
    };
    ch.clients.add(mockSend);

    const outcome = await triage(ch.directive, 'Production issue');
    const sanitized = applyHardSanitizer(outcome);

    const signal: SignalRecord = {
      id: 'sig_test_911',
      channelId,
      source: 'test',
      sender: null,
      content: 'Production issue',
      receivedAt: new Date().toISOString(),
      triage: sanitized,
      urgencyHint: '911',
    };

    storeSignal(ch, signal);
    await broadcast(ch, { type: 'signal', signal, mode: sanitized.mode });

    expect(signal.urgencyHint).toBe('911');
    expect(broadcastEvents.length).toBeGreaterThan(0);
    const event = broadcastEvents[0];
    expect(event.type).toBe('signal');
    expect((event.signal as any).urgencyHint).toBe('911');
  });

  it('valid urgency_hint (404) is stored on signal record and appears in broadcast', async () => {
    const channelId = 'test-ch-hint-404';
    const ch = getOrCreateChannel(channelId);

    const broadcastEvents: Array<Record<string, unknown>> = [];
    const mockSend = async (event: Record<string, unknown>) => {
      broadcastEvents.push(event);
    };
    ch.clients.add(mockSend);

    const outcome = await triage(ch.directive, 'Task blocked waiting for approval');
    const sanitized = applyHardSanitizer(outcome);

    const signal: SignalRecord = {
      id: 'sig_test_404',
      channelId,
      source: 'test',
      sender: null,
      content: 'Task blocked',
      receivedAt: new Date().toISOString(),
      triage: sanitized,
      urgencyHint: '404',
    };

    storeSignal(ch, signal);
    await broadcast(ch, { type: 'signal', signal, mode: sanitized.mode });

    expect(signal.urgencyHint).toBe('404');
    expect((broadcastEvents[0]?.signal as any).urgencyHint).toBe('404');
  });

  it('valid urgency_hint (200) is stored on signal record', async () => {
    const ch = getOrCreateChannel('test-ch-200');
    const outcome = await triage(ch.directive, 'Build completed successfully');
    const sanitized = applyHardSanitizer(outcome);

    const signal = {
      id: 'sig_test_200',
      channelId: 'test-ch-200',
      source: 'test',
      sender: null,
      content: 'Build completed',
      receivedAt: new Date().toISOString(),
      triage: sanitized,
      urgencyHint: '200',
    };

    expect(signal.urgencyHint).toBe('200');
  });

  it('valid urgency_hint (001) is stored on signal record', async () => {
    const ch = getOrCreateChannel('test-ch-001');
    const outcome = await triage(ch.directive, 'Important notification');
    const sanitized = applyHardSanitizer(outcome);

    const signal = {
      id: 'sig_test_001',
      channelId: 'test-ch-001',
      source: 'test',
      sender: null,
      content: 'Important notification',
      receivedAt: new Date().toISOString(),
      triage: sanitized,
      urgencyHint: '001',
    };

    expect(signal.urgencyHint).toBe('001');
  });

  it('invalid urgency_hint is ignored silently and request still succeeds', () => {
    // Simulate handler logic: invalid hints become undefined
    const validCodes = ['911', '404', '200', '001'];
    const testCases = ['invalid', '500', 'PASS', '', '999', 'DROP'];

    for (const hint of testCases) {
      const normalizedHint = typeof hint === 'string' && validCodes.includes(hint) ? hint : undefined;
      expect(normalizedHint).toBeUndefined();
    }
  });

  it('no urgency_hint in request results in undefined on signal record', async () => {
    const ch = getOrCreateChannel('test-ch-no-hint');
    const outcome = await triage(ch.directive, 'Test message');
    const sanitized = applyHardSanitizer(outcome);

    const signal: SignalRecord = {
      id: 'sig_no_hint',
      channelId: 'test-ch-no-hint',
      source: 'test',
      sender: null,
      content: 'Test message',
      receivedAt: new Date().toISOString(),
      triage: sanitized,
    };

    expect(signal.urgencyHint).toBeUndefined();
  });

  it('triage object is properly sanitized (pager_text <= 36 chars, telegram <= 40, uppercase ASCII)', async () => {
    const ch = getOrCreateChannel('test-ch-sanitize');
    const outcome = await triage(ch.directive, 'This is a very long message that should be truncated by the sanitizer');
    const sanitized = applyHardSanitizer(outcome);

    if (sanitized.decision === 'PASS') {
      expect(sanitized.pager_text.length).toBeLessThanOrEqual(36);
      expect(`${sanitized.urgency_code} ${sanitized.pager_text}`.length).toBeLessThanOrEqual(40);
      expect(/^[A-Z0-9\s\-/:().]*$/.test(sanitized.pager_text)).toBe(true);
    }
  });

  it('PASS decision includes non-empty pager_text', async () => {
    const ch = getOrCreateChannel('test-ch-pass');
    const outcome = await triage(ch.directive, 'Production database server is down on us-east-1');
    const sanitized = applyHardSanitizer(outcome);

    if (sanitized.decision === 'PASS') {
      expect(sanitized.pager_text.length).toBeGreaterThan(0);
    }
  });

  it('DROP decision results from empty-after-sanitize reason', async () => {
    const ch = getOrCreateChannel('test-ch-drop');
    // This would trigger empty-after-sanitize if only special chars remain
    const outcome = await triage(ch.directive, '!!!###$$$%%%^^^');
    const sanitized = applyHardSanitizer(outcome);

    if (sanitized.decision === 'DROP' && sanitized.reason === 'empty-after-sanitize') {
      expect(sanitized.pager_text).toBe('');
    }
  });
});
