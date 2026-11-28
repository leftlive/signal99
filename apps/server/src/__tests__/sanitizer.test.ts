import { describe, it, expect } from 'vitest';
import { sanitizePagerText, PAGER_MAX_LEN, TELEGRAM_MAX_LEN, formatTelegram } from '../sanitizer.js';

describe('sanitizePagerText', () => {
  it('uppercases lowercase input', () => {
    const r = sanitizePagerText('hello world');
    expect(r).toEqual({ ok: true, text: 'HELLO WORLD' });
  });

  it('strips disallowed chars', () => {
    const r = sanitizePagerText('error "504" & fail');
    expect(r).toEqual({ ok: true, text: 'ERROR 504 FAIL' });
  });

  it('preserves allowed special chars - / : ( ) .', () => {
    const r = sanitizePagerText('prod/api (timeout): 504 - alert');
    expect(r).toEqual({ ok: true, text: 'PROD/API (TIMEOUT): 504 - ALERT' });
  });

  it('collapses multiple spaces', () => {
    const r = sanitizePagerText('too   many   spaces');
    expect(r).toEqual({ ok: true, text: 'TOO MANY SPACES' });
  });

  it('trims surrounding whitespace', () => {
    const r = sanitizePagerText('  padded  ');
    expect(r).toEqual({ ok: true, text: 'PADDED' });
  });

  it('limits: telegram 40 total, text 36', () => {
    expect(TELEGRAM_MAX_LEN).toBe(40);
    expect(PAGER_MAX_LEN).toBe(36);
  });

  it('passes through a 36-char string unchanged', () => {
    const t = 'ABCDEFGHIJ'.repeat(3) + 'ABCDEF';
    expect(t).toHaveLength(36);
    expect(sanitizePagerText(t)).toEqual({ ok: true, text: t });
  });

  it('a 37-char word is hard-cut to 36', () => {
    const r = sanitizePagerText('A'.repeat(37));
    expect(r).toEqual({ ok: true, text: 'A'.repeat(36) });
  });

  it('truncates at last space within 36 chars', () => {
    const input = 'A'.repeat(34) + ' ' + 'B'.repeat(10);
    const r = sanitizePagerText(input);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.text).toBe('A'.repeat(34));
  });

  it('hard-cuts at 36 when no space in range', () => {
    const r = sanitizePagerText('A'.repeat(50));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.text).toBe('A'.repeat(36));
  });

  it.each(['911', '404', '200', '001'])('displayed telegram for %s is 5–40 chars for any input', (code) => {
    const inputs = ['x', 'a b', 'A'.repeat(36), 'A'.repeat(37), 'A'.repeat(500), 'word '.repeat(30), 'Ünïcödé 💥 ' + 'B'.repeat(60)];
    for (const input of inputs) {
      const r = sanitizePagerText(input);
      if (!r.ok) continue;
      const shown = formatTelegram(code, r.text);
      expect(shown.length).toBeGreaterThanOrEqual(5);
      expect(shown.length).toBeLessThanOrEqual(40);
      expect(shown.startsWith(code + ' ')).toBe(true);
    }
    const max = sanitizePagerText('A'.repeat(99));
    expect(max.ok).toBe(true);
    if (max.ok) expect(formatTelegram(code, max.text)).toHaveLength(40);
    expect(formatTelegram(code, 'X')).toHaveLength(5);
  });

  it('returns DROP for empty string', () => {
    expect(sanitizePagerText('')).toEqual({ ok: false, reason: 'empty-after-sanitize' });
  });

  it('returns DROP when only disallowed chars remain', () => {
    expect(sanitizePagerText('@#$%^*')).toEqual({ ok: false, reason: 'empty-after-sanitize' });
  });

  it('returns DROP when only whitespace remains', () => {
    expect(sanitizePagerText('   ')).toEqual({ ok: false, reason: 'empty-after-sanitize' });
  });

  it('real example: Stripe webhook 504', () => {
    const r = sanitizePagerText('Stripe webhook 504 timeout on prod checkout');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.text).toBe('STRIPE WEBHOOK 504 TIMEOUT ON PROD');
      expect(formatTelegram('911', r.text).length).toBeLessThanOrEqual(TELEGRAM_MAX_LEN);
      expect(r.text.length).toBeLessThanOrEqual(PAGER_MAX_LEN);
    }
  });
});