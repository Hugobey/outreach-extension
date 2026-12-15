import type { ButtonHTMLAttributes, ReactNode } from "react";
import { isWebApp } from "../lib/auth.ts";

export function Gem() {
  if (isWebApp()) {
    return (
      <svg className="gem mark" viewBox="0 0 32 32" aria-hidden="true">
        <rect className="mark-face" x="1" y="1" width="30" height="30" rx="10" />
        <path className="mark-line" d="M9 13h14M9 17h10M9 21h6" />
      </svg>
    );
  }
  return (
    <svg className="gem" viewBox="0 0 32 32" aria-hidden="true">
      <rect x="1" y="1" width="30" height="30" rx="8" fill="#17191e" stroke="rgba(243,240,232,0.14)" />
      <path d="M16 6.5 24.5 16 16 25.5 7.5 16Z" fill="#3ddc97" />
      <path d="M16 6.5 7.5 16 16 16Z" fill="#14966a" />
    </svg>
  );
}

export function Primary(props: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className="primary" {...props} />;
}

export function Quiet(props: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className="quiet" {...props} />;
}

export function TextButton(props: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className="text-button" {...props} />;
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function formatDuration(ms: number): string {
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}
