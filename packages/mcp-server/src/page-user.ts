import { z } from 'zod';
import { ConfigError, ValidationError } from './errors.js';
import { resolveWebhookUrl } from './config.js';

/**
 * Urgency code enum per pager protocol.
 */
const VALID_URGENCY_CODES = ['911', '404', '200', '001'] as const;

/**
 * Zod input schema for the page_user tool.
 * - summary: required, non-empty string
 * - urgency_hint: optional enum of the four valid codes
 * - source: optional string, defaults to "mcp"
 */
export const pageUserInputSchema = z.object({
  summary: z.string().min(1, 'summary must be non-empty'),
  urgency_hint: z.enum(VALID_URGENCY_CODES).optional(),
  source: z.string().default('mcp'),
  // Spec 04 (REQ-74, REQ-77): optional, additive. Old calls are unchanged.
  link: z
    .string()
    .max(2048, 'link must be at most 2048 characters')
    .refine((v) => {
      try {
        const u = new URL(v);
        return u.protocol === 'http:' || u.protocol === 'https:';
      } catch {
        return false;
      }
    }, 'link must be an absolute http(s) URL')
    .optional(),
  dedup_key: z
    .string()
    .regex(/^[A-Za-z0-9._:-]{1,128}$/, 'dedup_key must match [A-Za-z0-9._:-]{1,128}')
    .optional(),
});

export type PageUserInput = z.infer<typeof pageUserInputSchema>;

/**
 * Triage outcome object returned from the webhook 202 response.
 */
export interface TriageOutcome {
  decision: 'PASS' | 'DROP';
  urgency_code: '911' | '404' | '200' | '001';
  pager_text: string;
  reason: string;
  mode: 'llm' | 'local-fallback';
}

/**
 * Webhook POST response body (202 success).
 */
export interface WebhookResponse {
  id: string;
  channelId: string;
  queued: boolean;
  triage: TriageOutcome;
  duplicate?: boolean;
}

/**
 * Tool result shape for the page_user tool.
 */
export interface PageUserToolResult {
  decision: 'PASS' | 'DROP';
  urgency_code: '911' | '404' | '200' | '001';
  pager_text: string;
  reason: string;
  mode: 'llm' | 'local-fallback';
  hint?: '911' | '404' | '200' | '001';
  hint_agrees?: boolean;
  signal_id: string;
  channel: string;
  /** Echoed only when the caller passed a link (spec 04). */
  link?: string;
  /** Present (true) only when the server matched an earlier dedup_key. */
  duplicate?: true;
}

/**
 * Injected dependency: POST to webhook with 5s timeout.
 * Accepts url, source, content, and optional urgency_hint.
 * Returns signalId, channel, and triage outcome.
 */
export interface PostToWebhookFn {
  (params: {
    url: string;
    source: string;
    content: string;
    urgencyHint?: string;
    link?: string;
    dedupKey?: string;
  }): Promise<{
    signalId: string;
    channel: string;
    triage: TriageOutcome;
    duplicate?: boolean;
  }>;
}

/**
 * Tool definition for use in ListTools.
 */
export const pageUserToolDefinition = {
  name: 'page_user',
  description:
    'Page the operator through the SIGNAL-99 one-way pager. The message goes through the same AI triage as every other signal: only emergencies reach the pager, everything else is logged silently. Returns the triage decision.',
  inputSchema: {
    type: 'object' as const,
    properties: {
      summary: {
        type: 'string',
        description:
          'Event summary to page with (plain language, one or two sentences).',
      },
      urgency_hint: {
        type: 'string',
        enum: ['911', '404', '200', '001'],
        description:
          "Advisory only. The triage engine decides; the hint is stored and echoed, never overrides.",
      },
      source: {
        type: 'string',
        description:
          "Where the page comes from, e.g. a job name. Default 'mcp'.",
      },
      link: {
        type: 'string',
        description:
          'Optional absolute http(s) URL to the evidence (diff, test log, PR). Shown beside the telegram; the pager text never contains it.',
      },
      dedup_key: {
        type: 'string',
        description:
          'Optional idempotency key. Re-sending the same key returns the original page and does not ring the pager again. Use it for retries.',
      },
    },
    required: ['summary'],
  },
};

/**
 * Handle the page_user tool call.
 * 1. Validate input with Zod before any network call.
 * 2. Resolve webhook URL from config.
 * 3. POST to webhook with injected postToWebhook.
 * 4. Map 202 response to tool result, including hint_agrees.
 * 5. Return tool errors for validation, config, or webhook failures.
 */
export async function handlePageUser(
  input: unknown,
  postToWebhook: PostToWebhookFn
): Promise<{ content: Array<{ type: 'text'; text: string }>; isError: boolean }> {
  // 1. Validate input with Zod
  let parsed: PageUserInput;
  try {
    parsed = pageUserInputSchema.parse(input);
  } catch (err) {
    if (err instanceof z.ZodError) {
      const issues = err.issues.map((issue) => {
        const field = issue.path.join('.');
        if ((issue.code as string) === 'invalid_enum_value') {
          return `${field} must be one of: 911, 404, 200, 001`;
        }
        return `${field}: ${issue.message}`;
      });
      return {
        content: [
          {
            type: 'text',
            text: `Invalid page_user input: ${issues.join('; ')}. Valid urgency codes: 911, 404, 200, 001.`,
          },
        ],
        isError: true,
      };
    }
    throw err;
  }

  // 2. Resolve webhook URL
  let webhookUrl: string;
  try {
    webhookUrl = resolveWebhookUrl();
  } catch (err) {
    if (err instanceof ConfigError) {
      return {
        content: [{ type: 'text', text: err.message }],
        isError: true,
      };
    }
    throw err;
  }

  // 3. POST to webhook with injected dependency
  let result: { signalId: string; channel: string; triage: TriageOutcome; duplicate?: boolean };
  try {
    result = await postToWebhook({
      url: webhookUrl,
      source: parsed.source,
      content: parsed.summary,
      urgencyHint: parsed.urgency_hint,
      link: parsed.link,
      dedupKey: parsed.dedup_key,
    });
  } catch (err) {
    // postToWebhook should return tool errors; propagate them
    if (err instanceof Error) {
      return {
        content: [{ type: 'text', text: err.message }],
        isError: true,
      };
    }
    throw err;
  }

  // 4. Map 202 response to tool result
  const toolResult: PageUserToolResult = {
    decision: result.triage.decision,
    urgency_code: result.triage.urgency_code,
    pager_text: result.triage.pager_text,
    reason: result.triage.reason,
    mode: result.triage.mode,
    signal_id: result.signalId,
    channel: result.channel,
  };

  if (parsed.link) toolResult.link = parsed.link;
  if (result.duplicate === true) toolResult.duplicate = true;

  // Add hint and hint_agrees if hint was passed
  if (parsed.urgency_hint) {
    toolResult.hint = parsed.urgency_hint;
    toolResult.hint_agrees =
      parsed.urgency_hint === result.triage.urgency_code;
  }

  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(toolResult),
      },
    ],
    isError: false,
  };
}
