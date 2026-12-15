import assert from "node:assert/strict";
import test from "node:test";
import { buildRawMessage } from "../src/lib/mime.ts";
import { a1GridCell, classifyGmailFailure, columnLetter, decodeRfc2047, draftText, htmlToText, parseRetryAfter, parseSheetUrl, sheetLine, statusRange } from "../src/lib/google.ts";
import { batchProgress, planSend, reduceQueue, remainingRunMs, type QueueEvent } from "../src/lib/queue.ts";
import { sampleLookup, validateEmail, type DnsAnswer } from "../src/lib/validate-email.ts";
import { emptyQueue } from "../src/lib/storage.ts";
import { DEFAULT_SETTINGS } from "../src/lib/style.ts";
import type { PreparedProspect, QueueSnapshot } from "../src/lib/types.ts";

const NOW = Date.parse("2026-04-02T12:00:00.000Z");

function prospect(patch: Partial<PreparedProspect>): PreparedProspect {
  const { fields, ...rest } = patch;
  return {
    id: "row-1",
    rowIndex: 1,
    to: "maya@northstar.example",
    subject: "Hello",
    body: "Hi Maya,\n\nIf you would rather I not write again, reply and I will remove you.",
    edited: false,
    validation: { status: "valid", reason: "" },
    suppressed: false,
    review: "approved",
    send: "idle",
    retryable: false,
    attempts: 0,
    gmailMessageId: "",
    messageHeaderId: "campaign.row-1@outreach.mobilegems",
    error: "",
    errorClass: "",
    warnings: [],
    ...rest,
    fields: { status: "to contact", ...fields },
  };
}

function snapshot(prospects: PreparedProspect[], patch: Partial<QueueSnapshot> = {}): QueueSnapshot {
  return {
    settings: { ...DEFAULT_SETTINGS },
    suppression: [],
    queue: emptyQueue(),
    campaign: { id: "campaign", createdAt: NOW, templateId: "intro", sourceLabel: "Sample", mode: "sample", prospects },
    ...patch,
  };
}

function run(state: QueueSnapshot, events: QueueEvent[]): QueueSnapshot {
  return events.reduce(reduceQueue, state);
}

test("validation distinguishes syntax, missing domains, and unverified mailboxes", async () => {
  const lookup = async (domain: string): Promise<DnsAnswer> => {
    if (domain === "missing.example") return { nxdomain: true, mx: false, address: false };
    if (domain === "nomx.example") return { nxdomain: false, mx: false, address: true };
    if (domain === "down.example") return { nxdomain: false, mx: false, address: false, error: "timeout" };
    return { nxdomain: false, mx: true, address: true };
  };
  assert.equal((await validateEmail("sam-at-orbit.example", lookup)).status, "invalid");
  assert.equal((await validateEmail("maya@missing.example", lookup)).status, "invalid");
  assert.equal((await validateEmail("ada@nomx.example", lookup)).status, "unverified");
  assert.equal((await validateEmail("ada@down.example", lookup)).status, "unverified");
  assert.equal((await validateEmail("maya@northstar.example", lookup)).status, "valid");
  assert.equal((await validateEmail("nope@domain.invalid", lookup)).status, "invalid");
  assert.equal((await validateEmail("optout@example.com", async (domain) => sampleLookup(domain))).status, "valid");
  assert.equal((await validateEmail("ada@mailbox-unknown.example", async (domain) => sampleLookup(domain))).status, "unverified");
});

test("a second start does not queue the same prospect twice", () => {
  const started = reduceQueue(snapshot([prospect({})]), { type: "start", now: NOW });
  const again = reduceQueue(started, { type: "start", now: NOW + 10 });
  assert.equal(again, started);
  assert.equal(again.campaign?.prospects.filter((item) => item.send === "queued").length, 1);
});

test("the send estimate counts the waits between messages in this run", () => {
  const settings = { ...DEFAULT_SETTINGS, intervalSeconds: 45, jitterSeconds: 10, dailyLimit: 2 };
  const one = planSend(snapshot([prospect({})], { settings }), NOW);
  assert.equal(one.willSend, 1);
  assert.equal(one.estimatedMs, 0);
  const two = planSend(
    snapshot(
      [
        prospect({ id: "a", rowIndex: 1 }),
        prospect({ id: "b", rowIndex: 2, to: "ada@pico.example" }),
        prospect({ id: "c", rowIndex: 3, to: "lee@pico.example" }),
      ],
      { settings },
    ),
    NOW,
  );
  assert.equal(two.willSend, 2);
  assert.equal(two.heldByLimit, 1);
  assert.equal(two.estimatedMs, 50_000);
  assert.equal(
    remainingRunMs({ queued: 2, sending: false, nextSendAt: NOW + 20_000, now: NOW, intervalSeconds: 45, jitterSeconds: 10 }),
    70_000,
  );
  assert.equal(
    remainingRunMs({ queued: 2, sending: true, nextSendAt: NOW, now: NOW, intervalSeconds: 45, jitterSeconds: 10 }),
    100_000,
  );
  assert.equal(sheetLine(0, 1), 2);
  assert.equal(sheetLine(2, 1), 4);
});

test("a row that is not marked to contact is not queued", () => {
  const state = snapshot([
    prospect({ id: "ready" }),
    prospect({ id: "already", fields: { status: "sent" } }),
    prospect({ id: "blank", fields: { status: "" } }),
    prospect({ id: "replied", fields: { status: "Replied" } }),
  ]);
  const started = reduceQueue(state, { type: "start", now: NOW });
  const queued = started.campaign?.prospects.filter((item) => item.send === "queued").map((item) => item.id);
  assert.deepEqual(queued, ["ready"]);
});

test("invalid, suppressed, and unverified addresses stay out of a valid-only queue", () => {
  const state = snapshot([
    prospect({ id: "ok", to: "maya@northstar.example" }),
    prospect({ id: "bad", to: "broken", validation: { status: "invalid", reason: "malformed" } }),
    prospect({ id: "unknown-box", to: "ada@nomx.example", validation: { status: "unverified", reason: "no mx" } }),
    prospect({ id: "optout", to: "optout@example.com", suppressed: true }),
    prospect({ id: "sent", to: "old@northstar.example", send: "sent", gmailMessageId: "abc" }),
  ]);
  const plan = planSend(state, NOW);
  assert.equal(plan.willSend, 1);
  assert.equal(plan.invalidExcluded, 1);
  assert.equal(plan.unverified, 1);
  const started = reduceQueue(state, { type: "start", now: NOW });
  const queued = started.campaign?.prospects.filter((item) => item.send === "queued").map((item) => item.id);
  assert.deepEqual(queued, ["ok"]);
});

test("sent messages are not sent again after a restart", () => {
  const started = reduceQueue(snapshot([prospect({ send: "sent", gmailMessageId: "m1" })]), { type: "start", now: NOW });
  assert.equal(started.queue.running, false);
  assert.equal(started.campaign?.prospects[0]?.send, "sent");
});

test("temporary failures back off and permanent failures do not retry", () => {
  let state = run(snapshot([prospect({})]), [
    { type: "start", now: NOW },
    { type: "tick", now: NOW },
  ]);
  assert.equal(state.campaign?.prospects[0]?.send, "sending");
  state = reduceQueue(state, { type: "failed", id: "row-1", errorClass: "temporary", message: "Mailbox busy", now: NOW + 5 });
  assert.equal(state.campaign?.prospects[0]?.send, "queued");
  assert.ok(state.queue.nextSendAt > NOW + 5);

  state = reduceQueue(state, { type: "tick", now: state.queue.nextSendAt });
  state = reduceQueue(state, { type: "failed", id: "row-1", errorClass: "invalid_recipient", message: "Invalid recipient", now: state.queue.nextSendAt + 1 });
  assert.equal(state.campaign?.prospects[0]?.send, "failed");
  assert.equal(state.campaign?.prospects[0]?.retryable, false);
  const retried = reduceQueue(state, { type: "retry-failed", now: NOW + 1000 });
  assert.equal(retried.campaign?.prospects[0]?.send, "failed");
});

test("an unknown outcome pauses the queue until Sent is checked", () => {
  let state = run(snapshot([prospect({ id: "a" }), prospect({ id: "b", rowIndex: 2, to: "jon@kindred.example" })]), [
    { type: "start", now: NOW },
    { type: "tick", now: NOW },
  ]);
  state = reduceQueue(state, { type: "unknown", id: "a", message: "The request ended without a message id.", now: NOW + 20 });
  assert.equal(state.queue.paused, true);
  assert.equal(state.campaign?.prospects.find((item) => item.id === "b")?.send, "queued");
  const resumed = reduceQueue(state, { type: "resume", now: NOW + 30 });
  assert.equal(resumed.queue.paused, true);
  const absent = reduceQueue(state, { type: "resolved-absent", id: "a", now: NOW + 40 });
  assert.equal(absent.queue.running, false);
  assert.equal(absent.campaign?.prospects.find((item) => item.id === "a")?.send, "idle");
  const found = reduceQueue(state, { type: "resolved-sent", id: "a", gmailId: "existing", now: NOW + 40 });
  assert.equal(found.campaign?.prospects.find((item) => item.id === "a")?.send, "sent");
  assert.equal(found.campaign?.prospects.find((item) => item.id === "a")?.gmailMessageId, "existing");
});

test("authentication failure pauses without burning the attempt", () => {
  let state = run(snapshot([prospect({})]), [
    { type: "start", now: NOW },
    { type: "tick", now: NOW },
  ]);
  state = reduceQueue(state, { type: "failed", id: "row-1", errorClass: "auth", message: "401", now: NOW + 5 });
  assert.equal(state.queue.paused, true);
  assert.equal(state.campaign?.prospects[0]?.send, "queued");
  assert.equal(state.campaign?.prospects[0]?.attempts, 0);
});

test("the daily limit holds extra approved mail", () => {
  const prospects = [1, 2, 3].map((row) => prospect({ id: `row-${row}`, rowIndex: row, to: `p${row}@northstar.example` }));
  const state = snapshot(prospects, { settings: { ...DEFAULT_SETTINGS, dailyLimit: 2 } });
  const started = reduceQueue(state, { type: "start", now: NOW });
  assert.equal(started.campaign?.prospects.filter((item) => item.send === "queued").length, 2);
  assert.match(started.queue.log.at(-1)?.message ?? "", /daily limit/);
});

test("the send screen can read how far this run has gone", () => {
  const prospects = [1, 2].map((row) => prospect({ id: `row-${row}`, rowIndex: row, to: `p${row}@northstar.example` }));
  let state = reduceQueue(snapshot(prospects), { type: "start", now: NOW });
  assert.equal(state.queue.batchTotal, 2);
  assert.equal(batchProgress(state.queue).percent, 0);
  state = reduceQueue(state, { type: "tick", now: NOW });
  const sending = state.campaign?.prospects.find((item) => item.send === "sending");
  assert.ok(sending);
  state = reduceQueue(state, { type: "sent", id: sending.id, gmailId: "m1", now: NOW + 1, random: () => 0 });
  assert.equal(state.queue.batchSent, 1);
  assert.equal(state.campaign?.prospects.find((item) => item.id === sending.id)?.fields.status, "Sent");
  assert.equal(batchProgress(state.queue).percent, 50);
});

test("sheet urls, retry delays, and gmail errors are classified", () => {
  assert.deepEqual(parseSheetUrl("https://docs.google.com/spreadsheets/d/abc-123_XYZ/edit#gid=7"), {
    spreadsheetId: "abc-123_XYZ",
    gid: "7",
  });
  assert.equal(parseSheetUrl("https://example.com"), null);
  assert.equal(parseRetryAfter("12"), 12000);
  assert.equal(classifyGmailFailure(401, ""), "auth");
  assert.equal(classifyGmailFailure(403, "quota exceeded"), "rate_limit");
  assert.equal(classifyGmailFailure(403, "insufficient permissions"), "permission");
  assert.equal(classifyGmailFailure(429, ""), "rate_limit");
  assert.equal(classifyGmailFailure(503, ""), "temporary");
  assert.equal(classifyGmailFailure(400, "Invalid To header"), "invalid_recipient");
  assert.equal(columnLetter(0), "A");
  assert.equal(columnLetter(25), "Z");
  assert.equal(columnLetter(26), "AA");
  assert.equal(statusRange("Prospects", 0, 3, 1), "'Prospects'!D2");
  assert.deepEqual(a1GridCell("'Feuille 1'!O360"), { row: 359, column: 14 });
});

test("a gmail draft prefers plain text and decodes the subject", () => {
  assert.equal(decodeRfc2047("=?UTF-8?B?SGk=?="), "Hi");
  assert.equal(decodeRfc2047("=?UTF-8?Q?Hi_Maya?="), "Hi Maya");
  const plain = btoa("Hi Maya,\n\nHello.").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  const html = btoa("<p>Hi Maya,</p><p>HTML only</p>").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  assert.match(draftText({ mimeType: "multipart/alternative", parts: [{ mimeType: "text/plain", body: { data: plain } }, { mimeType: "text/html", body: { data: html } }] }), /^Hi Maya,/);
  assert.equal(htmlToText("<p>Hello<br>there</p>"), "Hello\nthere");
  assert.equal(htmlToText("<div>Hello<br></div><div>World<br></div>"), "Hello\nWorld");
  assert.equal(htmlToText("<div>Hello</div><div><br></div><div>World</div>"), "Hello\n\nWorld");
  assert.equal(htmlToText('Hello ata-pm-slice="1 1 ["there'), "Hello there");
  assert.equal(htmlToText('ata-pm-slice="1 1 ["Hi Maya,'), "Hi Maya,");
  assert.equal(htmlToText('<p data-pm-slice="1 1 []">Hi Maya,</p>'), "Hi Maya,");
  assert.match(draftText({ mimeType: "text/html", body: { data: html } }), /HTML only/);
});

test("the raw message carries a stable id and does not contain a token", () => {
  const raw = buildRawMessage({
    to: "maya@northstar.example",
    subject: "A note",
    body: "Hi Maya,",
    messageId: "campaign.row-1@outreach.mobilegems",
    campaignKey: "campaign:row-1",
  });
  const decoded = Buffer.from(raw.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  assert.match(decoded, /Message-ID: <campaign\.row-1@outreach\.mobilegems>/);
  assert.match(decoded, /X-MobileGems-Key: campaign:row-1/);
  assert.doesNotMatch(decoded, /access_token|refresh_token|client_secret|From: .*Moi/i);
  const named = buildRawMessage({
    to: "maya@northstar.example",
    subject: "A note",
    body: "Hi Maya,",
    messageId: "campaign.row-1@outreach.mobilegems",
    campaignKey: "campaign:row-1",
    fromName: "Hugo Blanchart",
    fromEmail: "hugo@helixgrowth.example",
    signatureHtml: `<div><font face="Georgia, serif">Hugo</font><br><img src="https://lh3.googleusercontent.com/a/logo.png"></div>`,
  });
  const withName = Buffer.from(named.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  assert.match(withName, /From: "Hugo Blanchart" <hugo@helixgrowth\.example>/);
  assert.match(withName, /multipart\/alternative/);
  assert.match(withName, /lh3\.googleusercontent\.com\/a\/logo\.png/);
  assert.doesNotMatch(withName, /\bMoi\b/);
  const spaced = buildRawMessage({
    to: "maya@northstar.example",
    subject: "A note",
    body: "Hi Maya,\n\nHello.\nNext line.",
    messageId: "campaign.row-1@outreach.mobilegems",
    campaignKey: "campaign:row-1",
    signatureHtml: "<div>Hugo<br></div>",
  });
  const spacedHtml = Buffer.from(spaced.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  assert.match(spacedHtml, /Hi Maya,<br><br>Hello\.<br>Next line\./);
  assert.doesNotMatch(spacedHtml, /<p[\s>]/i);
  const blocks = buildRawMessage({
    to: "maya@northstar.example",
    subject: "A note",
    body: "<div>Hi Maya,<br></div><div><br></div><div>Hello.<br></div>",
    messageId: "campaign.row-1@outreach.mobilegems",
    campaignKey: "campaign:row-1",
  });
  const blockHtml = Buffer.from(blocks.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  assert.match(blockHtml, /<div style="margin:0;padding:0">Hi Maya,<\/div><div style="margin:0;padding:0"><br><\/div><div style="margin:0;padding:0">Hello\.<\/div>/);
});
