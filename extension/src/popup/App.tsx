import { useLayoutEffect, useState } from "react";
import { isWebApp } from "../lib/auth.ts";
import type { StepId } from "../lib/types.ts";
import { ConnectScreen, GenerateScreen, ImportScreen, MapScreen, MappingCheck, ResultsScreen, ReviewScreen, SendScreen, SettingsDrawer, STEP_ORDER, TemplateScreen } from "./screens.tsx";
import { useOutreach } from "./store.tsx";
import { StepBody } from "./step-frame.tsx";
import { AppToaster, dismissToasts } from "./toast.tsx";
import { Gem } from "./ui.tsx";

function available(step: StepId, hasSheet: boolean, hasCampaign: boolean, hasApproved: boolean): boolean {
  if (step === "connect" || step === "import") return true;
  if (step === "map" || step === "template" || step === "generate") return hasSheet;
  if (step === "review" || step === "results") return hasCampaign;
  return hasApproved;
}

function StepNav({ index, hasSheet, hasCampaign, hasApproved, step, onStep }: {
  index: number;
  hasSheet: boolean;
  hasCampaign: boolean;
  hasApproved: boolean;
  step: StepId;
  onStep: (step: StepId) => void;
}) {
  return (
    <nav className="rail" aria-label="Workflow">
      <div className="track" aria-hidden="true"><span style={{ width: `${((index + 1) / STEP_ORDER.length) * 100}%` }} /></div>
      <ol className="step-list">
        {STEP_ORDER.map((item, stepIndex) => (
          <li key={item.id}>
            <button
              type="button"
              className={item.id === step ? "on" : ""}
              disabled={!available(item.id, hasSheet, hasCampaign, hasApproved)}
              onClick={() => onStep(item.id)}
            >
              {stepIndex + 1} {item.label}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}

export function App() {
  const { state, go, notice, disconnect } = useOutreach();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const web = isWebApp();
  const index = Math.max(0, STEP_ORDER.findIndex((step) => step.id === state.step));
  const hasSheet = Boolean(state.sheet);
  const hasCampaign = Boolean(state.campaign);
  const hasApproved = Boolean(state.campaign?.prospects.some((prospect) => prospect.review === "approved"));
  useLayoutEffect(() => {
    dismissToasts();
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
  const steps = (
    <StepNav
      index={index}
      hasSheet={hasSheet}
      hasCampaign={hasCampaign}
      hasApproved={hasApproved}
      step={state.step}
      onStep={go}
    />
  );

  return (
    <div className={web ? "app web-shell" : "app"} data-step={state.step}>
      <header className="top">
        <div className="brand">
          <Gem />
          <div>
            <strong>MobileGems</strong>
            <span>{state.account?.email || "Outreach"}</span>
          </div>
        </div>
        {web && steps}
        <div className="top-actions">
          {state.account && <button type="button" className="text-button" data-action="log-out" onClick={() => void disconnect()}>Log out</button>}
          <button
            type="button"
            className={settingsOpen ? "icon-button on" : "icon-button"}
            aria-label="Settings"
            aria-expanded={settingsOpen}
            onClick={(event) => {
              event.currentTarget.focus();
              setSettingsOpen((open) => !open);
            }}
          >
            ···
          </button>
        </div>
      </header>
      {!web && steps}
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
