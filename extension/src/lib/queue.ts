import { SHEET_STATUS_SENT } from "./campaign.ts";
import { isToContact } from "./mapping.ts";
import type {
  Campaign,
  CampaignSummary,
  ErrorClass,
  LogEntry,
  PreparedProspect,
  QueueMeta,
  QueueSnapshot,
  Settings,
  SuppressionEntry,
} from "./types.ts";

export const MAX_ATTEMPTS = 3;
const LOG_LIMIT = 200;

export type QueueEvent =
  | { type: "start"; now: number }
  | { type: "pause"; now: number }
  | { type: "resume"; now: number }
  | { type: "stop"; now: number }
  | { type: "retry-failed"; now: number }
  | { type: "tick"; now: number }
  | { type: "sent"; id: string; gmailId: string; now: number; random?: () => number; simulated?: boolean }
  | { type: "failed"; id: string; errorClass: ErrorClass; message: string; now: number; retryAfterMs?: number }
  | { type: "unknown"; id: string; message: string; now: number }
  | { type: "resolved-sent"; id: string; gmailId: string; now: number }
  | { type: "resolved-absent"; id: string; now: number };

export function dayKey(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

export function usedToday(queue: QueueMeta, now: number): number {
  return queue.sentTodayOn === dayKey(now) ? queue.sentToday : 0;
}

export function remainingToday(queue: QueueMeta, settings: Settings, now: number): number {
  return Math.max(0, settings.dailyLimit - usedToday(queue, now));
}

/** Progress for the run that is on screen. Sent and failed both move the bar. */
export function batchProgress(queue: QueueMeta): { sent: number; failed: number; total: number; percent: number } {
  const total = queue.batchTotal || 0;
  const sent = queue.batchSent || 0;
  const failed = queue.batchFailed || 0;
  const done = Math.min(total, sent + failed);
  return { sent, failed, total, percent: total === 0 ? 0 : Math.round((done / total) * 100) };
}

export function nextDelayMs(settings: Settings, random: () => number = Math.random): number {
  const jitter = Math.round(Math.min(1, Math.max(0, random())) * settings.jitterSeconds * 1000);
  return settings.intervalSeconds * 1000 + jitter;
}

export function backoffMs(attempt: number, retryAfterMs?: number): number {
  if (retryAfterMs && retryAfterMs > 0) return retryAfterMs;
  return Math.min(30 * 60 * 1000, 2 ** Math.max(1, attempt) * 60 * 1000);
}

export function suppressedSet(entries: SuppressionEntry[]): Set<string> {
  return new Set(entries.map((entry) => entry.email.trim().toLowerCase()).filter(Boolean));
}

export function canApprove(prospect: PreparedProspect, settings: Settings, blocked: Set<string>): { ok: boolean; reason: string } {
  if (prospect.suppressed || blocked.has(prospect.to.trim().toLowerCase())) {
    return { ok: false, reason: "This address is on the suppression list." };
  }
  if (prospect.validation.status === "invalid" || !prospect.to) {
    return { ok: false, reason: "Invalid addresses cannot be approved." };
  }
  if (prospect.validation.status === "unverified" && settings.validationMode !== "include_unverified") {
    return { ok: false, reason: "Unverified addresses are excluded until you include them in Settings." };
  }
  if (prospect.send === "sent") return { ok: false, reason: "This message was already sent." };
  if (!isToContact(prospect.fields.status)) return { ok: false, reason: "Only rows marked to contact or to discuss can be sent." };
  return { ok: true, reason: "" };
}

function eligible(prospect: PreparedProspect, settings: Settings, blocked: Set<string>): boolean {
  if (prospect.review !== "approved") return false;
  if (prospect.send === "sent" || prospect.send === "unknown" || prospect.send === "sending") return false;
  if (prospect.send === "failed" && !prospect.retryable) return false;
  return canApprove(prospect, settings, blocked).ok;
}

export type SendPlan = {
  approved: number;
  valid: number;
  unverified: number;
  invalidExcluded: number;
  suppressedExcluded: number;
  alreadySent: number;
  willSend: number;
  heldByLimit: number;
  estimatedMs: number;
};

export function planSend(snapshot: QueueSnapshot, now: number): SendPlan {
  const blocked = suppressedSet(snapshot.suppression);
  const approved = snapshot.campaign?.prospects.filter((prospect) => prospect.review === "approved") ?? [];
  const invalidExcluded = approved.filter((prospect) => prospect.validation.status === "invalid" || !prospect.to).length;
  const suppressedExcluded = approved.filter((prospect) => prospect.suppressed || blocked.has(prospect.to.trim().toLowerCase())).length;
  const alreadySent = approved.filter((prospect) => prospect.send === "sent").length;
  const unverified = approved.filter((prospect) => prospect.validation.status === "unverified").length;
  const valid = approved.filter((prospect) => prospect.validation.status === "valid").length;
  const ready = approved.filter((prospect) => eligible(prospect, snapshot.settings, blocked) && prospect.send !== "failed");
  const failedRetry = approved.filter((prospect) => prospect.send === "failed" && prospect.retryable && eligible(prospect, snapshot.settings, blocked));
  const pool = [...ready, ...failedRetry];
  const room = remainingToday(snapshot.queue, snapshot.settings, now);
  const willSend = Math.min(pool.length, room);
  const heldByLimit = Math.max(0, pool.length - room);
  return {
    approved: approved.length,
    valid,
    unverified,
    invalidExcluded,
    suppressedExcluded,
    alreadySent,
    willSend,
    heldByLimit,
    estimatedMs: estimateRunMs(willSend, snapshot.settings),
  };
}

/** Average gap between messages: the set interval plus half the random delay. */
export function gapMs(settings: Pick<Settings, "intervalSeconds" | "jitterSeconds">): number {
  return (settings.intervalSeconds + settings.jitterSeconds / 2) * 1000;
}

/** Time for the waits between messages. One message has no wait. Cap-held mail is not included. */
export function estimateRunMs(count: number, settings: Pick<Settings, "intervalSeconds" | "jitterSeconds">): number {
  return count <= 1 ? 0 : (count - 1) * gapMs(settings);
}

/** Remaining estimate while a run is in progress. The message currently sending has no wait of its own. */
export function remainingRunMs(input: {
  queued: number;
  sending: boolean;
  nextSendAt: number;
  now: number;
  intervalSeconds: number;
  jitterSeconds: number;
}): number {
  const gap = gapMs(input);
  if (input.sending) return input.queued * gap;
  if (input.queued <= 0) return 0;
  const wait = Math.max(0, input.nextSendAt - input.now);
  return wait + Math.max(0, input.queued - 1) * gap;
}

function withProspect(snapshot: QueueSnapshot, id: string, patch: Partial<PreparedProspect>): QueueSnapshot {
  if (!snapshot.campaign) return snapshot;
  return {
    ...snapshot,
    campaign: {
      ...snapshot.campaign,
      prospects: snapshot.campaign.prospects.map((prospect) => (prospect.id === id ? { ...prospect, ...patch } : prospect)),
    },
  };
}

function log(queue: QueueMeta, entry: LogEntry): QueueMeta {
  return { ...queue, log: [...queue.log, entry].slice(-LOG_LIMIT) };
}

function queuedProspects(snapshot: QueueSnapshot): PreparedProspect[] {
  return (snapshot.campaign?.prospects ?? []).filter((prospect) => prospect.send === "queued").sort((a, b) => a.rowIndex - b.rowIndex);
}

function finishIfIdle(snapshot: QueueSnapshot, now: number): QueueSnapshot {
  const prospects = snapshot.campaign?.prospects ?? [];
  const open = prospects.some((prospect) => prospect.send === "queued" || prospect.send === "sending");
  if (open) return snapshot;
  return {
    ...snapshot,
    queue: log(
      { ...snapshot.queue, running: false, paused: false, currentId: "", nextSendAt: 0 },
      { at: now, level: "info", message: "The queue has finished." },
    ),
  };
}

export function reduceQueue(snapshot: QueueSnapshot, event: QueueEvent): QueueSnapshot {
  if (event.type === "start") {
    if (snapshot.queue.running) return snapshot;
    if (!snapshot.campaign) return snapshot;
    const blocked = suppressedSet(snapshot.suppression);
    const room = remainingToday(snapshot.queue, snapshot.settings, event.now);
    const ready = snapshot.campaign.prospects
      .filter((prospect) => eligible(prospect, snapshot.settings, blocked) && (prospect.send === "idle" || prospect.send === "queued"))
      .sort((a, b) => a.rowIndex - b.rowIndex);
    const chosen = new Set(ready.slice(0, room).map((prospect) => prospect.id));
    if (!chosen.size) {
      return {
        ...snapshot,
        queue: log(snapshot.queue, {
          at: event.now,
          level: "warn",
          message: room === 0 ? "The daily limit has already been reached." : "There are no approved emails to send.",
        }),
      };
    }
    const held = ready.length - chosen.size;
    let queue = log(
      { ...snapshot.queue, running: true, paused: false, currentId: "", nextSendAt: event.now, batchTotal: chosen.size, batchSent: 0, batchFailed: 0 },
      { at: event.now, level: "info", message: `Queued ${chosen.size} email${chosen.size === 1 ? "" : "s"}.` },
    );
    if (held > 0) queue = log(queue, { at: event.now, level: "warn", message: `${held} stayed back because of the daily limit.` });
    return {
      ...snapshot,
      queue,
      campaign: {
        ...snapshot.campaign,
        prospects: snapshot.campaign.prospects.map((prospect) =>
          chosen.has(prospect.id) ? { ...prospect, send: "queued", error: "", errorClass: "" } : prospect,
        ),
      },
    };
  }

  if (event.type === "pause") {
    if (!snapshot.queue.running || snapshot.queue.paused) return snapshot;
    return { ...snapshot, queue: log({ ...snapshot.queue, paused: true }, { at: event.now, level: "info", message: "Sending is paused." }) };
  }

  if (event.type === "resume") {
    const unknown = snapshot.campaign?.prospects.find((prospect) => prospect.send === "unknown");
    if (unknown) {
      return {
        ...snapshot,
        queue: log(
          { ...snapshot.queue, paused: true, running: true },
          { at: event.now, level: "warn", message: "Resolve the unconfirmed send before continuing." },
        ),
      };
    }
    if (!queuedProspects(snapshot).length) return snapshot;
    return {
      ...snapshot,
      queue: log({ ...snapshot.queue, running: true, paused: false, nextSendAt: event.now }, { at: event.now, level: "info", message: "Sending resumed." }),
    };
  }

  if (event.type === "stop") {
    if (!snapshot.campaign) return { ...snapshot, queue: { ...snapshot.queue, running: false, paused: false, currentId: "" } };
    return {
      ...snapshot,
      queue: log({ ...snapshot.queue, running: false, paused: false, currentId: "", nextSendAt: 0 }, { at: event.now, level: "info", message: "Sending stopped." }),
      campaign: {
        ...snapshot.campaign,
        prospects: snapshot.campaign.prospects.map((prospect) =>
          prospect.send === "queued" ? { ...prospect, send: "idle" } : prospect,
        ),
      },
    };
  }

  if (event.type === "retry-failed") {
    if (!snapshot.campaign) return snapshot;
    const blocked = suppressedSet(snapshot.suppression);
    const ids = new Set(
      snapshot.campaign.prospects
        .filter((prospect) => prospect.send === "failed" && prospect.retryable && canApprove(prospect, snapshot.settings, blocked).ok)
        .map((prospect) => prospect.id),
    );
    if (!ids.size) return snapshot;
    return reduceQueue(
      {
        ...snapshot,
        queue: { ...snapshot.queue, running: false, paused: false },
        campaign: {
          ...snapshot.campaign,
          prospects: snapshot.campaign.prospects.map((prospect) =>
            ids.has(prospect.id) ? { ...prospect, send: "idle", error: "", errorClass: "" } : prospect,
          ),
        },
      },
      { type: "start", now: event.now },
    );
  }

  if (event.type === "tick") {
    if (!snapshot.queue.running || snapshot.queue.paused) return snapshot;
    if (snapshot.queue.nextSendAt && event.now < snapshot.queue.nextSendAt) return snapshot;
    if (remainingToday(snapshot.queue, snapshot.settings, event.now) <= 0) {
      return {
        ...snapshot,
        queue: log({ ...snapshot.queue, paused: true }, { at: event.now, level: "warn", message: "Paused because the daily limit was reached." }),
      };
    }
    const next = queuedProspects(snapshot)[0];
    if (!next) return finishIfIdle(snapshot, event.now);
    if (next.gmailMessageId) {
      return withProspect(
        { ...snapshot, queue: { ...snapshot.queue, currentId: "", batchSent: (snapshot.queue.batchSent || 0) + 1 } },
        next.id,
        { send: "sent", fields: { ...next.fields, status: SHEET_STATUS_SENT } },
      );
    }
    return withProspect({ ...snapshot, queue: { ...snapshot.queue, currentId: next.id } }, next.id, {
      send: "sending",
      attempts: next.attempts + 1,
    });
  }

  if (event.type === "sent") {
    const prospect = snapshot.campaign?.prospects.find((item) => item.id === event.id);
    if (!prospect || prospect.send === "sent") return snapshot;
    const delay = nextDelayMs(snapshot.settings, event.random ?? Math.random);
    const sentToday = usedToday(snapshot.queue, event.now) + 1;
    let next: QueueSnapshot = withProspect(snapshot, event.id, {
      send: "sent",
      gmailMessageId: event.gmailId,
      error: "",
      errorClass: "",
      retryable: false,
      fields: { ...prospect.fields, status: SHEET_STATUS_SENT },
    });
    next = {
      ...next,
      queue: log(
        { ...next.queue, currentId: "", sentToday, sentTodayOn: dayKey(event.now), nextSendAt: event.now + delay, batchSent: (next.queue.batchSent || 0) + 1 },
        {
          at: event.now,
          level: "info",
          message: event.simulated ? `Sample only. Nothing was sent to ${prospect.to}.` : `Sent to ${prospect.to}.`,
        },
      ),
    };
    if (sentToday >= snapshot.settings.dailyLimit) {
      next = { ...next, queue: log({ ...next.queue, paused: true }, { at: event.now, level: "warn", message: "Paused because the daily limit was reached." }) };
    }
    return finishIfIdle(next, event.now);
  }

  if (event.type === "failed") {
    const prospect = snapshot.campaign?.prospects.find((item) => item.id === event.id);
    if (!prospect) return snapshot;
    if (event.errorClass === "auth" || event.errorClass === "permission") {
      const permission = event.errorClass === "permission";
      return withProspect(
        {
          ...snapshot,
          queue: log(
            { ...snapshot.queue, paused: true, currentId: "", batchFailed: (snapshot.queue.batchFailed || 0) + (permission ? 1 : 0) },
            {
              at: event.now,
              level: "error",
              message: permission ? "Gmail refused the send. Sending is paused." : "Gmail authentication expired. Sending is paused.",
            },
          ),
        },
        event.id,
        permission
          ? { send: "failed", error: event.message, errorClass: "permission", retryable: false }
          : { send: "queued", attempts: Math.max(0, prospect.attempts - 1), error: event.message, errorClass: "auth", retryable: true },
      );
    }
    const permanent = event.errorClass === "permanent" || event.errorClass === "invalid_recipient";
    const giveUp = permanent || prospect.attempts >= MAX_ATTEMPTS;
    if (!giveUp) {
      const wait = backoffMs(prospect.attempts, event.retryAfterMs);
      return withProspect(
        {
          ...snapshot,
          queue: log(
            { ...snapshot.queue, currentId: "", nextSendAt: event.now + wait },
            { at: event.now, level: "warn", message: `Will retry ${prospect.to} after a pause. ${event.message}` },
          ),
        },
        event.id,
        { send: "queued", error: event.message, errorClass: event.errorClass, retryable: true },
      );
    }
    const failed = withProspect(
      {
        ...snapshot,
        queue: log(
          { ...snapshot.queue, currentId: "", nextSendAt: event.now + nextDelayMs(snapshot.settings), batchFailed: (snapshot.queue.batchFailed || 0) + 1 },
          { at: event.now, level: "error", message: `Failed for ${prospect.to}. ${event.message}` },
        ),
      },
      event.id,
      { send: "failed", error: event.message, errorClass: event.errorClass, retryable: !permanent && event.errorClass !== "invalid_recipient" },
    );
    return finishIfIdle(failed, event.now);
  }

  if (event.type === "unknown") {
    return withProspect(
      {
        ...snapshot,
        queue: log(
          { ...snapshot.queue, paused: true, currentId: "" },
          { at: event.now, level: "warn", message: `${event.message} Sending is paused so this message is not sent twice.` },
        ),
      },
      event.id,
      { send: "unknown", error: event.message, errorClass: "network", retryable: false },
    );
  }

  if (event.type === "resolved-sent") {
    const prospect = snapshot.campaign?.prospects.find((item) => item.id === event.id);
    if (!prospect || prospect.send === "sent") return snapshot;
    const count = prospect.send === "unknown" || prospect.send === "sending";
    return withProspect(
      {
        ...snapshot,
        queue: log(
          {
            ...snapshot.queue,
            currentId: "",
            sentToday: usedToday(snapshot.queue, event.now) + (count ? 1 : 0),
            sentTodayOn: dayKey(event.now),
            batchSent: (snapshot.queue.batchSent || 0) + (count ? 1 : 0),
          },
          { at: event.now, level: "info", message: `Found an existing sent message for ${prospect.to}. It was not sent again.` },
        ),
      },
      event.id,
      { send: "sent", gmailMessageId: event.gmailId, error: "", retryable: false, fields: { ...prospect.fields, status: SHEET_STATUS_SENT } },
    );
  }

  if (event.type === "resolved-absent") {
    const stillUnknown = snapshot.campaign?.prospects.some((prospect) => prospect.id !== event.id && prospect.send === "unknown") ?? false;
    return withProspect(
      {
        ...snapshot,
        queue: log(
          { ...snapshot.queue, paused: stillUnknown, running: stillUnknown ? snapshot.queue.running : false, currentId: "" },
          { at: event.now, level: "info", message: "No sent copy was found. You can retry this message." },
        ),
      },
      event.id,
      { send: "idle", retryable: true, error: "", errorClass: "" },
    );
  }

  return snapshot;
}

export function hasOptOut(body: string): boolean {
  return /remove you|unsubscribe|opt out|opt-out/i.test(body);
}

export function summarize(campaign: Campaign | null): {
  prepared: number;
  sent: number;
  failed: number;
  skipped: number;
  invalid: number;
  unverified: number;
  pending: number;
  approved: number;
  unknown: number;
} {
  const prospects = campaign?.prospects ?? [];
  return {
    prepared: prospects.length,
    sent: prospects.filter((prospect) => prospect.send === "sent").length,
    failed: prospects.filter((prospect) => prospect.send === "failed").length,
    skipped: prospects.filter((prospect) => prospect.review === "skipped").length,
    invalid: prospects.filter((prospect) => prospect.review === "invalid" || prospect.validation.status === "invalid").length,
    unverified: prospects.filter((prospect) => prospect.validation.status === "unverified").length,
    pending: prospects.filter((prospect) => prospect.review === "pending").length,
    approved: prospects.filter((prospect) => prospect.review === "approved").length,
    unknown: prospects.filter((prospect) => prospect.send === "unknown").length,
  };
}

export function historyEntry(campaign: Campaign, at = Date.now()): CampaignSummary {
  return {
    id: campaign.id,
    at,
    sourceLabel: campaign.sourceLabel,
    templateId: campaign.templateId,
    templateName: campaign.templateName ?? "",
    ...summarize(campaign),
  };
}
