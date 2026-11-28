/**
 * Triage engine: SIGNAL-99 Day 2-3 (REQ-08,09,10,15,16).
 * LLM: Gemini 2.0 Flash REST, plain fetch, no extra production deps.
 * Env var: GEMINI_API_KEY (server-side only, never sent to client).
 */

import { z } from "zod";
import { sanitizePagerText } from "./sanitizer.js";

export type TriageDecision = "PASS" | "DROP";
export type UrgencyCode = "911" | "404" | "200" | "001";
export type TriageResult = { decision: TriageDecision; urgency_code: UrgencyCode; pager_text: string; reason: string; };
export type TriageOutcome = TriageResult & { mode: "llm" | "local-fallback"; };

const TriageResultSchema = z.object({
  decision: z.enum(["PASS","DROP"]),
  urgency_code: z.enum(["911","404","200","001"]),
  pager_text: z.string(),
  reason: z.string().min(1),
});
const GEMINI_ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent";

function buildSystemPrompt(d: string): string {
  return [
    "You are a 1990s paging-desk operator.",
    "SHIFT DIRECTIVE: " + d,
    "",
    "Reply ONLY with JSON (no markdown):",
    JSON.stringify({decision:"PASS or DROP",urgency_code:"911|404|200|001",pager_text:"max 36 chars uppercase ASCII (the code + space take the other 4 of 40)",reason:"one sentence"}),
    "",
    "911=fatal/prod-down 404=blocked/needs-human 200=milestone-done 001=high-priority.",
    "If unsure DROP. urgency_code must always be one of the four values.",
  ].join("\n");
}
async function callGemini(k: string, d: string, c: string): Promise<TriageResult> {
  const url = GEMINI_ENDPOINT + "?key=" + encodeURIComponent(k);  const payload = { system_instruction:{parts:[{text:buildSystemPrompt(d)}]}, contents:[{parts:[{text:"Signal: "+c}]}], generationConfig:{responseMimeType:"application/json",temperature:0.1,maxOutputTokens:200} };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4000);
  let res: Response;
  try { res = await fetch(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload),signal:ctrl.signal}); }
  finally { clearTimeout(timer); }
  if (!res.ok) throw new Error("Gemini HTTP "+res.status);

  type GR = { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
  const data = await res.json() as GR;
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
  return TriageResultSchema.parse(JSON.parse(text) as unknown);
}

// ---- Local keyword fallback engine (REQ-15, REQ-16) ------------------------

const URGENCY_ORDER: UrgencyCode[] = ["911", "404", "200", "001"];

const KEYWORD_RULES: Array<{ pattern: RegExp; code: UrgencyCode; weight: number }> = [
  { pattern: /\b(500|504|down|outage|breach|critical|sev.?1)\b/i, code: "911", weight: 3 },
  { pattern: /\bpayment.?fail/i, code: "911", weight: 3 },
  { pattern: /\bprod\b.*\berror\b|\berror\b.*\bprod\b/i, code: "911", weight: 3 },
  { pattern: /\b(waiting|approval|blocked|needs.?you|stuck|permission|confirm)\b/i, code: "404", weight: 2 },
  { pattern: /\b(done|success|deployed|green|complete|finished)\b/i, code: "200", weight: 1 },
];

function localFallback(directive: string, content: string): TriageResult {
  void directive;
  let bestCode: UrgencyCode | null = null;
  let bestWeight = -1;
  for (const rule of KEYWORD_RULES) {
    if (!rule.pattern.test(content)) continue;
    const wins =
      rule.weight > bestWeight ||
      (rule.weight === bestWeight && bestCode !== null &&
        URGENCY_ORDER.indexOf(rule.code) < URGENCY_ORDER.indexOf(bestCode));
    if (wins) { bestCode = rule.code; bestWeight = rule.weight; }
  }
  if (bestCode === null) {
    return { decision: "DROP", urgency_code: "001", pager_text: "", reason: "No keyword match." };
  }
  const san = sanitizePagerText(content);
  return {
    decision: "PASS",
    urgency_code: bestCode,
    pager_text: san.ok ? san.text : "",
    reason: "Local rule: " + bestCode + ".",
  };
}

// ---- Public triage entry point (REQ-08, REQ-15) ----------------------------

export function getLlmApiKey(): string | null {
  return process.env["GEMINI_API_KEY"] ?? null;
}

export async function triage(directive:string,content:string):Promise<TriageOutcome>{
  const apiKey=getLlmApiKey();
  if(apiKey){
    try{
      const r=await callGemini(apiKey,directive,content);
      return {...r,mode:"llm" as const};
    }catch{ /* timeout/5xx/bad JSON: fall through */ }
  }
  const r=localFallback(directive,content);
  return {...r,mode:"local-fallback" as const};
}

export function applyHardSanitizer(result:TriageOutcome):TriageOutcome{
  if(result.decision==="DROP") return result;
  const san=sanitizePagerText(result.pager_text);
  if(!san.ok) return {...result,decision:"DROP",reason:"empty-after-sanitize"};
  return {...result,pager_text:san.text};
}
