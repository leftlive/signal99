import { useEffect } from "react";
import { prepareRing, ringOnce } from "../../apps/web/src/lib/audio";
import { DAN_CREW_CHANNEL } from "../channel.mjs";
import { startSessionWatch } from "../session-watch.mjs";

const prefix = "/apps/signal99";
const pages = prefix + "/api/pages/" + DAN_CREW_CHANNEL;
const desktop = prefix + "/api/desktop/heartbeat";

export default function ReceiverBackground() {
  useEffect(() => {
    const bridge = window.kirocrewDesktopWindow;
    if (!bridge) return;
    const controller = new AbortController();
    const stream = new EventSource(prefix + "/api/stream/" + DAN_CREW_CHANNEL);
    let settings;
    let audioReady = false;
    let refreshing = false;
    const post = (url, body) => fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: controller.signal,
    });
    const ring = (page) => {
      if (settings?.audioOwner !== "crew" || !audioReady || page?.state !== "ringing") return;
      if (!settings.systemAudio) void ringOnce(prefix, DAN_CREW_CHANNEL, page.signalId, page.code, "crew");
    };
    async function refresh() {
      if (refreshing) return;
      refreshing = true;
      try {
        const reply = await post(desktop, {});
        if (!reply.ok) return;
        const config = await reply.json();
        if (controller.signal.aborted) return;
        if (config.receiver !== settings?.receiver || config.openRequest !== settings?.openRequest) {
          if (config.receiver) bridge.open("receiver");
          else bridge.close("receiver");
        }
        if (config.dan !== settings?.dan) {
          if (config.dan) bridge.open("dan");
          else bridge.close("dan");
        }
        const ownerChanged = settings?.audioOwner !== config.audioOwner;
        settings = config;
        if (settings.audioOwner !== "crew") {
          if (audioReady) await post(pages + "/sound-presence", { client: "crew", active: false });
          audioReady = false;
        } else {
          audioReady = settings.systemAudio || await prepareRing();
          if (audioReady) await post(pages + "/sound-presence", { client: "crew" });
        }
        if (ownerChanged && audioReady && !settings.systemAudio) {
          const snapshot = await fetch(pages, { signal: controller.signal });
          if (snapshot.ok) (await snapshot.json()).pages.filter((page) => Date.now() - Date.parse(page.receivedAt) < 60_000).forEach(ring);
        }
      } catch {
        // Reconcile when the gateway is reachable again.
      } finally { refreshing = false; }
    }
    stream.addEventListener("signal", (event) => ring(JSON.parse(event.data).page));
    stream.addEventListener("init", (event) => {
      (JSON.parse(event.data).pages ?? []).filter((page) => Date.now() - Date.parse(page.receivedAt) < 60_000).forEach(ring);
    });
    // Keep watching Crew sessions while the sidebar is closed. Same loop as the sidebar.
    const json = async (response) => { if (!response.ok) { const error = new Error("HTTP " + response.status); error.status = response.status; throw error; } return response.json(); };
    const watcher = startSessionWatch({
      listSlots: () => fetch("/api/chat/slots", { signal: controller.signal }).then(json),
      submit: (body) => post(prefix + "/api/setup/watch/round", body).then(json),
      origin: window.location.origin,
    });
    bridge.ready();
    void refresh();
    const timer = setInterval(refresh, 2000);
    return () => { controller.abort(); stream.close(); clearInterval(timer); watcher.stop(); };
  }, []);
  return null;
}
