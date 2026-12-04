export const DEFAULT_CREW_CHANNEL = "crew-test";
export const DAN_CREW_CHANNEL = "dan-prototype";

export function crewChannelLabel(channel) {
  return channel === DEFAULT_CREW_CHANNEL ? "Default channel" : channel;
}
