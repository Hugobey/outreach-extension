import { classifyContact, isPersonName, looksLikeCompany, parseContact, sameText } from "./names.ts";
import type { Condition, Rule, TemplateVariant } from "./types.ts";

export function normalizeFields(input: Record<string, string>): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(input)) fields[key] = (value ?? "").trim();

  if (fields.full_name && fields.full_name.includes("@") && !fields.email) {
    fields.email = fields.full_name;
    fields.full_name = "";
  }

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

  fields.name_kind = classifyContact(fields);
  if (fields.name_kind === "company" && !fields.company_name) {
    const contact = fields.full_name || [fields.first_name, fields.last_name].filter(Boolean).join(" ");
    if (contact) fields.company_name = contact;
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

  if (!(out.greeting ?? "").trim()) out.greeting = "Hi,";
  if (!(out.app_label ?? "").trim()) out.app_label = out.app_name || out.company_name || "your app";
  return out;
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
  const rendered = renderTemplate(variant?.subject || subject, variant?.body || body, context);
  return { ...rendered, context };
}
