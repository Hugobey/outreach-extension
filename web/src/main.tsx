import "./install-chrome.ts";
import "../../extension/src/popup/styles.css";
import "./theme.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { setStepFrame } from "../../extension/src/popup/step-frame.tsx";
import { App } from "../../extension/src/popup/App.tsx";
import { OutreachProvider } from "../../extension/src/popup/store.tsx";
import { DeskLight } from "./desk-light.tsx";
import { importExtensionTemplates } from "./import-templates.ts";
import { StepMotion } from "./step-motion.tsx";

setStepFrame(StepMotion);

await importExtensionTemplates();

const flag = globalThis as { __mgOutreachQueue?: boolean };
if (!flag.__mgOutreachQueue) {
  flag.__mgOutreachQueue = true;
  await import("../../extension/src/background/index.ts");
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <DeskLight />
    <OutreachProvider>
      <App />
    </OutreachProvider>
  </StrictMode>,
);
