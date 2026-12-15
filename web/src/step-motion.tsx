import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { ReactNode } from "react";

export function StepMotion({ step, children }: { step: string; children: ReactNode }) {
  const reduce = useReducedMotion();
  if (reduce) return <main className="main">{children}</main>;
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.main
        key={step}
        className="main"
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -8 }}
        transition={{ type: "spring", stiffness: 420, damping: 34, opacity: { duration: 0.18 } }}
      >
        {children}
      </motion.main>
    </AnimatePresence>
  );
}
