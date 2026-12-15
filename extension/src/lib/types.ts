export const FIELD_IDS = [
  "first_name",
  "last_name",
  "full_name",
  "company_name",
  "email",
  "app_name",
  "website",
  "app_store_url",
  "play_store_url",
  "industry",
  "country",
  "estimated_mrr",
  "status",
  "first_contacted",
  "last_contacted",
  "template",
] as const;

export type CanonicalField = (typeof FIELD_IDS)[number];
export type MappingField = CanonicalField | "custom" | "ignore";

export type Mapping = {
  column: string;
  field: MappingField;
  customKey: string;
  confidence: number;
  ambiguous: boolean;
  manual: boolean;
  reason: string;
  samples: string[];
};

export type SavedMapping = {
  id: string;
  name: string;
  headers: string[];
  assignments: { column: string; field: MappingField; customKey: string }[];
  createdAt: number;
};

export type ValidationStatus = "valid" | "unverified" | "invalid";

export type Validation = {
  status: ValidationStatus;
  reason: string;
};

export type ReviewStatus = "pending" | "approved" | "skipped" | "invalid";
export type SendStatus = "idle" | "queued" | "sending" | "sent" | "failed" | "unknown";
export type ErrorClass =
  | "auth"
  | "permission"
  | "rate_limit"
  | "temporary"
  | "permanent"
  | "invalid_recipient"
  | "network"
  | "";

export type PreparedProspect = {
  id: string;
  rowIndex: number;
  fields: Record<string, string>;
  to: string;
  subject: string;
  body: string;
  edited: boolean;
  validation: Validation;
  suppressed: boolean;
  review: ReviewStatus;
  send: SendStatus;
  retryable: boolean;
  attempts: number;
  gmailMessageId: string;
  messageHeaderId: string;
  error: string;
  errorClass: ErrorClass;
  warnings: string[];
  statusA1?: string;
  /** Date cell. The sheet’s number format displays it. */
  firstContactedA1?: string;
  /** Older campaigns stored the date cell here. New sends do not write it. */
  lastContactedA1?: string;
  /** Template column written after Gmail accepts the send. */
  templateA1?: string;
  /** Template that produced this message. A later rename does not change a sent row. */
  templateId?: string;
  templateName?: string;
};

export type CampaignMode = "sample" | "live";

export type Campaign = {
  id: string;
  createdAt: number;
  templateId: string;
  templateName?: string;
  sourceLabel: string;
  mode: CampaignMode;
  prospects: PreparedProspect[];
  spreadsheetId?: string;
};

export type LogEntry = {
  at: number;
  level: "info" | "warn" | "error";
  message: string;
};

export type QueueMeta = {
  running: boolean;
  paused: boolean;
  currentId: string;
  nextSendAt: number;
  sentToday: number;
  sentTodayOn: string;
  batchTotal: number;
  batchSent: number;
  batchFailed: number;
  log: LogEntry[];
};

export type Settings = {
  senderName: string;
  signatureHtml: string;
  reviewFilter: string;
  intervalSeconds: number;
  jitterSeconds: number;
  dailyLimit: number;
  validationMode: "valid_only" | "include_unverified";
};

export type SuppressionEntry = {
  email: string;
  reason: string;
  addedAt: string;
};

export type Condition =
  | { op: "empty"; field: string }
  | { op: "not_empty"; field: string }
  | { op: "equals"; field: string; value: string }
  | { op: "equals_field"; field: string; other: string }
  | { op: "contains"; field: string; value: string }
  | { op: "looks_like_company"; field: string }
  | { all: Condition[] };

export type Rule = {
  id: string;
  label: string;
  locked?: boolean;
  enabled: boolean;
  when: Condition;
  setField: string;
  setValue: string;
};

export const NAME_KINDS = ["first_name", "last_name", "company", "none"] as const;
export type NameKind = (typeof NAME_KINDS)[number];

export type TemplateVariant = {
  kind: NameKind;
  enabled: boolean;
  subject: string;
  body: string;
};

export type Template = {
  id: string;
  name: string;
  subject: string;
  body: string;
  variants?: TemplateVariant[];
};

export type SheetData = {
  spreadsheetId: string;
  title: string;
  sheetTitle: string;
  headers: string[];
  rows: string[][];
  mode: CampaignMode;
  headerRow?: number;
};

export type SheetChange = {
  kind: "added" | "removed" | "moved" | "data" | "conflict";
  column: string;
  detail: string;
};

/** Confirmed headers and cell digests for one tab. A later read is compared with this. */
export type SheetBaseline = {
  spreadsheetId: string;
  sheetTitle: string;
  headers: string[];
  rowCount: number;
  columns: { column: string; index: number; field: MappingField; digest: string }[];
};

export type Account = {
  email: string;
  connectedAt: number;
};

export type CampaignSummary = {
  id: string;
  at: number;
  sourceLabel: string;
  templateId?: string;
  templateName?: string;
  prepared: number;
  sent: number;
  failed: number;
  skipped: number;
  invalid: number;
  unverified: number;
};

export type StepId =
  | "connect"
  | "import"
  | "map"
  | "template"
  | "generate"
  | "review"
  | "send"
  | "results";

export type PersistedState = {
  version: 1;
  account: Account | null;
  settings: Settings;
  templates: Template[];
  rules: Rule[];
  savedMappings: SavedMapping[];
  suppression: SuppressionEntry[];
  templateId: string;
  sheet: SheetData | null;
  mappings: Mapping[];
  sheetBaseline: SheetBaseline | null;
  sheetChanges: SheetChange[];
  campaign: Campaign | null;
  queue: QueueMeta;
  history: CampaignSummary[];
  step: StepId;
};

export type QueueSnapshot = {
  campaign: Campaign | null;
  queue: QueueMeta;
  settings: Settings;
  suppression: SuppressionEntry[];
};

export const FIELD_LABELS: Record<MappingField, string> = {
  first_name: "Contact first name",
  last_name: "Contact last name",
  full_name: "Contact full name",
  company_name: "Company name",
  email: "Email address",
  app_name: "App name",
  website: "Website URL",
  app_store_url: "App Store URL",
  play_store_url: "Google Play URL",
  industry: "Industry",
  country: "Country",
  estimated_mrr: "Estimated MRR",
  status: "Outreach status",
  first_contacted: "First contacted",
  last_contacted: "Last contacted",
  template: "Template used",
  custom: "Custom field",
  ignore: "Don't import",
};
