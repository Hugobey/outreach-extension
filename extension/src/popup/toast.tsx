import { createPortal } from "react-dom";
import { Toaster, toast } from "sonner";
import { isWebApp } from "../lib/auth.ts";

/** Non-blocking note. The same id replaces a toast instead of adding another. */
export function inform(message: string, id?: string): void {
  toast(message, { id, duration: 6500 });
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
      closeButton={false}
    />,
    document.body,
  );
}
