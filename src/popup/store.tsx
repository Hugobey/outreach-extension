import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { clientIdProblem, extensionChrome, getAuthToken, oauthClientId, sendCommand } from "../lib/auth.ts";
import { buildProspect, outreachLabel, writeLocalStatus } from "../lib/campaign.ts";
import {
  addSheetColumn,
  gmailAddress,
  GoogleApiError,
  listSpreadsheets,
  listTabs,
  listTemplateDrafts,
  readDraft,
  readGrid,
  writeSheetCells,
  type GmailDraftSummary,
  type SpreadsheetFile,
} from "../lib/google.ts";
import { applySavedMapping, assignField, emailGate, extractTable, findSavedMapping, suggestMappings } from "../lib/mapping.ts";
import { planSend, reduceQueue, summarize, type QueueEvent } from "../lib/queue.ts";
import { SAMPLE_OPT_OUT, AWKWARD_SAMPLE, STANDARD_SAMPLE } from "../lib/sample.ts";
import { loadState, saveState, STORAGE_KEY } from "../lib/storage.ts";
import { LOCKED_RULES, withVariants } from "../lib/style.ts";
import type { Campaign, Mapping, MappingField, PersistedState, QueueSnapshot, Rule, Settings, SheetData, StepId, Template } from "../lib/types.ts";
import { sampleLookup, validateEmail } from "../lib/validate-email.ts";
import { lookupDns } from "../lib/validate-email.ts";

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
  disconnect: () => void;
  useSample: (kind: "standard" | "awkward") => void;
  recentSheets: () => Promise<SpreadsheetFile[]>;
  sheetTabs: (spreadsheetId: string) => Promise<{ title: string; tabs: { title: string; sheetId: number }[] }>;
  importSheet: (spreadsheetId: string, spreadsheetTitle: string, sheetTitle: string) => Promise<void>;
  setMapping: (column: string, field: MappingField) => void;
  createStatusColumn: () => Promise<void>;
  saveMappingPreset: () => void;
  chooseTemplate: (id: string) => void;
  updateTemplate: (template: Template) => void;
  addTemplate: () => void;
  listGmailDrafts: () => Promise<GmailDraftSummary[] | null>;
  importGmailDraft: (id: string) => Promise<void>;
  updateSettings: (patch: Partial<Settings>) => void;
  addRule: (rule: Rule) => void;
  toggleRule: (id: string) => void;
  deleteRule: (id: string) => void;
  addSuppression: (email: string, reason: string) => void;
  removeSuppression: (email: string) => void;
  prepare: () => Promise<void>;
  updateProspect: (id: string, patch: { subject?: string; body?: string }) => void;
  setReview: (id: string, review: "approved" | "skipped" | "invalid" | "pending", edits?: { subject: string; body: string }) => string;
  approveMany: (ids: string[]) => string;
  suppressProspect: (id: string) => void;
  startQueue: () => Promise<void>;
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
    senderName: settings.senderName.slice(0, 80),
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
    const email = emailIndex >= 0 ? (row[emailIndex] ?? "").trim() : "";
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
    sourceLabel: input.sheet.title,
    mode: input.sheet.mode,
    prospects,
    spreadsheetId: input.sheet.mode === "live" ? input.sheet.spreadsheetId : undefined,
  };
}

function nextStatusHeader(headers: string[]): string {
  const base = "Status";
  if (!headers.includes(base)) return base;
  let count = 2;
  while (headers.includes(`${base} (${count})`)) count += 1;
  return `${base} (${count})`;
}

function explainGoogle(error: unknown): string {
  if (error instanceof GoogleApiError && (error.status === 401 || error.status === 403)) {
    return "Google refused this request. Reload the extension and connect again so Sheets editing and draft import are granted. Keep the consent screen in Testing.";
  }
  return error instanceof Error ? error.message : "Something went wrong.";
}

function withLocalStatuses(current: PersistedState, entries: { rowIndex: number; label: string }[]): PersistedState {
  if (!current.sheet || current.sheet.mode === "live" || !entries.length) return current;
  let sheet = current.sheet;
  for (const entry of entries) sheet = writeLocalStatus(sheet, current.mappings, entry.rowIndex, entry.label);
  return { ...current, sheet };
}

export function OutreachProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<PersistedState | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState("");
  const remote = useRef(false);
  const stateRef = useRef<PersistedState | null>(null);
  stateRef.current = state;

  useEffect(() => {
    void loadState().then((loaded) => {
      const params = new URLSearchParams(location.search);
      if (import.meta.env.DEV && params.get("demo") === "sample" && !loaded.sheet) {
        const sheet = STANDARD_SAMPLE;
        const mappings = suggestMappings(sheet.headers, sheet.rows);
        setState({
          ...loaded,
          sheet,
          mappings,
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
    const pushSheetStatus = (entries: { statusA1?: string; label: string }[]) => {
      const current = stateRef.current;
      const spreadsheetId = current?.campaign?.spreadsheetId;
      if (!current?.sheet || current.sheet.mode !== "live" || !spreadsheetId) return;
      const cells = entries.flatMap((entry) => (entry.statusA1 ? [{ range: entry.statusA1, value: entry.label }] : []));
      if (!cells.length) return;
      void (async () => {
        try {
          const token = await getAuthToken(false);
          await writeSheetCells(token, spreadsheetId, cells);
        } catch (error) {
          setNotice({ tone: "warn", text: `The review was saved here, but the sheet status was not. ${explainGoogle(error)}` });
        }
      })();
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
          update({ account: { email: email || "Connected", connectedAt: Date.now() }, step: "import" });
          setNotice({ tone: "info", text: email ? `Connected as ${email}.` : "Google account connected." });
        } catch (error) {
          fail(error);
        } finally {
          setBusy("");
        }
      },
      disconnect() {
        update({ account: null });
        setNotice({ tone: "info", text: "Disconnected on this device. Google may still list the extension as authorized." });
      },
      useSample(kind) {
        const sheet = kind === "awkward" ? AWKWARD_SAMPLE : STANDARD_SAMPLE;
        let mappings = suggestMappings(sheet.headers, sheet.rows);
        const saved = findSavedMapping(state.savedMappings, sheet.headers);
        if (saved) mappings = applySavedMapping(mappings, saved);
        const suppression = state.suppression.some((entry) => entry.email === SAMPLE_OPT_OUT)
          ? state.suppression
          : [...state.suppression, { email: SAMPLE_OPT_OUT, reason: "Sample opt-out", addedAt: new Date().toISOString().slice(0, 10) }];
        update({ sheet, mappings, suppression, step: "map", campaign: null });
        setNotice({
          tone: "info",
          text: saved ? `Applied your saved mapping “${saved.name}”.` : "Sample prospects loaded. Nothing is fetched from Google.",
        });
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
          if (saved) mappings = applySavedMapping(mappings, saved);
          const sheet: SheetData = {
            spreadsheetId,
            title: spreadsheetTitle,
            sheetTitle,
            headers: table.headers,
            rows: table.rows,
            mode: "live",
            headerRow: table.headerRow,
          };
          update({ sheet, mappings, step: "map", campaign: null });
          const cap = table.rows.length >= 1000 ? " Stopped at 1,000 prospects." : "";
          setNotice({
            tone: "info",
            text: saved ? `Applied your saved mapping “${saved.name}”.${cap}` : `Imported ${table.rows.length} prospects.${cap}`,
          });
        } catch (error) {
          fail(error);
        } finally {
          setBusy("");
        }
      },
      setMapping(column, field) {
        update({ mappings: assignField(state.mappings, column, field) });
      },
      async createStatusColumn() {
        const current = stateRef.current;
        if (!current?.sheet) return;
        if (current.mappings.some((mapping) => mapping.field === "status")) {
          setNotice({ tone: "info", text: "Outreach status is already mapped." });
          return;
        }
        const header = nextStatusHeader(current.sheet.headers);
        if (current.sheet.mode === "live") {
          setBusy("Adding a Status column…");
          try {
            const token = await getAuthToken(false);
            await addSheetColumn(token, current.sheet.spreadsheetId, current.sheet.sheetTitle, current.sheet.headerRow ?? 0, current.sheet.headers.length, header);
          } catch (error) {
            setNotice({ tone: "error", text: explainGoogle(error) });
            return;
          } finally {
            setBusy("");
          }
        }
        const latest = stateRef.current;
        if (!latest?.sheet) return;
        if (latest.mappings.some((mapping) => mapping.field === "status")) {
          setNotice({ tone: "info", text: "Outreach status is already mapped." });
          return;
        }
        update({
          sheet: {
            ...latest.sheet,
            headers: [...latest.sheet.headers, header],
            rows: latest.sheet.rows.map((row) => [...row, ""]),
          },
          mappings: [
            ...latest.mappings,
            {
              column: header,
              field: "status",
              customKey: "status",
              confidence: 1,
              ambiguous: false,
              manual: true,
              reason: "Added for outreach status. Existing cells were left unchanged.",
              samples: [],
            },
          ],
        });
        setNotice({
          tone: "info",
          text:
            latest.sheet.mode === "live"
              ? `Added “${header}” to ${latest.sheet.sheetTitle}. Cells stay blank until you approve, skip, or send.`
              : `Added “${header}” on this sample sheet. Nothing was sent to Google.`,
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
        setNotice({ tone: "info", text: "Mapping saved for sheets with these headers." });
      },
      chooseTemplate(id) {
        update({ templateId: id });
      },
      updateTemplate(template) {
        update({ templates: state.templates.map((item) => (item.id === template.id ? template : item)) });
      },
      addTemplate() {
        const template = withVariants({ id: crypto.randomUUID(), name: "New template", subject: "A note about {{app_label}}", body: "{{greeting}}\n\n" });
        update({ templates: [...state.templates, template], templateId: template.id });
      },
      async listGmailDrafts() {
        setBusy("Reading Gmail drafts…");
        try {
          const token = await getAuthToken(false);
          return await listTemplateDrafts(token);
        } catch (error) {
          setNotice({ tone: "error", text: explainGoogle(error) });
          return null;
        } finally {
          setBusy("");
        }
      },
      async importGmailDraft(id) {
        setBusy("Importing draft…");
        try {
          const token = await getAuthToken(false);
          const message = await readDraft(token, id);
          if (!message.subject && !message.body) throw new Error("That draft has no subject or message.");
          const template = withVariants({
            id: crypto.randomUUID(),
            name: (message.subject || "Imported draft").slice(0, 80),
            subject: message.subject || "A note about {{app_label}}",
            body: message.body,
          });
          const current = stateRef.current;
          if (!current) return;
          update({ templates: [...current.templates, template], templateId: template.id });
          setNotice({
            tone: "info",
            text: "Draft copied into a template. All four name conditions start with this text. The Gmail draft was not changed.",
          });
        } catch (error) {
          setNotice({ tone: "error", text: explainGoogle(error) });
        } finally {
          setBusy("");
        }
      },
      updateSettings(patch) {
        update({ settings: cleanSettings({ ...state.settings, ...patch }) });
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
      async prepare() {
        if (!state.sheet) return;
        const gate = emailGate(state.mappings);
        if (!gate.ok) {
          setNotice({ tone: "error", text: gate.message });
          return;
        }
        const template = state.templates.find((item) => item.id === state.templateId) ?? state.templates[0];
        if (!template) return;
        setBusy("Reading your prospect database…");
        update({ step: "generate" });
        try {
          await paint();
          setBusy("Identifying prospect information…");
          await paint();
          setBusy("Checking email address formats…");
          const campaign = await buildCampaign({
            sheet: state.sheet,
            mappings: state.mappings,
            template,
            rules: state.rules.length ? state.rules : LOCKED_RULES,
            settings: state.settings,
            suppression: state.suppression,
            onProgress: (done, total) => setBusy(`Checking email address formats… ${done} of ${total}`),
          });
          setBusy("Applying personalization rules…");
          await paint();
          setBusy("Preparing email previews…");
          await paint();
          update((current) => ({
            ...current,
            campaign,
            step: "review",
            queue: { ...current.queue, running: false, paused: false, currentId: "", nextSendAt: 0, log: [] },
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
        }
        const label = outreachLabel({ send: prospect.send === "sent" ? prospect.send : "idle", review });
        update((current) => {
          const next: PersistedState = {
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
          };
          return withLocalStatuses(next, [{ rowIndex: prospect.rowIndex, label }]);
        });
        pushSheetStatus([{ statusA1: prospect.statusA1, label }]);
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
          if (prospect.validation.status === "invalid" || prospect.suppressed || unverifiedBlocked || prospect.send === "sent") {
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
          return withLocalStatuses({ ...latest, campaign: { ...latest.campaign, prospects } }, entries);
        });
        pushSheetStatus(entries);
        const approved = entries.length;
        return approved ? `Approved ${approved}.${blocked ? ` ${blocked} stayed blocked.` : ""}` : "None of the selected prospects can be approved.";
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
      async startQueue() {
        const current = stateRef.current;
        if (!current?.campaign) return;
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
              if (sent && sheet) sheet = writeLocalStatus(sheet, current.mappings, sent.rowIndex, outreachLabel(sent));
            }
            if (!snapshot.campaign) break;
            update(sheet ? { campaign: snapshot.campaign, queue: snapshot.queue, sheet } : { campaign: snapshot.campaign, queue: snapshot.queue });
            await paint();
          }
          setState((latest) => {
            if (!latest?.campaign) return latest;
            const counts = summarize(latest.campaign);
            return {
              ...latest,
              history: [{ id: latest.campaign.id, at: Date.now(), sourceLabel: latest.campaign.sourceLabel, ...counts }, ...latest.history.filter((item) => item.id !== latest.campaign?.id)].slice(0, 20),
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

  if (!api) return <div className="boot">Opening Outreach…</div>;
  return <StoreContext.Provider value={api}>{children}</StoreContext.Provider>;
}

export function useOutreach(): StoreValue {
  const value = useContext(StoreContext);
  if (!value) throw new Error("Outreach store is missing.");
  return value;
}
