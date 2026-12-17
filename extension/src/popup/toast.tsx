import { createPortal } from "react-dom";
import { Toaster, toast } from "sonner";
import { isWebApp } from "../lib/auth.ts";

export type ToastTone = "info" | "warn" | "error";

const STAGGER_MS = 420;
const TOAST_MS = 7000;

type Pending = { message: string; id?: string; tone: ToastTone };

let pending: Pending[] = [];
let showTimer = 0;
let nextShowAt = 0;
const dismissTimers = new Set<number>();

function shownIds(): Array<string | number> {
  return toast.getToasts().flatMap((item) => ("dismiss" in item && item.dismiss ? [] : [item.id]));
}

function show(item: Pending): void {
  const options = { id: item.id, duration: TOAST_MS, closeButton: true };
  if (item.tone === "warn") toast.warning(item.message, options);
  else if (item.tone === "error") toast.error(item.message, options);
  else toast.info(item.message, options);
}

function pump(): void {
  if (showTimer) return;
  const wait = Math.max(0, nextShowAt - Date.now());
  showTimer = window.setTimeout(() => {
    showTimer = 0;
    const next = pending.shift();
    if (!next) return;
    show(next);
    nextShowAt = Date.now() + STAGGER_MS;
    if (pending.length) pump();
  }, wait);
}

/** Non-blocking note. The same id replaces a toast instead of adding another. */
export function inform(message: string, id?: string, tone: ToastTone = "info"): void {
  if (id) {
    const queued = pending.findIndex((item) => item.id === id);
    if (queued >= 0) {
      pending[queued] = { message, id, tone };
      return;
    }
    if (shownIds().includes(id)) {
      show({ message, id, tone });
      return;
    }
  }
  pending.push({ message, id, tone });
  pump();
}

/** Remove every toast, one after another. */
export function dismissToasts(): void {
  pending = [];
  if (showTimer) {
    window.clearTimeout(showTimer);
    showTimer = 0;
  }
  for (const timer of dismissTimers) window.clearTimeout(timer);
  dismissTimers.clear();
  const ids = shownIds();
  ids.forEach((id, index) => {
    const timer = window.setTimeout(() => {
      dismissTimers.delete(timer);
      toast.dismiss(id);
    }, index * STAGGER_MS);
    dismissTimers.add(timer);
  });
  nextShowAt = Date.now() + ids.length * STAGGER_MS;
}

export function AppToaster() {
  return createPortal(
    <Toaster
      theme={isWebApp() ? "light" : "dark"}
      position="top-right"
      expand
      visibleToasts={8}
      gap={10}
      offset={16}
      mobileOffset={12}
      closeButton
      toastOptions={{ closeButton: true, closeButtonAriaLabel: "Dismiss" }}
    />,
    document.body,
  );
}
