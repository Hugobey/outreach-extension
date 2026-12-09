import { fieldsFromRow } from "./campaign.ts";
import { createdColumnIndex } from "./mapping.ts";
import { shortAppTitle } from "./names.ts";
import type { Mapping } from "./types.ts";

export const FOLLOW_UP_STATUSES = [
  { key: "replied", label: "Replied" },
  { key: "follow up 1", label: "Follow up 1" },
  { key: "follow up 2", label: "Follow up 2" },
  { key: "in discussion", label: "In discussion" },
  { key: "booked", label: "Booked" },
  { key: "proposal sent", label: "Proposal sent" },
] as const;

const FOLLOW_KEYS = new Set<string>(FOLLOW_UP_STATUSES.map((status) => status.key));

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, janvier: 1,
  feb: 2, february: 2, fevrier: 2,
  mar: 3, march: 3, mars: 3,
  apr: 4, april: 4, avril: 4,
  may: 5, mai: 5,
  jun: 6, june: 6, juin: 6,
  jul: 7, july: 7, juillet: 7,
  aug: 8, august: 8, aout: 8,
  sep: 9, sept: 9, september: 9, septembre: 9,
  oct: 10, october: 10, octobre: 10,
  nov: 11, november: 11, novembre: 11,
  dec: 12, december: 12, decembre: 12,
};

export type FollowLead = {
  rowIndex: number;
  title: string;
  person: string;
  email: string;
  status: string;
  statusKey: string;
  created: string;
  createdAt: number | null;
  mrr: string;
};

export type FollowGroup = {
  key: string;
  label: string;
  leads: FollowLead[];
};

type ProspectStatus = { rowIndex: number; fields: Record<string, string> };

function plainStatus(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\bfollowup\b/g, "follow up");
}

export function followUpKey(status: string | undefined): string | null {
  const key = plainStatus(status ?? "");
  return FOLLOW_KEYS.has(key) ? key : null;
}

function stamp(year: number, month: number, day: number): number | null {
  if (year < 100) year += year >= 70 ? 1900 : 2000;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utc = Date.UTC(year, month - 1, day);
  const check = new Date(utc);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return utc;
}

/** Day-first when both numbers could be a month, matching a French sheet. */
export function createdStamp(value: string): number | null {
  const text = value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/(\d)\.(\d)/g, "$1/$2")
    .replace(/\./g, "");
  if (!text) return null;
  if (/^\d+(\.\d+)?$/.test(value.trim())) {
    const serial = Number(value.trim());
    if (serial >= 20000 && serial <= 80000) return Date.UTC(1899, 11, 30) + Math.round(serial) * 86400000;
    return null;
  }
  const iso = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:\s.*)?$/);
  if (iso) return stamp(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const numeric = text.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})$/);
  if (numeric) {
    let day = Number(numeric[1]);
    let month = Number(numeric[2]);
    const year = Number(numeric[3]);
    if (month > 12 && day <= 12) [day, month] = [month, day];
    return stamp(year, month, day);
  }
  const dayFirst = text.match(/^(\d{1,2})\s+([a-z]+)\s+(\d{4})$/);
  if (dayFirst && MONTHS[dayFirst[2] ?? ""]) return stamp(Number(dayFirst[3]), MONTHS[dayFirst[2] ?? ""] ?? 0, Number(dayFirst[1]));
  const monthFirst = text.match(/^([a-z]+)\s+(\d{1,2}),?\s+(\d{4})$/);
  if (monthFirst && MONTHS[monthFirst[1] ?? ""]) return stamp(Number(monthFirst[3]), MONTHS[monthFirst[1] ?? ""] ?? 0, Number(monthFirst[2]));
  return null;
}

function leadTitle(fields: Record<string, string>, rowIndex: number): { title: string; person: string; email: string } {
  const person = fields.full_name || [fields.first_name, fields.last_name].filter(Boolean).join(" ") || fields.company_name || "";
  const email = (fields.email ?? "").trim();
  const title = shortAppTitle(fields.app_name || fields.app_label || "") || person || email || `Row ${rowIndex}`;
  return { title, person: person !== title ? person : "", email };
}

function byCreated(a: FollowLead, b: FollowLead): number {
  if (a.createdAt === null && b.createdAt === null) return a.rowIndex - b.rowIndex;
  if (a.createdAt === null) return 1;
  if (b.createdAt === null) return -1;
  if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
  return a.rowIndex - b.rowIndex;
}

export function groupHotLeads(input: {
  headers: string[];
  rows: string[][];
  mappings: Mapping[];
  prospects?: ProspectStatus[];
}): { groups: FollowGroup[]; usesCreatedDate: boolean } {
  const createdIndex = createdColumnIndex(input.headers, input.mappings);
  const byRow = new Map((input.prospects ?? []).map((prospect) => [prospect.rowIndex, prospect]));
  const leads: FollowLead[] = [];
  input.rows.forEach((row, index) => {
    const fields = fieldsFromRow(input.headers, row, input.mappings);
    const rowIndex = index + 1;
    const prospect = byRow.get(rowIndex);
    const status = (prospect?.fields.status ?? fields.status ?? "").trim();
    const statusKey = followUpKey(status);
    if (!statusKey) return;
    const created = createdIndex >= 0 ? (row[createdIndex] ?? "").trim() : (fields.created ?? "").trim();
    const names = leadTitle({ ...fields, ...prospect?.fields, status }, rowIndex);
    const mrr = (fields.estimated_mrr ?? "").trim();
    leads.push({
      rowIndex,
      title: names.title,
      person: names.person,
      email: names.email || (prospect?.fields.email ?? "").trim(),
      status,
      statusKey,
      created,
      createdAt: createdStamp(created),
      mrr: mrr && !/^mrr\b/i.test(mrr) ? `MRR ${mrr}` : mrr,
    });
  });
  const groups = FOLLOW_UP_STATUSES.map((status) => ({
    key: status.key,
    label: status.label,
    leads: leads.filter((lead) => lead.statusKey === status.key).sort(byCreated),
  })).filter((group) => group.leads.length > 0);
  return { groups, usesCreatedDate: createdIndex >= 0 };
}
