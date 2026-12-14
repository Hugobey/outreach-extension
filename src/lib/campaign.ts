import { statusRange } from "./google.ts";
import { isAppStoreUrl, isPlayStoreUrl, normalizeEmail } from "./mapping.ts";
import { messageHeaderId } from "./mime.ts";
import { personalizeMessage } from "./personalize.ts";
import { templateLabel } from "./style.ts";
import type { Mapping, MappingField, PreparedProspect, ReviewStatus, Rule, SendStatus, Settings, SheetData, Template, Validation } from "./types.ts";

const MATCH_FIELDS = ["full_name", "first_name", "last_name", "company_name", "app_name", "app_store_url", "website"] as const;

/** Stable identity for a lead. Email wins. A row with no email falls back to the contact and app. */
export function prospectMatchKey(prospect: { to: string; fields: Record<string, string> }): string {
  const email = prospect.to.trim().toLowerCase();
  if (email) return `email:${email}`;
  const bits = MATCH_FIELDS.map((key) => (prospect.fields[key] ?? "").trim().toLowerCase());
  return `contact:${bits.join("|")}`;
}

function indexedProspects(prospects: PreparedProspect[]): Map<string, PreparedProspect> {
  const map = new Map<string, PreparedProspect>();
  const seen = new Map<string, number>();
  for (const prospect of prospects) {
    const base = prospectMatchKey(prospect);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    map.set(count === 1 ? base : `${base}#${count}`, prospect);
  }
  return map;
}

function foldSearch(value: string): string {
  return value.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

/** Email, contact name, and app name. An empty query matches every lead. */
export function matchesReviewQuery(prospect: PreparedProspect, query: string): boolean {
  const needle = foldSearch(query.trim());
  if (!needle) return true;
  const fields = prospect.fields;
  const haystack = foldSearch(
    [prospect.to, fields.email, fields.full_name, fields.first_name, fields.last_name, fields.company_name, fields.app_name, fields.app_label]
      .filter(Boolean)
      .join("\n"),
  );
  return haystack.includes(needle);
}

/** Copy the sheet Status cell onto leads that are still there. Leave the message alone. */
export function applyLiveStatuses(prospects: PreparedProspect[], headers: string[], rows: string[][], mappings: Mapping[]): PreparedProspect[] {
  if (!mappings.some((mapping) => mapping.field === "status")) return prospects;
  const seen = new Map<string, number>();
  const statuses = new Map<string, string>();
  for (const row of rows) {
    const fields = fieldsFromRow(headers, row, mappings);
    const base = prospectMatchKey({ to: fields.email ?? "", fields });
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    statuses.set(count === 1 ? base : `${base}#${count}`, (fields.status ?? "").trim());
  }
  const used = new Map<string, number>();
  let changed = false;
  const next = prospects.map((prospect) => {
    const base = prospectMatchKey(prospect);
    const count = (used.get(base) ?? 0) + 1;
    used.set(base, count);
    const status = statuses.get(count === 1 ? base : `${base}#${count}`);
    if (status === undefined || status === (prospect.fields.status ?? "").trim()) return prospect;
    changed = true;
    return { ...prospect, fields: { ...prospect.fields, status } };
  });
  return changed ? next : prospects;
}

/** Keep review, edits, and send state for leads that are still on the sheet. Drop the rest. */
export function syncPreparedRows(previous: PreparedProspect[], fresh: PreparedProspect[], campaignId: string): PreparedProspect[] {
  const prior = indexedProspects(previous);
  const seen = new Map<string, number>();
  const drafted = fresh.map((item) => {
    const base = prospectMatchKey(item);
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    const old = prior.get(count === 1 ? base : `${base}#${count}`);
    if (!old) return { prospect: item, kept: false };
    return {
      kept: true,
      prospect: {
        ...item,
        id: old.id,
        edited: old.edited,
        subject: old.edited ? old.subject : item.subject,
        body: old.edited ? old.body : item.body,
        validation: old.validation,
        suppressed: old.suppressed,
        review: old.review,
        send: old.send,
        templateId: old.send === "sent" || old.edited ? old.templateId || item.templateId : item.templateId,
        templateName: old.send === "sent" || old.edited ? old.templateName || item.templateName : item.templateName,
        retryable: old.retryable,
        attempts: old.attempts,
        gmailMessageId: old.gmailMessageId,
        messageHeaderId: old.messageHeaderId,
        error: old.error,
        errorClass: old.errorClass,
      },
    };
  });
  const usedIds = new Set(drafted.filter((item) => item.kept).map((item) => item.prospect.id));
  return drafted.map((item, index) => {
    if (item.kept) return item.prospect;
    let id = item.prospect.id;
    if (usedIds.has(id)) id = `${item.prospect.id}-new`;
    while (usedIds.has(id)) id = `${id}-${index + 1}`;
    usedIds.add(id);
    return id === item.prospect.id ? item.prospect : { ...item.prospect, id, messageHeaderId: messageHeaderId(campaignId, id) };
  });
}

export function fieldsFromRow(headers: string[], row: string[], mappings: Mapping[]): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const mapping of mappings) {
    if (mapping.field === "ignore") continue;
    const index = headers.indexOf(mapping.column);
    const value = index >= 0 ? (row[index] ?? "").trim() : "";
    if (mapping.field === "custom") {
      fields[mapping.customKey] = value;
      continue;
    }
    if (mapping.field === "email") {
      fields.email = normalizeEmail(value);
      continue;
    }
    if (isPlayStoreUrl(value)) {
      if (!fields.play_store_url) fields.play_store_url = value;
      continue;
    }
    if (isAppStoreUrl(value)) {
      if (!fields.app_store_url) fields.app_store_url = value;
      continue;
    }
    fields[mapping.field] = value;
  }
  return fields;
}

export function prospectCellA1(input: {
  field: MappingField;
  headers: string[];
  mappings: Mapping[];
  sheetTitle: string;
  headerRow: number;
  rowIndex: number;
}): string | undefined {
  const column = input.mappings.find((mapping) => mapping.field === input.field);
  if (!column) return undefined;
  const columnIndex = input.headers.indexOf(column.column);
  if (columnIndex < 0) return undefined;
  return statusRange(input.sheetTitle, input.headerRow, columnIndex, input.rowIndex);
}

export function prospectStatusA1(input: {
  headers: string[];
  mappings: Mapping[];
  sheetTitle: string;
  headerRow: number;
  rowIndex: number;
}): string | undefined {
  return prospectCellA1({ ...input, field: "status" });
}

/** Point queued writes at the current header positions. An inserted column must not inherit an old A1. */
export function refreshWriteTargets(prospects: PreparedProspect[], sheet: SheetData, mappings: Mapping[]): PreparedProspect[] {
  let changed = false;
  const headerRow = sheet.headerRow ?? 0;
  const next = prospects.map((prospect) => {
    const statusA1 = prospectStatusA1({
      headers: sheet.headers,
      mappings,
      sheetTitle: sheet.sheetTitle,
      headerRow,
      rowIndex: prospect.rowIndex,
    });
    const firstContactedA1 = prospectCellA1({
      field: "first_contacted",
      headers: sheet.headers,
      mappings,
      sheetTitle: sheet.sheetTitle,
      headerRow,
      rowIndex: prospect.rowIndex,
    });
    const templateA1 = prospectCellA1({
      field: "template",
      headers: sheet.headers,
      mappings,
      sheetTitle: sheet.sheetTitle,
      headerRow,
      rowIndex: prospect.rowIndex,
    });
    if (statusA1 === prospect.statusA1 && firstContactedA1 === prospect.firstContactedA1 && templateA1 === prospect.templateA1 && !prospect.lastContactedA1) return prospect;
    changed = true;
    return { ...prospect, statusA1, firstContactedA1, templateA1, lastContactedA1: undefined };
  });
  return changed ? next : prospects;
}

/** Status cell written after Gmail accepts a send. Matches the CRM dropdown. */
export const SHEET_STATUS_SENT = "Sent";

/**
 * Sheets date serial for a calendar day. A French locale rejects =DATE(y,m,d)
 * because the argument separator is a semicolon, and that formula shows #ERROR!.
 * The serial is the same kind of value the existing First contacted dates use.
 */
export function sheetDateSerial(now = new Date()): number {
  const day = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  const epoch = Date.UTC(1899, 11, 30);
  return Math.round((day - epoch) / 86400000);
}

/** Calendar day shown in the extension's own sheet preview. */
export function sheetDateLabel(now = new Date()): string {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

/** Matches the date format on the recent First contacted cells. */
export const SHEET_DATE_PATTERN = "yyyy-mm-dd";

export function outreachLabel(prospect: { send: SendStatus; review: ReviewStatus }): string {
  if (prospect.send === "sent") return "Sent";
  if (prospect.send === "failed") return "Failed";
  if (prospect.send === "unknown") return "Unknown";
  if (prospect.send === "sending" || prospect.send === "queued") return "Queued";
  if (prospect.review === "approved") return "Approved";
  if (prospect.review === "skipped") return "Skipped";
  if (prospect.review === "invalid") return "Invalid";
  return "Pending review";
}

export function writeLocalColumn(sheet: SheetData, mappings: Mapping[], field: MappingField, rowIndex: number, label: string): SheetData {
  const status = mappings.find((mapping) => mapping.field === field);
  if (!status) return sheet;
  const columnIndex = sheet.headers.indexOf(status.column);
  const index = rowIndex - 1;
  if (columnIndex < 0 || index < 0 || index >= sheet.rows.length) return sheet;
  const rows = sheet.rows.map((row, rowNumber) => {
    if (rowNumber !== index) return row;
    const next = row.slice();
    while (next.length <= columnIndex) next.push("");
    next[columnIndex] = label;
    return next;
  });
  return { ...sheet, rows };
}

export function writeLocalStatus(sheet: SheetData, mappings: Mapping[], rowIndex: number, label: string): SheetData {
  return writeLocalColumn(sheet, mappings, "status", rowIndex, label);
}

const QUIET_COLUMN_FIELDS = new Set<MappingField>(["status", "first_contacted", "last_contacted", "template"]);

/** Copy send columns from a fresh read. Those cells change after a send and must not ask for a new mapping. */
export function copyQuietColumns(sheet: SheetData, mappings: Mapping[], headers: string[], rows: string[][]): SheetData {
  if (sheet.headers.join("\n") !== headers.join("\n")) return sheet;
  const indexes = mappings
    .filter((mapping) => QUIET_COLUMN_FIELDS.has(mapping.field))
    .map((mapping) => headers.indexOf(mapping.column))
    .filter((index) => index >= 0);
  if (!indexes.length) return sheet;
  let changed = false;
  const nextRows = sheet.rows.map((row, rowIndex) => {
    const source = rows[rowIndex];
    if (!source) return row;
    let next = row;
    for (const index of indexes) {
      const value = source[index] ?? "";
      if ((next[index] ?? "") === value) continue;
      if (next === row) next = row.slice();
      while (next.length <= index) next.push("");
      next[index] = value;
      changed = true;
    }
    return next;
  });
  return changed ? { ...sheet, rows: nextRows } : sheet;
}

export function buildProspect(input: {
  campaignId: string;
  rowIndex: number;
  headers: string[];
  row: string[];
  mappings: Mapping[];
  template: Template;
  rules: Rule[];
  settings: Settings;
  validation: Validation;
  suppressed: boolean;
  sheetTitle: string;
  headerRow: number;
}): PreparedProspect {
  const raw = fieldsFromRow(input.headers, input.row, input.mappings);
  raw.sender_name = input.settings.senderName.trim();
  const rendered = personalizeMessage(input.template.subject, input.template.body, raw, input.rules);
  const id = `row-${input.rowIndex}`;
  const warnings: string[] = [];
  if (!raw.sender_name) warnings.push("The sign-off has no name yet.");
  if (input.validation.status === "unverified") warnings.push("This mailbox could not be verified.");
  if (input.suppressed) warnings.push("This address is on the suppression list.");
  return {
    id,
    rowIndex: input.rowIndex,
    fields: rendered.context,
    to: (rendered.context.email ?? "").trim(),
    subject: rendered.subject,
    body: rendered.body,
    edited: false,
    validation: input.validation,
    suppressed: input.suppressed,
    review: "pending",
    send: "idle",
    retryable: false,
    attempts: 0,
    gmailMessageId: "",
    messageHeaderId: messageHeaderId(input.campaignId, id),
    error: "",
    errorClass: "",
    warnings,
    statusA1: prospectStatusA1({
      headers: input.headers,
      mappings: input.mappings,
      sheetTitle: input.sheetTitle,
      headerRow: input.headerRow,
      rowIndex: input.rowIndex,
    }),
    firstContactedA1: prospectCellA1({
      field: "first_contacted",
      headers: input.headers,
      mappings: input.mappings,
      sheetTitle: input.sheetTitle,
      headerRow: input.headerRow,
      rowIndex: input.rowIndex,
    }),
    templateA1: prospectCellA1({
      field: "template",
      headers: input.headers,
      mappings: input.mappings,
      sheetTitle: input.sheetTitle,
      headerRow: input.headerRow,
      rowIndex: input.rowIndex,
    }),
    templateId: input.template.id,
    templateName: templateLabel(input.template.name),
  };
}

export function withLink(value: string): string {
  const text = value.trim();
  if (!text) return "";
  if (/^https?:\/\//i.test(text)) return text;
  if (text.includes("@")) return "";
  return `https://${text}`;
}
