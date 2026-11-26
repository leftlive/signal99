import { describe, it, expect } from 'vitest';
import { sanitizePagerText, PAGER_MAX_LEN } from '../sanitizer.js';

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

  it('passes through 40-char string unchanged', () => {
    const forty = 'ABCDEFGHIJ'.repeat(4);
    const r = sanitizePagerText(forty);
    expect(r).toEqual({ ok: true, text: forty });
  });

  it('truncates at last space within 40 chars', () => {
    const input = 'A'.repeat(38) + ' ' + 'B'.repeat(10);
    const r = sanitizePagerText(input);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.text).toBe('A'.repeat(38));
  });

  it('hard-cuts at 40 when no space in range', () => {
    const r = sanitizePagerText('A'.repeat(50));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.text).toBe('A'.repeat(40));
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
      expect(r.text.length).toBeLessThanOrEqual(PAGER_MAX_LEN);
    }
  });
});