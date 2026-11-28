import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { formatTelegram, sanitizePagerText } from "../sanitizer.js";
import { propertyOptions } from "./property-options.js";

const codes = fc.constantFrom("911", "404", "200", "001");
const asciiWord = fc.stringMatching(/^[A-Za-z0-9]{1,10}$/);
const separator = fc.array(fc.constantFrom(" ", "\t", "\r", "\n"), { minLength: 1, maxLength: 5 })
  .map((parts) => parts.join(""));
const mixedText = fc.array(fc.oneof(asciiWord, separator, fc.constantFrom("💥", "漢", "\u0301", "é", "-", "(", ")")),
  { maxLength: 40 }).map((parts) => parts.join(""));
const anyText = fc.oneof(fc.string({ unit: "binary", maxLength: 400 }), mixedText);
const latin: string[] = [];
const latinScript = /\p{Script=Latin}/u;
// Include supplementary-plane Latin characters while retaining code point order for shrinking.
for (let point = 0; point <= 0x10ffff; point++) {
  const character = String.fromCodePoint(point);
  if (!latinScript.test(character)) continue;
  const decomposition = character.normalize("NFKD");
  if (decomposition !== character && /^[A-Za-z]/.test(decomposition)) latin.push(character);
}

function untruncated(raw: string): string {
  const runs = raw.normalize("NFKD").toUpperCase().match(/[A-Z0-9\-/:().]|\s/g) ?? [];
  return runs.join("").split(/\s+/).filter(Boolean).join(" ");
}

describe("REQ-143 property setup", () => {
  it("runs fast-check from the workspace's npm test entry point", () => {
    fc.assert(fc.property(codes, (code) => {
      expect(formatTelegram(code, "TEST")).toBe(code + " TEST");
    }), propertyOptions);
  });
});

describe("REQ-125 allowed text", () => {
  it("keeps successful text within its alphabet, length and spacing", () => {
    fc.assert(fc.property(anyText, (raw) => {
      const result = sanitizePagerText(raw);
      if (!result.ok) return;
      expect(result.text).toMatch(/^[A-Z0-9 \-/:().]{1,36}$/);
      expect(result.text).toBe(result.text.trim());
      expect(result.text).not.toContain("  ");
    }), propertyOptions);
  });
});

describe("REQ-126 telegram length", () => {
  it("fits every urgency code and successful payload in 40 characters", () => {
    fc.assert(fc.property(anyText, codes, (raw, code) => {
      const result = sanitizePagerText(raw);
      if (result.ok) expect(formatTelegram(code, result.text).length).toBeLessThanOrEqual(40);
    }), propertyOptions);
  });
});

describe("REQ-127 idempotency", () => {
  it("keeps previously sanitized text", () => {
    fc.assert(fc.property(anyText, (raw) => {
      const result = sanitizePagerText(raw);
      if (result.ok) expect(sanitizePagerText(result.text)).toEqual(result);
    }), propertyOptions);
  });
});

describe("REQ-128 empty content", () => {
  it("drops only inputs with no mapped non-whitespace content", () => {
    fc.assert(fc.property(anyText, (raw) => {
      const result = sanitizePagerText(raw);
      if (!result.ok) {
        expect(result.reason).toBe("empty-after-sanitize");
        expect(untruncated(raw)).toBe("");
      }
    }), propertyOptions);
  });
});

describe("REQ-129 whitespace tokenization", () => {
  it("preserves a prefix of the original words", () => {
    fc.assert(fc.property(asciiWord, fc.array(fc.tuple(separator, asciiWord), { minLength: 1, maxLength: 12 }),
      (first, tail) => {
        const raw = first + tail.map(([gap, word]) => gap + word).join("");
        const result = sanitizePagerText(raw);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const tokens = result.text.split(" ");
        expect(tokens).toEqual([first, ...tail.map(([, word]) => word)].slice(0, tokens.length).map((word) => word.toUpperCase()));
      }), propertyOptions);
  });
});

describe("REQ-130 Latin compatibility decomposition", () => {
  it("keeps the leading ASCII base letter", () => {
    fc.assert(fc.property(fc.constantFrom(...latin), (ch) => {
      const result = sanitizePagerText(ch);
      expect(result.ok && result.text[0]).toBe(ch.normalize("NFKD")[0]!.toUpperCase());
    }), propertyOptions);
  });
});

describe("REQ-128 / REQ-129 / REQ-130 recorded regressions", () => {
  it.each([
    ["𝐀", "A"], ["é", "E"], ["ª", "A"], ["À", "A"], ["café down", "CAFE DOWN"],
    ["0\ra", "0 A"], ["A\t0", "A 0"], ["prod\ndown", "PROD DOWN"], ["stripe\t504", "STRIPE 504"],
  ])("sanitizes %j as %j", (raw, expected) => {
    expect(sanitizePagerText(raw)).toEqual({ ok: true, text: expected });
  });
});

describe("REQ-131 truncation", () => {
  it("keeps a prefix and cuts at a word boundary if one fits", () => {
    const longText = fc.oneof(
      fc.stringMatching(/^[A-Za-z0-9]{37,80}$/),
      fc.array(asciiWord, { minLength: 19, maxLength: 40 }).map((words) => words.join(" ")),
      fc.tuple(fc.stringMatching(/^[A-Za-z]{37,80}$/), mixedText).map(([word, tail]) => word + tail),
    );
    fc.assert(fc.property(longText, (raw) => {
      const full = untruncated(raw);
      const result = sanitizePagerText(raw);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(full.startsWith(result.text)).toBe(true);
      const boundary = full.slice(0, 36).lastIndexOf(" ");
      expect(result.text).toBe(full.slice(0, boundary < 0 ? 36 : boundary));
    }), propertyOptions);
  });
});
