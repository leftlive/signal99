export function setupLinks(base: string, channel: string): { console: string; pager: string; channel: string };
export function inspectSetup(base: string, channel: string, get?: (url: URL | string) => Promise<Response>): Promise<{
  console: string; pager: string; channel: string; mode: string; ai: unknown;
  rules: { directive: string; active: boolean }; receiver: "available";
}>;
