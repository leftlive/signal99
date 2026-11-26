import { describe, it, expect, beforeEach, vi } from 'vitest';
import { handlePageUser, PageUserInput, TriageOutcome } from '../page-user.js';
import { postToWebhook } from '../webhook.js';

// Mock fetch globally for all tests
global.fetch = vi.fn();

describe('page-user handler', () => {
  beforeEach(() => {
    // Set test webhook URL so config resolution succeeds
    process.env.SIGNAL99_WEBHOOK_URL = 'http://localhost:8787/api/signal/test';
    vi.clearAllMocks();
  });

  describe('validation errors', () => {
    it('returns error when summary is empty', async () => {
      const result = await handlePageUser(
        { summary: '', urgency_hint: '911' },
        postToWebhook
      );

      expect(result.isError).toBe(true);
      expect(result.content[0].type).toBe('text');
      expect(result.content[0].text).toContain('summary');
      expect(result.content[0].text).toContain('must be non-empty');
    });

    it('returns error when summary is missing', async () => {
      const result = await handlePageUser(
        { urgency_hint: '911' },
        postToWebhook
      );

      expect(result.isError).toBe(true);
      expect(result.content[0].type).toBe('text');
      expect(result.content[0].text).toContain('summary');
    });

    it('returns error naming the field when urgency_hint is invalid', async () => {
      const result = await handlePageUser(
        { summary: 'Test alert', urgency_hint: 'invalid' },
        postToWebhook
      );

      expect(result.isError).toBe(true);
      const text = result.content[0].text;
      expect(text).toContain('urgency_hint');
      expect(text).toContain('911');
      expect(text).toContain('404');
      expect(text).toContain('200');
      expect(text).toContain('001');
    });

    it('returns error naming all four valid codes for bad urgency_hint', async () => {
      const result = await handlePageUser(
        { summary: 'Test', urgency_hint: '999' as any },
        postToWebhook
      );

      expect(result.isError).toBe(true);
      const text = result.content[0].text;
      expect(text).toMatch(/911.*404.*200.*001/);
    });
  });

  describe('HTTP 202 success', () => {
    it('maps 202 response to tool result with hint_agrees true when hint matches', async () => {
      const triage: TriageOutcome = {
        decision: 'PASS',
        urgency_code: '911',
        pager_text: 'STRIPE PAYMENT 504 TIMEOUT - PROD',
        reason: 'Local rule: 911.',
        mode: 'local-fallback',
      };

      const mockPostToWebhook = vi.fn().mockResolvedValueOnce({
        signalId: 'sig_abc123',
        channel: 'test',
        triage,
      });

      const result = await handlePageUser(
        {
          summary: 'Stripe payment 504 timeout - prod checkout down',
          urgency_hint: '911',
          source: 'kiro-agent',
        },
        mockPostToWebhook
      );

      expect(result.isError).toBe(false);
      const data = JSON.parse(result.content[0].text);

      expect(data.decision).toBe('PASS');
      expect(data.urgency_code).toBe('911');
      expect(data.pager_text).toBe('STRIPE PAYMENT 504 TIMEOUT - PROD');
      expect(data.reason).toBe('Local rule: 911.');
      expect(data.mode).toBe('local-fallback');
      expect(data.signal_id).toBe('sig_abc123');
      expect(data.channel).toBe('test');
      expect(data.hint).toBe('911');
      expect(data.hint_agrees).toBe(true);
    });

    it('maps 202 response to tool result with hint_agrees false when hint differs', async () => {
      const triage: TriageOutcome = {
        decision: 'PASS',
        urgency_code: '911',
        pager_text: 'STRIPE PAYMENT 504 TIMEOUT - PROD',
        reason: 'Local rule: 911.',
        mode: 'local-fallback',
      };

      const mockPostToWebhook = vi.fn().mockResolvedValueOnce({
        signalId: 'sig_def456',
        channel: 'test',
        triage,
      });

      const result = await handlePageUser(
        {
          summary: 'Stripe payment 504 timeout - prod checkout down',
          urgency_hint: '404',
          source: 'kiro-agent',
        },
        mockPostToWebhook
      );

      expect(result.isError).toBe(false);
      const data = JSON.parse(result.content[0].text);

      expect(data.decision).toBe('PASS');
      expect(data.urgency_code).toBe('911');
      expect(data.hint).toBe('404');
      expect(data.hint_agrees).toBe(false);
    });

    it('omits hint and hint_agrees when no hint was provided', async () => {
      const triage: TriageOutcome = {
        decision: 'PASS',
        urgency_code: '911',
        pager_text: 'STRIPE PAYMENT 504 TIMEOUT - PROD',
        reason: 'Local rule: 911.',
        mode: 'local-fallback',
      };

      const mockPostToWebhook = vi.fn().mockResolvedValueOnce({
        signalId: 'sig_ghi789',
        channel: 'test',
        triage,
      });

      const result = await handlePageUser(
        {
          summary: 'Stripe payment 504 timeout - prod checkout down',
          source: 'kiro-agent',
        },
        mockPostToWebhook
      );

      expect(result.isError).toBe(false);
      const data = JSON.parse(result.content[0].text);

      expect(data.decision).toBe('PASS');
      expect(data.urgency_code).toBe('911');
      expect(data.hint).toBeUndefined();
      expect(data.hint_agrees).toBeUndefined();
    });

    it('handles DROP decision in 202 response', async () => {
      const triage: TriageOutcome = {
        decision: 'DROP',
        urgency_code: '001',
        pager_text: '',
        reason: 'Chit-chat, non-urgent',
        mode: 'llm',
      };

      const mockPostToWebhook = vi.fn().mockResolvedValueOnce({
        signalId: 'sig_jkl012',
        channel: 'test',
        triage,
      });

      const result = await handlePageUser(
        {
          summary: 'Hey, want to grab lunch?',
          source: 'teammate',
        },
        mockPostToWebhook
      );

      expect(result.isError).toBe(false);
      const data = JSON.parse(result.content[0].text);

      expect(data.decision).toBe('DROP');
      expect(data.urgency_code).toBe('001');
    });
  });

  describe('HTTP 429 rate limit', () => {
    it('returns rate-limit error with retry seconds from response body', async () => {
      const mockPostToWebhook = vi.fn().mockRejectedValueOnce(
        new Error('Webhook rate-limited (429). Retry after 30s. Page was not sent.')
      );

      const result = await handlePageUser(
        {
          summary: 'Test alert',
          source: 'test',
        },
        mockPostToWebhook
      );

      expect(result.isError).toBe(true);
      const text = result.content[0].text;
      expect(text).toContain('rate-limited');
      expect(text).toContain('429');
      expect(text).toContain('30s');
      expect(text).toContain('Page was not sent');
    });

    it('returns rate-limit error with default 60s when header missing', async () => {
      const mockPostToWebhook = vi.fn().mockRejectedValueOnce(
        new Error('Webhook rate-limited (429). Retry after 60s. Page was not sent.')
      );

      const result = await handlePageUser(
        {
          summary: 'Test alert',
        },
        mockPostToWebhook
      );

      expect(result.isError).toBe(true);
      const text = result.content[0].text;
      expect(text).toContain('429');
      expect(text).toContain('60s');
    });
  });

  describe('fetch unreachable', () => {
    it('returns unreachable error when fetch throws', async () => {
      const mockPostToWebhook = vi.fn().mockRejectedValueOnce(
        new Error('Webhook unreachable: connect ECONNREFUSED 127.0.0.1:8787. Page was not sent.')
      );

      const result = await handlePageUser(
        {
          summary: 'Test alert',
        },
        mockPostToWebhook
      );

      expect(result.isError).toBe(true);
      const text = result.content[0].text;
      expect(text).toContain('unreachable');
      expect(text).toContain('Page was not sent');
    });

    it('includes error details from fetch exception', async () => {
      const mockPostToWebhook = vi.fn().mockRejectedValueOnce(
        new Error('Webhook unreachable: getaddrinfo ENOTFOUND example.com. Page was not sent.')
      );

      const result = await handlePageUser(
        {
          summary: 'Test alert',
        },
        mockPostToWebhook
      );

      expect(result.isError).toBe(true);
      const text = result.content[0].text;
      expect(text).toContain('unreachable');
      expect(text).toContain('ENOTFOUND');
    });
  });

  describe('timeout', () => {
    it('returns timeout error when fetch exceeds 5s', async () => {
      const mockPostToWebhook = vi.fn().mockRejectedValueOnce(
        new Error('Webhook timed out after 5s. Page was not sent.')
      );

      const result = await handlePageUser(
        {
          summary: 'Test alert',
        },
        mockPostToWebhook
      );

      expect(result.isError).toBe(true);
      const text = result.content[0].text;
      expect(text).toContain('timed out');
      expect(text).toContain('5s');
      expect(text).toContain('Page was not sent');
    });
  });

  describe('source default', () => {
    it('defaults source to "mcp" when not provided', async () => {
      const triage: TriageOutcome = {
        decision: 'PASS',
        urgency_code: '911',
        pager_text: 'TEST',
        reason: 'Test',
        mode: 'local-fallback',
      };

      const mockPostToWebhook = vi.fn().mockResolvedValueOnce({
        signalId: 'sig_123',
        channel: 'test',
        triage,
      });

      await handlePageUser(
        {
          summary: 'Test alert',
        },
        mockPostToWebhook
      );

      // Verify postToWebhook was called with source: 'mcp'
      expect(mockPostToWebhook).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'mcp',
        })
      );
    });

    it('uses provided source when given', async () => {
      const triage: TriageOutcome = {
        decision: 'PASS',
        urgency_code: '911',
        pager_text: 'TEST',
        reason: 'Test',
        mode: 'local-fallback',
      };

      const mockPostToWebhook = vi.fn().mockResolvedValueOnce({
        signalId: 'sig_123',
        channel: 'test',
        triage,
      });

      await handlePageUser(
        {
          summary: 'Test alert',
          source: 'custom-source',
        },
        mockPostToWebhook
      );

      // Verify postToWebhook was called with the custom source
      expect(mockPostToWebhook).toHaveBeenCalledWith(
        expect.objectContaining({
          source: 'custom-source',
        })
      );
    });
  });

  describe('all urgency codes', () => {
    const codes: Array<'911' | '404' | '200' | '001'> = [
      '911',
      '404',
      '200',
      '001',
    ];

    codes.forEach((code) => {
      it(`accepts urgency_hint "${code}"`, async () => {
        const triage: TriageOutcome = {
          decision: code === '001' ? 'DROP' : 'PASS',
          urgency_code: code,
          pager_text: `TEST ${code}`,
          reason: 'Test',
          mode: 'local-fallback',
        };

        const mockPostToWebhook = vi.fn().mockResolvedValueOnce({
          signalId: 'sig_123',
          channel: 'test',
          triage,
        });

        const result = await handlePageUser(
          {
            summary: 'Test alert',
            urgency_hint: code,
          },
          mockPostToWebhook
        );

        expect(result.isError).toBe(false);
        const data = JSON.parse(result.content[0].text);
        expect(data.hint).toBe(code);
      });
    });
  });

  describe('config error handling', () => {
    it('returns config error when webhook URL not set', async () => {
      delete process.env.SIGNAL99_WEBHOOK_URL;
      delete process.env.SIGNAL99_SERVER_URL;
      delete process.env.SIGNAL99_CHANNEL;

      // Even with a mock postToWebhook, the error should come from config resolution
      // This tests that handlePageUser validates config before calling postToWebhook
      const mockPostToWebhook = vi.fn();

      const result = await handlePageUser(
        {
          summary: 'Test alert',
        },
        mockPostToWebhook
      );

      expect(result.isError).toBe(true);
      const text = result.content[0].text;
      expect(text).toContain('signal99-mcp');
      expect(text).toContain('SIGNAL99_WEBHOOK_URL');
      // postToWebhook should not have been called
      expect(mockPostToWebhook).not.toHaveBeenCalled();
    });
  });

  describe('HTTP error responses', () => {
    it('returns error for HTTP 400', async () => {
      const mockPostToWebhook = vi.fn().mockRejectedValueOnce(
        new Error('Webhook rejected the page (400): missing channelId.')
      );

      const result = await handlePageUser(
        {
          summary: 'Test alert',
        },
        mockPostToWebhook
      );

      expect(result.isError).toBe(true);
      const text = result.content[0].text;
      expect(text).toContain('400');
      expect(text).toContain('missing channelId');
    });

    it('returns error for HTTP 500', async () => {
      const mockPostToWebhook = vi.fn().mockRejectedValueOnce(
        new Error('Webhook error (HTTP 500). Page was not sent.')
      );

      const result = await handlePageUser(
        {
          summary: 'Test alert',
        },
        mockPostToWebhook
      );

      expect(result.isError).toBe(true);
      const text = result.content[0].text;
      expect(text).toContain('500');
      expect(text).toContain('Page was not sent');
    });
  });
});
