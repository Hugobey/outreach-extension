import { useEffect, useMemo, useRef, useState } from "react";
import { clientIdProblem, extensionChrome, isWebApp, oauthClientId, WEB_CLIENT_STORAGE_KEY } from "../lib/auth.ts";
import { matchesReviewQuery, withLink } from "../lib/campaign.ts";
import { htmlToText, parseSheetUrl, sheetLine } from "../lib/google.ts";
import { appStoreTrackerLink, dateGate, describeSheetChanges, emailGate, isToContact } from "../lib/mapping.ts";
import { shortAppTitle } from "../lib/names.ts";
import { batchProgress, hasOptOut, planSend, remainingRunMs, summarize } from "../lib/queue.ts";
import { sanitizeMailHtml, usableSenderName } from "../lib/signature.ts";
import { STEPS, templateLabel } from "../lib/style.ts";
import { templateRate, templateReport } from "../lib/template-stats.ts";
import { FIELD_LABELS, type Mapping, type MappingField, type PreparedProspect } from "../lib/types.ts";
import { MailEditor, type MailEditorHandle } from "./mail-editor.tsx";
import { useOutreach } from "./store.tsx";
import { inform } from "./toast.tsx";
import { Field, formatClock, formatDuration, Primary, Quiet, TextButton } from "./ui.tsx";

function SenderNameField() {
  const { state, applySenderName } = useOutreach();
  const [draft, setDraft] = useState(state.settings.senderName);
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setDraft(state.settings.senderName);
  }, [state.settings.senderName]);
  return (
    <Field label="Name recipients see">
      <input
        aria-label="Name recipients see"
        data-action="sender-name"
        value={draft}
        placeholder="Hugo B"
        onFocus={() => {
          focused.current = true;
        }}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={(event) => {
          focused.current = false;
          setDraft(usableSenderName(event.target.value));
          void applySenderName(event.target.value);
        }}
      />
    </Field>
  );
}

function confidence(mapping: Mapping): string {
  if (mapping.manual) return "Confirmed";
  if (mapping.ambiguous || mapping.confidence < 0.6) return "Check";
  if (mapping.confidence >= 0.85) return "Certain";
  return "Likely";
}

function tone(label: string): string {
  if (label === "Certain" || label === "Confirmed" || label === "Valid" || label === "Sent" || label === "Previewed") return "good";
  if (label === "Check" || label === "Unverified" || label === "Likely" || label === "Unknown") return "warn";
  if (label === "Invalid" || label === "Failed") return "bad";
  return "";
}

export function ConnectScreen() {
  const { connectGoogle, disconnect, useSample, busy, installed, state } = useOutreach();
  const web = isWebApp();
  const [webClientId, setWebClientId] = useState(() => (web ? localStorage.getItem(WEB_CLIENT_STORAGE_KEY) ?? "" : ""));
  const clientProblem = installed ? clientIdProblem(web ? webClientId.trim() : oauthClientId()) : "";
  const extensionId = web ? "" : extensionChrome()?.runtime?.id ?? "";
  const origin = web ? window.location.origin : "";
  useEffect(() => {
    if (!installed) inform("This preview keeps sample data in the browser. Install the extension to connect Google.", "preview-local");
    if (!web) return;
    inform(`Google must allow ${origin} on a Web application client.`, "web-origin");
    inform("Keep this tab open while the queue is sending.", "web-tab");
  }, [installed, web, origin]);
  return (
    <section className="stack">
      <h1>Review every email before it leaves.</h1>
      <p className="lede">Import a prospect sheet, map the columns, and send approved notes through your own Gmail account. One at a time.</p>
      {web && (
        <Field label="Google client id">
          <input
            data-action="web-client-id"
            value={webClientId}
            placeholder="123456-abc.apps.googleusercontent.com"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              const value = event.target.value;
              setWebClientId(value);
              localStorage.setItem(WEB_CLIENT_STORAGE_KEY, value.trim());
            }}
          />
        </Field>
      )}
      <div className="actions">
        <Primary data-action="connect" disabled={Boolean(busy) || Boolean(clientProblem)} onClick={() => void connectGoogle()}>
          {busy || (state.account ? `Connected · ${state.account.email}` : "Connect Gmail")}
        </Primary>
        <Quiet data-action="sample-standard" onClick={() => useSample("standard")}>Use sample prospects</Quiet>
        {state.account && <Quiet data-action="log-out" onClick={() => void disconnect()}>Log out</Quiet>}
      </div>
      <Quiet data-action="sample-awkward" onClick={() => useSample("awkward")}>Try awkward column names</Quiet>
      {clientProblem && !(web && !webClientId.trim()) && <p className="notice error" role="alert">{clientProblem}</p>}
      {extensionId && <p className="lede">Extension id <span className="mono">{extensionId}</span>. The Google Cloud client must use this exact id.</p>}
      <details className="card stack">
        <summary>Permissions</summary>
        <ul className="perms">
          <li>Read the spreadsheet you pick. A sent email sets Status to Sent, stores the date in First contacted, and writes the template name in Template.</li>
          <li>See spreadsheet names so you can choose one.</li>
          <li>Send mail as the connected Google account, and check Sent for message ids.</li>
          <li>Read that account’s Gmail signature so fonts and pictures can be copied onto the message. The inbox is not read.</li>
          <li>Ask Google Public DNS whether a domain exists. Only the domain is sent.</li>
        </ul>
      </details>
      <details>
        <summary>Google Cloud setup</summary>
        {web ? (
          <ol className="perms">
            <li>Create an OAuth client of type Web application. Do not use a client secret.</li>
            <li>Under Authorized JavaScript origins, add {origin}. No path and no trailing slash. Do not use the Chrome extension client.</li>
            <li>Enable the Gmail API, Google Sheets API, and Google Drive API. Paste the client id above.</li>
          </ol>
        ) : (
          <ol className="perms">
            <li>Create an OAuth client of type Chrome extension. Do not use a client secret.</li>
            <li>Replace the client id in manifest.json, using the extension id from chrome://extensions.</li>
            <li>Enable the Gmail API, Google Sheets API, and Google Drive API.</li>
          </ol>
        )}
      </details>
    </section>
  );
}

export function ImportScreen() {
  const { importSheet, recentSheets, sheetTabs, useSample, installed, busy } = useOutreach();
  const [url, setUrl] = useState("");
  const [files, setFiles] = useState<{ id: string; name: string }[]>([]);
  const [tabs, setTabs] = useState<{ spreadsheetId: string; title: string; tabs: { title: string; sheetId: number }[] } | null>(null);

  useEffect(() => {
    inform("Headers can sit in any order.", "import-headers");
  }, []);

  const loadUrl = async () => {
    const parsed = parseSheetUrl(url.trim());
    if (!parsed) return;
    const meta = await sheetTabs(parsed.spreadsheetId);
    const chosen = meta.tabs.find((tab) => String(tab.sheetId) === parsed.gid) ?? (meta.tabs.length === 1 ? meta.tabs[0] : undefined);
    if (!chosen) {
      setTabs({ spreadsheetId: parsed.spreadsheetId, title: meta.title, tabs: meta.tabs });
      return;
    }
    await importSheet(parsed.spreadsheetId, meta.title, chosen.title);
  };

  return (
    <section className="stack">
      <h1>Import a spreadsheet</h1>
      <p className="lede">Paste a Google Sheets link, or open a recent file.</p>
      <Field label="Sheet link">
        <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://docs.google.com/spreadsheets/d/…" />
      </Field>
      <div className="actions">
        <Primary data-action="import-url" disabled={!parseSheetUrl(url) || Boolean(busy)} onClick={() => void loadUrl()}>{busy || "Read sheet"}</Primary>
        {installed && (
          <Quiet onClick={() => void recentSheets().then(setFiles).catch(() => setFiles([]))}>Recent sheets</Quiet>
        )}
      </div>
      {!!files.length && (
        <div className="sheet-list">
          {files.map((file) => (
            <Quiet key={file.id} onClick={() => void sheetTabs(file.id).then((meta) => setTabs({ spreadsheetId: file.id, title: meta.title, tabs: meta.tabs }))}>
              {file.name}
            </Quiet>
          ))}
        </div>
      )}
      {tabs && (
        <div className="card stack">
          <p>Choose a tab in {tabs.title}.</p>
          {tabs.tabs.map((tab) => (
            <Quiet key={tab.sheetId} onClick={() => void importSheet(tabs.spreadsheetId, tabs.title, tab.title)}>{tab.title}</Quiet>
          ))}
        </div>
      )}
      <TextButton data-action="sample-standard" onClick={() => useSample("standard")}>Continue with sample prospects</TextButton>
    </section>
  );
}

export function MappingCheck() {
  const { state, go, acceptSheetMapping, busy } = useOutreach();
  const changes = state.sheetChanges ?? [];
  if (!changes.length) return null;
  return (
    <div className="card stack sheet-check" role="status">
      <p>The sheet changed. Confirm the mapping before the next send.</p>
      {describeSheetChanges(changes).map((line) => <p key={line} className="lede">{line}</p>)}
      <div className="actions">
        {state.step !== "map" && <Quiet onClick={() => go("map")}>Review mapping</Quiet>}
        <Primary disabled={Boolean(busy)} onClick={() => acceptSheetMapping()}>Keep this mapping</Primary>
      </div>
    </div>
  );
}

export function MapScreen() {
  const { state, setMapping, saveMappingPreset, ensureTrackedColumns, refreshFromSheet, go, busy } = useOutreach();
  const gate = emailGate(state.mappings);
  const dates = dateGate(state.mappings);
  const status = state.mappings.find((mapping) => mapping.field === "status");
  const contacted = state.mappings.find((mapping) => mapping.field === "first_contacted");
  const templateColumn = state.mappings.find((mapping) => mapping.field === "template");
  const continueNext = async () => {
    await ensureTrackedColumns();
    go("template");
  };
  useEffect(() => {
    inform("Only a status of “to contact” or “to discuss” can be sent. After a send, that status becomes “Sent”, which writes the date in First contacted.", "map-rules");
    const columns = [
      status ? `Status column: ${status.column}.` : "Status is not mapped yet. Continue adds it.",
      contacted ? `First contacted column: ${contacted.column}.` : "First contacted is not mapped yet. Continue adds it.",
      templateColumn ? `Template column: ${templateColumn.column}. A send writes the template name there.` : "Template is not mapped yet. Continue adds it at the end of the sheet.",
    ];
    inform(columns.join(" "), "map-columns");
  }, [status?.column, contacted?.column, templateColumn?.column]);
  return (
    <section className="stack">
      <h1>Map the columns</h1>
      <p className="lede">{state.sheet?.title} · {state.sheet?.sheetTitle} · {state.sheet?.rows.length ?? 0} leads</p>
      {state.sheet?.mode === "live" && <Quiet data-action="refresh-sheet" disabled={Boolean(busy)} onClick={() => void refreshFromSheet()}>{busy || "Update from sheet"}</Quiet>}
      {state.mappings.map((mapping) => (
        <article key={mapping.column} className="row-card stack">
          <div className="review-head">
            <strong>{mapping.column}</strong>
            <span className={`pill ${tone(confidence(mapping))}`}>{confidence(mapping)}</span>
          </div>
          <select
            aria-label={`Field for ${mapping.column}`}
            value={mapping.field}
            onChange={(event) => setMapping(mapping.column, event.target.value as MappingField)}
          >
            {Object.entries(FIELD_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
          <p className="samples">{mapping.reason}{mapping.samples.length ? ` Samples: ${mapping.samples.join(", ")}` : ""}</p>
        </article>
      ))}
      {!gate.ok && <p className="notice warn" role="status">{gate.message}</p>}
      {!dates.ok && <p className="notice warn" role="status">{dates.message}</p>}
      <div className="actions">
        <Quiet onClick={saveMappingPreset}>Save this mapping</Quiet>
        <Primary data-action="continue" disabled={!gate.ok || !dates.ok || Boolean(busy)} onClick={() => void continueNext()}>{busy || "Continue"}</Primary>
      </div>
    </section>
  );
}

function messagePreview(body: string): string {
  const text = htmlToText(body).replace(/\s+/g, " ").trim();
  if (text.length <= 160) return text;
  return `${text.slice(0, 157).trimEnd()}…`;
}

export function TemplateScreen() {
  const { state, chooseTemplate, updateTemplate, addTemplate, removeTemplate, updateSettings, prepare, busy, installed, importGmailSignature } = useOutreach();
  const template = state.templates.find((item) => item.id === state.templateId) ?? state.templates[0];
  const [draft, setDraft] = useState(template);
  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<MailEditorHandle>(null);
  const signatureRef = useRef<MailEditorHandle>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [showSignature, setShowSignature] = useState(false);
  const [editing, setEditing] = useState(false);
  useEffect(() => setDraft(template), [template]);
  useEffect(() => {
    inform("Preparing again replaces review edits. A domain check sends only the domain to Google Public DNS.", "template-prepare");
  }, []);
  useEffect(() => {
    if (!editing) return;
    const from = state.account?.email || "the connected Google account";
    inform("Point in the subject or the message, then insert a variable. A person starts “Hi Maya,”. A company starts “Hi Northstar Lab,”.", "template-variables");
    inform(`Mail is sent from ${from}. In your own Gmail, messages you sent are labeled Moi.`, "template-from");
  }, [editing, state.account?.email]);
  useEffect(() => {
    if (!showSignature) return;
    inform("Import keeps the Gmail signature’s font and picture. You can paste one here too.", "template-signature");
  }, [showSignature]);
  const mapped = new Set(state.mappings.map((item) => item.field));
  const variables = ["greeting", "first_name", "company_name", "app_name", "app_label", "sender_name"];
  for (const field of ["last_name", "industry"] as const) {
    if (mapped.has(field)) variables.push(field);
  }
  if (!draft) return null;

  const save = (patch: Partial<typeof draft>) => {
    const next = { ...draft, ...patch, variants: undefined };
    if (typeof next.name === "string") next.name = next.name.replace(/\s+/g, " ").slice(0, 80);
    setDraft(next);
    updateTemplate(next);
  };
  const duplicateName = state.templates.some((item) => item.id !== draft.id && item.name.trim().toLowerCase() === draft.name.trim().toLowerCase());
  const templateName = draft.name.trim() || "Untitled";
  const preview = messagePreview(draft.body);
  const canDelete = state.templates.length > 1;

  const askDelete = () => {
    if (!canDelete) return;
    dialogRef.current?.showModal();
  };
  const confirmDelete = () => {
    removeTemplate(template.id);
    dialogRef.current?.close();
  };

  const insertToken = (token: string) => {
    const snippet = `{{${token}}}`;
    const subjectEl = subjectRef.current;
    if (document.activeElement === subjectEl && subjectEl) {
      const start = subjectEl.selectionStart ?? draft.subject.length;
      const end = subjectEl.selectionEnd ?? start;
      const next = `${draft.subject.slice(0, start)}${snippet}${draft.subject.slice(end)}`;
      save({ subject: next });
      requestAnimationFrame(() => {
        subjectRef.current?.focus();
        subjectRef.current?.setSelectionRange(start + snippet.length, start + snippet.length);
      });
      return;
    }
    const signatureFocused = document.activeElement?.closest("[data-editor]")?.getAttribute("data-editor") === "signature";
    (signatureFocused ? signatureRef : bodyRef).current?.insert(snippet);
  };

  return (
    <section className="stack">
      <h1>Template</h1>
      <p className="lede">Choose the message for this campaign.</p>
      <SenderNameField />
      <div className="chips" role="listbox" aria-label="Templates">
        {state.templates.map((item) => (
          <button
            key={item.id}
            type="button"
            role="option"
            aria-selected={item.id === template.id}
            className={item.id === template.id ? "chip on" : "chip"}
            onClick={() => {
              chooseTemplate(item.id);
              setDraft(item);
            }}
          >{item.name.trim() || "Untitled"}</button>
        ))}
      </div>
      <Quiet data-action="add-template" onClick={() => { addTemplate(); setEditing(true); }}>New template</Quiet>
      <details className="fold card stack" open={editing} onToggle={(event) => setEditing(event.currentTarget.open)}>
        <summary>
          <span className="fold-copy">
            <span className="label">{editing ? "Message editor" : templateName}</span>
            {!editing && <span className="lede">{draft.subject || "No subject"}</span>}
            {!editing && preview && <span className="lede fold-preview">{preview}</span>}
          </span>
          <span className="fold-action">{editing ? "Hide" : "Edit message"}</span>
        </summary>
        <Field label="Template name">
          <input aria-label="Template name" value={draft.name} onChange={(event) => save({ name: event.target.value })} />
        </Field>
        {duplicateName && <p className="notice warn" role="status">Another template has this name. Results will count them together.</p>}
        <Field label="Subject"><input ref={subjectRef} value={draft.subject} onChange={(event) => save({ subject: event.target.value })} /></Field>
        <div className="stack">
          <p className="label">Message</p>
          <MailEditor key={template.id} ref={bodyRef} label="Message" value={draft.body} onInput={(body) => save({ body })} onCommit={(body) => save({ body })} />
        </div>
        <div className="chips">
          {variables.map((token) => (
            <button
              key={token}
              type="button"
              className="chip"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => insertToken(token)}
            >{`{{${token}}}`}</button>
          ))}
        </div>
      </details>
      <div className="card stack">
        <div className="signature-fold">
          <p className="label">Signature</p>
          <TextButton data-action="toggle-signature" onClick={() => setShowSignature((open) => !open)}>{showSignature ? "Hide signature" : "Show signature"}</TextButton>
        </div>
        {showSignature && (
          <>
            <Quiet data-action="import-signature" disabled={!installed || Boolean(busy)} onClick={() => void importGmailSignature()}>{busy || "Import Gmail signature"}</Quiet>
            <MailEditor
              ref={signatureRef}
              mode="signature"
              label="Signature"
              value={state.settings.signatureHtml}
              onInput={(signatureHtml) => updateSettings({ signatureHtml })}
              onCommit={(signatureHtml) => updateSettings({ signatureHtml })}
            />
          </>
        )}
      </div>
      <Primary data-action="prepare" disabled={Boolean(busy)} onClick={() => void prepare()}>{busy || "Prepare emails"}</Primary>
      <section className="danger-zone" aria-labelledby="template-danger">
        <h2 id="template-danger">Danger zone</h2>
        <p className="lede">{canDelete ? "Delete the selected template from this browser. Emails already prepared keep their text." : "Keep at least one template."}</p>
        <button ref={deleteRef} type="button" className="danger" data-action="delete-template" disabled={!canDelete} onClick={askDelete}>Delete template</button>
      </section>
      <dialog
        ref={dialogRef}
        className="confirm"
        aria-labelledby="delete-template-title"
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
        onClose={() => deleteRef.current?.focus()}
      >
        <h2 id="delete-template-title">Delete {templateName}?</h2>
        <p className="lede">{templateName} is removed from this browser. Emails already prepared keep their text. This cannot be undone.</p>
        <div className="actions">
          <Quiet onClick={() => dialogRef.current?.close()}>Cancel</Quiet>
          <button type="button" className="danger" data-action="confirm-delete-template" onClick={confirmDelete}>Delete template</button>
        </div>
      </dialog>
    </section>
  );
}

export function GenerateScreen() {
  const { busy, prepare, state } = useOutreach();
  const stages = [
    "Reading your prospect database",
    "Identifying prospect information",
    "Checking email address formats",
    "Applying personalization rules",
    "Preparing email previews",
  ];
  const active = stages.findIndex((stage) => busy.startsWith(stage));
  return (
    <section className="stack">
      <h1>Preparing your emails</h1>
      <p className="lede" role="status">{busy || "Ready when you are."}</p>
      <ol className="stages">
        {stages.map((stage, index) => <li key={stage} className={index === active ? "now" : ""}>{index < active ? "Done · " : ""}{stage}</li>)}
      </ol>
      {!busy && <Primary onClick={() => void prepare()}>{state.campaign ? "Prepare again" : "Prepare emails"}</Primary>}
    </section>
  );
}

function nameKindLabel(kind: string | undefined): string {
  if (kind === "first_name") return "First name";
  if (kind === "last_name") return "Last name";
  if (kind === "company") return "Company";
  return "";
}

function ValidityIcon({ status }: { status: string }) {
  const kind = status === "valid" ? "good" : status === "unverified" ? "warn" : "bad";
  const label = status === "valid" ? "Valid address" : status === "unverified" ? "Unverified address" : "Invalid address";
  return (
    <span className={`validity ${kind}`} title={label} role="img" aria-label={label}>
      {status === "valid" ? (
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <path fill="currentColor" d="M6.1 10.9 3.2 8l1.1-1.1 1.8 1.8 4.6-4.6L11.8 5.2 6.1 10.9z" />
        </svg>
      ) : (
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
          <path fill="currentColor" d="M7.2 3.2h1.6L8.5 9H7.5L7.2 3.2zM8 12.2a1 1 0 1 1 0-2 1 1 0 0 1 0 2z" />
        </svg>
      )}
    </span>
  );
}

function contactName(prospect: PreparedProspect): string {
  return prospect.fields.full_name || [prospect.fields.first_name, prospect.fields.last_name].filter(Boolean).join(" ") || prospect.fields.company_name || "";
}

function listTitle(prospect: PreparedProspect): string {
  return shortAppTitle(prospect.fields.app_name || prospect.fields.app_label || "") || contactName(prospect) || "Unnamed prospect";
}

function sheetStatus(prospect: PreparedProspect): string {
  return (prospect.fields.status ?? "").trim() || "empty";
}

function mrrLabel(value: string | undefined): string {
  const text = (value ?? "").trim();
  if (!text) return "";
  if (/^mrr\b/i.test(text)) return text;
  return `MRR ${text}`;
}

function PenIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path fill="currentColor" d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04a1 1 0 0 0 0-1.41l-2.34-2.34a1 1 0 0 0-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <circle cx="11" cy="11" r="6" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M15.5 15.5 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function ReviewScreen() {
  const { state, updateProspect, setReview, approveMany, holdMany, refreshFromSheet, go, busy, updateSettings } = useOutreach();
  const prospects = state.campaign?.prospects ?? [];
  const [openId, setOpenId] = useState("");
  const [message, setMessage] = useState("");
  const [mailTall, setMailTall] = useState(true);
  const [showSignature, setShowSignature] = useState(false);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const [expandedId, setExpandedId] = useState("");
  const searchShown = searchOpen || query.trim().length > 0;
  function toggleSearch() {
    if (searchShown && !query.trim()) {
      setSearchOpen(false);
      return;
    }
    setSearchOpen(true);
    requestAnimationFrame(() => searchRef.current?.focus());
  }
  const statuses = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of prospects) counts.set(sheetStatus(item), (counts.get(sheetStatus(item)) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [prospects]);
  const savedFilter = state.settings.reviewFilter || "all";
  const statusFilter = savedFilter === "all" || statuses.some(([label]) => label === savedFilter) ? savedFilter : "all";
  const visible = prospects.filter((item) => (statusFilter === "all" || sheetStatus(item) === statusFilter) && matchesReviewQuery(item, query));
  const contactRows = visible.filter((item) => isToContact(item.fields.status));
  const openRow = prospects.find((item) => item.id === openId);
  const prospect = openRow && isToContact(openRow.fields.status) ? openRow : undefined;
  const headerRow = state.sheet?.headerRow ?? 0;
  const [subject, setSubject] = useState(openRow?.subject ?? "");
  const [body, setBody] = useState(openRow?.body ?? "");
  useEffect(() => {
    setSubject(openRow?.subject ?? "");
    setBody(openRow?.body ?? "");
  }, [openRow?.id, openRow?.subject, openRow?.body]);
  useEffect(() => {
    setShowSignature(false);
  }, [openRow?.id]);

  const saveEdits = () => {
    if (openRow) updateProspect(openRow.id, { subject, body });
  };
  const showLead = (id: string) => {
    const row = prospects.find((item) => item.id === id);
    setOpenId(id);
    setSubject(row?.subject ?? "");
    setBody(row?.body ?? "");
    setMailTall(true);
    if (id !== expandedId) setExpandedId("");
  };
  const toggleMessage = (id: string) => {
    setExpandedId((current) => (current === id ? "" : id));
  };
  const toggleSend = (item: PreparedProspect, include: boolean) => {
    const edits = item.id === prospect?.id ? { subject, body } : undefined;
    setMessage(setReview(item.id, include ? "approved" : "pending", edits));
  };
  const reportBatch = (text: string) => {
    if (text.startsWith("Approved ") || text.startsWith("Cleared ")) {
      setMessage("");
      inform(text, "review-batch");
      return;
    }
    setMessage(text);
  };
  const shownIds = contactRows.map((item) => item.id);
  const links = openRow
    ? [
        ["Website", withLink(openRow.fields.website ?? "")],
        ["App Store", withLink(openRow.fields.app_store_url ?? "")],
        ["App Store Tracker", appStoreTrackerLink(openRow.fields.app_store_url, openRow.fields.app_name)],
        ["Google Play", withLink(openRow.fields.play_store_url ?? "")],
      ].filter((entry): entry is [string, string] => Boolean(entry[1]))
    : [];
  const detailFacts = openRow
    ? [nameKindLabel(openRow.fields.name_kind), shortAppTitle(openRow.fields.app_label || openRow.fields.app_name || "") || openRow.fields.company_name, openRow.fields.industry, mrrLabel(openRow.fields.estimated_mrr)].filter(Boolean).join(" · ")
    : "";
  const willSendCount = prospects.filter((item) => item.review === "approved" && isToContact(item.fields.status) && item.send !== "sent").length;
  const unconfirmed = prospects.find((item) => item.send === "unknown");

  const openTitle = openRow ? listTitle(openRow) : "";
  const openPerson = openRow ? contactName(openRow) : "";
  const openLine = openRow ? sheetLine(headerRow, openRow.rowIndex) : 0;

  return (
    <section className={`review-screen${openRow ? " open-detail" : ""}${mailTall ? " mail-tall" : ""}`}>
      {openRow && (
        <aside className="detail-sheet" aria-label="Email details">
          <div className="lead-side">
            <div className="review-head">
              <input
                className="send-check"
                type="checkbox"
                checked={Boolean(openRow && isToContact(openRow.fields.status) && openRow.review === "approved" && openRow.send !== "sent")}
                disabled={!openRow || !isToContact(openRow.fields.status) || openRow.send === "sent"}
                aria-label={`Include ${openTitle} in the send`}
                onChange={(event) => {
                  if (!openRow || !isToContact(openRow.fields.status) || openRow.send === "sent") return;
                  setMessage(setReview(openRow.id, event.target.checked ? "approved" : "pending", { subject, body }));
                }}
              />
              <div className="detail-title">
                <strong title={openTitle}>{openTitle}</strong>
                <span className="sheet-line" title="Line on the Google Sheet">Row {openLine}</span>
              </div>
              <TextButton data-action="toggle-contact" onClick={() => setMailTall((open) => !open)}>{mailTall ? "Show contact" : "Full height"}</TextButton>
              <TextButton onClick={() => setOpenId("")}>Close</TextButton>
            </div>
            <article className="card stack detail-facts">
              <div className="detail-id">
                <ValidityIcon status={openRow.validation.status} />
                <p className="meta" title={openRow.to || "No email address"}>{[openPerson && openPerson !== openTitle ? openPerson : "", openRow.to || "No email address", sheetStatus(openRow)].filter(Boolean).join(" · ")}</p>
              </div>
              {detailFacts && <p className="meta">{detailFacts}</p>}
              {!!links.length && (
                <div className="links">
                  {links.map(([label, href]) => <a key={label} href={href} target="_blank" rel="noreferrer">{label}</a>)}
                </div>
              )}
              {openRow.validation.status !== "valid" && openRow.validation.reason && <p className="samples">{openRow.validation.reason}</p>}
              {!!openRow.warnings.length && <ul className="warning-list">{openRow.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
            </article>
          </div>
          <div className="split">
            <article className="card stack email-card">
              <SenderNameField />
              <div className="mail-meta">
                <Field label="To"><input value={openRow.to} readOnly /></Field>
                <Field label="Subject"><input value={subject} onChange={(event) => setSubject(event.target.value)} onBlur={saveEdits} /></Field>
              </div>
              <div className="field-message">
                <MailEditor
                  label="Message"
                  value={body}
                  onInput={setBody}
                  onCommit={(next) => {
                    setBody(next);
                    updateProspect(openRow.id, { subject, body: next });
                  }}
                />
                {state.settings.signatureHtml && (
                  <div className="signature-fold">
                    <TextButton data-action="toggle-signature" onClick={() => setShowSignature((open) => !open)}>{showSignature ? "Hide signature" : "Show signature"}</TextButton>
                    {showSignature && <div className="signature-preview" dangerouslySetInnerHTML={{ __html: sanitizeMailHtml(state.settings.signatureHtml) }} />}
                  </div>
                )}
              </div>
            </article>
          </div>
        </aside>
      )}
      <div className="review-column">
      <div className="review-toolbar">
        <div className={`review-search${searchShown ? " open" : ""}`}>
          <button
            type="button"
            className="review-search-toggle"
            aria-label="Search leads"
            aria-expanded={searchShown}
            onClick={toggleSearch}
          >
            <SearchIcon />
          </button>
          <div className="review-search-field" inert={!isWebApp() || searchShown ? undefined : true}>
            <input
              ref={searchRef}
              type="search"
              value={query}
              placeholder="Search email, name, or app"
              aria-label="Search email, name, or app"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !query.trim()) setSearchOpen(false);
              }}
            />
          </div>
        </div>
        <div className="actions">
          <Quiet data-action="mark-shown" onClick={() => reportBatch(approveMany(shownIds))}>Mark shown to send</Quiet>
          <Quiet data-action="clear-shown" onClick={() => reportBatch(holdMany(shownIds))}>Clear shown</Quiet>
          {state.sheet?.mode === "live" && <Quiet data-action="refresh-sheet" disabled={Boolean(busy)} onClick={() => void refreshFromSheet()}>{busy || "Update from sheet"}</Quiet>}
        </div>
      </div>
      <div className="review-list">
        {visible.map((item) => {
          const sendable = isToContact(item.fields.status) && item.send !== "sent";
          const willSend = sendable && item.review === "approved";
          const open = openRow?.id === item.id;
          const expanded = expandedId === item.id;
          const message = htmlToText(item.body);
          const title = listTitle(item);
          const company = (item.fields.company_name ?? "").trim();
          const personName = item.fields.name_kind === "company"
            ? ""
            : item.fields.full_name || [item.fields.first_name, item.fields.last_name].filter(Boolean).join(" ");
          const person = personName && personName !== title && personName !== company ? personName : "";
          const email = item.to || "No email";
          const mrr = mrrLabel(item.fields.estimated_mrr);
          const line = sheetLine(headerRow, item.rowIndex);
          return (
            <article
              key={item.id}
              data-lead={item.id}
              data-sheet-row={line}
              className={`review-row ${open ? "on" : ""} ${willSend ? "will-send" : sendable ? "hold" : "blocked"}`}
              onClick={() => showLead(item.id)}
            >
              <div className="review-main">
                <input
                  className="send-check"
                  type="checkbox"
                  checked={willSend}
                  disabled={!sendable}
                  aria-label={sendable ? `Include ${title} in the send` : `${title} cannot be selected`}
                  onClick={(event) => event.stopPropagation()}
                  onChange={(event) => {
                    if (sendable) toggleSend(item, event.target.checked);
                  }}
                />
                <div className="review-copy">
                  <div className="review-title">
                    <span className="who-name" title={title}>{title}</span>
                    <span className="sheet-line" title="Line on the Google Sheet">Row {line}</span>
                    <span className={`pill ${willSend ? "good" : sendable ? "" : "warn"}`}>{willSend ? "Send" : sendable ? "To contact" : sheetStatus(item)}</span>
                  </div>
                  {person && person !== title && <p className="who-person" title={person}>{person}</p>}
                  <p className="who-email" title={email}>{email}</p>
                  {mrr && <p className="who-mrr" title={mrr}>{mrr}</p>}
                  <p className={`snippet${expanded ? " full" : ""}`} title={message}>{expanded ? message : message.replace(/\s+/g, " ").trim()}</p>
                </div>
              </div>
              <div className="review-tools">
                <TextButton data-action="see-more" onClick={(event) => { event.stopPropagation(); toggleMessage(item.id); }}>{expanded ? "See less" : "See more"}</TextButton>
                <button
                  type="button"
                  className={`icon-pen ${open ? "on" : ""}`}
                  aria-label={`Edit email to ${email}`}
                  onClick={(event) => { event.stopPropagation(); showLead(item.id); }}
                >
                  <PenIcon />
                </button>
              </div>
            </article>
          );
        })}
        {!visible.length && <p className="lede">{query.trim() ? "No leads match that search." : "No rows with this status."}</p>}
      </div>
      <div className="dock">
        <div className="chips dock-filters" role="group" aria-label="Filter by status">
          <button type="button" className={statusFilter === "all" ? "chip on" : "chip"} onClick={() => updateSettings({ reviewFilter: "all" })}>All {prospects.length}</button>
          {statuses.map(([label, count]) => (
            <button key={label} type="button" className={statusFilter === label ? "chip on" : "chip"} onClick={() => updateSettings({ reviewFilter: label })}>
              {label} {count}
            </button>
          ))}
        </div>
        {message && <p className="notice warn" role="status">{message}</p>}
        {unconfirmed && (
          <p className="notice warn" role="status">
            Sending is paused on {listTitle(unconfirmed)}. The other selected emails wait until that send is checked.
          </p>
        )}
        {state.sheetChanges.length > 0 && <p className="notice warn" role="status">The sheet changed. Confirm the mapping before queueing.</p>}
        {openRow ? (
          <Primary
            data-action="select-lead"
            disabled={!isToContact(openRow.fields.status) || openRow.send === "sent"}
            onClick={() => {
              const result = setReview(openRow.id, "approved", { subject, body });
              setMessage(result);
              if (!result) setOpenId("");
            }}
          >
            Select lead
          </Primary>
        ) : (
          <Primary data-action="to-send" disabled={willSendCount === 0 || state.sheetChanges.length > 0} onClick={() => go("send")}>
            {unconfirmed ? "Resolve the paused send" : willSendCount === 1 ? "Add 1 lead to the queue" : `Add ${willSendCount} leads to the queue`}
          </Primary>
        )}
      </div>
      </div>
    </section>
  );
}

function waitLeft(nextSendAt: number, now: number): string {
  const seconds = Math.max(0, Math.ceil((nextSendAt - now) / 1000));
  if (seconds <= 0) return "";
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return minutes > 0 ? `${minutes}m ${String(rest).padStart(2, "0")}s` : `${rest}s`;
}

export function SendScreen() {
  const { state, startQueue, sendTest, queueCommand, resolveUnknown, busy, go, updateSettings } = useOutreach();
  const [confirmed, setConfirmed] = useState(false);
  const [testTo, setTestTo] = useState(state.account?.email ?? "");
  const [testBusy, setTestBusy] = useState(false);
  const [testNote, setTestNote] = useState<{ tone: "info" | "warn" | "error"; text: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const plan = useMemo(() => planSend({ campaign: state.campaign, queue: state.queue, settings: state.settings, suppression: state.suppression }, Date.now()), [state]);
  const prospects = state.campaign?.prospects ?? [];
  const progress = batchProgress(state.queue);
  const queuedCount = prospects.filter((item) => item.send === "queued").length;
  const inQueue = prospects.filter((item) => item.send === "queued" || item.send === "sending").length;
  const sent = prospects.filter((item) => item.send === "sent").length;
  const failed = prospects.filter((item) => item.send === "failed").length;
  const sending = prospects.find((item) => item.send === "sending");
  const working = state.queue.running && !state.queue.paused;
  const showWork = progress.total > 0 && (state.queue.running || state.queue.paused || progress.sent + progress.failed > 0);
  const finished = progress.total > 0 && progress.sent + progress.failed >= progress.total && !state.queue.running;
  const phase = state.queue.paused ? "Paused" : working ? (sending ? "Sending now" : "Working through the queue") : finished ? "Queue finished" : "Sending stopped";
  const bar = progress.percent === 0 && working ? 12 : progress.percent;
  const wait = working && !sending ? waitLeft(state.queue.nextSendAt, now) : "";
  const missingOptOut = prospects.filter((prospect) => prospect.review === "approved" && !hasOptOut(prospect.body)).length;
  const unknown = prospects.find((prospect) => prospect.send === "unknown");
  const testLead = prospects.find((item) => item.review === "approved" && isToContact(item.fields.status) && item.send !== "sent");
  const runLive = (state.queue.running || state.queue.paused) && (queuedCount > 0 || Boolean(sending));
  const timerMs = runLive
    ? remainingRunMs({
        queued: queuedCount,
        sending: Boolean(sending),
        nextSendAt: state.queue.nextSendAt,
        now,
        intervalSeconds: state.settings.intervalSeconds,
        jitterSeconds: state.settings.jitterSeconds,
      })
    : plan.estimatedMs;
  const timerLabel = finished ? "This run is done" : state.queue.paused && runLive ? "Paused" : working ? "Time left in this run" : "Estimated time";
  const pace = state.settings.jitterSeconds > 0
    ? `One message every ${state.settings.intervalSeconds}s, plus up to ${state.settings.jitterSeconds}s.`
    : `One message every ${state.settings.intervalSeconds}s.`;
  useEffect(() => {
    if (!working) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [working]);
  useEffect(() => {
    inform("Gmail accepting a message does not mean it reaches the inbox.", "send-inbox");
    inform("Messages stay spaced out so this account does not burst.", "send-pace");
    inform("This run is selected mail still inside today’s cap. In queue is lined up. Sent is what Gmail accepted. Failed is what Gmail did not accept.", "send-stats");
  }, []);
  useEffect(() => {
    if (!testLead) return;
    const who = testLead.fields.full_name || testLead.fields.company_name || testLead.to;
    inform(`A test uses the message for ${who}. That lead stays unsent.`, "send-test-lead");
  }, [testLead]);
  return (
    <section className="stack">
      <h1>Send approved mail</h1>
      <div className="send-timer">
        <p className="send-timer-label">{timerLabel}</p>
        <p className="send-timer-clock" aria-label={formatDuration(timerMs)}>{formatClock(timerMs)}</p>
        <p className="send-timer-note">
          {finished
            ? "Nothing left to send in this run."
            : !runLive && plan.willSend === 0
              ? "Nothing is selected for this run."
              : !runLive && timerMs === 0
                ? "One message. It leaves as soon as the queue starts."
                : pace}
        </p>
      </div>
      {showWork && (
        <div className="send-work" aria-live="polite">
          <div className="send-work-head">
            <strong>{phase}</strong>
            <b>{progress.percent}%</b>
          </div>
          <div
            className={`progress${working ? " working" : ""}`}
            role="progressbar"
            aria-valuenow={progress.percent}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`${progress.sent} of ${progress.total} sent`}
          >
            <span style={{ width: `${bar}%` }} />
          </div>
          <p className="send-work-count">{progress.sent} of {progress.total} sent{progress.failed ? ` · ${progress.failed} failed` : ""}</p>
          {sending && <p className="meta">Sending to {sending.fields.full_name || sending.fields.company_name || sending.to} · {sending.to}</p>}
          {wait && <p className="meta">Next message in {wait}.</p>}
          {state.queue.paused && <p className="meta">Resume to send the next message in the queue.</p>}
          {finished && <p className="meta">This run is complete. Sent mail is the count Gmail accepted.</p>}
        </div>
      )}
      <div className="stats" aria-label="Queue">
        <div className="stat"><b>{plan.willSend}</b><span>This run</span></div>
        <div className="stat"><b>{inQueue}</b><span>In queue</span></div>
        <div className="stat"><b>{sent}</b><span>Sent</span></div>
        <div className="stat"><b>{failed}</b><span>Failed</span></div>
      </div>
      <Field label="Daily cap">
        <input
          data-action="daily-limit"
          type="number"
          min={1}
          max={200}
          value={state.settings.dailyLimit}
          onChange={(event) => updateSettings({ dailyLimit: Number(event.target.value) })}
        />
      </Field>
      {plan.heldByLimit > 0 && <p className="lede">{plan.heldByLimit} selected {plan.heldByLimit === 1 ? "email waits" : "emails wait"} for a later day.</p>}
      <div className="card stack test-send">
        <p className="label">Send a test</p>
        <Field label="Email">
          <input
            data-action="test-email"
            type="email"
            value={testTo}
            placeholder="you@company.com"
            autoComplete="email"
            onChange={(event) => {
              setTestTo(event.target.value);
              setTestNote(null);
            }}
          />
        </Field>
        {!testLead && <p className="lede">Select a lead on Review so the test has a message.</p>}
        <Primary
          data-action="send-test"
          disabled={!testLead || !testTo.trim() || testBusy || state.queue.running || Boolean(busy)}
          onClick={() => {
            if (!testLead) return;
            setTestBusy(true);
            setTestNote(null);
            void sendTest(testTo, testLead.id).then((result) => {
              if (result.tone === "error") setTestNote(result);
              else {
                setTestNote(null);
                inform(result.text, "send-test");
              }
              setTestBusy(false);
            });
          }}
        >
          {testBusy ? "Sending test…" : "Send test"}
        </Primary>
        {testNote && <p className={`notice ${testNote.tone}`} role="status">{testNote.text}</p>}
      </div>
      {state.campaign?.mode === "sample" && <p className="notice warn">Sample mode records a preview only. Nothing is delivered.</p>}
      {missingOptOut > 0 && <p className="notice warn">{missingOptOut} approved emails have no opt-out line.</p>}
      {unknown && (
        <div className="card stack">
          <p>Sending paused. {unknown.to} has no confirmed result.</p>
          <Quiet onClick={() => void resolveUnknown(unknown.id)}>Check Sent, then decide</Quiet>
        </div>
      )}
      {state.sheetChanges.length > 0 && <p className="notice warn" role="status">The sheet changed. Confirm the mapping before sending.</p>}
      <label className="check">
        <input data-action="send-confirm" type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
        I intend to send these messages, and I can pause or stop the queue.
      </label>
      <div className="actions">
        <Primary data-action="start-send" disabled={!confirmed || plan.willSend === 0 || state.queue.running || Boolean(busy) || state.sheetChanges.length > 0} onClick={() => void startQueue()}>
          {state.queue.running ? "Queue running" : "Start queue"}
        </Primary>
        <Quiet data-action="pause" onClick={() => void queueCommand("queue:pause")}>Pause</Quiet>
        <Quiet data-action="resume" onClick={() => void queueCommand("queue:resume")}>Resume</Quiet>
        <Quiet data-action="stop" onClick={() => void queueCommand("queue:stop")}>Stop</Quiet>
        <Quiet onClick={() => void queueCommand("queue:retry")}>Retry failed</Quiet>
      </div>
      <Quiet data-action="results" onClick={() => go("results")}>View results</Quiet>
      <ul className="log" aria-live="polite">
        {state.queue.log.slice(-8).map((entry) => <li key={`${entry.at}-${entry.message}`} className={entry.level}>{entry.message}</li>)}
      </ul>
    </section>
  );
}

function templateLine(stat: { contacted: number; replied: number; booked: number; declined: number }): string {
  return `${stat.contacted} contacted · ${stat.replied} replied (${templateRate(stat.replied, stat.contacted)}), ${stat.booked} of them booked · ${stat.declined} not interested`;
}

export function ResultsScreen() {
  const { state, clearCampaign, go } = useOutreach();
  const counts = summarize(state.campaign);
  const sample = state.campaign?.mode === "sample";
  const [armed, setArmed] = useState(false);
  const report = useMemo(
    () => templateReport(state.sheet?.headers ?? [], state.sheet?.rows ?? [], state.mappings),
    [state.sheet, state.mappings],
  );
  const campaignTemplate = templateLabel(state.campaign?.templateName || state.templates.find((item) => item.id === state.campaign?.templateId)?.name || "");
  useEffect(() => {
    if (sample) inform("No sample message was delivered.", "sample-results");
    if (state.campaign && campaignTemplate) inform(`This campaign uses ${campaignTemplate}.`, "campaign-template");
    if (report.unrecorded) {
      const count = report.unrecorded.contacted;
      inform(`${count} contacted ${count === 1 ? "lead has" : "leads have"} no template recorded, so they stay out of the comparison.`, "template-unrecorded");
    }
    inform(
      sample
        ? "In queue has not been sent. Previewed is sample only. Failed was not accepted. Leads are in this campaign."
        : "In queue has not been sent. Sent is what Gmail accepted. Failed was not accepted. Leads are in this campaign.",
      "results-stats",
    );
  }, [sample, state.campaign, campaignTemplate, report.unrecorded]);
  return (
    <section className="stack">
      <h1>{sample ? "Preview results" : "Campaign results"}</h1>
      <div className="stats" aria-label="Campaign">
        <div className="stat"><b>{(state.campaign?.prospects ?? []).filter((item) => item.send === "queued" || item.send === "sending").length}</b><span>In queue</span></div>
        <div className="stat"><b>{counts.sent}</b><span>{sample ? "Previewed" : "Sent"}</span></div>
        <div className="stat"><b>{counts.failed}</b><span>Failed</span></div>
        <div className="stat"><b>{counts.prepared}</b><span>Leads</span></div>
      </div>
      {(counts.invalid > 0 || counts.unverified > 0 || counts.skipped > 0) && (
        <p className="lede">{counts.invalid} invalid, {counts.unverified} unverified, {counts.skipped} skipped.</p>
      )}
      <div className="card stack">
        <p className="label">Templates</p>
        {report.templates.map((item) => (
          <div key={item.name} className="template-stat">
            <strong>{item.name}</strong>
            <p className="lede">{templateLine(item)}</p>
          </div>
        ))}
        {!report.templates.length && <p className="lede">Comparison starts after a send writes the template name on the sheet.</p>}
      </div>
      {!!state.history.length && (
        <div className="card stack">
          <p className="label">Recent campaigns</p>
          {state.history.slice(0, 5).map((item) => (
            <p key={`${item.id}-${item.at}`} className="lede">{item.sourceLabel}{item.templateName ? ` · ${item.templateName}` : ""}: {item.sent} {sample ? "previewed" : "sent"}, {item.failed} failed, {item.skipped} skipped</p>
          ))}
        </div>
      )}
      <div className="actions">
        <Quiet onClick={() => go("review")}>Back to review</Quiet>
        <button type="button" className="danger" data-action="clear-campaign" onClick={() => armed ? clearCampaign() : setArmed(true)}>
          {armed ? "Confirm clear" : "Clear campaign"}
        </button>
      </div>
    </section>
  );
}

export function SettingsDrawer({ onClose }: { onClose: () => void }) {
  const { state, updateSettings, addSuppression, removeSuppression } = useOutreach();
  const [email, setEmail] = useState("");
  useEffect(() => {
    inform("The name below is what recipients see on the message.", "settings-from");
  }, []);
  return (
    <aside className="drawer">
      <div className="review-head">
        <strong>Settings</strong>
        <TextButton onClick={onClose}>Close</TextButton>
      </div>
      <SenderNameField />
      <Field label="Seconds between sends">
        <input type="number" min={30} max={3600} value={state.settings.intervalSeconds} onChange={(event) => updateSettings({ intervalSeconds: Number(event.target.value) })} />
      </Field>
      <Field label="Extra random delay">
        <input type="number" min={0} max={120} value={state.settings.jitterSeconds} onChange={(event) => updateSettings({ jitterSeconds: Number(event.target.value) })} />
      </Field>
      <Field label="Daily cap">
        <input type="number" min={1} max={200} value={state.settings.dailyLimit} onChange={(event) => updateSettings({ dailyLimit: Number(event.target.value) })} />
      </Field>
      <Field label="Unverified addresses">
        <select value={state.settings.validationMode} onChange={(event) => updateSettings({ validationMode: event.target.value as "valid_only" | "include_unverified" })}>
          <option value="valid_only">Send valid addresses only</option>
          <option value="include_unverified">Include unverified after approval</option>
        </select>
      </Field>
      <Field label="Suppression list">
        <input value={email} placeholder="name@company.com" onChange={(event) => setEmail(event.target.value)} />
      </Field>
      <Quiet onClick={() => { addSuppression(email, "Added by hand"); setEmail(""); }}>Add to suppression</Quiet>
      {state.suppression.map((entry) => (
        <div key={entry.email} className="review-head">
          <span>{entry.email}</span>
          <TextButton onClick={() => removeSuppression(entry.email)}>Remove</TextButton>
        </div>
      ))}
    </aside>
  );
}

export const STEP_ORDER = STEPS;
