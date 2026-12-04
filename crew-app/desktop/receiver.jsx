import { appWebOrigin } from "@kirocrew/app-sdk";
import { useEffect, useState } from "react";
import PagerApp from "../../apps/web/src/PagerApp";
import { DAN_CREW_CHANNEL } from "../channel.mjs";

const prefix = "/apps/signal99";
const files = prefix + "/api/desktop/files";

export default function DanReceiver() {
  const bridge = window.kirocrewDesktopWindow;
  const origin = appWebOrigin("signal99");
  const [styled, setStyled] = useState(false);
  useEffect(() => {
    if (!bridge || !styled) return;
    let cancelled = false;
    const image = new Image();
    image.src = files + "/assets/pager/d1.png";
    void image.decode().then(() => {
      if (!cancelled) bridge.ready();
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [bridge, styled]);

  if (!bridge || !origin) return null;
  return (
    <section aria-label="SIGNAL-99 desktop pager" style={{ position: "fixed", inset: 0, background: "transparent" }}>
      <style>{`html,body,#root {background:transparent !important; overflow:hidden} body::before {display:none !important}
        .s99-panel-tools {height:18px;display:flex;justify-content:flex-end;-webkit-app-region:drag}
        .s99-panel-close {background:#242b2a;color:#f1f3e9;border:0;border-radius:6px;padding:0 7px;-webkit-app-region:no-drag}
        .rx-fit {width:100% !important} .rx-d1 * {-webkit-app-region:no-drag}
        .rx-d1 {-webkit-app-region:drag}`}</style>
      <link rel="stylesheet" href={files + "/assets/pager/d1.css"} onLoad={() => setStyled(true)} />
      <div className="s99-panel-tools">
        <button className="s99-panel-close" type="button" aria-label="Close desktop pager" onClick={() => bridge.close()}>×</button>
      </div>
      <PagerApp desktop={{ prefix, channel: DAN_CREW_CHANNEL, webOrigin: origin }} />
    </section>
  );
}
