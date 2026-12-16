import { STORAGE_KEY } from "../../extension/src/lib/storage.ts";
import type { Template } from "../../extension/src/lib/types.ts";

const IMPORT_URL = "/imported-templates.json";
/** One shot. Deleting a template later stays deleted on the next refresh. */
const IMPORTED_FLAG = "mg-outreach-templates-imported";

function cleanTemplate(value: unknown): Template | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (typeof item.id !== "string" || item.id.trim() === "") return null;
  if (typeof item.name !== "string" || typeof item.subject !== "string" || typeof item.body !== "string") return null;
  return { id: item.id, name: item.name, subject: item.subject, body: item.body };
}

function templateIdOf(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const id = (value as { id?: unknown }).id;
  return typeof id === "string" ? id : "";
}

/** Copy extension templates into saved web state. Other fields stay as they are. */
export function mergeImportedTemplates(saved: Record<string, unknown> | null, payload: unknown): Record<string, unknown> | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  if (!Array.isArray(record.templates)) return null;
  const incoming = record.templates.map(cleanTemplate).filter((item): item is Template => item !== null);
  if (!incoming.length) return null;

  const existingList = saved && Array.isArray(saved.templates) ? saved.templates : [];
  const incomingIds = new Set(incoming.map((item) => item.id));
  const extras = existingList.filter((item) => {
    const id = templateIdOf(item);
    return id !== "" && !incomingIds.has(id);
  });
  const templates = [...incoming, ...extras];

  const requested = typeof record.templateId === "string" ? record.templateId : "";
  const alreadyThere = existingList.some((item) => templateIdOf(item) === requested && requested !== "");
  const currentId = saved && typeof saved.templateId === "string" && saved.templateId ? saved.templateId : "intro";
  const templateId =
    !alreadyThere && currentId === "intro" && incoming.some((item) => item.id === requested) ? requested : currentId;

  return { ...(saved ?? {}), templates, templateId };
}

export async function importExtensionTemplates(): Promise<void> {
  try {
    if (localStorage.getItem(IMPORTED_FLAG) === "1") return;
  } catch {
    return;
  }

  let response: Response;
  try {
    response = await fetch(IMPORT_URL, { cache: "no-store" });
  } catch {
    return;
  }
  if (!response.ok) return;

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return;
  }

  let saved: Record<string, unknown> | null = null;
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
      saved = parsed as Record<string, unknown>;
    } catch {
      return;
    }
  }

  const next = mergeImportedTemplates(saved, payload);
  if (!next) return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  localStorage.setItem(IMPORTED_FLAG, "1");
}
