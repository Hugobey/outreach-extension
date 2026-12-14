import type { NameKind, Rule, Template } from "./types.ts";

/**
 * Voice taken from the maintained MobileGems templates, not from a dump of sent mail.
 * The 114 previously sent messages are not stored in this workspace. These rules
 * reproduce the greeting and fallback behavior already used by that template set.
 */
export const VOICE_NOTES = [
  "Short paragraphs and a direct greeting.",
  "Mention the app only with fields that are actually on the sheet.",
  "Offer observations later. Do not claim a review that has not happened.",
  "Keep an explicit opt-out in the first message.",
  "Close plainly. No invented company facts.",
];

export const LOCKED_RULES: Rule[] = [
  {
    id: "greet-company",
    label: "If the contact name matches the company, greet the company",
    locked: true,
    enabled: true,
    when: {
      all: [
        { op: "empty", field: "first_name" },
        { op: "not_empty", field: "company_name" },
        { op: "equals_field", field: "full_name", other: "company_name" },
      ],
    },
    setField: "greeting",
    setValue: "Hi {{company_name}},",
  },
  {
    id: "greet-app",
    label: "If the contact name matches the app, greet the company",
    locked: true,
    enabled: true,
    when: {
      all: [
        { op: "empty", field: "first_name" },
        { op: "not_empty", field: "app_name" },
        { op: "equals_field", field: "full_name", other: "app_name" },
      ],
    },
    setField: "greeting",
    setValue: "Hi {{app_name}},",
  },
  {
    id: "greet-brand",
    label: "If the contact name looks like a company, greet the company",
    locked: true,
    enabled: true,
    when: {
      all: [
        { op: "empty", field: "first_name" },
        { op: "not_empty", field: "full_name" },
        { op: "looks_like_company", field: "full_name" },
      ],
    },
    setField: "greeting",
    setValue: "Hi {{full_name}},",
  },
  {
    id: "greet-empty",
    label: "If no contact name is present, use a neutral greeting",
    locked: true,
    enabled: true,
    when: { all: [{ op: "empty", field: "first_name" }, { op: "empty", field: "full_name" }] },
    setField: "greeting",
    setValue: "Hi,",
  },
  {
    id: "greet-person",
    label: "If a first name is present, greet the person",
    locked: true,
    enabled: true,
    when: { op: "not_empty", field: "first_name" },
    setField: "greeting",
    setValue: "Hi {{first_name}},",
  },
  {
    id: "app-fallback",
    label: "If the app name is missing, use the company name",
    locked: true,
    enabled: true,
    when: { all: [{ op: "empty", field: "app_name" }, { op: "not_empty", field: "company_name" }] },
    setField: "app_label",
    setValue: "{{company_name}}",
  },
  {
    id: "app-present",
    label: "If the app name is present, use it",
    locked: true,
    enabled: true,
    when: { op: "not_empty", field: "app_name" },
    setField: "app_label",
    setValue: "{{app_name}}",
  },
];

const INTRO_BODY = `{{greeting}}

{{#if industry}}
I came across {{app_label}} while looking through independent {{industry}} apps.
{{/if}}
{{#unless industry}}
I came across {{app_label}} while looking through independent apps.
{{/unless}}

I work with early-stage app founders on product growth. If it is useful, I can send a few specific observations about {{app_label}}.

{{#if app_store_url}}
The listing I have on file is {{app_store_url}}.
{{/if}}
{{#unless app_store_url}}
{{#if play_store_url}}
The listing I have on file is {{play_store_url}}.
{{/if}}
{{/unless}}

{{#if intro}}
{{intro}}

{{/if}}
If you would rather I not write again, reply and I will remove you.

Best,
{{sender_name}}`;

const FOLLOWUP_BODY = `{{greeting}}

I wrote recently about {{app_label}}. I will not follow up again after this.

If a short product-growth review of the app would be useful, reply and I will send it. If not, no action is needed and I will not contact you again.

Best,
{{sender_name}}`;

export const VARIANT_GREETING: Record<NameKind, string> = {
  first_name: "Hi {{first_name}},",
  last_name: "Hi {{last_name}},",
  company: "Hi {{company_name}},",
  none: "Hi,",
};

export const VARIANT_LABELS: Record<NameKind, string> = {
  first_name: "First name",
  last_name: "Last name only",
  company: "Company",
  none: "No name",
};

/** Name written on the sheet and shown in the comparison. */
export function templateLabel(name: string | undefined): string {
  const text = (name ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  return text || "Untitled";
}

export function withVariants(template: Template): Template {
  if (template.variants?.length) return template;
  const kinds = ["first_name", "last_name", "company", "none"] as const;
  const usesToken = template.body.includes("{{greeting}}");
  return {
    ...template,
    variants: kinds.map((kind) => ({
      kind,
      enabled: true,
      subject: template.subject,
      body: usesToken ? template.body.replaceAll("{{greeting}}", VARIANT_GREETING[kind]) : template.body,
    })),
  };
}

export const DEFAULT_TEMPLATES: Template[] = [
  withVariants({
    id: "intro",
    name: "Short introduction",
    subject: "A note about {{app_label}}",
    body: INTRO_BODY,
  }),
  withVariants({
    id: "followup",
    name: "Short follow-up",
    subject: "Re: {{app_label}}",
    body: FOLLOWUP_BODY,
  }),
];

export const DEFAULT_SETTINGS = {
  senderName: "",
  signatureHtml: "",
  reviewFilter: "all",
  intervalSeconds: 45,
  jitterSeconds: 15,
  dailyLimit: 20,
  validationMode: "valid_only" as const,
};

export const STEPS = [
  { id: "connect", label: "Connect" },
  { id: "import", label: "Import" },
  { id: "map", label: "Map" },
  { id: "template", label: "Template" },
  { id: "generate", label: "Prepare" },
  { id: "review", label: "Review" },
  { id: "send", label: "Send" },
  { id: "results", label: "Results" },
] as const;
