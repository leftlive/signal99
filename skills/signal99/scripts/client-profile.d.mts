export const claudeArgs: string[];
export const codexArgs: string[];
export const codexAuth: string[];
export const codexConfig: string[];
export function codexConfigIsToolFree(bin: string, cwd: string, env: NodeJS.ProcessEnv, overrides?: string[]): Promise<boolean>;
export function supportedClientVersion(client: "claude" | "codex", version: string): boolean;
export function clientProfile(client: "claude" | "codex"): { profile: string; bin?: string };
export function clientEnvironment(client: "claude" | "codex", profile: string, workspace: string): NodeJS.ProcessEnv;
