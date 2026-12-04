export function setupLinks(base, channel) {
  const consoleUrl = new URL("/", base);
  consoleUrl.searchParams.set("channel", channel);
  const pager = new URL("/pager", base);
  pager.searchParams.set("ch", channel);
  return { console: consoleUrl.href, pager: pager.href, channel };
}

export async function inspectSetup(base, channel, get = (url) => fetch(url, { signal: AbortSignal.timeout(4000) })) {
  const links = setupLinks(base, channel);
  const [response, receiver, settings] = await Promise.all([
    get(new URL("/api/health", base)),
    get(links.pager),
    get(new URL("/api/rules/" + encodeURIComponent(channel), base)),
  ]);
  if (!response.ok || !settings.ok || !receiver.ok || receiver.headers.get("x-signal99-receiver") !== "1") {
    throw new Error("Could not verify the Exchange, saved rules, and same-channel Web Receiver.");
  }
  const result = await response.json();
  if (result.status !== "ok") throw new Error("SIGNAL-99 health check did not return ok");
  const { rules } = await settings.json();
  return { ...links, mode: result.mode, ai: result.ai, rules, receiver: "available" };
}
