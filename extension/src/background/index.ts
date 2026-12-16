import { extensionChrome, getAuthToken, removeCachedToken, type QueueCommand } from "../lib/auth.ts";
import { prospectCellA1, SHEET_DATE_PATTERN, SHEET_STATUS_SENT, sheetDateSerial } from "../lib/campaign.ts";
import { buildRawMessage, messageHeaderId } from "../lib/mime.ts";
import { classifyGmailFailure, findSentMessage, formatDateCell, GoogleApiError, sendRaw, updateSendAsName, writeSheetCells } from "../lib/google.ts";
import { historyEntry, reduceQueue, type QueueEvent } from "../lib/queue.ts";
import { templateLabel } from "../lib/style.ts";
import { loadState, saveState } from "../lib/storage.ts";
import type { PersistedState, QueueSnapshot } from "../lib/types.ts";

const ALARM = "mg-queue";
let working = false;

async function publishSenderName(token: string, email: string, name: string): Promise<void> {
  const displayName = name.trim();
  const address = email.trim();
  if (!displayName || !address) return;
  try {
    await updateSendAsName(token, address, displayName);
  } catch {
    // The message still carries this name in From. A settings failure does not stop the send.
  }
}

function view(state: PersistedState): QueueSnapshot {
  return { campaign: state.campaign, queue: state.queue, settings: state.settings, suppression: state.suppression };
}

function merge(state: PersistedState, snapshot: QueueSnapshot): PersistedState {
  const updates = new Map((snapshot.campaign?.prospects ?? []).map((prospect) => [prospect.id, prospect]));
  const campaign = state.campaign
    ? {
        ...state.campaign,
        prospects: state.campaign.prospects.map((prospect) => {
          const next = updates.get(prospect.id);
          if (!next) return prospect;
          const becameSent = next.send === "sent" && prospect.send !== "sent";
          return {
            ...prospect,
            send: next.send,
            attempts: next.attempts,
            gmailMessageId: next.gmailMessageId,
            error: next.error,
            errorClass: next.errorClass,
            retryable: next.retryable,
            review: next.review,
            fields: becameSent ? { ...prospect.fields, status: (next.fields.status ?? "").trim() || SHEET_STATUS_SENT } : prospect.fields,
          };
        }),
      }
    : snapshot.campaign;
  let history = state.history;
  if (campaign && state.queue.running && !snapshot.queue.running) {
    history = [historyEntry(campaign), ...state.history.filter((item) => item.id !== campaign.id)].slice(0, 20);
  }
  return { ...state, campaign, queue: snapshot.queue, history };
}

async function commit(state: PersistedState, event: QueueEvent): Promise<PersistedState> {
  const next = merge(state, reduceQueue(view(state), event));
  await saveState(next);
  return next;
}

async function mirrorStatus(state: PersistedState, id: string): Promise<void> {
  const campaign = state.campaign;
  if (!campaign || campaign.mode !== "live" || !campaign.spreadsheetId) return;
  const prospect = campaign.prospects.find((item) => item.id === id);
  if (!prospect || prospect.send !== "sent") return;
  const sheet = state.sheet;
  const dateRange = prospect.firstContactedA1 ?? (sheet
    ? prospectCellA1({
        field: "first_contacted",
        headers: sheet.headers,
        mappings: state.mappings,
        sheetTitle: sheet.sheetTitle,
        headerRow: sheet.headerRow ?? 0,
        rowIndex: prospect.rowIndex,
      })
    : undefined);
  const templateRange = prospect.templateA1 ?? (sheet
    ? prospectCellA1({
        field: "template",
        headers: sheet.headers,
        mappings: state.mappings,
        sheetTitle: sheet.sheetTitle,
        headerRow: sheet.headerRow ?? 0,
        rowIndex: prospect.rowIndex,
      })
    : undefined);
  const cells: { range: string; value: string | number; input: "RAW" }[] = [];
  if (prospect.statusA1) cells.push({ range: prospect.statusA1, value: SHEET_STATUS_SENT, input: "RAW" });
  if (dateRange) cells.push({ range: dateRange, value: sheetDateSerial(), input: "RAW" });
  if (templateRange) cells.push({ range: templateRange, value: templateLabel(prospect.templateName || campaign.templateName), input: "RAW" });
  if (!cells.length) return;
  try {
    const token = await getAuthToken(false);
    await writeSheetCells(token, campaign.spreadsheetId, cells);
    if (dateRange && sheet) await formatDateCell(token, campaign.spreadsheetId, sheet.sheetTitle, dateRange, SHEET_DATE_PATTERN);
  } catch {
    // A sheet update must not change a send that Gmail already accepted.
  }
}

function schedule(when: number): void {
  const chromeApi = extensionChrome();
  if (!when || !chromeApi?.alarms) return;
  chromeApi.alarms.create(ALARM, { when: Math.max(Date.now() + 1000, when) });
}

function explain(errorClass: ReturnType<typeof classifyGmailFailure>, fallback: string): string {
  if (errorClass === "auth") return "Authentication expired.";
  if (errorClass === "permission") return "Gmail refused permission for this send.";
  if (errorClass === "rate_limit") return "Gmail asked the queue to slow down.";
  if (errorClass === "invalid_recipient") return "The recipient was rejected.";
  if (errorClass === "temporary") return "Gmail returned a temporary error.";
  return fallback.slice(0, 180) || "The send failed.";
}

async function dispatchOne(state: PersistedState): Promise<void> {
  let currentState = await commit(state, { type: "tick", now: Date.now() });
  const prospect = currentState.campaign?.prospects.find((item) => item.send === "sending");
  if (!prospect || !currentState.campaign) {
    if (currentState.queue.running && !currentState.queue.paused) schedule(currentState.queue.nextSendAt || Date.now() + 1000);
    return;
  }

  if (currentState.campaign.mode !== "live") {
    await commit(currentState, { type: "stop", now: Date.now() });
    return;
  }

  let token = "";
  try {
    token = await getAuthToken(false);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Google did not return a token.";
    await commit(currentState, {
      type: "failed",
      id: prospect.id,
      errorClass: "auth",
      message,
      now: Date.now(),
    });
    return;
  }

  try {
    if (prospect.attempts > 1) {
      const existing = await findSentMessage(token, prospect.messageHeaderId);
      if (existing) {
        currentState = await commit(currentState, { type: "resolved-sent", id: prospect.id, gmailId: existing, now: Date.now() });
        await mirrorStatus(currentState, prospect.id);
        if (currentState.queue.running && !currentState.queue.paused) schedule(currentState.queue.nextSendAt || Date.now() + 1000);
        return;
      }
    }
    await publishSenderName(token, currentState.account?.email ?? "", currentState.settings.senderName);
    const sent = await sendRaw(
      token,
      buildRawMessage({
        to: prospect.to,
        subject: prospect.subject,
        body: prospect.body,
        messageId: prospect.messageHeaderId,
        campaignKey: `${currentState.campaign.id}:${prospect.id}`,
        fromName: currentState.settings.senderName,
        fromEmail: currentState.account?.email ?? "",
        signatureHtml: currentState.settings.signatureHtml,
      }),
    );
    if (!sent.id) {
      currentState = await commit(currentState, { type: "unknown", id: prospect.id, message: "Gmail returned no message id.", now: Date.now() });
    } else {
      currentState = await commit(currentState, { type: "sent", id: prospect.id, gmailId: sent.id, now: Date.now() });
    }
    await mirrorStatus(currentState, prospect.id);
  } catch (error) {
    if (error instanceof GoogleApiError) {
      const errorClass = classifyGmailFailure(error.status, error.message);
      if (errorClass === "auth") {
        try {
          await removeCachedToken(await getAuthToken(false));
        } catch {
          // The cached token is already unusable.
        }
      }
      currentState = await commit(currentState, {
        type: "failed",
        id: prospect.id,
        errorClass,
        message: explain(errorClass, error.message),
        now: Date.now(),
        retryAfterMs: error.retryAfterMs,
      });
      await mirrorStatus(currentState, prospect.id);
    } else {
      const detail = error instanceof Error ? error.message.replace(/\s+/g, " ").trim().slice(0, 160) : "";
      currentState = await commit(currentState, {
        type: "unknown",
        id: prospect.id,
        message: detail ? `${detail}. The request ended without a confirmed result.` : "The request ended without a confirmed result.",
        now: Date.now(),
      });
      await mirrorStatus(currentState, prospect.id);
    }
  }

  if (currentState.queue.running && !currentState.queue.paused) schedule(currentState.queue.nextSendAt || Date.now() + 1000);
}

async function pump(): Promise<void> {
  if (working) return;
  working = true;
  try {
    const state = await loadState();
    const interrupted = state.campaign?.prospects.find((prospect) => prospect.send === "sending");
    if (interrupted) {
      const next = await commit(state, {
        type: "unknown",
        id: interrupted.id,
        message: "The browser interrupted this send before Gmail confirmed it.",
        now: Date.now(),
      });
      await mirrorStatus(next, interrupted.id);
      return;
    }
    if (!state.queue.running || state.queue.paused) return;
    if (state.queue.nextSendAt && Date.now() + 250 < state.queue.nextSendAt) {
      schedule(state.queue.nextSendAt);
      return;
    }
    await dispatchOne(state);
  } finally {
    working = false;
  }
}

async function resolve(id: string): Promise<{ ok: boolean; error?: string }> {
  const state = await loadState();
  const prospect = state.campaign?.prospects.find((item) => item.id === id);
  if (!prospect) return { ok: false, error: "That prospect is no longer in the campaign." };
  if (state.campaign?.mode !== "live") {
    await commit(state, { type: "resolved-absent", id, now: Date.now() });
    return { ok: true };
  }
  try {
    const token = await getAuthToken(false);
    const existing = await findSentMessage(token, prospect.messageHeaderId);
    const next = await commit(
      state,
      existing
        ? { type: "resolved-sent", id, gmailId: existing, now: Date.now() }
        : { type: "resolved-absent", id, now: Date.now() },
    );
    await mirrorStatus(next, id);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not check Sent." };
  }
}

async function sendTest(message: { to: string; subject: string; body: string }): Promise<{ ok: boolean; error?: string }> {
  const state = await loadState();
  if (state.campaign?.mode === "sample") return { ok: false, error: "Sample mode does not send mail." };
  if (!state.account?.email) return { ok: false, error: "Connect Gmail before sending a test." };
  const to = message.to.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return { ok: false, error: "Enter a full email address." };
  if (!message.subject.trim() && !message.body.trim()) return { ok: false, error: "The test has no message." };
  try {
    const token = await getAuthToken(false);
    await publishSenderName(token, state.account.email, state.settings.senderName);
    const sent = await sendRaw(
      token,
      buildRawMessage({
        to,
        subject: message.subject,
        body: message.body,
        messageId: messageHeaderId("test", String(Date.now())),
        campaignKey: "test",
        fromName: state.settings.senderName,
        fromEmail: state.account.email,
        signatureHtml: state.settings.signatureHtml,
      }),
    );
    if (!sent.id) return { ok: false, error: "Gmail did not accept the test." };
    return { ok: true };
  } catch (error) {
    if (error instanceof GoogleApiError) {
      return { ok: false, error: explain(classifyGmailFailure(error.status, error.message), error.message) };
    }
    return { ok: false, error: error instanceof Error ? error.message : "The test email was not sent." };
  }
}

async function handle(message: QueueCommand): Promise<{ ok: boolean; error?: string }> {
  const state = await loadState();
  const now = Date.now();
  if (message.type === "mail:test") return sendTest(message);
  if (message.type === "queue:resolve") return resolve(message.id);
  if (message.type === "queue:start" && state.campaign?.mode !== "live") {
    return { ok: false, error: "Sample campaigns stay in this browser and are not delivered." };
  }
  const event: QueueEvent =
    message.type === "queue:start"
      ? { type: "start", now }
      : message.type === "queue:pause"
        ? { type: "pause", now }
        : message.type === "queue:resume"
          ? { type: "resume", now }
          : message.type === "queue:stop"
            ? { type: "stop", now }
            : { type: "retry-failed", now };
  const next = await commit(state, event);
  if (message.type === "queue:stop") extensionChrome()?.alarms?.clear(ALARM);
  if (next.queue.running && !next.queue.paused) await pump();
  return { ok: true };
}

const chromeApi = extensionChrome();
chromeApi?.runtime?.onMessage?.addListener((message, _sender, sendResponse) => {
  void handle(message)
    .then(sendResponse)
    .catch((error: unknown) => sendResponse({ ok: false, error: error instanceof Error ? error.message : "Queue error" }));
  return true;
});

chromeApi?.alarms?.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM) void pump();
});

void Promise.resolve(chromeApi?.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true })).catch(() => undefined);
void pump();
