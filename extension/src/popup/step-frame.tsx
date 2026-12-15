import type { ReactNode } from "react";

export type StepFrameProps = { step: string; children: ReactNode };

let frame: ((props: StepFrameProps) => ReactNode) | null = null;

export function setStepFrame(next: (props: StepFrameProps) => ReactNode): void {
  frame = next;
}

export function StepBody({ step, children }: StepFrameProps) {
  if (!frame) return <main className="main">{children}</main>;
  const Frame = frame;
  return <Frame step={step}>{children}</Frame>;
}
