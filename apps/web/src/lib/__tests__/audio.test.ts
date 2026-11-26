import { describe, it, expect } from "vitest";
import {
  BEEP_PATTERNS,
  CLICK_PATTERN,
  beep,
  click,
  setMuted,
  isMutedState,
  BeepPattern,
  ClickPattern,
} from "../audio";

describe("Audio patterns", () => {
  describe("BEEP_PATTERNS", () => {
    it("should export all four urgency codes", () => {
      expect(BEEP_PATTERNS).toHaveProperty("911");
      expect(BEEP_PATTERNS).toHaveProperty("404");
      expect(BEEP_PATTERNS).toHaveProperty("200");
      expect(BEEP_PATTERNS).toHaveProperty("001");
    });

    it("should have 911 pattern: triple beep 2400 Hz", () => {
      const pattern = BEEP_PATTERNS["911"];
      expect(pattern.frequency).toBe(2400);
      expect(pattern.beepCount).toBe(3);
      expect(pattern.onDuration).toBe(120);
      expect(pattern.offDuration).toBe(80);
    });

    it("should have 404 pattern: double beep 2800 Hz", () => {
      const pattern = BEEP_PATTERNS["404"];
      expect(pattern.frequency).toBe(2800);
      expect(pattern.beepCount).toBe(2);
      expect(pattern.onDuration).toBe(120);
      expect(pattern.offDuration).toBe(120);
    });

    it("should have 200 pattern: double short beep 2000 Hz", () => {
      const pattern = BEEP_PATTERNS["200"];
      expect(pattern.frequency).toBe(2000);
      expect(pattern.beepCount).toBe(2);
      expect(pattern.onDuration).toBe(70);
      expect(pattern.offDuration).toBe(100);
    });

    it("should have 001 pattern: single beep 2000 Hz", () => {
      const pattern = BEEP_PATTERNS["001"];
      expect(pattern.frequency).toBe(2000);
      expect(pattern.beepCount).toBe(1);
      expect(pattern.onDuration).toBe(150);
      expect(pattern.offDuration).toBe(0);
    });

    it("each pattern should have correct type structure", () => {
      Object.entries(BEEP_PATTERNS).forEach(([code, pattern]) => {
        expect(pattern).toHaveProperty("frequency");
        expect(pattern).toHaveProperty("beepCount");
        expect(pattern).toHaveProperty("onDuration");
        expect(pattern).toHaveProperty("offDuration");

        expect(typeof pattern.frequency).toBe("number");
        expect(typeof pattern.beepCount).toBe("number");
        expect(typeof pattern.onDuration).toBe("number");
        expect(typeof pattern.offDuration).toBe("number");

        expect(pattern.frequency).toBeGreaterThan(0);
        expect(pattern.beepCount).toBeGreaterThan(0);
        expect(pattern.onDuration).toBeGreaterThan(0);
        expect(pattern.offDuration).toBeGreaterThanOrEqual(0);
      });
    });
  });

  describe("CLICK_PATTERN", () => {
    it("should export click pattern for key presses", () => {
      expect(CLICK_PATTERN).toBeDefined();
    });

    it("should have correct click pattern: single click 3500 Hz, 20 ms", () => {
      expect(CLICK_PATTERN.frequency).toBe(3500);
      expect(CLICK_PATTERN.duration).toBe(20);
    });

    it("should have correct type structure", () => {
      expect(CLICK_PATTERN).toHaveProperty("frequency");
      expect(CLICK_PATTERN).toHaveProperty("duration");

      expect(typeof CLICK_PATTERN.frequency).toBe("number");
      expect(typeof CLICK_PATTERN.duration).toBe("number");

      expect(CLICK_PATTERN.frequency).toBeGreaterThan(0);
      expect(CLICK_PATTERN.duration).toBeGreaterThan(0);
    });
  });
});

describe("Audio functions", () => {
  describe("function exports", () => {
    it("should export beep function", () => {
      expect(typeof beep).toBe("function");
    });

    it("should export click function", () => {
      expect(typeof click).toBe("function");
    });

    it("should export setMuted function", () => {
      expect(typeof setMuted).toBe("function");
    });

    it("should export isMutedState function", () => {
      expect(typeof isMutedState).toBe("function");
    });
  });

  describe("setMuted and isMutedState", () => {
    it("should track muted state", () => {
      setMuted(false);
      expect(isMutedState()).toBe(false);

      setMuted(true);
      expect(isMutedState()).toBe(true);

      setMuted(false);
      expect(isMutedState()).toBe(false);
    });
  });
});

describe("Pattern duration calculations", () => {
  it("should have consistent timing for each pattern", () => {
    // 911: 3 beeps, 120ms on, 80ms off = 120 + 80 + 120 + 80 + 120 = 520ms
    const pattern911 = BEEP_PATTERNS["911"];
    const totalTime911 =
      pattern911.beepCount * pattern911.onDuration +
      (pattern911.beepCount - 1) * pattern911.offDuration;
    expect(totalTime911).toBe(520);

    // 404: 2 beeps, 120ms on, 120ms off = 120 + 120 + 120 = 360ms
    const pattern404 = BEEP_PATTERNS["404"];
    const totalTime404 =
      pattern404.beepCount * pattern404.onDuration +
      (pattern404.beepCount - 1) * pattern404.offDuration;
    expect(totalTime404).toBe(360);

    // 200: 2 beeps, 70ms on, 100ms off = 70 + 100 + 70 = 240ms
    const pattern200 = BEEP_PATTERNS["200"];
    const totalTime200 =
      pattern200.beepCount * pattern200.onDuration +
      (pattern200.beepCount - 1) * pattern200.offDuration;
    expect(totalTime200).toBe(240);

    // 001: 1 beep, 150ms on, 0ms off = 150ms
    const pattern001 = BEEP_PATTERNS["001"];
    const totalTime001 =
      pattern001.beepCount * pattern001.onDuration +
      (pattern001.beepCount - 1) * pattern001.offDuration;
    expect(totalTime001).toBe(150);
  });
});
