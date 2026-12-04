import { describe, expect, it } from "vitest";
import { canConnectTool } from "../coding-tools.js";

describe("canConnectTool", () => {
  it("offers a ready client before any project is chosen", () => {
    expect(canConnectTool({ connected: false, clientStatus: "ready" })).toBe(true);
  });
  it("keeps an already connected client", () => {
    expect(canConnectTool({ connected: true, clientStatus: "hooks_disabled" })).toBe(true);
  });
  it("does not offer a client that cannot take the hook", () => {
    for (const clientStatus of ["unsupported_version", "hooks_disabled", "not_installed", "configuration_unreadable"]) {
      expect(canConnectTool({ connected: false, clientStatus })).toBe(false);
    }
  });
});
