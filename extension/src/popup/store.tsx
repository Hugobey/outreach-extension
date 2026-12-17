import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { clientIdProblem, extensionChrome, getAuthToken, oauthClientId, sendCommand, signOutGoogle } from "../lib/auth.ts";
import { applyLiveStatuses, buildProspect, copyQuietColumns, refreshWriteTargets, SHEET_STATUS_SENT, sheetDateLabel, syncPreparedRows, writeLocalColumn } from "../lib/campaign.ts";
import {
  addSheetColumn,
  gmailAddress,
  GoogleApiError,
  listSpreadsheets,
  listTabs,
  missingSheetRange,
  readGmailIdentity,
  updateSendAsName,
  readGrid,
  readLiveGrid,
  replacementSheetTitle,
  type SpreadsheetFile,
} from "../lib/google.ts";
import { applySavedMapping, assignField, baselineSignature, captureBaseline, dateGate, emailGate, extractTable, findSavedMapping, holdMappedFields, isToContact, normalizeEmail, reviewSheetChanges, suggestMappings, withTrackedColumns } from "../lib/mapping.ts";
import { historyEntry, planSend, reduceQueue, type QueueEvent } from "../lib/queue.ts";
import { SAMPLE_OPT_OUT, AWKWARD_SAMPLE, STANDARD_SAMPLE } from "../lib/sample.ts";
import { loadState, saveState, STORAGE_KEY } from "../lib/storage.ts";
import { sanitizeMailHtml, usableSenderName } from "../lib/signature.ts";
import { LOCKED_RULES, templateLabel, withVariants } from "../lib/style.ts";
import type { Campaign, Mapping, MappingField, PersistedState, PreparedProspect, QueueSnapshot, Rule, Settings, SheetBaseline, SheetChange, SheetData, StepId, Template } from "../lib/types.ts";
import { sampleLookup, validateEmail } from "../lib/validate-email.ts";
import { lookupDns } from "../lib/validate-email.ts";
import { inform } from "./toast.tsx";

type Notice = { tone: "info" | "warn" | "error"; text: string } | null;

type StoreValue = {
  ready: boolean;
  state: PersistedState;
  notice: Notice;
  busy: string;
  installed: boolean;
  clearNotice: () => void;
  go: (step: StepId) => void;
  connectGoogle: () => Promise<void>;
  disconnect: () => Promise<void>;
  useSample: (kind: "standard" | "awkward") => void;
  recentSheets: () => Promise<SpreadsheetFile[]>;
  sheetTabs: (spreadsheetId: string) => Promise<{ title: string; tabs: { title: string; sheetId: number }[] }>;
  importSheet: (spreadsheetId: string, spreadsheetTitle: string, sheetTitle: string) => Promise<void>;
  setMapping: (column: string, field: MappingField) => void;
  acceptSheetMapping: () => void;
  ensureTrackedColumns: () => Promise<void>;
  saveMappingPreset: () => void;
  chooseTemplate: (id: string) => void;
  updateTemplate: (template: Template) => void;
  addTemplate: () => void;
  removeTemplate: (id: string) => void;
  importGmailSignature: () => Promise<void>;
  updateSettings: (patch: Partial<Settings>) => void;
  applySenderName: (name: string) => Promise<void>;
  addRule: (rule: Rule) => void;
  toggleRule: (id: string) => void;
  deleteRule: (id: string) => void;
  addSuppression: (email: string, reason: string) => void;
  removeSuppression: (email: string) => void;
  prepare: () => Promise<void>;
  refreshFromSheet: () => Promise<void>;
  updateProspect: (id: string, patch: { subject?: string; body?: string }) => void;
  setReview: (id: string, review: "approved" | "skipped" | "invalid" | "pending", edits?: { subject: string; body: string }) => string;
  approveMany: (ids: string[]) => string;
  holdMany: (ids: string[]) => string;
  suppressProspect: (id: string) => void;
  startQueue: () => Promise<void>;
  sendTest: (to: string, prospectId: string) => Promise<{ tone: "info" | "warn" | "error"; text: string }>;
  queueCommand: (type: "queue:pause" | "queue:resume" | "queue:stop" | "queue:retry") => Promise<void>;
  resolveUnknown: (id: string) => Promise<void>;
  clearCampaign: () => void;
};

const StoreContext = createContext<StoreValue | null>(null);

function paint(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function cleanSettings(settings: Settings): Settings {
  const number = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(value || min)));
  return {
    senderName: usableSenderName(settings.senderName),
    signatureHtml: sanitizeMailHtml(settings.signatureHtml ?? "").slice(0, 400_000),
    reviewFilter: (settings.reviewFilter || "all").trim().slice(0, 80) || "all",
    intervalSeconds: number(settings.intervalSeconds, 30, 3600),
    jitterSeconds: number(settings.jitterSeconds, 0, 120),
    dailyLimit: number(settings.dailyLimit, 1, 200),
    validationMode: settings.validationMode === "include_unverified" ? "include_unverified" : "valid_only",
  };
}

async function buildCampaign(input: {
  sheet: SheetData;
  mappings: Mapping[];
  template: Template;
  rules: Rule[];
  settings: Settings;
  suppression: PersistedState["suppression"];
  onProgress: (done: number, total: number) => void;
}): Promise<Campaign> {
  const campaignId = crypto.randomUUID();
  const blocked = new Set(input.suppression.map((entry) => entry.email.toLowerCase()));
  const cache = new Map<string, Awaited<ReturnType<typeof lookupDns>>>();
  const prospects = [];
  for (let index = 0; index < input.sheet.rows.length; index += 1) {
    const row = input.sheet.rows[index] ?? [];
    const emailColumn = input.mappings.find((mapping) => mapping.field === "email");
    const emailIndex = emailColumn ? input.sheet.headers.indexOf(emailColumn.column) : -1;
    const email = normalizeEmail(emailIndex >= 0 ? (row[emailIndex] ?? "") : "");
    const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
    let validation = await validateEmail(email, async (name) => {
      const cached = cache.get(name);
      if (cached) return cached;
      const answer = input.sheet.mode === "sample" ? sampleLookup(name) : await lookupDns(name);
      cache.set(name, answer);
      return answer;
    });
    if (!domain && email) validation = { status: "invalid", reason: "The address is malformed." };
    prospects.push(
      buildProspect({
        campaignId,
        rowIndex: index + 1,
        headers: input.sheet.headers,
        row,
        mappings: input.mappings,
        template: input.template,
        rules: input.rules,
        settings: input.settings,
        validation,
        suppressed: blocked.has(email.toLowerCase()),
        sheetTitle: input.sheet.sheetTitle,
        headerRow: input.sheet.headerRow ?? 0,
      }),
    );
    input.onProgress(index + 1, input.sheet.rows.length);
    if (index % 2 === 1) await paint();
  }
  return {
    id: campaignId,
    createdAt: Date.now(),
    templateId: input.template.id,
    templateName: templateLabel(input.template.name),
    sourceLabel: input.sheet.title,
    mode: input.sheet.mode,
    prospects,
    spreadsheetId: input.sheet.mode === "live" ? input.sheet.spreadsheetId : undefined,
  };
}

function explainGoogle(error: unknown): string {
  if (error instanceof GoogleApiError && (error.status === 401 || error.status === 403)) {
    return "Google refused this request. Log out, reload the extension, and connect the Helix Growth account again. Keep the consent screen in Testing.";
  }
  if (missingSheetRange(error)) {
    const name = error instanceof GoogleApiError ? error.message.match(/'([^']+)'!/)?.[1] : "";
    return name ? `The sheet tab “${name}” is gone. Choose the tab again from Import.` : "That sheet tab is gone. Choose the tab again from Import.";
  }
  return error instanceof Error ? error.message : "Something went wrong.";
}

function sameChanges(left: SheetChange[], right: SheetChange[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((item, index) => item.kind === right[index]?.kind && item.column === right[index]?.column && item.detail === right[index]?.detail);
}

function sameMappingChoice(left: Mapping[], right: Mapping[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((item, index) => item.column === right[index]?.column && item.field === right[index]?.field && item.ambiguous === right[index]?.ambiguous && item.reason === right[index]?.reason && item.manual === right[index]?.manual);
}

function sheetSignature(headers: string[], rows: string[][]): string {
  return `${headers.join("\t")}\n${rows.map((row) => row.join("\t")).join("\n")}`;
}

function finishAdopt(
  sheet: SheetData,
  mappings: Mapping[],
  baseline: SheetBaseline | null,
): {
  sheet: SheetData;
  mappings: Mapping[];
  changes: SheetChange[];
  baseline: SheetBaseline | null;
  added: string[];
  preview: { headers: string[]; rows: string[][]; mappings: Mapping[] };
} {
  const changes = reviewSheetChanges(baseline, sheet, mappings);
  const preview = withTrackedColumns(sheet, mappings);
  const sameDoc = Boolean(baseline && baseline.spreadsheetId === sheet.spreadsheetId && baseline.sheetTitle === sheet.sheetTitle);
  const nextBaseline =
    sheet.mode !== "live" || changes.length > 0
      ? baseline
      : !baseline || sameDoc
        ? captureBaseline(sheet, mappings.filter((item) => sheet.headers.includes(item.column)))
        : baseline;
  return { sheet, mappings, changes, baseline: nextBaseline, added: preview.added, preview };
}

async function fetchLiveTable(
  sheet: SheetData,
  mappings: Mapping[],
  baseline: SheetBaseline | null,
): Promise<{ sheet: SheetData; mappings: Mapping[]; changes: SheetChange[]; baseline: SheetBaseline | null; added: string[] }> {
  const token = await getAuthToken(false);
  const live = await readLiveGrid(token, sheet.spreadsheetId, sheet.sheetTitle);
  const named = live.sheetTitle === sheet.sheetTitle ? sheet : { ...sheet, sheetTitle: live.sheetTitle };
  const namedBaseline = baseline && live.sheetTitle !== sheet.sheetTitle ? { ...baseline, sheetTitle: live.sheetTitle } : baseline;
  const table = extractTable(live.values);
  if (!table.headers.length) throw new Error("That tab does not have a header row.");
  const held = holdMappedFields(mappings, suggestMappings(table.headers, table.rows));
  const raw: SheetData = { ...named, headers: table.headers, rows: table.rows, headerRow: table.headerRow };
  return finishAdopt(raw, held, namedBaseline);
}

async function validateFreshProspects(sheet: SheetData, prospects: PreparedProspect[], knownIds: Set<string>): Promise<PreparedProspect[]> {
  const cache = new Map<string, Awaited<ReturnType<typeof lookupDns>>>();
  const next: PreparedProspect[] = [];
  for (const prospect of prospects) {
    if (knownIds.has(prospect.id)) {
      next.push(prospect);
      continue;
    }
    const email = prospect.to;
    const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
    let validation = await validateEmail(email, async (name) => {
      const cached = cache.get(name);
      if (cached) return cached;
      const answer = sheet.mode === "sample" ? sampleLookup(name) : await lookupDns(name);
      cache.set(name, answer);
      return answer;
    });
    if (!domain && email) validation = { status: "invalid", reason: "The address is malformed." };
    const warnings = prospect.warnings.filter((warning) => warning !== "This mailbox could not be verified.");
    if (validation.status === "unverified") warnings.push("This mailbox could not be verified.");
    next.push({ ...prospect, validation, warnings });
  }
  return next;
}

function trackedSheet(sheet: SheetData, mappings: Mapping[]): { sheet: SheetData; mappings: Mapping[]; added: string[] } {
  const tracked = withTrackedColumns(sheet, mappings);
  return {
    sheet: { ...sheet, headers: tracked.headers, rows: tracked.rows },
    mappings: tracked.mappings,
    added: tracked.added,
  };
}

export function OutreachProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<PersistedState | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState("");
  const remote = useRef(false);
  const stateRef = useRef<PersistedState | null>(null);
  const refreshRef = useRef<() => Promise<void>>(async () => {});
  const openedRef = useRef(false);
  const appliedSender = useRef("");
  const pollingRef = useRef(false);
  const refreshEpoch = useRef(0);
  stateRef.current = state;

  useEffect(() => {
    void loadState().then((loaded) => {
      const params = new URLSearchParams(location.search);
      if (import.meta.env.DEV && params.get("demo") === "sample" && !loaded.sheet) {
        const source = STANDARD_SAMPLE;
        const tracked = trackedSheet(source, suggestMappings(source.headers, source.rows));
        setState({
          ...loaded,
          sheet: tracked.sheet,
          mappings: tracked.mappings,
          step: "map",
          suppression: loaded.suppression.some((entry) => entry.email === SAMPLE_OPT_OUT)
            ? loaded.suppression
            : [...loaded.suppression, { email: SAMPLE_OPT_OUT, reason: "Sample opt-out", addedAt: "2026-04-02" }],
        });
        return;
      }
      setState(loaded);
    });
  }, []);

  useEffect(() => {
    const chromeApi = extensionChrome();
    const listener = (changes: Record<string, { newValue?: unknown }>, area: string) => {
      if (area !== "local" || !changes[STORAGE_KEY]?.newValue) return;
      const next = changes[STORAGE_KEY].newValue as PersistedState;
      if (JSON.stringify(next) === JSON.stringify(stateRef.current)) return;
      remote.current = true;
      setState(next);
    };
    chromeApi?.storage?.onChanged?.addListener(listener);
    return () => chromeApi?.storage?.onChanged?.removeListener(listener);
  }, []);

  useEffect(() => {
    if (!state) return;
    if (remote.current) {
      remote.current = false;
      return;
    }
    void saveState(state);
  }, [state]);

  const api = useMemo<StoreValue | null>(() => {
    if (!state) return null;
    const update = (patch: Partial<PersistedState> | ((current: PersistedState) => PersistedState)) => {
      setState((current) => {
        if (!current) return current;
        return typeof patch === "function" ? patch(current) : { ...current, ...patch };
      });
    };
    const fail = (error: unknown) => setNotice({ tone: "error", text: error instanceof Error ? error.message : "Something went wrong." });
    const persistTrackedColumns = async (current: PersistedState): Promise<{ sheet: SheetData; mappings: Mapping[]; baseline: SheetBaseline | null } | null> => {
      if (!current.sheet) return null;
      const tracked = trackedSheet(current.sheet, current.mappings);
      if (tracked.added.length && current.sheet.mode === "live") {
        setBusy("Updating the sheet…");
        try {
          const token = await getAuthToken(false);
          const spreadsheetId = current.sheet.spreadsheetId;
          const headerRow = current.sheet.headerRow ?? 0;
          const start = current.sheet.headers.length;
          const writeColumns = async (title: string) => {
            for (let index = 0; index < tracked.added.length; index += 1) {
              await addSheetColumn(token, spreadsheetId, title, headerRow, start + index, tracked.added[index] ?? "");
            }
          };
          let sheetTitle = current.sheet.sheetTitle;
          try {
            await writeColumns(sheetTitle);
          } catch (error) {
            if (!missingSheetRange(error)) throw error;
            const meta = await listTabs(token, current.sheet.spreadsheetId);
            const next = replacementSheetTitle(sheetTitle, meta.tabs);
            if (!next) throw error;
            sheetTitle = next;
            await writeColumns(sheetTitle);
          }
          if (sheetTitle !== current.sheet.sheetTitle) {
            tracked.sheet = { ...tracked.sheet, sheetTitle };
          }
        } catch (error) {
          setNotice({ tone: "error", text: explainGoogle(error) });
          setBusy("");
          return null;
        }
        setBusy("");
      }
      if (!tracked.added.length) return { sheet: current.sheet, mappings: current.mappings, baseline: current.sheetBaseline };
      const baseline = current.sheet.mode === "live" ? captureBaseline(tracked.sheet, tracked.mappings) : current.sheetBaseline;
      update({ sheet: tracked.sheet, mappings: tracked.mappings, sheetBaseline: baseline });
      return { sheet: tracked.sheet, mappings: tracked.mappings, baseline };
    };
    return {
      ready: true,
      state,
      notice,
      busy,
      installed: Boolean(extensionChrome()),
      clearNotice: () => setNotice(null),
      go: (step) => update({ step }),
      async connectGoogle() {
        const problem = clientIdProblem(oauthClientId());
        if (problem) {
          setNotice({ tone: "error", text: problem });
          return;
        }
        setBusy("Connecting to Google…");
        try {
          const token = await getAuthToken(true);
          const email = await gmailAddress(token);
          let senderName = state.settings.senderName;
          try {
            const identity = await readGmailIdentity(token);
            const recognized = usableSenderName(identity.displayName);
            if (!senderName.trim() && recognized) senderName = recognized;
          } catch {
            // The signature permission is granted on the consent screen. The account is still connected.
          }
          update({
            account: { email: email || "Connected", connectedAt: Date.now() },
            settings: cleanSettings({ ...state.settings, senderName }),
            step: "import",
          });
          inform(email ? `Connected as ${email}. Mail leaves from this address.` : "Google account connected.", "account");
        } catch (error) {
          fail(error);
        } finally {
          setBusy("");
        }
      },
      async disconnect() {
        if (stateRef.current?.queue.running) await sendCommand({ type: "queue:stop" });
        await signOutGoogle();
        update((current) => ({
          ...current,
          account: null,
          step: "connect",
          queue: { ...current.queue, running: false, paused: false, currentId: "", nextSendAt: 0 },
        }));
        inform("Signed out. Connect again and choose the Helix Growth account in the Google window. Mail is sent as that account.", "account");
      },
      useSample(kind) {
        const source = kind === "awkward" ? AWKWARD_SAMPLE : STANDARD_SAMPLE;
        let mappings = suggestMappings(source.headers, source.rows);
        const saved = findSavedMapping(state.savedMappings, source.headers);
        if (saved) mappings = applySavedMapping(mappings, saved);
        const tracked = trackedSheet(source, mappings);
        const suppression = state.suppression.some((entry) => entry.email === SAMPLE_OPT_OUT)
          ? state.suppression
          : [...state.suppression, { email: SAMPLE_OPT_OUT, reason: "Sample opt-out", addedAt: new Date().toISOString().slice(0, 10) }];
        update({ sheet: tracked.sheet, mappings: tracked.mappings, suppression, step: "map", campaign: null, sheetChanges: [] });
        inform(saved ? `Applied your saved mapping “${saved.name}”.` : "Sample prospects loaded. Nothing is fetched from Google.", "sample");
      },
      async recentSheets() {
        const token = await getAuthToken(false);
        return listSpreadsheets(token);
      },
      async sheetTabs(spreadsheetId) {
        const token = await getAuthToken(false);
        return listTabs(token, spreadsheetId);
      },
      async importSheet(spreadsheetId, spreadsheetTitle, sheetTitle) {
        setBusy("Reading your prospect database…");
        try {
          const token = await getAuthToken(false);
          const grid = await readGrid(token, spreadsheetId, sheetTitle);
          const table = extractTable(grid);
          if (!table.headers.length) throw new Error("That tab does not have a header row.");
          let mappings = suggestMappings(table.headers, table.rows);
          const saved = findSavedMapping(state.savedMappings, table.headers);
          const sameDoc = state.sheet?.mode === "live" && state.sheet.spreadsheetId === spreadsheetId && state.sheet.sheetTitle === sheetTitle;
          if (sameDoc) mappings = holdMappedFields(state.mappings, mappings);
          else if (saved) mappings = applySavedMapping(mappings, saved);
          const raw: SheetData = {
            spreadsheetId,
            title: spreadsheetTitle,
            sheetTitle,
            headers: table.headers,
            rows: table.rows,
            mode: "live",
            headerRow: table.headerRow,
          };
          const adopted = finishAdopt(raw, mappings, sameDoc ? state.sheetBaseline : null);
          let columnNote = "";
          let baseline = adopted.baseline;
          let sheet = adopted.sheet;
          let nextMappings = adopted.mappings;
          if (adopted.added.length && adopted.changes.length === 0) {
            try {
              const start = raw.headers.length;
              for (let index = 0; index < adopted.added.length; index += 1) {
                await addSheetColumn(token, spreadsheetId, sheetTitle, table.headerRow, start + index, adopted.added[index]);
              }
              columnNote = ` Added ${adopted.added.join(" and ")}.`;
              sheet = { ...adopted.sheet, headers: adopted.preview.headers, rows: adopted.preview.rows };
              nextMappings = adopted.preview.mappings;
              baseline = captureBaseline(sheet, nextMappings);
            } catch (error) {
              columnNote = ` Could not add ${adopted.added.join(" and ")}. ${explainGoogle(error)}`;
            }
          }
          update({ sheet, mappings: nextMappings, step: "map", campaign: null, sheetChanges: adopted.changes, sheetBaseline: baseline });
          const cap = table.rows.length >= 1000 ? " Stopped at 1,000 prospects." : "";
          const imported = adopted.changes.length
            ? "The sheet changed. Confirm the mapping before the next send."
            : `${!sameDoc && saved ? `Applied your saved mapping “${saved.name}”.` : `Imported ${table.rows.length} prospects.`}${cap}${columnNote}`;
          if (adopted.changes.length || columnNote.startsWith(" Could not")) setNotice({ tone: "warn", text: imported });
          else inform(imported, "sheet-import");
        } catch (error) {
          fail(error);
        } finally {
          setBusy("");
        }
      },
      setMapping(column, field) {
        update({ mappings: assignField(state.mappings, column, field) });
      },
      acceptSheetMapping() {
        const current = stateRef.current;
        if (!current?.sheet) return;
        const dates = dateGate(current.mappings);
        if (!dates.ok) {
          setNotice({ tone: "warn", text: dates.message });
          return;
        }
        if (current.sheet.mode !== "live") {
          update({ sheetChanges: [] });
          return;
        }
        update({
          sheetBaseline: captureBaseline(current.sheet, current.mappings),
          sheetChanges: [],
        });
        inform("Mapping confirmed. Sends keep using these columns.", "mapping");
      },
      async ensureTrackedColumns() {
        const current = stateRef.current;
        if (!current?.sheet) return;
        const dates = dateGate(current.mappings);
        if (!dates.ok) {
          setNotice({ tone: "warn", text: dates.message });
          return;
        }
        const tracked = await persistTrackedColumns(current);
        if (!tracked) return;
        update({
          sheet: tracked.sheet,
          mappings: tracked.mappings,
          sheetChanges: [],
          sheetBaseline: tracked.sheet.mode === "live" ? captureBaseline(tracked.sheet, tracked.mappings) : tracked.baseline,
        });
      },
      saveMappingPreset() {
        if (!state.sheet) return;
        const preset = {
          id: crypto.randomUUID(),
          name: state.sheet.title,
          headers: state.sheet.headers,
          assignments: state.mappings.map((mapping) => ({ column: mapping.column, field: mapping.field, customKey: mapping.customKey })),
          createdAt: Date.now(),
        };
        const savedMappings = [preset, ...state.savedMappings.filter((item) => findSavedMapping([item], state.sheet?.headers ?? []) === null)];
        update({ savedMappings });
        inform("Mapping saved for sheets with these headers.", "mapping-saved");
      },
      chooseTemplate(id) {
        update({ templateId: id });
      },
      updateTemplate(template) {
        update({ templates: state.templates.map((item) => (item.id === template.id ? template : item)) });
      },
      addTemplate() {
        const taken = new Set(state.templates.map((item) => item.name.trim().toLowerCase()));
        let name = "New template";
        let count = 2;
        while (taken.has(name.toLowerCase())) {
          name = `New template ${count}`;
          count += 1;
        }
        const template = withVariants({ id: crypto.randomUUID(), name, subject: "A note about {{app_label}}", body: "{{greeting}}\n\n" });
        update({ templates: [...state.templates, template], templateId: template.id });
      },
      removeTemplate(id) {
        if (state.templates.length < 2) return;
        const templates = state.templates.filter((item) => item.id !== id);
        const next = templates[0];
        if (!next) return;
        update({ templates, templateId: state.templateId === id ? next.id : state.templateId });
      },
      async importGmailSignature() {
        setBusy("Reading your Gmail signature…");
        try {
          const token = await getAuthToken(false);
          const identity = await readGmailIdentity(token);
          const signatureHtml = sanitizeMailHtml(identity.signatureHtml);
          const current = stateRef.current;
          if (!current) return;
          const recognized = usableSenderName(identity.displayName);
          const senderName = current.settings.senderName.trim() || recognized;
          update({ settings: cleanSettings({ ...current.settings, signatureHtml, senderName }) });
          inform(
            signatureHtml
              ? "Signature imported from Gmail. Fonts and pictures stay on the message."
              : "This Gmail account has no signature yet. Add one in Gmail settings, then import again.",
            "signature",
            signatureHtml ? "info" : "warn",
          );
        } catch (error) {
          setNotice({ tone: "error", text: explainGoogle(error) });
        } finally {
          setBusy("");
        }
      },
      updateSettings(patch) {
        update({ settings: cleanSettings({ ...state.settings, ...patch }) });
      },
      async applySenderName(name) {
        const current = stateRef.current;
        if (!current) return;
        const senderName = usableSenderName(name);
        update({ settings: cleanSettings({ ...current.settings, senderName }) });
        const email = current.account?.email ?? "";
        if (!senderName || !email || appliedSender.current === senderName) return;
        try {
          const token = await getAuthToken(false);
          const applied = await updateSendAsName(token, email, senderName);
          if (applied && applied !== senderName) {
            setNotice({ tone: "warn", text: `Gmail still shows “${applied}” on messages from this account.` });
            return;
          }
          appliedSender.current = senderName;
          inform(`Recipients see ${senderName} on messages from this account.`, "sender-name");
        } catch (error) {
          setNotice({ tone: "error", text: explainGoogle(error) });
        }
      },
      addRule(rule) {
        const locked = state.rules.filter((item) => item.locked);
        const custom = state.rules.filter((item) => !item.locked);
        update({ rules: [rule, ...custom, ...locked] });
      },
      toggleRule(id) {
        update({ rules: state.rules.map((rule) => (rule.id === id ? { ...rule, enabled: !rule.enabled } : rule)) });
      },
      deleteRule(id) {
        update({ rules: state.rules.filter((rule) => rule.id !== id || rule.locked) });
      },
      addSuppression(email, reason) {
        const cleaned = email.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
          setNotice({ tone: "error", text: "Enter a full email address to suppress." });
          return;
        }
        if (state.suppression.some((entry) => entry.email === cleaned)) return;
        update({
          suppression: [...state.suppression, { email: cleaned, reason: reason.trim() || "Added by hand", addedAt: new Date().toISOString().slice(0, 10) }],
        });
      },
      removeSuppression(email) {
        update({ suppression: state.suppression.filter((entry) => entry.email !== email.toLowerCase()) });
      },
      async refreshFromSheet() {
        const current = stateRef.current;
        if (!current?.sheet || current.sheet.mode !== "live") return;
        if (current.queue.running) {
          setNotice({ tone: "warn", text: "The queue is running. The list stays as it is until the queue stops." });
          return;
        }
        refreshEpoch.current += 1;
        setBusy("Reading the sheet…");
        try {
          const loaded = await fetchLiveTable(current.sheet, current.mappings, current.sheetBaseline);
          const latest = stateRef.current ?? current;
          let campaign = latest.campaign;
          if (campaign) {
            const template = latest.templates.find((item) => item.id === latest.templateId) ?? latest.templates[0];
            if (!template) throw new Error("Choose a template before updating the list.");
            const blocked = new Set(latest.suppression.map((entry) => entry.email.toLowerCase()));
            const rules = latest.rules.length ? latest.rules : LOCKED_RULES;
            const fresh = loaded.sheet.rows.map((row, index) => {
              const emailColumn = loaded.mappings.find((mapping) => mapping.field === "email");
              const emailIndex = emailColumn ? loaded.sheet.headers.indexOf(emailColumn.column) : -1;
              const email = normalizeEmail(emailIndex >= 0 ? (row[emailIndex] ?? "") : "");
              return buildProspect({
                campaignId: campaign!.id,
                rowIndex: index + 1,
                headers: loaded.sheet.headers,
                row,
                mappings: loaded.mappings,
                template,
                rules,
                settings: latest.settings,
                validation: { status: "unverified", reason: "" },
                suppressed: blocked.has(email.toLowerCase()),
                sheetTitle: loaded.sheet.sheetTitle,
                headerRow: loaded.sheet.headerRow ?? 0,
              });
            });
            const knownIds = new Set(campaign.prospects.map((prospect) => prospect.id));
            const merged = syncPreparedRows(campaign.prospects, fresh, campaign.id);
            const prospects = await validateFreshProspects(loaded.sheet, merged, knownIds);
            campaign = { ...campaign, prospects };
          }
          update({ sheet: loaded.sheet, mappings: loaded.mappings, campaign, sheetChanges: loaded.changes, sheetBaseline: loaded.baseline });
          if (loaded.changes.length) setNotice({ tone: "warn", text: "The sheet changed. Confirm the mapping before the next send." });
        } catch (error) {
          fail(error);
        } finally {
          setBusy("");
        }
      },
      async prepare() {
        const current = stateRef.current;
        if (!current?.sheet) return;
        const gate = emailGate(current.mappings);
        if (!gate.ok) {
          setNotice({ tone: "error", text: gate.message });
          return;
        }
        const template = current.templates.find((item) => item.id === current.templateId) ?? current.templates[0];
        if (!template) return;
        const tracked = await persistTrackedColumns(current);
        if (!tracked) return;
        setBusy("Reading your prospect database…");
        update({ step: "generate" });
        try {
          let sheet = tracked.sheet;
          let mappings = tracked.mappings;
          let baseline = tracked.baseline;
          if (sheet.mode === "live") {
            const loaded = await fetchLiveTable(sheet, mappings, baseline);
            if (loaded.changes.length) {
              update({ sheet: loaded.sheet, mappings: loaded.mappings, sheetChanges: loaded.changes, sheetBaseline: loaded.baseline, step: "map" });
              setNotice({ tone: "warn", text: "The sheet changed. Confirm the mapping before preparing emails." });
              return;
            }
            sheet = loaded.sheet;
            mappings = loaded.mappings;
            baseline = loaded.baseline;
          }
          const dates = dateGate(mappings);
          if (!dates.ok) {
            update({ sheet, mappings, sheetBaseline: baseline, step: "map" });
            setNotice({ tone: "warn", text: dates.message });
            return;
          }
          await paint();
          setBusy("Identifying prospect information…");
          await paint();
          setBusy("Checking email address formats…");
          const campaign = await buildCampaign({
            sheet,
            mappings,
            template,
            rules: current.rules.length ? current.rules : LOCKED_RULES,
            settings: current.settings,
            suppression: current.suppression,
            onProgress: (done, total) => setBusy(`Checking email address formats… ${done} of ${total}`),
          });
          setBusy("Applying personalization rules…");
          await paint();
          setBusy("Preparing email previews…");
          await paint();
          update((latest) => ({
            ...latest,
            sheet,
            mappings,
            sheetBaseline: baseline,
            sheetChanges: [],
            campaign,
            step: "review",
            queue: { ...latest.queue, running: false, paused: false, currentId: "", nextSendAt: 0, log: [] },
          }));
          setNotice(null);
        } catch (error) {
          fail(error);
        } finally {
          setBusy("");
        }
      },
      updateProspect(id, patch) {
        update((current) => ({
          ...current,
          campaign: current.campaign
            ? {
                ...current.campaign,
                prospects: current.campaign.prospects.map((prospect) =>
                  prospect.id === id ? { ...prospect, ...patch, edited: true } : prospect,
                ),
              }
            : current.campaign,
        }));
      },
      setReview(id, review, edits) {
        const prospect = state.campaign?.prospects.find((item) => item.id === id);
        if (!prospect) return "That prospect is no longer in this campaign.";
        if (review === "approved") {
          const gate = planSend(
            {
              campaign: { ...state.campaign!, prospects: [{ ...prospect, review: "approved", subject: edits?.subject ?? prospect.subject, body: edits?.body ?? prospect.body }] },
              queue: state.queue,
              settings: state.settings,
              suppression: state.suppression,
            },
            Date.now(),
          );
          const allowed = gate.willSend + gate.heldByLimit > 0 || (prospect.validation.status === "valid" && !prospect.suppressed);
          if (prospect.validation.status === "invalid" || prospect.suppressed) return prospect.suppressed ? "This address is on the suppression list." : "Invalid addresses cannot be approved.";
          if (prospect.validation.status === "unverified" && state.settings.validationMode !== "include_unverified") {
            return "Unverified addresses stay out until you include them in Settings.";
          }
          void allowed;
          if (!isToContact(prospect.fields.status)) return "Only rows marked to contact or to discuss can be approved.";
        }
        update((current) => ({
          ...current,
          campaign: current.campaign
            ? {
                ...current.campaign,
                prospects: current.campaign.prospects.map((item) =>
                  item.id === id
                    ? { ...item, review, subject: edits?.subject ?? item.subject, body: edits?.body ?? item.body, edited: edits ? true : item.edited, send: item.send === "sent" ? item.send : "idle" }
                    : item,
                ),
              }
            : current.campaign,
        }));
        return "";
      },
      approveMany(ids) {
        const current = stateRef.current;
        if (!current?.campaign) return "None of the selected prospects can be approved.";
        const chosen = new Set(ids);
        const entries: { id: string; rowIndex: number; statusA1?: string; label: string }[] = [];
        let blocked = 0;
        for (const prospect of current.campaign.prospects) {
          if (!chosen.has(prospect.id) || prospect.review === "approved") continue;
          const unverifiedBlocked = prospect.validation.status === "unverified" && current.settings.validationMode !== "include_unverified";
          if (prospect.validation.status === "invalid" || prospect.suppressed || unverifiedBlocked || prospect.send === "sent" || !isToContact(prospect.fields.status)) {
            blocked += 1;
            continue;
          }
          entries.push({ id: prospect.id, rowIndex: prospect.rowIndex, statusA1: prospect.statusA1, label: "Approved" });
        }
        const approvedIds = new Set(entries.map((entry) => entry.id));
        update((latest) => {
          if (!latest.campaign) return latest;
          const prospects = latest.campaign.prospects.map((prospect) =>
            approvedIds.has(prospect.id) ? { ...prospect, review: "approved" as const, send: prospect.send === "failed" ? prospect.send : "idle" as const } : prospect,
          );
          return { ...latest, campaign: { ...latest.campaign, prospects } };
        });
        const approved = entries.length;
        return approved ? `Approved ${approved}.${blocked ? ` ${blocked} stayed blocked.` : ""}` : "None of the selected prospects can be approved.";
      },
      holdMany(ids) {
        const current = stateRef.current;
        if (!current?.campaign) return "None of the shown rows were marked to send.";
        const chosen = new Set(ids);
        const held = current.campaign.prospects.filter((prospect) => chosen.has(prospect.id) && prospect.review === "approved" && prospect.send !== "sent").length;
        update((latest) => {
          if (!latest.campaign) return latest;
          return {
            ...latest,
            campaign: {
              ...latest.campaign,
              prospects: latest.campaign.prospects.map((prospect) =>
                chosen.has(prospect.id) && prospect.review === "approved" && prospect.send !== "sent"
                  ? { ...prospect, review: "pending" as const }
                  : prospect,
              ),
            },
          };
        });
        return held ? `Cleared ${held}.` : "None of the shown rows were marked to send.";
      },
      suppressProspect(id) {
        const prospect = state.campaign?.prospects.find((item) => item.id === id);
        if (!prospect?.to) return;
        update((current) => ({
          ...current,
          suppression: current.suppression.some((entry) => entry.email === prospect.to.toLowerCase())
            ? current.suppression
            : [...current.suppression, { email: prospect.to.toLowerCase(), reason: "Suppressed during review", addedAt: new Date().toISOString().slice(0, 10) }],
          campaign: current.campaign
            ? {
                ...current.campaign,
                prospects: current.campaign.prospects.map((item) =>
                  item.to.toLowerCase() === prospect.to.toLowerCase()
                    ? { ...item, suppressed: true, review: item.review === "approved" ? "pending" : item.review, warnings: [...item.warnings, "This address is on the suppression list."] }
                    : item,
                ),
              }
            : current.campaign,
        }));
      },
      async sendTest(to, prospectId) {
        const current = stateRef.current;
        const email = to.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { tone: "error" as const, text: "Enter a full email address." };
        const prospect = current?.campaign?.prospects.find((item) => item.id === prospectId);
        if (!prospect || (!prospect.subject.trim() && !prospect.body.trim())) {
          return { tone: "error" as const, text: "Select a lead on Review so the test has a message." };
        }
        if (current?.campaign?.mode === "sample") return { tone: "warn" as const, text: `Sample mode. Nothing was sent to ${email}.` };
        const response = await sendCommand({ type: "mail:test", to: email, subject: prospect.subject, body: prospect.body });
        if (!response.ok) return { tone: "error" as const, text: response.error || "The test email was not sent." };
        return { tone: "info" as const, text: `Test sent to ${email}.` };
      },
      async startQueue() {
        const current = stateRef.current;
        if (!current?.campaign) return;
        if ((current.sheetChanges ?? []).length && current.sheet?.mode === "live") {
          setNotice({ tone: "warn", text: "The sheet changed. Confirm the mapping before sending." });
          return;
        }
        if (current.campaign.mode === "sample") {
          let snapshot: QueueSnapshot = {
            campaign: current.campaign,
            queue: current.queue,
            settings: current.settings,
            suppression: current.suppression,
          };
          snapshot = reduceQueue(snapshot, { type: "start", now: Date.now() });
          if (!snapshot.campaign) return;
          let sheet = current.sheet;
          update({ campaign: snapshot.campaign, queue: snapshot.queue, step: "send" });
          while (snapshot.queue.running && !snapshot.queue.paused && snapshot.campaign) {
            const wait = Math.max(0, Math.min(700, snapshot.queue.nextSendAt - Date.now()));
            if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
            snapshot = reduceQueue(snapshot, { type: "tick", now: Date.now() });
            const sending = snapshot.campaign?.prospects.find((prospect) => prospect.send === "sending");
            if (sending && snapshot.campaign) {
              snapshot = reduceQueue(snapshot, { type: "sent", id: sending.id, gmailId: "sample", now: Date.now(), random: () => 0, simulated: true });
              snapshot = { ...snapshot, queue: { ...snapshot.queue, nextSendAt: Date.now() + 700 } };
              const sent = snapshot.campaign?.prospects.find((prospect) => prospect.id === sending.id);
              if (sent && sheet) {
                sheet = writeLocalColumn(sheet, current.mappings, "status", sent.rowIndex, SHEET_STATUS_SENT);
                sheet = writeLocalColumn(sheet, current.mappings, "first_contacted", sent.rowIndex, sheetDateLabel());
                sheet = writeLocalColumn(sheet, current.mappings, "template", sent.rowIndex, templateLabel(sent.templateName || snapshot.campaign?.templateName));
              }
            }
            if (!snapshot.campaign) break;
            update(sheet ? { campaign: snapshot.campaign, queue: snapshot.queue, sheet } : { campaign: snapshot.campaign, queue: snapshot.queue });
            await paint();
          }
          setState((latest) => {
            if (!latest?.campaign) return latest;
            return {
              ...latest,
              history: [historyEntry(latest.campaign), ...latest.history.filter((item) => item.id !== latest.campaign?.id)].slice(0, 20),
            };
          });
          return;
        }
        if (stateRef.current) await saveState(stateRef.current);
        const response = await sendCommand({ type: "queue:start" });
        if (!response.ok) setNotice({ tone: "error", text: response.error || "The queue did not start." });
        else update({ step: "send" });
      },
      async queueCommand(type) {
        const current = stateRef.current;
        if (!current?.campaign) return;
        if (current.campaign.mode === "sample") {
          const event: QueueEvent = type === "queue:pause" ? { type: "pause", now: Date.now() } : type === "queue:resume" ? { type: "resume", now: Date.now() } : type === "queue:stop" ? { type: "stop", now: Date.now() } : { type: "retry-failed", now: Date.now() };
          const snapshot = reduceQueue({ campaign: current.campaign, queue: current.queue, settings: current.settings, suppression: current.suppression }, event);
          update({ campaign: snapshot.campaign, queue: snapshot.queue });
          return;
        }
        if (stateRef.current) await saveState(stateRef.current);
        const response = await sendCommand({ type });
        if (!response.ok) setNotice({ tone: "error", text: response.error || "The queue did not update." });
      },
      async resolveUnknown(id) {
        const current = stateRef.current;
        if (!current?.campaign) return;
        if (current.campaign.mode !== "live") {
          const snapshot = reduceQueue(
            { campaign: current.campaign, queue: current.queue, settings: current.settings, suppression: current.suppression },
            { type: "resolved-absent", id, now: Date.now() },
          );
          update({ campaign: snapshot.campaign, queue: snapshot.queue });
          return;
        }
        const response = await sendCommand({ type: "queue:resolve", id });
        if (!response.ok) setNotice({ tone: "error", text: response.error || "Could not check Sent." });
      },
      clearCampaign() {
        update((current) => ({ ...current, campaign: null, step: "import", queue: { ...current.queue, running: false, paused: false, currentId: "", nextSendAt: 0, log: [] } }));
      },
    };
  }, [busy, notice, state]);

  if (api) refreshRef.current = api.refreshFromSheet;

  useEffect(() => {
    if (!state || state.sheet?.mode !== "live" || state.queue.running) return;
    const spreadsheetId = state.sheet.spreadsheetId;
    const sheetTitle = state.sheet.sheetTitle;
    let cancel = false;
    const run = async () => {
      if (cancel || document.visibilityState === "hidden" || pollingRef.current) return;
      const current = stateRef.current;
      if (!current?.sheet || current.queue.running || current.sheet.mode !== "live") return;
      if (current.sheet.spreadsheetId !== spreadsheetId || current.sheet.sheetTitle !== sheetTitle) return;
      const epoch = refreshEpoch.current;
      pollingRef.current = true;
      try {
        const token = await getAuthToken(false);
        const live = await readLiveGrid(token, spreadsheetId, sheetTitle);
        if (cancel || refreshEpoch.current !== epoch) return;
        const table = extractTable(live.values);
        if (!table.headers.length) return;
        setState((latest) => {
          if (!latest?.sheet || latest.queue.running || latest.sheet.mode !== "live" || refreshEpoch.current !== epoch) return latest;
          const renamed = live.sheetTitle !== latest.sheet.sheetTitle;
          const sheetBaselineIn = renamed && latest.sheetBaseline ? { ...latest.sheetBaseline, sheetTitle: live.sheetTitle } : latest.sheetBaseline;
          const raw: SheetData = { ...latest.sheet, sheetTitle: live.sheetTitle, headers: table.headers, rows: table.rows, headerRow: table.headerRow };
          const headerDrift = Boolean(sheetBaselineIn && sheetBaselineIn.headers.join("\n") !== table.headers.join("\n"));
          const held = headerDrift ? holdMappedFields(latest.mappings, suggestMappings(table.headers, table.rows)) : latest.mappings;
          const changes = reviewSheetChanges(sheetBaselineIn, raw, held);
          const mappings = headerDrift && !sameMappingChoice(latest.mappings, held) ? held : latest.mappings;
          const replaceSheet = Boolean(latest.sheetBaseline) && sheetSignature(table.headers, table.rows) !== sheetSignature(latest.sheet.headers, latest.sheet.rows) && (changes.length > 0 || headerDrift);
          const quietSheet = replaceSheet || headerDrift ? latest.sheet : copyQuietColumns(latest.sheet, mappings, table.headers, table.rows);
          let sheetBaseline = sheetBaselineIn;
          if (changes.length === 0) {
            const nextBaseline = captureBaseline(raw, mappings.filter((item) => table.headers.includes(item.column)));
            if (baselineSignature(sheetBaseline) !== baselineSignature(nextBaseline)) sheetBaseline = nextBaseline;
          }
          const chosen = replaceSheet ? raw : quietSheet;
          const writeSheet = renamed ? { ...chosen, sheetTitle: live.sheetTitle } : chosen;
          const prospects = latest.campaign
            ? refreshWriteTargets(applyLiveStatuses(latest.campaign.prospects, table.headers, table.rows, mappings), writeSheet, mappings)
            : null;
          const prospectsChanged = Boolean(latest.campaign && prospects && prospects !== latest.campaign.prospects);
          const changesChanged = !sameChanges(latest.sheetChanges ?? [], changes);
          const baselineChanged = sheetBaseline !== latest.sheetBaseline;
          const mappingsChanged = mappings !== latest.mappings;
          if (!replaceSheet && writeSheet === latest.sheet && !prospectsChanged && !changesChanged && !baselineChanged && !mappingsChanged) return latest;
          return {
            ...latest,
            sheet: writeSheet,
            mappings,
            sheetChanges: changes,
            sheetBaseline,
            campaign: latest.campaign && prospects ? { ...latest.campaign, prospects } : latest.campaign,
          };
        });
      } catch {
        // The next pass retries. A sheet check must not interrupt the current step.
      } finally {
        pollingRef.current = false;
      }
    };
    const first = window.setTimeout(() => void run(), 800);
    const timer = window.setInterval(() => void run(), 4000);
    const onVisible = () => {
      if (document.visibilityState === "visible") void run();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancel = true;
      window.clearTimeout(first);
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [state?.step, state?.sheet?.mode, state?.sheet?.spreadsheetId, state?.sheet?.sheetTitle, state?.queue.running]);

  useEffect(() => {
    if (!state || openedRef.current) return;
    openedRef.current = true;
    if (state.sheet?.mode !== "live" || state.queue.running) return;
    void refreshRef.current();
  }, [state]);

  if (!api) return <div className="boot">Opening Outreach…</div>;
  return <StoreContext.Provider value={api}>{children}</StoreContext.Provider>;
}

export function useOutreach(): StoreValue {
  const value = useContext(StoreContext);
  if (!value) throw new Error("Outreach store is missing.");
  return value;
}
