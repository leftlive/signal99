/** 15-case eval */
import { describe, it, expect } from "vitest";
import { triage } from "../triage.js";

const DIR = "Page only: prod outages, payment failures, security incidents, blocked tasks, and completed milestones. Drop everything else.";

type Case = { label: string; content: string; decision: string; code: string | null };

const CASES: Case[] = [
  { label: 'FATAL 504 prod', content: 'Stripe payment 504 timeout - prod checkout down', decision: 'PASS', code: "911" },
  { label: 'FATAL outage sev1', content: 'Server completely down - prod outage sev1', decision: 'PASS', code: "911" },
  { label: 'FATAL breach', content: 'Critical: database breach on production', decision: 'PASS', code: "911" },
  { label: 'FATAL 500', content: '500 server error on payment endpoint', decision: 'PASS', code: "911" },
  { label: 'FATAL prod 500', content: 'Production API 500 all requests outage', decision: 'PASS', code: "911" },
  { label: 'BLOCKED approval', content: 'Kiro waiting for DB migration approval from DBA', decision: 'PASS', code: "404" },
  { label: 'BLOCKED needs you', content: 'Deploy blocked needs your approval to merge main', decision: 'PASS', code: "404" },
  { label: 'BLOCKED confirm', content: 'Stuck on permission error need someone to confirm', decision: 'PASS', code: "404" },
  { label: 'MILESTONE green', content: 'CI build finished green after 42 minutes', decision: 'PASS', code: "200" },
  { label: 'MILESTONE deployed', content: 'Successfully deployed v2.3.1 to production done', decision: 'PASS', code: "200" },
  { label: 'NOISE lunch', content: 'Lunch? See you at the spot', decision: 'DROP', code: null },
  { label: 'NOISE digest', content: 'Weekly digest top 5 articles', decision: 'DROP', code: null },
  { label: 'NOISE standup', content: 'Reminder team standup in 15 minutes', decision: 'DROP', code: null },
  { label: 'NOISE pr nit', content: 'PR review comment minor nit on line 42', decision: 'DROP', code: null },
  { label: 'NOISE marketing', content: 'Marketing newsletter biggest sale ever', decision: 'DROP', code: null },
];

// Optional real-Kiro evaluation. Run only with an isolated authenticated service profile.
describe.runIf(process.env.SIGNAL99_REAL_KIRO_EVAL === "1")("15-case Kiro triage evaluation", () => {
  for (const c of CASES) {
    it(c.label, async () => {
      const r = await triage(DIR, c.content);
      expect(r.decision).toBe(c.decision);
      if (c.decision === "PASS" && c.code !== null) {
        expect(r.urgency_code).toBe(c.code);
      }
    }, 16_000);
  }

});
