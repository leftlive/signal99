import { ConfigError } from './errors.js';

export function resolveWebhookUrl(): string {
  const webhookUrl = process.env.SIGNAL99_WEBHOOK_URL;
  if (webhookUrl) {
    try {
      const url = new URL(webhookUrl);
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        return webhookUrl;
      }
    } catch {}
  }

  const serverUrl = process.env.SIGNAL99_SERVER_URL;
  const channel = process.env.SIGNAL99_CHANNEL;
  if (serverUrl && channel) {
    const base = serverUrl.endsWith('/') ? serverUrl.slice(0, -1) : serverUrl;
    return `${base}/api/signal/${channel}`;
  }

  throw new ConfigError(
    'signal99-mcp: set SIGNAL99_WEBHOOK_URL (or SIGNAL99_SERVER_URL + SIGNAL99_CHANNEL) before launching Kiro.'
  );
}
