import { describe, it, expect } from "vitest";
import { safeEvidenceHref } from "../links";

describe("safeEvidenceHref (spec 04, REQ-75)", () => {
  it("accepts absolute http and https links", () => {
    expect(safeEvidenceHref("http://localhost:8799/evidence/d1/#ready")).toBe(
      "http://localhost:8799/evidence/d1/#ready",
    );
    expect(safeEvidenceHref("https://github.com/o/r/pull/1")).toBe("https://github.com/o/r/pull/1");
  });

  it.each([
    "javascript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "file:///etc/passwd",
    "/evidence/d1/",
    "",
    "http://x/" + "a".repeat(2100),
  ])("rejects %s", (link) => {
    expect(safeEvidenceHref(link)).toBeNull();
  });

  it("rejects non-strings", () => {
    expect(safeEvidenceHref(undefined)).toBeNull();
    expect(safeEvidenceHref(42)).toBeNull();
    expect(safeEvidenceHref({ href: "http://x" })).toBeNull();
  });
});
