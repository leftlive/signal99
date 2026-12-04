import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import CrewConsole from "./components/CrewConsole";
import PagerApp from "./PagerApp";
import ShowcaseApp from "./ShowcaseApp";
import { isShowcaseRoute } from "./lib/showcaseChannel";
import "./index.css";

// /pager is the shared D1 receiver (judge iframe, tab, Mac WKWebView).
const isPager = location.pathname.replace(/\/+$/, "") === "/pager";
const crew = new URLSearchParams(location.search).get("host") === "crew";
const isShowcase = !isPager && !crew && isShowcaseRoute(location.pathname, location.search);
if (isPager) {
  document.title = "S-99 RX";
  document.documentElement.classList.add("rx-document");
  document.body.classList.add("rx-document");
}
else if (isShowcase) document.title = "SIGNAL-99 — Hand off the shift";

createRoot(document.getElementById("root")!).render(
  <StrictMode>{isPager ? <PagerApp /> : crew ? <CrewConsole /> : isShowcase ? <ShowcaseApp /> : <App />}</StrictMode>,
);
