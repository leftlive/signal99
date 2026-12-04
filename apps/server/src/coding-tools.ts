/**
 * Whether Dan may offer to hook up a coding tool in his on-duty message. The project is
 * chosen later, when the user asks, so a ready client is offered even without one. A
 * client outside the installer's supported versions (or with hooks disabled) is not.
 */
export function canConnectTool(item: { connected: boolean; clientStatus: string }): boolean {
  return item.connected || item.clientStatus === "ready";
}
