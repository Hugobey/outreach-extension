import { useEffect, useMemo, useState } from "react";
import { clientIdProblem, extensionChrome, oauthClientId } from "../lib/auth.ts";
import { withLink } from "../lib/campaign.ts";
import { parseSheetUrl } from "../lib/google.ts";
import { emailGate } from "../lib/mapping.ts";
import { hasOptOut, planSend, summarize } from "../lib/queue.ts";
import { STEPS, VARIANT_LABELS, VOICE_NOTES, withVariants } from "../lib/style.ts";
import { FIELD_IDS, FIELD_LABELS, type Condition, type Mapping, type MappingField, type NameKind, type PreparedProspect, type Rule, type TemplateVariant } from "../lib/types.ts";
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
          <li>Read the spreadsheet you pick, and write a Status column when you add one or update a row.</li>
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
  const { state, setMapping, saveMappingPreset, createStatusColumn, go, busy } = useOutreach();
  const gate = emailGate(state.mappings);
  const status = state.mappings.find((mapping) => mapping.field === "status");
  return (
    <section className="stack">
      <h1>Map the columns</h1>
      <p className="lede">{state.sheet?.title} · {state.sheet?.sheetTitle} · {state.sheet?.rows.length ?? 0} prospects</p>
      <p className="lede">If the sheet uses another name for status, choose Outreach status in that column’s menu.</p>
      {status ? (
        <p className="lede">Status column: {status.column}. Values update when you approve, skip, or send.</p>
      ) : (
        <Quiet data-action="add-status" disabled={Boolean(busy)} onClick={() => void createStatusColumn()}>
          {busy || "Add a Status column to the sheet"}
        </Quiet>
      )}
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
        <Primary data-action="continue" disabled={!gate.ok} onClick={() => go("template")}>Continue</Primary>
      </div>
    </section>
  );
}

export function TemplateScreen() {
  const { state, chooseTemplate, updateTemplate, addTemplate, updateSettings, addRule, toggleRule, deleteRule, prepare, busy, installed, listGmailDrafts, importGmailDraft } = useOutreach();
  const template = state.templates.find((item) => item.id === state.templateId) ?? state.templates[0];
  const [draft, setDraft] = useState(template ? withVariants(template) : template);
  const [kind, setKind] = useState<NameKind>("first_name");
  const [gmailDrafts, setGmailDrafts] = useState<{ id: string; subject: string; snippet: string }[] | null>(null);
  useEffect(() => setDraft(template ? withVariants(template) : template), [template]);
  const variables = ["greeting", "first_name", "last_name", "full_name", "company_name", "app_name", "app_label", "website", "industry", "app_store_url", "play_store_url", "sender_name", "intro"];
  if (!draft) return null;
  const variants = withVariants(draft).variants ?? [];
  const selected = variants.find((item) => item.kind === kind) ?? variants[0];

  const save = (next: typeof draft) => {
    setDraft(next);
    updateTemplate(next);
  };
  const saveVariant = (patch: Partial<TemplateVariant>) => {
    if (!selected) return;
    const nextVariants = variants.map((item) => (item.kind === selected.kind ? { ...item, ...patch } : item));
    save({ ...draft, variants: nextVariants });
  };

  return (
    <section className="stack">
      <h1>Choose a template</h1>
      <div className="chips">
        {state.templates.map((item) => (
          <button key={item.id} type="button" className={`chip ${item.id === draft.id ? "pill good" : ""}`} onClick={() => chooseTemplate(item.id)}>{item.name}</button>
        ))}
        <button type="button" className="chip" onClick={addTemplate}>New</button>
      </div>
      <div className="card stack">
        <p className="label">Import a Gmail draft</p>
        <p className="lede">Gmail keeps templates as drafts. This copies one into Outreach. The original draft stays in Gmail. If a template does not appear, open it in Gmail first.</p>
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
      <Field label="Template name"><input value={draft.name} onChange={(event) => save({ ...draft, name: event.target.value })} /></Field>
      <Field label="Your name"><input value={state.settings.senderName} onChange={(event) => updateSettings({ senderName: event.target.value })} placeholder="Used in the sign-off" /></Field>
      <p className="lede">Edit the version for the selected condition. A first name, a last name with no first name, a company, or no name each keeps its own subject and message. Turn a condition off to use the base template.</p>
      <p className="lede">A single word in a full-name column counts as a first name. Map a surname-only column to Contact last name.</p>
      <div className="chips">
        {variants.map((item) => (
          <button key={item.kind} type="button" className={`chip ${item.kind === selected?.kind ? "pill good" : ""}`} onClick={() => setKind(item.kind)}>
            {VARIANT_LABELS[item.kind]}{item.enabled ? "" : " · off"}
          </button>
        ))}
      </div>
      {selected && (
        <>
          <Quiet data-action="toggle-condition" onClick={() => saveVariant({ enabled: !selected.enabled })}>{selected.enabled ? "Condition on" : "Condition off"}</Quiet>
          <Field label={`${VARIANT_LABELS[selected.kind]} subject`}><input value={selected.subject} onChange={(event) => saveVariant({ subject: event.target.value })} /></Field>
          <Field label={`${VARIANT_LABELS[selected.kind]} message`}><textarea value={selected.body} onChange={(event) => saveVariant({ body: event.target.value })} /></Field>
        </>
      )}
      <div className="chips">
        {variables.map((token) => (
          <button key={token} type="button" className="chip" onClick={() => selected && saveVariant({ body: `${selected.body}{{${token}}}` })}>{`{{${token}}}`}</button>
        ))}
      </div>
      <div className="card stack">
        <p className="label">Writing patterns</p>
        {VOICE_NOTES.map((note) => <p key={note} className="lede">{note}</p>)}
        <p className="lede">Your rules run first. Built-in greeting rules fill anything you leave empty. Nothing is rewritten by a model at send time.</p>
      </div>
      <RuleEditor rules={state.rules} onAdd={addRule} onToggle={toggleRule} onDelete={deleteRule} />
      <Primary data-action="prepare" disabled={Boolean(busy)} onClick={() => void prepare()}>{busy || "Prepare emails"}</Primary>
      <p className="lede">Preparing again replaces review edits. A domain check sends only the domain to Google Public DNS.</p>
    </section>
  );
}

type RuleOp = "empty" | "not_empty" | "equals" | "equals_field" | "contains" | "looks_like_company";

function RuleEditor({ rules, onAdd, onToggle, onDelete }: { rules: Rule[]; onAdd: (rule: Rule) => void; onToggle: (id: string) => void; onDelete: (id: string) => void }) {
  const [field, setFieldName] = useState("industry");
  const [op, setOp] = useState<RuleOp>("equals");
  const [value, setMatch] = useState("");
  const [target, setTarget] = useState("intro");
  const [replacement, setReplacement] = useState("");
  const condition = (): Condition => {
    if (op === "empty" || op === "not_empty" || op === "looks_like_company") return { op, field };
    if (op === "equals_field") return { op, field, other: value || "company_name" };
    if (op === "contains" || op === "equals") return { op, field, value };
    return { op: "not_empty", field };
  };
  return (
    <div className="stack">
      {rules.map((rule) => (
        <article key={rule.id} className="row-card review-head">
          <div>
            <strong>{rule.label}</strong>
            <p className="lede">{rule.locked ? "Built in" : "Your rule"} · sets {rule.setField}</p>
          </div>
          <div className="actions">
            <Quiet onClick={() => onToggle(rule.id)}>{rule.enabled ? "On" : "Off"}</Quiet>
            {!rule.locked && <button type="button" className="danger" onClick={() => onDelete(rule.id)}>Remove</button>}
          </div>
        </article>
      ))}
      <div className="card stack">
        <p className="label">Add a rule</p>
        <div className="split-actions">
          <select aria-label="Rule field" value={field} onChange={(event) => setFieldName(event.target.value)}>
            {FIELD_IDS.map((id) => <option key={id} value={id}>{FIELD_LABELS[id]}</option>)}
          </select>
          <select aria-label="Rule operator" value={op} onChange={(event) => setOp(event.target.value as RuleOp)}>
            <option value="empty">is empty</option>
            <option value="not_empty">is not empty</option>
            <option value="equals">equals</option>
            <option value="equals_field">equals another field</option>
            <option value="contains">contains</option>
            <option value="looks_like_company">looks like a company</option>
          </select>
        </div>
        {(op === "equals" || op === "contains" || op === "equals_field") && (
          <input aria-label="Rule value" value={value} placeholder={op === "equals_field" ? "company_name" : "Fitness"} onChange={(event) => setMatch(event.target.value)} />
        )}
        <input aria-label="Field to set" value={target} onChange={(event) => setTarget(event.target.value)} placeholder="intro" />
        <input aria-label="Value to set" value={replacement} onChange={(event) => setReplacement(event.target.value)} placeholder="Sentence to insert. {{app_label}} is allowed." />
        <Quiet
          data-action="add-rule"
          onClick={() => {
            if (!target.trim() || !replacement.trim()) return;
            onAdd({
              id: crypto.randomUUID(),
              label: `If ${field} ${op.replaceAll("_", " ")}`,
              enabled: true,
              when: condition(),
              setField: target.trim(),
              setValue: replacement.trim(),
            });
            setReplacement("");
          }}
        >
          Add rule
        </Quiet>
      </div>
    </div>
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
  if (kind === "first_name") return "Contact read as first name";
  if (kind === "last_name") return "Contact read as last name";
  if (kind === "company") return "Contact read as a company";
  if (kind === "none") return "No personal name on this row";
  return "";
}

function prospectLabel(prospect: PreparedProspect, sample: boolean): string {
  if (prospect.send === "sent") return sample ? "Previewed" : "Sent";
  if (prospect.send === "failed") return "Failed";
  if (prospect.send === "unknown") return "Unknown";
  if (prospect.send === "sending") return "Sending";
  if (prospect.send === "queued") return "Queued";
  if (prospect.review === "approved") return "Approved";
  if (prospect.review === "skipped") return "Skipped";
  if (prospect.review === "invalid") return "Invalid";
  return "Pending review";
}

export function ReviewScreen() {
  const { state, updateProspect, setReview, approveMany, suppressProspect, go } = useOutreach();
  const prospects = state.campaign?.prospects ?? [];
  const [cursor, setCursor] = useState(0);
  const [filter, setFilter] = useState<"all" | "pending" | "approved">("all");
  const [picked, setPicked] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const visible = prospects.filter((prospect) => (filter === "all" ? true : prospect.review === filter));
  const prospect = visible[Math.min(cursor, Math.max(0, visible.length - 1))];
  const reviewed = prospects.filter((item) => item.review !== "pending").length;
  const [subject, setSubject] = useState(prospect?.subject ?? "");
  const [body, setBody] = useState(prospect?.body ?? "");
  useEffect(() => {
    setSubject(prospect?.subject ?? "");
    setBody(prospect?.body ?? "");
  }, [prospect?.id, prospect?.subject, prospect?.body]);

  if (!prospect) {
    return (
      <section className="stack">
        <h1>Nothing in this view</h1>
        <Quiet onClick={() => setFilter("all")}>Show all prospects</Quiet>
      </section>
    );
  }

  const saveEdits = () => updateProspect(prospect.id, { subject, body });
  const act = (review: "approved" | "skipped" | "invalid") => {
    const reason = setReview(prospect.id, review, { subject, body });
    setMessage(reason);
    if (!reason) setCursor((value) => Math.min(value + 1, visible.length - 1));
  };
  const links = [
    ["Website", withLink(prospect.fields.website ?? "")],
    ["App Store", withLink(prospect.fields.app_store_url ?? "")],
    ["Google Play", withLink(prospect.fields.play_store_url ?? "")],
  ].filter((entry): entry is [string, string] => Boolean(entry[1]));

  return (
    <section className="stack">
      <div className="review-head">
        <p className="count" data-count="reviewed">{reviewed} of {prospects.length} emails reviewed.</p>
        <span className={`pill ${tone(prospectLabel(prospect, state.campaign?.mode === "sample"))}`}>{prospectLabel(prospect, state.campaign?.mode === "sample")}</span>
      </div>
      <div className="chips">
        {(["all", "pending", "approved"] as const).map((item) => (
          <button key={item} type="button" className="chip" onClick={() => { setFilter(item); setCursor(0); }}>{item}</button>
        ))}
      </div>
      <div className="split">
        <article className="card stack">
          <h2 className="person">{prospect.fields.full_name || [prospect.fields.first_name, prospect.fields.last_name].filter(Boolean).join(" ") || prospect.fields.company_name || "Unnamed prospect"}</h2>
          {nameKindLabel(prospect.fields.name_kind) && <p className="meta">{nameKindLabel(prospect.fields.name_kind)}</p>}
          <p className="meta">{prospect.to || "No email address"}</p>
          <p className="meta">{[prospect.fields.app_label || prospect.fields.app_name || prospect.fields.company_name, prospect.fields.industry].filter(Boolean).join(" · ")}</p>
          <div className="links">
            {links.map(([label, href]) => <a key={label} href={href} target="_blank" rel="noreferrer">{label}</a>)}
          </div>
          <span className={`pill ${tone(prospect.validation.status === "valid" ? "Valid" : prospect.validation.status === "unverified" ? "Unverified" : "Invalid")}`}>
            {prospect.validation.status}
          </span>
          <p className="samples">{prospect.validation.reason}</p>
          {!!prospect.warnings.length && <ul className="warning-list">{prospect.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
        </article>
        <article className="card stack">
          <Field label="To"><input value={prospect.to} readOnly /></Field>
          <Field label="Subject"><input value={subject} onChange={(event) => setSubject(event.target.value)} onBlur={saveEdits} /></Field>
          <Field label="Message"><textarea value={body} onChange={(event) => setBody(event.target.value)} onBlur={saveEdits} /></Field>
        </article>
      </div>
      <div className="dock">
        <div className="pager">
          <Quiet data-action="previous" onClick={() => setCursor((value) => Math.max(0, value - 1))}>Previous</Quiet>
          <span className="count">{Math.min(cursor, visible.length - 1) + 1} / {visible.length}</span>
          <Quiet data-action="next" onClick={() => setCursor((value) => Math.min(visible.length - 1, value + 1))}>Next</Quiet>
        </div>
        {message && <p className="notice warn" role="status">{message}</p>}
        <Primary data-action="approve" onClick={() => act("approved")}>Approve email</Primary>
        <div className="actions">
          <Quiet data-action="skip" onClick={() => act("skipped")}>Skip</Quiet>
          <Quiet data-action="invalid" onClick={() => act("invalid")}>Mark invalid</Quiet>
          <Quiet onClick={() => { saveEdits(); setMessage("Edits saved."); }}>Save</Quiet>
          <button type="button" className="danger" onClick={() => suppressProspect(prospect.id)}>Suppress</button>
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={picked.includes(prospect.id)}
            onChange={(event) => setPicked((current) => event.target.checked ? [...current, prospect.id] : current.filter((id) => id !== prospect.id))}
          />
          Include this prospect in a multi-approve
        </label>
        <Quiet
          data-action="approve-selected"
          onClick={() => setMessage(approveMany(picked.length ? picked : visible.filter((item) => item.review === "pending").map((item) => item.id)))}
        >
          {picked.length ? `Approve ${picked.length} selected` : "Approve pending in this view"}
        </Quiet>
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
