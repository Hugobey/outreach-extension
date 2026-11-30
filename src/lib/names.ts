import type { NameKind } from "./types.ts";

const COMPANY_WORD =
  /^(inc|llc|ltd|gmbh|corp|corporation|company|studio|studios|labs|lab|games|game|digital|apps|app|team|group|holdings|co|ltda|sarl|sas|oy|ab)$/i;

export function sameText(a?: string, b?: string): boolean {
  const left = (a ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  const right = (b ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  return left.length > 0 && left === right;
}

export function looksLikeCompany(value: string): boolean {
  const text = value.trim();
  if (!text || text.includes("@")) return false;
  if (/\d/.test(text)) return true;
  const words = text.split(/\s+/);
  if (words.some((word) => COMPANY_WORD.test(word.replace(/[.,]/g, "")))) return true;
  return false;
}

export function isPersonName(value: string, company = "", app = ""): boolean {
  const text = value.trim();
  if (!text || text.includes("@")) return false;
  if (sameText(text, company) || sameText(text, app)) return false;
  if (looksLikeCompany(text)) return false;
  const words = text.split(/\s+/);
  if (words.length < 1 || words.length > 3) return false;
  return words.every((word) => /^[\p{L}][\p{L}'’.-]*$/u.test(word));
}

export function parseContact(value: string): { fullName: string; companyHint: string } {
  const match = value.trim().match(/^(.*?)\s+\(([^)]+)\)\s*$/);
  if (!match) return { fullName: value.trim(), companyHint: "" };
  return { fullName: match[1].trim(), companyHint: match[2].trim() };
}

export function classifyContact(fields: {
  first_name?: string;
  last_name?: string;
  full_name?: string;
  company_name?: string;
  app_name?: string;
}): NameKind {
  const company = fields.company_name ?? "";
  const app = fields.app_name ?? "";
  const first = (fields.first_name ?? "").trim();
  const last = (fields.last_name ?? "").trim();
  const full = (fields.full_name ?? "").trim();
  const contact = full || [first, last].filter(Boolean).join(" ");
  if (first && isPersonName(first, company, app)) return "first_name";
  if (contact && (sameText(contact, company) || sameText(contact, app) || looksLikeCompany(contact))) return "company";
  if (!first && last && isPersonName(last, company, app)) return "last_name";
  return "none";
}

export function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return slug || "field";
}
