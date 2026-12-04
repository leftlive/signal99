import { StrictMode, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import "./v4.css";
import ShowcaseApp from "./ShowcaseApp";
import "./index.css";

function OfflineShowcase() {
  useLayoutEffect(() => {
    // The fragment target enters the document when React mounts the static entry.
    const target = document.getElementById(location.hash.slice(1));
    target?.scrollIntoView();
  }, []);

  return <ShowcaseApp />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode><OfflineShowcase /></StrictMode>,
);
