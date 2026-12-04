export function approvals(
  action: string,
  args: string[],
  context: {
    root: string;
    projectSelection?: string;
    info: { port: number; url: string; channel: string; token: string } | null;
    saveJson: (path: string, value: unknown) => Promise<void>;
    saveFile: (path: string, contents: string, mode?: number) => Promise<void>;
    health: (info: unknown) => Promise<unknown>;
    request: (info: unknown, path: string, options?: RequestInit) => Promise<Response>;
    withLock: <T>(action: () => Promise<T>) => Promise<T>;
  },
): Promise<unknown>;
