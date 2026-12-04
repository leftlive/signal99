import { WebhookError } from './errors.js';
import { PostToWebhookFn, TriageOutcome, WebhookResponse } from './page-user.js';

/**
 * POST to webhook with 5s timeout.
 * Maps fetch/429/400/5xx/timeout errors to WebhookError with exact messages per design.
 * On 202, extracts signal_id, channel, and triage from response body.
 */
export const postToWebhook: PostToWebhookFn = (params) => deliverWebhook(params);

export async function deliverWebhook(params: Parameters<PostToWebhookFn>[0], operatorToken?: string) {
  const { url, source, content, urgencyHint, link, dedupKey } = params;
  // Build request body
  const body: Record<string, unknown> = {
    source,
    content,
    sender: 'mcp:page_user',
  };
  if (urgencyHint) {
    body.urgency_hint = urgencyHint;
  }
  // Spec 04: additive optional fields, omitted when absent (REQ-78).
  if (link) {
    body.link = link;
  }
  if (dedupKey) {
    body.dedup_key = dedupKey;
  }

  // Create AbortController with 5s timeout
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 5000);

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(operatorToken ? { Authorization: `Bearer ${operatorToken}` } : {}),
      },
      ...(operatorToken ? { redirect: 'error' } : {}),
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    // Handle 429 rate limit
    if (response.status === 429) {
      let retryAfterSec = 60;
      
      // Try to get retry-after from header or response body
      const retryAfter = response.headers.get('Retry-After');
      if (retryAfter) {
        const parsed = parseInt(retryAfter, 10);
        if (!isNaN(parsed)) {
          retryAfterSec = parsed;
        }
      } else {
        // Try to parse from response body if present
        try {
          const json = (await response.json()) as Record<string, unknown>;
          if (typeof json.retryAfterSec === 'number') {
            retryAfterSec = json.retryAfterSec;
          }
        } catch {
          // ignore
        }
      }
      throw new WebhookError(
        `Webhook rate-limited (429). Retry after ${retryAfterSec}s. Page was not sent.`
      );
    }

    // Handle 400 bad request
    if (response.status === 400) {
      let serverMessage = 'unknown error';
      try {
        const json = await response.json() as Record<string, unknown>;
        if (typeof json.message === 'string') {
          serverMessage = json.message;
        } else if (typeof json.error === 'string') {
          serverMessage = json.error;
        }
      } catch {
        serverMessage = response.statusText || 'unknown error';
      }
      throw new WebhookError(
        `Webhook rejected the page (400): ${serverMessage}.`
      );
    }

    // Handle other non-2xx
    if (!response.ok) {
      throw new WebhookError(
        `Webhook error (HTTP ${response.status}). Page was not sent.`
      );
    }

    // Handle 202 success
    if (response.status === 202) {
      const json = (await response.json()) as WebhookResponse;
      return {
        signalId: json.id,
        channel: json.channelId,
        triage: json.triage,
        ...(json.duplicate === true ? { duplicate: true } : {}),
      };
    }

    // Any other 2xx (treat as success but unexpected)
    const json = (await response.json()) as WebhookResponse;
    return {
      signalId: json.id,
      channel: json.channelId,
      triage: json.triage,
      ...(json.duplicate === true ? { duplicate: true } : {}),
    };
  } catch (err) {
    clearTimeout(timeoutId);

    // Handle abort (timeout)
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new WebhookError(
        'Webhook timed out after 5s. Page was not sent.'
      );
    }

    // Re-throw WebhookError
    if (err instanceof WebhookError) {
      throw err;
    }

    // Handle fetch throws (connection refused, etc.)
    if (err instanceof Error) {
      throw new WebhookError(
        `Webhook unreachable: ${err.message}. Page was not sent.`
      );
    }

    throw new WebhookError(
      'Webhook unreachable: unknown error. Page was not sent.'
    );
  }
};
