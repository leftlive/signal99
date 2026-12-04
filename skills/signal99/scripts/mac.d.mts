import type { ReleaseManifest } from "./release.mjs";
export const macConfirm: string;
export function macArguments(manifest: ReleaseManifest | null, base: string, channel: string, dan: string, candidate?: boolean): string[];
export function macCommand(path: string, args: string[]): Promise<string>;
