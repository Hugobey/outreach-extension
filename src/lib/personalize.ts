import { htmlToText } from "./google.ts";
import { appStoreTrackerLink, normalizeEmail } from "./mapping.ts";
import { looksLikeHtml } from "./signature.ts";
import { classifyContact, givenName, isPersonName, looksLikeCompany, parseContact, sameText, shortAppTitle, softenCaps, stripLegalSuffix } from "./names.ts";
import type { Condition, Rule, TemplateVariant } from "./types.ts";

export function normalizeFields(input: Record<string, string>): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) fields[key] = (value ?? "").trim();

  if (fields.full_name && fields.full_name.includes("@") && !fields.email) {
    fields.email = fields.full_name;
    fields.full_name = "";
  }
  if (fields.email) fields.email = normalizeEmail(fields.email);
  for (const key of ["first_name", "last_name", "full_name", "company_name", "app_name"] as const) {
    if (fields[key]) fields[key] = softenCaps(fields[key]);
  }
  if (fields.company_name) fields.company_name = stripLegalSuffix(fields.company_name) || fields.company_name;

  if (fields.full_name) {
    const parsed = parseContact(fields.full_name);
    fields.full_name = parsed.fullName;
    if (!fields.company_name && parsed.companyHint) fields.company_name = parsed.companyHint;
  }

  if (fields.full_name && isPersonName(fields.full_name, fields.company_name, fields.app_name)) {
    const parts = fields.full_name.split(/\s+/);
    if (!fields.first_name) fields.first_name = parts[0] ?? "";
    if (!fields.last_name && parts.length > 1) fields.last_name = parts[parts.length - 1] ?? "";
  }

  if (
    fields.first_name &&
    (looksLikeCompany(fields.first_name) || sameText(fields.first_name, fields.company_name) || sameText(fields.first_name, fields.app_name))
  ) {
    if (!fields.full_name) fields.full_name = fields.first_name;
    fields.first_name = "";
  } else if (fields.first_name?.includes(" ") && isPersonName(fields.first_name, fields.company_name, fields.app_name)) {
    const parts = fields.first_name.split(/\s+/);
    fields.first_name = parts[0] ?? "";
    if (!fields.last_name && parts.length > 1) fields.last_name = parts[parts.length - 1] ?? "";
  }

  if (fields.first_name && !isPersonName(fields.first_name, fields.company_name, fields.app_name)) {
    fields.first_name = "";
  }
  if (fields.first_name) fields.first_name = givenName(fields.first_name);

  fields.name_kind = classifyContact(fields);
  if (fields.name_kind === "first_name" && fields.full_name) {
    const parts = fields.full_name.split(/\s+/);
    parts[0] = givenName(parts[0] ?? "");
    fields.full_name = parts.join(" ");
  }
  if (fields.name_kind === "company" && !fields.company_name) {
    const contact = fields.full_name || [fields.first_name, fields.last_name].filter(Boolean).join(" ");
    if (contact) fields.company_name = stripLegalSuffix(contact) || contact;
  }
  return fields;
}

function interpolate(value: string, fields: Record<string, string>): string {
  return value.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (_, key: string) => fields[key] ?? "");
}

export function matchesCondition(condition: Condition, fields: Record<string, string>): boolean {
  if ("all" in condition) return condition.all.every((item) => matchesCondition(item, fields));
  const current = (fields[condition.field] ?? "").trim();
  if (condition.op === "empty") return current.length === 0;
  if (condition.op === "not_empty") return current.length > 0;
  if (condition.op === "equals") return sameText(current, condition.value);
  if (condition.op === "equals_field") return sameText(current, fields[condition.other] ?? "");
  if (condition.op === "contains") return current.toLowerCase().includes(condition.value.trim().toLowerCase());
  return looksLikeCompany(current) || sameText(current, fields.company_name ?? "") || sameText(current, fields.app_name ?? "");
}

export function applyRules(fields: Record<string, string>, rules: Rule[]): Record<string, string> {
  const out = normalizeFields(fields);
  const user = rules.filter((rule) => !rule.locked && rule.enabled);
  const locked = rules.filter((rule) => rule.locked && rule.enabled);
  const written = new Set<string>();

  for (const rule of user) {
    if (written.has(rule.setField) || !matchesCondition(rule.when, out)) continue;
    out[rule.setField] = interpolate(rule.setValue, out).trim();
    written.add(rule.setField);
  }

  for (const rule of locked) {
    if ((out[rule.setField] ?? "").trim() || !matchesCondition(rule.when, out)) continue;
    out[rule.setField] = interpolate(rule.setValue, out).trim();
  }

  out.greeting = greetingFor(out);
  if (!(out.app_label ?? "").trim()) out.app_label = out.app_name || out.company_name || "your app";
  out.name_or_company = nameOrCompany(out);
  out.appstoretracker_url = appStoreTrackerLink(out.app_store_url, out.app_name);
  return out;
}

/** First name when the contact is a person. Company name when the contact is a company. */
export function nameOrCompany(fields: Record<string, string>): string {
  const kind = fields.name_kind || "";
  if (kind === "first_name" && (fields.first_name ?? "").trim()) return fields.first_name.trim();
  if (kind === "last_name" && (fields.last_name ?? "").trim()) return fields.last_name.trim();
  if ((fields.company_name ?? "").trim()) return fields.company_name.trim();
  const contact = (fields.full_name ?? "").trim();
  if (contact && !isPersonName(contact, fields.company_name, fields.app_name)) return contact;
  return "";
}

/** A company contact fills {{company_name}}. A person with no company column fills {{first_name}}. */
export function adaptRecipientTokens(template: string, fields: Record<string, string>): string {
  const kind = fields.name_kind || "none";
  if (kind === "company") return template.replace(/\{\{\s*first_name\s*\}\}/gi, "{{company_name}}");
  if ((kind === "first_name" || kind === "last_name") && !(fields.company_name ?? "").trim()) {
    const token = kind === "last_name" ? "last_name" : "first_name";
    return template.replace(/\{\{\s*company_name\s*\}\}/gi, `{{${token}}}`);
  }
  return template;
}

export function greetingFor(fields: Record<string, string>): string {
  const kind = fields.name_kind || "none";
  if (kind === "first_name" && fields.first_name) return `Hi ${fields.first_name},`;
  if (kind === "last_name" && fields.last_name) return `Hi ${fields.last_name},`;
  if (kind === "company") {
    const name = fields.company_name || fields.full_name || fields.app_name;
    return name ? `Hi ${name},` : "Hi,";
  }
  return "Hi,";
}

/** Older mail appended "team" after a company. The company name is the greeting. */
export function withoutCompanyTeam(value: string, names: string[]): string {
  let next = value;
  for (const name of names) {
    const clean = name.trim();
    if (!clean) continue;
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    next = next.replace(new RegExp(`Hi ${escaped} team,`, "g"), `Hi ${clean},`);
  }
  return next
    .replaceAll("Hi {{company_name}} team,", "Hi {{company_name}},")
    .replaceAll("Hi {{app_name}} team,", "Hi {{app_name}},")
    .replaceAll("Hi {{full_name}} team,", "Hi {{full_name}},");
}

const GREETING_LINE = /^(hi|hello|hey|dear|bonjour|salut)\b/i;

function greetPlain(body: string): string {
  if (/\{\{\s*greeting\s*\}\}/i.test(body)) return body;
  const lines = body.split("\n");
  const index = lines.findIndex((line) => line.trim());
  if (index >= 0 && GREETING_LINE.test(lines[index].trim())) {
    lines[index] = "{{greeting}}";
    return lines.join("\n");
  }
  return `{{greeting}}\n\n${body}`;
}

export function ensureGreeting(body: string): string {
  if (/\{\{\s*greeting\s*\}\}/i.test(body)) return body;
  if (!looksLikeHtml(body)) return greetPlain(body);
  const plain = htmlToText(body);
  const greeted = greetPlain(plain);
  if (greeted === `{{greeting}}\n\n${plain}`) return `<div>{{greeting}}</div>${body}`;
  const first = plain.split("\n").find((line) => line.trim()) ?? "";
  if (first && greeted.startsWith("{{greeting}}")) return body.replace(first, "{{greeting}}");
  return body;
}

function evaluateExpression(expression: string, fields: Record<string, string>): boolean {
  const inequality = expression.match(/^([a-z0-9_]+)\s*!=\s*["']([^"']*)["']$/i);
  if (inequality) return !sameText(fields[inequality[1]] ?? "", inequality[2]);
  const equality = expression.match(/^([a-z0-9_]+)\s*==\s*["']([^"']*)["']$/i);
  if (equality) return sameText(fields[equality[1]] ?? "", equality[2]);
  const field = expression.match(/^([a-z0-9_]+)$/i);
  if (!field) return false;
  return (fields[field[1]] ?? "").trim().length > 0;
}

function findBlockEnd(input: string, from: number): { contentEnd: number; after: number } | null {
  const token = /\{\{#\s*(if|unless)\s+[^}]+\}\}|\{\{\/\s*(if|unless)\s*\}\}/gi;
  token.lastIndex = from;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = token.exec(input))) {
    depth += match[0].startsWith("{{#") ? 1 : -1;
    if (depth === 0) return { contentEnd: match.index, after: match.index + match[0].length };
  }
  return null;
}

function renderBlocks(input: string, fields: Record<string, string>): string {
  const opener = /\{\{#\s*(if|unless)\s+([^}]+)\}\}/i;
  let output = "";
  let index = 0;
  while (index < input.length) {
    const slice = input.slice(index);
    const match = opener.exec(slice);
    if (!match) return output + slice;
    output += slice.slice(0, match.index);
    const start = index + match.index + match[0].length;
    const close = findBlockEnd(input, start);
    if (!close) return output + input.slice(index + match.index);
    const inner = renderBlocks(input.slice(start, close.contentEnd), fields);
    const pass = evaluateExpression(match[2].trim(), fields);
    const show = match[1].toLowerCase() === "if" ? pass : !pass;
    if (show) output += inner;
    index = close.after;
  }
  return output;
}

/** Drop App Store Tracker wording so the link stays off the email itself. */
export function withoutTrackerCopy(body: string): string {
  const next = body
    .replace(/\{\{#if appstoretracker_url\}\}[\s\S]*?\{\{\/if\}\}\n*/g, "")
    .replace(/^[^\n]*appstoretracker(?:_url|\.com)[^\n]*\n?/gim, "");
  if (next === body) return body;
  return next.replace(/\n{3,}/g, "\n\n");
}

export function cleanupCopy(value: string): string {
  return value.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function renderTemplate(subject: string, body: string, fields: Record<string, string>): { subject: string; body: string } {
  const apply = (template: string) =>
    cleanupCopy(renderBlocks(template, fields).replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (_, key: string) => fields[key] ?? ""));
  return { subject: apply(subject), body: apply(body) };
}

export function personalizeMessage(
  subject: string,
  body: string,
  fields: Record<string, string>,
  rules: Rule[],
  variants?: TemplateVariant[],
): { subject: string; body: string; context: Record<string, string> } {
  const context = applyRules(fields, rules);
  const kind = context.name_kind || "none";
  const variant = variants?.find((item) => item.enabled && item.kind === kind);
  const sourceBody = withoutTrackerCopy(variant?.body || body);
  const mailFields = {
    ...context,
    appstoretracker_url: "",
    app_name: shortAppTitle(context.app_name ?? ""),
    app_label: shortAppTitle(context.app_label ?? ""),
  };
  const mailSubject = adaptRecipientTokens(variant?.subject || subject, context);
  const mailBody = variant ? sourceBody : ensureGreeting(adaptRecipientTokens(sourceBody, context));
  const rendered = renderTemplate(mailSubject, mailBody, mailFields);
  return { subject: rendered.subject, body: withoutTrackerCopy(rendered.body), context };
}
