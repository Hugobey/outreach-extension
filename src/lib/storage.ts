import { claimFirstContacted } from "./mapping.ts";
import { withoutCompanyTeam, withoutTrackerCopy } from "./personalize.ts";
import { DEFAULT_SETTINGS, DEFAULT_TEMPLATES, LOCKED_RULES } from "./style.ts";
import type { PersistedState, QueueMeta, Template } from "./types.ts";

export const STORAGE_KEY = "mg-outreach-v1";

export function emptyQueue(): QueueMeta {
  return { running: false, paused: false, currentId: "", nextSendAt: 0, sentToday: 0, sentTodayOn: "", batchTotal: 0, batchSent: 0, batchFailed: 0, log: [] };
}

export function initialState(): PersistedState {
  return {
    version: 1,
    account: null,
    settings: { ...DEFAULT_SETTINGS },
    templates: DEFAULT_TEMPLATES.map((template) => ({
      ...template,
      variants: template.variants?.map((variant) => ({ ...variant })),
    })),
    rules: LOCKED_RULES.map((rule) => ({ ...rule, when: structuredClone(rule.when) })),
    savedMappings: [],
    suppression: [],
    templateId: "intro",
    sheet: null,
    mappings: [],
    sheetBaseline: null,
    sheetChanges: [],
    campaign: null,
    queue: emptyQueue(),
    history: [],
    step: "connect",
  };
}

type StorageArea = {
  get: (key: string) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
};

function memoryArea(): StorageArea {
  return {
    async get(key) {
      const raw = globalThis.localStorage?.getItem(key);
      return raw ? { [key]: JSON.parse(raw) as unknown } : {};
    },
    async set(items) {
      const [key, value] = Object.entries(items)[0] ?? [];
      if (key) globalThis.localStorage?.setItem(key, JSON.stringify(value));
    },
  };
}

function chromeArea(): StorageArea | null {
  const chromeApi = (globalThis as { chrome?: { runtime?: { id?: string }; storage?: { local?: { get: (key: string, cb: (items: Record<string, unknown>) => void) => void; set: (items: Record<string, unknown>, cb: () => void) => void } } } }).chrome;
  if (!chromeApi?.runtime?.id || !chromeApi.storage?.local) return null;
  const local = chromeApi.storage.local;
  return {
    get: (key) => new Promise((resolve) => local.get(key, resolve)),
    set: (items) => new Promise((resolve) => local.set(items, () => resolve())),
  };
}

function area(): StorageArea {
  return chromeArea() ?? memoryArea();
}

function dropTrackerCopy(template: Template): Template {
  return {
    ...template,
    subject: withoutTrackerCopy(template.subject),
    body: withoutTrackerCopy(template.body),
    variants: template.variants?.map((variant) => ({
      ...variant,
      subject: withoutTrackerCopy(variant.subject),
      body: withoutTrackerCopy(variant.body),
    })),
  };
}

function greetingNames(fields: Record<string, string> | undefined): string[] {
  if (!fields) return [];
  return [fields.company_name, fields.full_name, fields.app_name, fields.app_label].filter((value): value is string => Boolean(value?.trim()));
}

/** Saved templates and prepared emails from older builds still contain the tracker line. */
export function dropTrackerFromState(state: PersistedState): PersistedState {
  return {
    ...state,
    templates: state.templates.map((template) => {
      const cleaned = dropTrackerCopy(template);
      return {
        ...cleaned,
        subject: withoutCompanyTeam(cleaned.subject, []),
        body: withoutCompanyTeam(cleaned.body, []),
        variants: cleaned.variants?.map((variant) => ({
          ...variant,
          subject: withoutCompanyTeam(variant.subject, []),
          body: withoutCompanyTeam(variant.body, []),
        })),
      };
    }),
    campaign: state.campaign
      ? {
          ...state.campaign,
          prospects: state.campaign.prospects.map((prospect) => {
            const subject = withoutTrackerCopy(prospect.subject);
            const body = withoutTrackerCopy(prospect.body);
            if (prospect.edited) return { ...prospect, subject, body };
            const names = greetingNames(prospect.fields);
            return { ...prospect, subject: withoutCompanyTeam(subject, names), body: withoutCompanyTeam(body, names) };
          }),
        }
      : state.campaign,
  };
}

export async function loadState(): Promise<PersistedState> {
  try {
    const stored = await area().get(STORAGE_KEY);
    const value = stored[STORAGE_KEY];
    if (!value || typeof value !== "object") return initialState();
    const saved = value as PersistedState;
    return dropTrackerFromState({
      ...initialState(),
      ...saved,
      settings: { ...DEFAULT_SETTINGS, ...saved.settings },
      queue: { ...emptyQueue(), ...saved.queue },
      mappings: claimFirstContacted(Array.isArray(saved.mappings) ? saved.mappings : []),
      sheetBaseline: saved.sheetBaseline ?? null,
      sheetChanges: Array.isArray(saved.sheetChanges) ? saved.sheetChanges : [],
      version: 1,
    });
  } catch {
    return initialState();
  }
}

export async function saveState(state: PersistedState): Promise<void> {
  const copy = structuredClone(state);
  await area().set({ [STORAGE_KEY]: copy });
}
