import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import PagerApp from "./PagerApp";
import "./index.css";

// /pager is the shared 320x220 receiver (judge iframe, tab, Mac WKWebView).
const isPager = location.pathname.replace(/\/+$/, "") === "/pager";
if (isPager) document.title = "S-99 RX";

createRoot(document.getElementById("root")!).render(<StrictMode>{isPager ? <PagerApp /> : <App />}</StrictMode>);
