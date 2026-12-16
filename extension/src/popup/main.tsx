import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { OutreachProvider } from "./store.tsx";
import "sonner/dist/styles.css";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <OutreachProvider>
      <App />
    </OutreachProvider>
  </StrictMode>,
);
