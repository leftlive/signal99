import { describe, it, expect } from "vitest";
import { telegramDisplay, TELEGRAM_MAX_LEN, PAGER_TEXT_MAX_LEN } from "../telegram";

describe("telegramDisplay (pager-protocol: 40 chars including the code)", () => {
  it("limits", () => {
    expect(TELEGRAM_MAX_LEN).toBe(40);
    expect(PAGER_TEXT_MAX_LEN).toBe(36);
  });

  it.each(["911", "404", "200", "001"])("%s: upper bound is exactly 40", (code) => {
    expect(telegramDisplay(code, "A".repeat(36))).toHaveLength(40);
    expect(telegramDisplay(code, "A".repeat(37))).toHaveLength(40);
    expect(telegramDisplay(code, "A".repeat(500))).toHaveLength(40);
  });

  it.each(["911", "404", "200", "001"])("%s: lower bound is 5 (code + space + 1 char)", (code) => {
    expect(telegramDisplay(code, "X")).toBe(`${code} X`);
    expect(telegramDisplay(code, "X")).toHaveLength(5);
  });

  it("never shows an empty or invalid telegram", () => {
    expect(telegramDisplay("200", "")).toBeNull();
    expect(telegramDisplay("200", "   ")).toBeNull();
    expect(telegramDisplay("200", "💥💥")).toBeNull();
    expect(telegramDisplay("999", "TEXT")).toBeNull();
  });

  it("keeps real telegrams unchanged", () => {
    expect(telegramDisplay("200", "SLUG-FIX DONE - TESTS PASS REVIEW")).toBe("200 SLUG-FIX DONE - TESTS PASS REVIEW");
  });

  it("every result is within 5–40 for a spread of inputs", () => {
    const inputs = ["a", "hello world", "x".repeat(35), "x ".repeat(40), "Ünï 💥 code", "--()--"];
    for (const code of ["911", "404", "200", "001"]) {
      for (const t of inputs) {
        const s = telegramDisplay(code, t);
        if (s === null) continue;
        expect(s.length).toBeGreaterThanOrEqual(5);
        expect(s.length).toBeLessThanOrEqual(40);
      }
    }
  });
});
