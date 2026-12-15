import { isToContact } from "./mapping.ts";
import type { Mapping } from "./types.ts";

export type TemplateStat = {
  name: string;
  contacted: number;
  waiting: number;
  replied: number;
  booked: number;
  declined: number;
};

export type TemplateReport = {
  templates: TemplateStat[];
  unrecorded: TemplateStat | null;
};

const BOOKED = new Set(["booked", "proposal sent", "won", "closed / won", "closed/won"]);
const REPLIED = new Set(["replied", "replied & followed-up", "replied and followed-up", "in discussion"]);
const DECLINED = new Set(["not interested"]);
const WAITING = new Set(["sent", "follow up 1", "follow up 2", "follow-up", "follow up"]);

function foldStatus(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

function emptyStat(name: string): TemplateStat {
  return { name, contacted: 0, waiting: 0, replied: 0, booked: 0, declined: 0 };
}

function addOutcome(stat: TemplateStat, status: string): void {
  const folded = foldStatus(status);
  stat.contacted += 1;
  if (BOOKED.has(folded)) {
    stat.booked += 1;
    stat.replied += 1;
    return;
  }
  if (REPLIED.has(folded)) {
    stat.replied += 1;
    return;
  }
  if (DECLINED.has(folded)) stat.declined += 1;
  else if (WAITING.has(folded)) stat.waiting += 1;
}

/** Group sheet rows by the template name written at send time. */
export function templateReport(headers: string[], rows: string[][], mappings: Mapping[]): TemplateReport {
  const templateColumn = mappings.find((mapping) => mapping.field === "template")?.column;
  const statusColumn = mappings.find((mapping) => mapping.field === "status")?.column;
  const templateIndex = templateColumn ? headers.indexOf(templateColumn) : -1;
  const statusIndex = statusColumn ? headers.indexOf(statusColumn) : -1;
  const named = new Map<string, TemplateStat>();
  const blank = emptyStat("No template recorded");
  for (const row of rows) {
    const status = statusIndex >= 0 ? (row[statusIndex] ?? "") : "";
    const template = templateIndex >= 0 ? (row[templateIndex] ?? "").trim() : "";
    const contacted = Boolean(template) || (status.trim() !== "" && !isToContact(status));
    if (!contacted) continue;
    if (!template) {
      addOutcome(blank, status);
      continue;
    }
    const stat = named.get(template) ?? emptyStat(template);
    addOutcome(stat, status);
    named.set(template, stat);
  }
  const templates = [...named.values()].sort((left, right) => {
    const leftRate = left.contacted ? left.replied / left.contacted : 0;
    const rightRate = right.contacted ? right.replied / right.contacted : 0;
    if (rightRate !== leftRate) return rightRate - leftRate;
    if (right.booked !== left.booked) return right.booked - left.booked;
    if (right.contacted !== left.contacted) return right.contacted - left.contacted;
    return left.name.localeCompare(right.name);
  });
  return { templates, unrecorded: blank.contacted ? blank : null };
}

export function templateRate(part: number, total: number): string {
  if (!total) return "0%";
  return `${Math.round((part / total) * 100)}%`;
}
