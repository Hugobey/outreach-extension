import { useEffect, useMemo, useRef, useState } from "react";
import { clientIdProblem, extensionChrome, oauthClientId } from "../lib/auth.ts";
import { withLink } from "../lib/campaign.ts";
import { parseSheetUrl } from "../lib/google.ts";
import { emailGate, isToContact } from "../lib/mapping.ts";
import { canApprove, hasOptOut, planSend, summarize } from "../lib/queue.ts";
import { STEPS } from "../lib/style.ts";
import { FIELD_LABELS, type Mapping, type MappingField, type PreparedProspect } from "../lib/types.ts";
import { useOutreach } from "./store.tsx";
import { Field, formatDuration, Primary, Quiet, TextButton } from "./ui.tsx";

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
  const { connectGoogle, useSample, busy, installed, state } = useOutreach();
  const clientProblem = installed ? clientIdProblem(oauthClientId()) : "";
  const extensionId = extensionChrome()?.runtime?.id ?? "";
  return (
    <section className="stack">
      <h1>Review every email before it leaves.</h1>
      <p className="lede">Import a prospect sheet, map the columns, and send approved notes through your own Gmail account. One at a time.</p>
      <div className="actions">
        <Primary data-action="connect" disabled={Boolean(busy) || Boolean(clientProblem)} onClick={() => void connectGoogle()}>
          {busy || (state.account ? `Connected · ${state.account.email}` : "Connect Gmail")}
        </Primary>
        <Quiet data-action="sample-standard" onClick={() => useSample("standard")}>Use sample prospects</Quiet>
      </div>
      <Quiet data-action="sample-awkward" onClick={() => useSample("awkward")}>Try awkward column names</Quiet>
      {!installed && <p className="lede">This preview keeps sample data in the browser. Install the extension to connect Google.</p>}
      {clientProblem && <p className="notice error" role="alert">{clientProblem}</p>}
      {extensionId && <p className="lede">Extension id <span className="mono">{extensionId}</span>. The Google Cloud client must use this exact id.</p>}
      <div className="card stack">
        <p className="label">Permissions</p>
        <ul className="perms">
          <li>Read the spreadsheet you pick, and write Status and Last contacted when an email is sent.</li>
          <li>See spreadsheet names so you can choose one.</li>
          <li>Send mail as you, and check Sent for message ids.</li>
          <li>Read draft bodies so you can import a Gmail template. The inbox is not read.</li>
          <li>Ask Google Public DNS whether a domain exists. Only the domain is sent.</li>
        </ul>
      </div>
      <details>
        <summary>Google Cloud setup</summary>
        <ol className="perms">
          <li>Create an OAuth client of type Chrome extension. Do not use a client secret.</li>
          <li>Replace the client id in manifest.json, using the extension id from chrome://extensions.</li>
          <li>Enable the Gmail API, Google Sheets API, and Google Drive API.</li>
        </ol>
      </details>
    </section>
  );
}

export function ImportScreen() {
  const { importSheet, recentSheets, sheetTabs, useSample, installed, busy } = useOutreach();
  const [url, setUrl] = useState("");
  const [files, setFiles] = useState<{ id: string; name: string }[]>([]);
  const [tabs, setTabs] = useState<{ spreadsheetId: string; title: string; tabs: { title: string; sheetId: number }[] } | null>(null);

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
      <p className="lede">Paste a Google Sheets link, or open a recent file. Headers can sit in any order.</p>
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

export function MapScreen() {
  const { state, setMapping, saveMappingPreset, ensureTrackedColumns, refreshFromSheet, go, busy } = useOutreach();
  const gate = emailGate(state.mappings);
  const status = state.mappings.find((mapping) => mapping.field === "status");
  const contacted = state.mappings.find((mapping) => mapping.field === "last_contacted");
  const continueNext = async () => {
    await ensureTrackedColumns();
    go("template");
  };
  return (
    <section className="stack">
      <h1>Map the columns</h1>
      <p className="lede">{state.sheet?.title} · {state.sheet?.sheetTitle} · {state.sheet?.rows.length ?? 0} leads</p>
      {state.sheet?.mode === "live" && <Quiet data-action="refresh-sheet" disabled={Boolean(busy)} onClick={() => void refreshFromSheet()}>{busy || "Update from sheet"}</Quiet>}
      <p className="lede">Only a status of “to contact” can be sent. After a send, that cell becomes “sent” and Last contacted gets the date.</p>
      {status ? <p className="lede">Status column: {status.column}.</p> : <p className="lede">Status is not mapped yet. Continue adds it.</p>}
      {contacted ? <p className="lede">Last contacted column: {contacted.column}.</p> : <p className="lede">Last contacted is not mapped yet. Continue adds it.</p>}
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
      <div className="actions">
        <Quiet onClick={saveMappingPreset}>Save this mapping</Quiet>
        <Primary data-action="continue" disabled={!gate.ok || Boolean(busy)} onClick={() => void continueNext()}>{busy || "Continue"}</Primary>
      </div>
    </section>
  );
}

export function TemplateScreen() {
  const { state, updateTemplate, updateSettings, prepare, busy, installed, listGmailDrafts, importGmailDraft } = useOutreach();
  const template = state.templates.find((item) => item.id === state.templateId) ?? state.templates[0];
  const [draft, setDraft] = useState(template);
  const [gmailDrafts, setGmailDrafts] = useState<{ id: string; subject: string; snippet: string }[] | null>(null);
  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => setDraft(template), [template]);
  const mapped = new Set(state.mappings.map((item) => item.field));
  const variables = ["greeting", "first_name", "company_name", "app_name", "app_label", "sender_name"];
  for (const field of ["last_name", "industry"] as const) {
    if (mapped.has(field)) variables.push(field);
  }
  if (!draft) return null;

  const save = (patch: Partial<typeof draft>) => {
    const next = { ...draft, ...patch, variants: undefined };
    setDraft(next);
    updateTemplate(next);
  };

  const insertToken = (token: string) => {
    const snippet = `{{${token}}}`;
    const subjectEl = subjectRef.current;
    const bodyEl = bodyRef.current;
    const focused = document.activeElement;
    const field = focused === subjectEl ? "subject" : "body";
    const el = field === "subject" ? subjectEl : bodyEl;
    const current = field === "subject" ? draft.subject : draft.body;
    const pointed = focused === subjectEl || focused === bodyEl;
    const start = pointed && el ? el.selectionStart ?? current.length : current.length;
    const end = pointed && el ? el.selectionEnd ?? start : current.length;
    const next = `${current.slice(0, start)}${snippet}${current.slice(end)}`;
    const cursor = start + snippet.length;
    save(field === "subject" ? { subject: next } : { body: next });
    requestAnimationFrame(() => {
      const node = field === "subject" ? subjectRef.current : bodyRef.current;
      if (!node) return;
      node.focus();
      node.setSelectionRange(cursor, cursor);
    });
  };

  return (
    <section className="stack">
      <h1>Template</h1>
      <p className="lede">One subject and one message. Point in the subject or the message, then insert a variable at the cursor. The Contact column is either a person or a company. A person fills {"{{first_name}}"} and the note starts “Hi Maya,”. A company fills {"{{company_name}}"} and the note starts “Hi Northstar Lab team,”.</p>
      <div className="card stack">
        <p className="label">Import a Gmail draft</p>
        <p className="lede">This copies one draft into the template. The original draft stays in Gmail. If a template does not appear, open it in Gmail first.</p>
        <Quiet
          data-action="list-drafts"
          disabled={!installed || Boolean(busy)}
          onClick={() => void listGmailDrafts().then((found) => { if (found) setGmailDrafts(found); })}
        >
          {busy || "Show Gmail drafts"}
        </Quiet>
        {gmailDrafts?.map((item) => (
          <Quiet key={item.id} onClick={() => void importGmailDraft(item.id)}>
            {item.subject}{item.snippet ? ` — ${item.snippet}` : ""}
          </Quiet>
        ))}
        {gmailDrafts && gmailDrafts.length === 0 && <p className="lede">No drafts in this account.</p>}
      </div>
      <Field label="Your name"><input value={state.settings.senderName} onChange={(event) => updateSettings({ senderName: event.target.value })} placeholder="Used in the sign-off" /></Field>
      <Field label="Subject"><input ref={subjectRef} value={draft.subject} onChange={(event) => save({ subject: event.target.value })} /></Field>
      <Field label="Message"><textarea ref={bodyRef} value={draft.body} onChange={(event) => save({ body: event.target.value })} /></Field>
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
      <Primary data-action="prepare" disabled={Boolean(busy)} onClick={() => void prepare()}>{busy || "Prepare emails"}</Primary>
      <p className="lede">Preparing again replaces review edits. A domain check sends only the domain to Google Public DNS.</p>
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

function displayName(prospect: PreparedProspect): string {
  return prospect.fields.full_name || [prospect.fields.first_name, prospect.fields.last_name].filter(Boolean).join(" ") || prospect.fields.company_name || prospect.fields.app_name || "Unnamed prospect";
}

function sheetStatus(prospect: PreparedProspect): string {
  if (prospect.send === "sent") return "sent";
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

export function ReviewScreen() {
  const { state, updateProspect, setReview, approveMany, holdMany, refreshFromSheet, go, busy } = useOutreach();
  const prospects = state.campaign?.prospects ?? [];
  const [statusFilter, setStatusFilter] = useState("all");
  const [openId, setOpenId] = useState("");
  const [message, setMessage] = useState("");
  const statuses = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of prospects) counts.set(sheetStatus(item), (counts.get(sheetStatus(item)) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [prospects]);
  const visible = prospects.filter((item) => statusFilter === "all" || sheetStatus(item) === statusFilter);
  const contactRows = visible.filter((item) => isToContact(item.fields.status));
  const openRow = prospects.find((item) => item.id === openId);
  const prospect = openRow && isToContact(openRow.fields.status) ? openRow : undefined;
  const contactIndex = prospect ? contactRows.findIndex((item) => item.id === prospect.id) : -1;
  const [subject, setSubject] = useState(openRow?.subject ?? "");
  const [body, setBody] = useState(openRow?.body ?? "");
  useEffect(() => {
    setSubject(openRow?.subject ?? "");
    setBody(openRow?.body ?? "");
  }, [openRow?.id, openRow?.subject, openRow?.body]);

  const saveEdits = () => {
    if (openRow) updateProspect(openRow.id, { subject, body });
  };
  const showLead = (id: string) => {
    const row = prospects.find((item) => item.id === id);
    setOpenId(id);
    setSubject(row?.subject ?? "");
    setBody(row?.body ?? "");
  };
  const toggleLead = (id: string) => {
    if (openId === id) setOpenId("");
    else showLead(id);
  };
  const openContact = (index: number) => {
    const next = contactRows[index];
    if (next) showLead(next.id);
  };
  const blocked = useMemo(
    () => new Set(state.suppression.map((entry) => entry.email.trim().toLowerCase()).filter(Boolean)),
    [state.suppression],
  );
  const pendingRows = contactRows.filter((item) => item.review !== "approved" && canApprove(item, state.settings, blocked).ok);
  const approveTarget = openRow ? prospect : pendingRows[0];
  const keepCaret = (event: { preventDefault: () => void }) => event.preventDefault();
  const act = (review: "approved" | "pending") => {
    const target = openRow ? prospect : pendingRows[0];
    if (!target) return;
    const edits = openRow && target.id === openRow.id ? { subject, body } : undefined;
    const reason = setReview(target.id, review, edits);
    setMessage(reason);
    if (reason || review !== "approved") return;
    if (!openRow) {
      requestAnimationFrame(() => {
        document.querySelector(`[data-lead="${CSS.escape(target.id)}"]`)?.scrollIntoView({ block: "nearest" });
      });
      return;
    }
    const next = contactRows[contactRows.findIndex((item) => item.id === target.id) + 1];
    if (next) showLead(next.id);
  };
  const toggleSend = (item: PreparedProspect, include: boolean) => {
    const edits = item.id === prospect?.id ? { subject, body } : undefined;
    setMessage(setReview(item.id, include ? "approved" : "pending", edits));
  };
  const shownIds = contactRows.map((item) => item.id);
  const links = openRow
    ? [
        ["Website", withLink(openRow.fields.website ?? "")],
        ["App Store", withLink(openRow.fields.app_store_url ?? "")],
        ["App Store Tracker", openRow.fields.appstoretracker_url ?? ""],
        ["Google Play", withLink(openRow.fields.play_store_url ?? "")],
      ].filter((entry): entry is [string, string] => Boolean(entry[1]))
    : [];
  const detailFacts = openRow
    ? [nameKindLabel(openRow.fields.name_kind), openRow.fields.app_label || openRow.fields.app_name || openRow.fields.company_name, openRow.fields.industry, mrrLabel(openRow.fields.estimated_mrr)].filter(Boolean).join(" · ")
    : "";
  const willSendCount = prospects.filter((item) => item.review === "approved" && isToContact(item.fields.status) && item.send !== "sent").length;

  return (
    <section className={`review-screen${openRow ? " open-detail" : ""}`}>
      <div className="review-head">
        <p className="count" data-count="reviewed">{willSendCount} marked to send</p>
        <p className="count" data-count="leads">{prospects.length} leads</p>
        <p className="count">{visible.length} shown</p>
      </div>
      <div className="chips" role="group" aria-label="Filter by status">
        <button type="button" className={statusFilter === "all" ? "chip on" : "chip"} onClick={() => setStatusFilter("all")}>All {prospects.length}</button>
        {statuses.map(([label, count]) => (
          <button key={label} type="button" className={statusFilter === label ? "chip on" : "chip"} onClick={() => setStatusFilter(label)}>
            {label} {count}
          </button>
        ))}
      </div>
      <div className="actions">
        <Quiet data-action="mark-shown" onClick={() => setMessage(approveMany(shownIds))}>Mark shown to send</Quiet>
        <Quiet data-action="clear-shown" onClick={() => setMessage(holdMany(shownIds))}>Clear shown</Quiet>
        {state.sheet?.mode === "live" && <Quiet data-action="refresh-sheet" disabled={Boolean(busy)} onClick={() => void refreshFromSheet()}>{busy || "Update from sheet"}</Quiet>}
      </div>
      <div className="review-list">
        {visible.map((item) => {
          const sendable = isToContact(item.fields.status) && item.send !== "sent";
          const willSend = sendable && item.review === "approved";
          const open = openRow?.id === item.id;
          const name = displayName(item);
          const email = item.to || "No email";
          const mrr = mrrLabel(item.fields.estimated_mrr);
          return (
            <article
              key={item.id}
              data-lead={item.id}
              className={`review-row ${open ? "on" : ""} ${willSend ? "will-send" : sendable ? "hold" : "blocked"}`}
              onClick={() => showLead(item.id)}
            >
              <div className="review-main">
                {sendable ? (
                  <input
                    className="send-check"
                    type="checkbox"
                    checked={willSend}
                    aria-label={`Include ${name} in the send`}
                    onClick={(event) => event.stopPropagation()}
                    onChange={(event) => toggleSend(item, event.target.checked)}
                  />
                ) : (
                  <span className="send-check spacer" aria-hidden="true" />
                )}
                <div className="review-copy">
                  <div className="review-title">
                    <span className="who-name" title={name}>{name}</span>
                    <span className={`pill ${willSend ? "good" : sendable ? "" : "warn"}`}>{willSend ? "Send" : sendable ? "Hold" : sheetStatus(item)}</span>
                  </div>
                  <p className="who-email" title={email}>{email}</p>
                  {mrr && <p className="who-mrr" title={mrr}>{mrr}</p>}
                  <p className="snippet" title={item.body}>{item.body.replace(/\s+/g, " ").trim()}</p>
                </div>
              </div>
              <div className="review-tools">
                <TextButton data-action="see-more" onClick={(event) => { event.stopPropagation(); toggleLead(item.id); }}>{open ? "See less" : "See more"}</TextButton>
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
        {!visible.length && <p className="lede">No rows with this status.</p>}
      </div>
      {openRow && (
        <aside className="detail-sheet" aria-label="Email details">
          <div className="review-head">
            <strong title={displayName(openRow)}>{displayName(openRow)}</strong>
            <TextButton onClick={() => setOpenId("")}>Close</TextButton>
          </div>
          <div className="split">
            <article className="card stack detail-facts">
              <div className="detail-id">
                <ValidityIcon status={openRow.validation.status} />
                <p className="meta" title={openRow.to || "No email address"}>{openRow.to || "No email address"} · {sheetStatus(openRow)}</p>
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
            <article className="card stack email-card">
              <Field label="To"><input value={openRow.to} readOnly /></Field>
              <Field label="Subject"><input value={subject} onChange={(event) => setSubject(event.target.value)} onBlur={saveEdits} /></Field>
              <div className="field-message">
                <Field label="Message"><textarea value={body} onChange={(event) => setBody(event.target.value)} onBlur={saveEdits} /></Field>
              </div>
            </article>
          </div>
        </aside>
      )}
      <div className="dock">
        <div className="pager">
          <Quiet data-action="previous" disabled={contactIndex <= 0} onClick={() => openContact(contactIndex - 1)}>Previous</Quiet>
          <span className="count">{contactRows.length ? Math.max(contactIndex, 0) + (contactIndex < 0 ? 0 : 1) : 0} / {contactRows.length}</span>
          <Quiet data-action="next" disabled={contactRows.length === 0 || contactIndex >= contactRows.length - 1} onClick={() => openContact(contactIndex < 0 ? 0 : contactIndex + 1)}>Next</Quiet>
        </div>
        {message && <p className="notice warn" role="status">{message}</p>}
        <div className="actions">
          <Primary data-action="approve" disabled={!approveTarget} onMouseDown={keepCaret} onClick={() => act("approved")}>Approve</Primary>
          <Quiet data-action="decline" disabled={!prospect} onMouseDown={keepCaret} onClick={() => act("pending")}>Don't approve</Quiet>
        </div>
        <Primary data-action="to-send" onClick={() => go("send")}>Review the send</Primary>
      </div>
    </section>
  );
}

export function SendScreen() {
  const { state, startQueue, queueCommand, resolveUnknown, busy, go } = useOutreach();
  const [confirmed, setConfirmed] = useState(false);
  const plan = useMemo(() => planSend({ campaign: state.campaign, queue: state.queue, settings: state.settings, suppression: state.suppression }, Date.now()), [state]);
  const missingOptOut = (state.campaign?.prospects ?? []).filter((prospect) => prospect.review === "approved" && !hasOptOut(prospect.body)).length;
  const unknown = state.campaign?.prospects.find((prospect) => prospect.send === "unknown");
  return (
    <section className="stack">
      <h1>Send approved mail</h1>
      <div className="stats">
        <div className="stat"><b>{plan.willSend}</b><span>Will send now</span></div>
        <div className="stat"><b>{plan.valid}</b><span>Valid addresses</span></div>
        <div className="stat"><b>{plan.unverified}</b><span>Unverified</span></div>
        <div className="stat"><b>{plan.invalidExcluded}</b><span>Invalid excluded</span></div>
        <div className="stat"><b>{plan.suppressedExcluded}</b><span>Suppressed</span></div>
        <div className="stat"><b>{formatDuration(plan.estimatedMs)}</b><span>Estimated duration</span></div>
      </div>
      <p className="lede">Messages leave one at a time, with {state.settings.intervalSeconds}s between them plus up to {state.settings.jitterSeconds}s of variation. That pause prevents an accidental burst. It does not change inbox placement.</p>
      <p className="lede">Gmail accepting a message does not mean it will reach the inbox. The daily cap on this queue is {state.settings.dailyLimit}. Gmail’s own limits still apply.{plan.heldByLimit ? ` ${plan.heldByLimit} approved emails stay back for a later day.` : ""}</p>
      {state.campaign?.mode === "sample" && <p className="notice warn">Sample mode records a preview only. Nothing is delivered.</p>}
      {missingOptOut > 0 && <p className="notice warn">{missingOptOut} approved emails have no opt-out line.</p>}
      {unknown && (
        <div className="card stack">
          <p>Sending paused. {unknown.to} has no confirmed result.</p>
          <Quiet onClick={() => void resolveUnknown(unknown.id)}>Check Sent, then decide</Quiet>
        </div>
      )}
      <label className="check">
        <input data-action="send-confirm" type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
        I intend to send these messages, and I can pause or stop the queue.
      </label>
      <div className="actions">
        <Primary data-action="start-send" disabled={!confirmed || plan.willSend === 0 || state.queue.running || Boolean(busy)} onClick={() => void startQueue()}>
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

export function ResultsScreen() {
  const { state, clearCampaign, go } = useOutreach();
  const counts = summarize(state.campaign);
  const sample = state.campaign?.mode === "sample";
  const [armed, setArmed] = useState(false);
  return (
    <section className="stack">
      <h1>{sample ? "Preview results" : "Campaign results"}</h1>
      {sample && <p className="lede">No sample message was delivered.</p>}
      <div className="stats">
        <div className="stat"><b>{counts.prepared}</b><span>Prepared</span></div>
        <div className="stat"><b>{counts.sent}</b><span>{sample ? "Previewed" : "Sent"}</span></div>
        <div className="stat"><b>{counts.failed}</b><span>Failed</span></div>
        <div className="stat"><b>{counts.skipped}</b><span>Skipped</span></div>
        <div className="stat"><b>{counts.invalid}</b><span>Invalid</span></div>
        <div className="stat"><b>{counts.unverified}</b><span>Unverified</span></div>
      </div>
      {!!state.history.length && (
        <div className="card stack">
          <p className="label">Recent campaigns</p>
          {state.history.slice(0, 5).map((item) => (
            <p key={`${item.id}-${item.at}`} className="lede">{item.sourceLabel}: {item.sent} {sample ? "previewed" : "sent"}, {item.failed} failed, {item.skipped} skipped</p>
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
  return (
    <aside className="drawer">
      <div className="review-head">
        <strong>Settings</strong>
        <TextButton onClick={onClose}>Close</TextButton>
      </div>
      <Field label="Your name">
        <input value={state.settings.senderName} onChange={(event) => updateSettings({ senderName: event.target.value })} />
      </Field>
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
