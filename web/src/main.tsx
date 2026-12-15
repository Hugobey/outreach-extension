import "./install-chrome.ts";
import "../../extension/src/popup/styles.css";
import "./theme.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../../extension/src/popup/App.tsx";
import { OutreachProvider } from "../../extension/src/popup/store.tsx";

const flag = globalThis as { __mgOutreachQueue?: boolean };
if (!flag.__mgOutreachQueue) {
  flag.__mgOutreachQueue = true;
  await import("../../extension/src/background/index.ts");
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OutreachProvider>
      <App />
    </OutreachProvider>
  </StrictMode>,
);
