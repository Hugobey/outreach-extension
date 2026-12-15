import { useReducedMotion } from "motion/react";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

export function DeskLight() {
  const reduce = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (reduce) return;
    const node = ref.current;
    if (!node) return;
    const move = (event: PointerEvent) => {
      node.style.setProperty("--x", `${event.clientX}px`);
      node.style.setProperty("--y", `${event.clientY}px`);
    };
    window.addEventListener("pointermove", move, { passive: true });
    return () => window.removeEventListener("pointermove", move);
  }, [reduce]);

  return createPortal(
    <div ref={ref} className={reduce ? "desk-light is-still" : "desk-light"} aria-hidden="true" />,
    document.body,
  );
}
