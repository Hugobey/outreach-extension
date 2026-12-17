import { useLayoutEffect, useState } from "react";
import { toast } from "sonner";
import { isWebApp } from "../lib/auth.ts";
import type { StepId } from "../lib/types.ts";
import { ConnectScreen, GenerateScreen, ImportScreen, MapScreen, MappingCheck, ResultsScreen, ReviewScreen, SendScreen, SettingsDrawer, STEP_ORDER, TemplateScreen } from "./screens.tsx";
import { useOutreach } from "./store.tsx";
import { StepBody } from "./step-frame.tsx";
import { AppToaster } from "./toast.tsx";
import { Gem } from "./ui.tsx";

function available(step: StepId, hasSheet: boolean, hasCampaign: boolean, hasApproved: boolean): boolean {
  if (step === "connect" || step === "import") return true;
  if (step === "map" || step === "template" || step === "generate") return hasSheet;
  if (step === "review" || step === "results") return hasCampaign;
  return hasApproved;
}

export function App() {
  const { state, go, notice, disconnect } = useOutreach();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const index = Math.max(0, STEP_ORDER.findIndex((step) => step.id === state.step));
  const hasApproved = Boolean(state.campaign?.prospects.some((prospect) => prospect.review === "approved"));
  useLayoutEffect(() => {
    toast.dismiss();
  }, [state.step]);
  const screen = {
    connect: <ConnectScreen />,
    import: <ImportScreen />,
    map: <MapScreen />,
    template: <TemplateScreen />,
    generate: <GenerateScreen />,
    review: <ReviewScreen />,
    send: <SendScreen />,
    results: <ResultsScreen />,
  }[state.step];

  return (
    <div className={isWebApp() ? "app web-shell" : "app"} data-step={state.step}>
      <header className="top">
        <div className="brand">
          <Gem />
          <div>
            <strong>MobileGems</strong>
            <span>{state.account?.email || "Outreach"}</span>
          </div>
        </div>
        <div className="top-actions">
          {state.account && <button type="button" className="text-button" data-action="log-out" onClick={() => void disconnect()}>Log out</button>}
          <button type="button" className="icon-button" aria-label="Settings" onClick={() => setSettingsOpen((open) => !open)}>
            ···
          </button>
        </div>
      </header>
      <nav className="rail" aria-label="Workflow">
        <div className="rail-meta">
          <span>Step {index + 1} of {STEP_ORDER.length}</span>
          <span>{STEP_ORDER[index]?.label}</span>
        </div>
        <div className="track" aria-hidden="true"><span style={{ width: `${((index + 1) / STEP_ORDER.length) * 100}%` }} /></div>
        <ol className="step-list">
          {STEP_ORDER.map((step, stepIndex) => (
            <li key={step.id}>
              <button
                type="button"
                className={step.id === state.step ? "on" : ""}
                disabled={!available(step.id, Boolean(state.sheet), Boolean(state.campaign), hasApproved)}
                onClick={() => go(step.id)}
              >
                {stepIndex + 1} {step.label}
              </button>
            </li>
          ))}
        </ol>
      </nav>
      <div className="stage">
        {notice && notice.tone !== "info" && (
          <p className={`notice ${notice.tone}`} role={notice.tone === "error" ? "alert" : "status"}>{notice.text}</p>
        )}
        <MappingCheck />
        <StepBody step={state.step}>{screen}</StepBody>
      </div>
      {settingsOpen && <SettingsDrawer onClose={() => setSettingsOpen(false)} />}
      <AppToaster />
    </div>
  );
}
