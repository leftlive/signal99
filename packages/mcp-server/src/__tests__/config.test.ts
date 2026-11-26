import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { resolveWebhookUrl } from '../config.js';
import { ConfigError } from '../errors.js';

describe('resolveWebhookUrl', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    // Reset process.env to a fresh copy before each test
    process.env = { ...originalEnv };
    delete process.env.SIGNAL99_WEBHOOK_URL;
    delete process.env.SIGNAL99_SERVER_URL;
    delete process.env.SIGNAL99_CHANNEL;
  });

  afterEach(() => {
    // Restore original env after each test
    process.env = originalEnv;
  });

  describe('branch 1: SIGNAL99_WEBHOOK_URL takes precedence', () => {
    it('returns SIGNAL99_WEBHOOK_URL as-is when set to valid http URL', () => {
      process.env.SIGNAL99_WEBHOOK_URL = 'http://localhost:8787/api/signal/demo';
      const result = resolveWebhookUrl();
      expect(result).toBe('http://localhost:8787/api/signal/demo');
    });

    it('returns SIGNAL99_WEBHOOK_URL as-is when set to valid https URL', () => {
      process.env.SIGNAL99_WEBHOOK_URL = 'https://example.com/api/signal/channel123';
      const result = resolveWebhookUrl();
      expect(result).toBe('https://example.com/api/signal/channel123');
    });

    it('ignores invalid SIGNAL99_WEBHOOK_URL and falls back to SERVER_URL + CHANNEL', () => {
      process.env.SIGNAL99_WEBHOOK_URL = 'ftp://invalid.com/path';
      process.env.SIGNAL99_SERVER_URL = 'http://localhost:8787';
      process.env.SIGNAL99_CHANNEL = 'demo';
      const result = resolveWebhookUrl();
      expect(result).toBe('http://localhost:8787/api/signal/demo');
    });

    it('ignores malformed SIGNAL99_WEBHOOK_URL and falls back to SERVER_URL + CHANNEL', () => {
      process.env.SIGNAL99_WEBHOOK_URL = 'not a valid url at all';
      process.env.SIGNAL99_SERVER_URL = 'http://localhost:8787';
      process.env.SIGNAL99_CHANNEL = 'demo';
      const result = resolveWebhookUrl();
      expect(result).toBe('http://localhost:8787/api/signal/demo');
    });

    it('prioritizes WEBHOOK_URL over SERVER_URL + CHANNEL when both are set and WEBHOOK_URL is valid', () => {
      process.env.SIGNAL99_WEBHOOK_URL = 'https://primary.com/webhook';
      process.env.SIGNAL99_SERVER_URL = 'http://localhost:8787';
      process.env.SIGNAL99_CHANNEL = 'demo';
      const result = resolveWebhookUrl();
      expect(result).toBe('https://primary.com/webhook');
    });
  });

  describe('branch 2: SIGNAL99_SERVER_URL + SIGNAL99_CHANNEL compose webhook URL', () => {
    it('composes SERVER_URL + CHANNEL without trailing slash', () => {
      process.env.SIGNAL99_SERVER_URL = 'http://localhost:8787';
      process.env.SIGNAL99_CHANNEL = 'demo';
      const result = resolveWebhookUrl();
      expect(result).toBe('http://localhost:8787/api/signal/demo');
    });

    it('composes SERVER_URL + CHANNEL and strips trailing slash from SERVER_URL', () => {
      process.env.SIGNAL99_SERVER_URL = 'http://localhost:8787/';
      process.env.SIGNAL99_CHANNEL = 'demo';
      const result = resolveWebhookUrl();
      expect(result).toBe('http://localhost:8787/api/signal/demo');
    });

    it('composes SERVER_URL + CHANNEL with complex channel name', () => {
      process.env.SIGNAL99_SERVER_URL = 'https://example.com';
      process.env.SIGNAL99_CHANNEL = 'channel-123_abc';
      const result = resolveWebhookUrl();
      expect(result).toBe('https://example.com/api/signal/channel-123_abc');
    });

    it('composes SERVER_URL + CHANNEL with trailing slash and multiple slashes stripped properly', () => {
      process.env.SIGNAL99_SERVER_URL = 'https://api.example.com/v1/';
      process.env.SIGNAL99_CHANNEL = 'prod';
      const result = resolveWebhookUrl();
      expect(result).toBe('https://api.example.com/v1/api/signal/prod');
    });
  });

  describe('branch 3: neither env var set throws ConfigError', () => {
    it('throws ConfigError with exact message when both are unset', () => {
      expect(() => resolveWebhookUrl()).toThrow(ConfigError);
      try {
        resolveWebhookUrl();
        throw new Error('should have thrown');
      } catch (e) {
        if (e instanceof ConfigError) {
          expect(e.message).toBe(
            'signal99-mcp: set SIGNAL99_WEBHOOK_URL (or SIGNAL99_SERVER_URL + SIGNAL99_CHANNEL) before launching Kiro.'
          );
        } else {
          throw e;
        }
      }
    });

    it('throws ConfigError when only SERVER_URL is set', () => {
      process.env.SIGNAL99_SERVER_URL = 'http://localhost:8787';
      expect(() => resolveWebhookUrl()).toThrow(ConfigError);
      try {
        resolveWebhookUrl();
        throw new Error('should have thrown');
      } catch (e) {
        if (e instanceof ConfigError) {
          expect(e.message).toBe(
            'signal99-mcp: set SIGNAL99_WEBHOOK_URL (or SIGNAL99_SERVER_URL + SIGNAL99_CHANNEL) before launching Kiro.'
          );
        } else {
          throw e;
        }
      }
    });

    it('throws ConfigError when only CHANNEL is set', () => {
      process.env.SIGNAL99_CHANNEL = 'demo';
      expect(() => resolveWebhookUrl()).toThrow(ConfigError);
      try {
        resolveWebhookUrl();
        throw new Error('should have thrown');
      } catch (e) {
        if (e instanceof ConfigError) {
          expect(e.message).toBe(
            'signal99-mcp: set SIGNAL99_WEBHOOK_URL (or SIGNAL99_SERVER_URL + SIGNAL99_CHANNEL) before launching Kiro.'
          );
        } else {
          throw e;
        }
      }
    });

    it('throws ConfigError when WEBHOOK_URL is invalid and SERVER_URL/CHANNEL are unset', () => {
      process.env.SIGNAL99_WEBHOOK_URL = 'invalid://url';
      expect(() => resolveWebhookUrl()).toThrow(ConfigError);
      try {
        resolveWebhookUrl();
        throw new Error('should have thrown');
      } catch (e) {
        if (e instanceof ConfigError) {
          expect(e.message).toBe(
            'signal99-mcp: set SIGNAL99_WEBHOOK_URL (or SIGNAL99_SERVER_URL + SIGNAL99_CHANNEL) before launching Kiro.'
          );
        } else {
          throw e;
        }
      }
    });
  });

  describe('edge cases', () => {
    it('handles empty string env vars as unset', () => {
      process.env.SIGNAL99_WEBHOOK_URL = '';
      process.env.SIGNAL99_SERVER_URL = '';
      process.env.SIGNAL99_CHANNEL = '';
      expect(() => resolveWebhookUrl()).toThrow(ConfigError);
    });

    it('accepts URL with query parameters', () => {
      process.env.SIGNAL99_WEBHOOK_URL = 'https://example.com/api/signal/demo?key=value';
      const result = resolveWebhookUrl();
      expect(result).toBe('https://example.com/api/signal/demo?key=value');
    });

    it('handles SERVER_URL with deep path', () => {
      process.env.SIGNAL99_SERVER_URL = 'https://api.example.com/v2/signal-service/';
      process.env.SIGNAL99_CHANNEL = 'prod-alerts';
      const result = resolveWebhookUrl();
      expect(result).toBe('https://api.example.com/v2/signal-service/api/signal/prod-alerts');
    });
  });
});
