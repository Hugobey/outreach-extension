import type { NameKind } from "./types.ts";

const COMPANY_WORD =
  /^(inc|llc|ltd|gmbh|corp|corporation|incorporated|company|limited|studio|studios|labs|lab|games|game|digital|apps|app|team|group|holdings|co|ltda|sarl|sas|oy|ab|plc|lp|llp)$/i;

const LEGAL_SUFFIX =
  /^(inc|llc|ltd|gmbh|corp|corporation|incorporated|limited|co|plc|lp|llp|ag|sa|sas|sarl|oy|ab|ltda|pc|pllc|nv|bv|srl|sl)$/i;

const SOFT_SHORT = /^(lab|app|game)$/i;

/** Title-case a shouted word when it is not a short acronym or legal suffix. "MUZZA" becomes "Muzza". "HQ LLC" stays. */
export function softenCaps(value: string): string {
  return value
    .trim()
    .replace(/\S+/g, (word) => {
      const core = word.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
      if (!core) return word;
      const letters = core.replace(/[^\p{L}]/gu, "");
      if (!letters) return word;
      const shouted = letters === letters.toLocaleUpperCase() && letters !== letters.toLocaleLowerCase();
      if (!shouted) return word;
      const bare = core.replace(/[.’']/g, "");
      if (LEGAL_SUFFIX.test(bare)) return word;
      if ([...letters].length <= 3 && !SOFT_SHORT.test(bare)) return word;
      const softened = core.charAt(0).toLocaleUpperCase() + core.slice(1).toLocaleLowerCase();
      return word.replace(core, softened);
    })
    .replace(/\s+/g, " ")
    .trim();
}

function wordToken(word: string): string {
  return word.replace(/[.’'.,]/g, "");
}

/** Drop a trailing legal form. "Sylvi Ltd" and "HQ LLC" become "Sylvi" and "HQ". "Northstar Lab" stays. */
export function stripLegalSuffix(value: string): string {
  const words = value.trim().split(/\s+/);
  while (words.length > 1 && LEGAL_SUFFIX.test(wordToken(words[words.length - 1] ?? ""))) words.pop();
  return words.join(" ");
}

/** "Sylvi: Language Penpals" and "Language Penpals - Sylvi" become "Sylvi". The shorter side wins. A tie keeps the left side. */
export function shortAppTitle(value: string): string {
  const text = value.trim();
  if (!/[:\-]/.test(text)) return text;
  const parts = text.split(/[:\-]/).map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return "";
  let best = parts[0] ?? "";
  for (const part of parts.slice(1)) {
    if (part.length < best.length) best = part;
  }
  return best;
}

/** First word of a person, with one capital letter. "abderrahim lachgar" becomes "Abderrahim". */
export function givenName(value: string): string {
  const word = value.trim().split(/\s+/)[0] ?? "";
  if (!word) return "";
  return word.charAt(0).toLocaleUpperCase() + word.slice(1);
}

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
  if (words.some((word) => COMPANY_WORD.test(wordToken(word)))) return true;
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
  if (!first && last && isPersonName(last, company, app)) return "last_name";
  if (contact && !isPersonName(contact, company, app)) return "company";
  return "none";
}

export function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return slug || "field";
}
