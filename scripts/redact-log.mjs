#!/usr/bin/env node
// Redact a raw run log before archiving it in git (spec 04 delivery standard).
// Replaces home paths, private/LAN IPs, email addresses, and anything shaped
// like a credential. Prints the redaction counts as JSON on stderr.
//
//   node scripts/redact-log.mjs <in> <out>

import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";

export const RULES = [
  ["home", new RegExp(homedir().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g"), "~"],
  ["users-path", /\/Users\/[A-Za-z0-9._-]+/g, "/Users/<user>"],
  ["lan-ip", /\b(?:10|127|192\.168|172\.(?:1[6-9]|2\d|3[01]))(?:\.\d{1,3}){2,3}\b/g, "<lan-ip>"],
  ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "<email>"],
  ["bearer", /\b[Bb]earer\s+[A-Za-z0-9._~+/=-]{8,}/g, "Bearer <redacted>"],
  ["aws-key", /\bAKIA[0-9A-Z]{16}\b/g, "<aws-key>"],
  ["sk-key", /\bsk-[A-Za-z0-9_-]{20,}\b/g, "<api-key>"],
  ["gh-token", /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "<gh-token>"],
  // spec 04 lease tokens: exactly 32 lowercase hex (sha256/mac values are 64 and do not match)
  ["lease-token", /(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/g, "<lease-token>"],
  ["kv-secret", /("(?:accessToken|refreshToken|apiKey|api_key|authorization|password|secret|clientSecret)"\s*:\s*")[^"]+(")/gi, "$1<redacted>$2"],
];

export function redact(text) {
  const counts = {};
  let out = text;
  for (const [name, re, rep] of RULES) {
    out = out.replace(re, (...m) => {
      counts[name] = (counts[name] ?? 0) + 1;
      return typeof rep === "string" ? rep.replace(/\$(\d)/g, (_, i) => m[Number(i)] ?? "") : rep;
    });
  }
  return { out, counts };
}

const [inFile, outFile] = process.argv.slice(2);
if (inFile && outFile) {
  const { out, counts } = redact(readFileSync(inFile, "utf8"));
  writeFileSync(outFile, out);
  process.stderr.write(JSON.stringify(counts) + "\n");
}
