import assert from "node:assert/strict";
import test from "node:test";
import { applyLiveStatuses, fieldsFromRow, matchesReviewQuery, prospectStatusA1, refreshWriteTargets, sheetDateLabel, sheetDateSerial, syncPreparedRows, writeLocalColumn, writeLocalStatus } from "../src/lib/campaign.ts";
import { appStoreTrackerLink, applySavedMapping, assignField, captureBaseline, claimFirstContacted, dateGate, describeSheetChanges, diffSheet, emailGate, extractTable, findSavedMapping, holdMappedFields, isToContact, keepColumnMappings, normalizeEmail, reviewSheetChanges, suggestMappings, withTrackedColumns } from "../src/lib/mapping.ts";
import { AWKWARD_SAMPLE, STANDARD_SAMPLE } from "../src/lib/sample.ts";
import type { PreparedProspect, SavedMapping } from "../src/lib/types.ts";

test("maps a conventional sheet without depending on column order", () => {
  const headers = ["Industry", "App URL", "Website", "Email", "Contact", "Company"];
  const rows = STANDARD_SAMPLE.rows.map((row) => [row[5], row[4], row[3], row[2], row[1], row[0]]);
  const mappings = suggestMappings(headers, rows);
  const field = (column: string) => mappings.find((item) => item.column === column)?.field;
  assert.equal(field("Company"), "company_name");
  assert.equal(field("Contact"), "full_name");
  assert.equal(field("Email"), "email");
  assert.equal(field("Website"), "website");
  assert.equal(field("App URL"), "app_store_url");
  assert.equal(field("Industry"), "industry");
  assert.equal(emailGate(mappings).ok, true);
});

test("keeps an exact Company header confident when the names look like people", () => {
  const mappings = suggestMappings(STANDARD_SAMPLE.headers, STANDARD_SAMPLE.rows);
  const company = mappings.find((item) => item.column === "Company");
  assert.equal(company?.field, "company_name");
  assert.equal(company?.ambiguous, false);
  assert.ok((company?.confidence ?? 0) >= 0.85);
});

test("files mixed store links on the store each URL opens", () => {
  const mappings = suggestMappings(STANDARD_SAMPLE.headers, STANDARD_SAMPLE.rows);
  const apple = fieldsFromRow(STANDARD_SAMPLE.headers, STANDARD_SAMPLE.rows[0], mappings);
  const play = fieldsFromRow(STANDARD_SAMPLE.headers, STANDARD_SAMPLE.rows[1], mappings);
  assert.match(apple.app_store_url ?? "", /apps\.apple\.com/);
  assert.equal(play.app_store_url ?? "", "");
  assert.match(play.play_store_url ?? "", /play\.google\.com/);
  assert.match(mappings.find((item) => item.column === "App URL")?.reason ?? "", /mixes App Store and Google Play/);
});

test("maps awkward headers and keeps a bare Name column uncertain", () => {
  const mappings = suggestMappings(AWKWARD_SAMPLE.headers, AWKWARD_SAMPLE.rows);
  const byColumn = Object.fromEntries(mappings.map((item) => [item.column, item]));
  assert.equal(byColumn["Email Address"].field, "email");
  assert.equal(byColumn["App Name"].field, "app_name");
  assert.equal(byColumn["Website URL"].field, "website");
  assert.equal(byColumn["First Name"].field, "first_name");
  assert.equal(byColumn.Category.field, "industry");
  assert.equal(byColumn.Name.ambiguous, true);
  assert.ok(byColumn.Name.confidence <= 0.58);
  assert.equal(emailGate(mappings).ok, true);
});

test("does not treat a Name column of email addresses as a confident email mapping", () => {
  const mappings = suggestMappings(
    ["Name"],
    [["maya@northstar.example"], ["hello@northstar.example"], ["ada@pico.example"]],
  );
  assert.equal(mappings[0]?.field, "email");
  assert.equal(mappings[0]?.ambiguous, true);
  assert.equal(emailGate(mappings).ok, false);
  const confirmed = assignField(mappings, "Name", "email");
  assert.equal(emailGate(confirmed).ok, true);
});

test("manual assignment moves a field off the previous column", () => {
  const mappings = suggestMappings(STANDARD_SAMPLE.headers, STANDARD_SAMPLE.rows);
  const next = assignField(mappings, "Company", "email");
  assert.equal(next.find((item) => item.column === "Company")?.field, "email");
  assert.equal(next.find((item) => item.column === "Email")?.field, "custom");
});

test("restores a saved mapping when the same headers return", () => {
  const mappings = suggestMappings(STANDARD_SAMPLE.headers, STANDARD_SAMPLE.rows);
  const saved: SavedMapping = {
    id: "saved",
    name: "Prospects",
    headers: [...STANDARD_SAMPLE.headers].reverse(),
    assignments: mappings.map((item) => ({ column: item.column, field: item.field, customKey: item.customKey })),
    createdAt: 1,
  };
  const found = findSavedMapping([saved], [...STANDARD_SAMPLE.headers]);
  assert.ok(found);
  const changed = assignField(mappings, "Contact", "ignore");
  const applied = applySavedMapping(changed, found!);
  assert.equal(applied.find((item) => item.column === "Contact")?.field, "full_name");
  assert.equal(applied.find((item) => item.column === "Contact")?.manual, true);
});

test("finds the header row under a short preamble", () => {
  const table = extractTable([
    ["Exported for review"],
    [],
    ["Company", "Email"],
    ["Northstar", "maya@northstar.example"],
  ]);
  assert.deepEqual(table.headers, ["Company", "Email"]);
  assert.deepEqual(table.rows, [["Northstar", "maya@northstar.example"]]);
  assert.equal(table.headerRow, 2);
});

test("maps Statut and État to outreach status", () => {
  const french = suggestMappings(
    ["Email", "Statut"],
    [["maya@northstar.example", "Pending"], ["ada@pico.example", "Sent"]],
  );
  assert.equal(french.find((item) => item.column === "Statut")?.field, "status");
  const accent = suggestMappings(
    ["Email", "État"],
    [["maya@northstar.example", "Approved"], ["ada@pico.example", "Skipped"]],
  );
  assert.equal(accent.find((item) => item.column === "État")?.field, "status");
});

test("addresses the status cell under the real header row and writes only that row", () => {
  const sheet = {
    ...STANDARD_SAMPLE,
    headers: [...STANDARD_SAMPLE.headers, "Statut"],
    rows: STANDARD_SAMPLE.rows.map((row) => [...row, "Keep"]),
    headerRow: 2,
  };
  const status = {
    column: "Statut",
    field: "status" as const,
    customKey: "status",
    confidence: 1,
    ambiguous: false,
    manual: true,
    reason: "",
    samples: [],
  };
  assert.equal(
    prospectStatusA1({ headers: sheet.headers, mappings: [status], sheetTitle: "O'Brien", headerRow: 2, rowIndex: 1 }),
    "'O''Brien'!I4",
  );
  const next = writeLocalStatus(sheet, [status], 2, "Approved");
  assert.equal(next.rows[1]?.at(-1), "Approved");
  assert.equal(next.rows[0]?.at(-1), "Keep");
  assert.equal(next.rows[2]?.at(-1), "Keep");
});

test("normalizes a display-name email and recognizes to-contact status", () => {
  assert.equal(normalizeEmail("Maya Ellison <Maya@Northstar.Example>"), "maya@northstar.example");
  assert.equal(normalizeEmail("  MAYA@NORTHSTAR.EXAMPLE "), "maya@northstar.example");
  assert.equal(isToContact("To Contact"), true);
  assert.equal(isToContact("à contacter"), true);
  assert.equal(isToContact("a_contacter"), true);
  assert.equal(isToContact("To Discuss"), true);
  assert.equal(isToContact("à discuter"), true);
  assert.equal(isToContact("sent"), false);
  assert.equal(isToContact("Sent"), false);
  assert.equal(isToContact(""), false);
  const mappings = suggestMappings(["Email", "Status"], [["Maya <maya@northstar.example>", "to contact"]]);
  const fields = fieldsFromRow(["Email", "Status"], ["Maya <maya@northstar.example>", "to contact"], mappings);
  assert.equal(fields.email, "maya@northstar.example");
  assert.equal(fields.status, "to contact");
});

test("maps a last-contacted date and adds missing tracking columns without overwriting status", () => {
  const dated = suggestMappings(
    ["Email", "Last contacted"],
    [["maya@northstar.example", "2026-04-02"]],
  );
  assert.equal(dated.find((item) => item.column === "Last contacted")?.field, "last_contacted");
  const added = withTrackedColumns(
    { headers: ["Email"], rows: [["maya@northstar.example"]] },
    suggestMappings(["Email"], [["maya@northstar.example"]]),
  );
  assert.deepEqual(added.added, ["Status", "First contacted", "Template"]);
  assert.equal(added.rows[0]?.at(-2), "");
  const kept = withTrackedColumns(
    { headers: ["Email", "Status"], rows: [["maya@northstar.example", "to contact"]] },
    suggestMappings(["Email", "Status"], [["maya@northstar.example", "to contact"]]),
  );
  assert.deepEqual(kept.added, ["First contacted", "Template"]);
  assert.equal(kept.rows[0]?.[1], "to contact");
});

test("maps an estimated MRR column and keeps the cell text", () => {
  const mappings = suggestMappings(
    ["Email", "Estimated MRR", "App"],
    [["maya@northstar.example", "<$5K", "Sylvi"]],
  );
  assert.equal(mappings.find((item) => item.column === "Estimated MRR")?.field, "estimated_mrr");
  const fields = fieldsFromRow(["Email", "Estimated MRR", "App"], ["maya@northstar.example", "<$5K", "Sylvi"], mappings);
  assert.equal(fields.estimated_mrr, "<$5K");
  assert.equal(fields.email, "maya@northstar.example");
  const shorthand = suggestMappings(["Est. MRR"], [["$12.4K"]]);
  assert.equal(shorthand[0]?.field, "estimated_mrr");
  const plain = suggestMappings(["Notes"], [["12000"]]);
  assert.notEqual(plain[0]?.field, "estimated_mrr");
});

function lead(partial: Partial<PreparedProspect> & Pick<PreparedProspect, "id" | "to" | "rowIndex">): PreparedProspect {
  return {
    fields: { email: partial.to, status: "to contact" },
    subject: "Hello",
    body: "Body",
    edited: false,
    validation: { status: "valid", reason: "Kept" },
    suppressed: false,
    review: "pending",
    send: "idle",
    retryable: false,
    attempts: 0,
    gmailMessageId: "",
    messageHeaderId: "",
    error: "",
    errorClass: "",
    warnings: [],
    ...partial,
  };
}

test("a sheet refresh drops deleted leads and keeps the ones that remain", () => {
  const previous = [
    lead({ id: "row-1", to: "maya@northstar.example", rowIndex: 1, review: "approved", edited: true, body: "Custom note", templateId: "intro", templateName: "Short introduction" }),
    lead({ id: "row-2", to: "gone@northstar.example", rowIndex: 2 }),
    lead({ id: "row-3", to: "ada@pico.example", rowIndex: 3, review: "approved" }),
  ];
  const fresh = [
    lead({ id: "row-1", to: "maya@northstar.example", rowIndex: 1, body: "Regenerated", templateId: "followup", templateName: "Short follow-up", fields: { email: "maya@northstar.example", status: "to contact", estimated_mrr: "<$5K" } }),
    lead({ id: "row-2", to: "ada@pico.example", rowIndex: 2, body: "Regenerated" }),
    lead({ id: "row-3", to: "new@lumen.example", rowIndex: 3, body: "New lead", validation: { status: "unverified", reason: "" } }),
  ];
  const next = syncPreparedRows(previous, fresh, "camp");
  assert.equal(next.length, 3);
  assert.deepEqual(next.map((item) => item.to), ["maya@northstar.example", "ada@pico.example", "new@lumen.example"]);
  assert.equal(next[0]?.id, "row-1");
  assert.equal(next[0]?.review, "approved");
  assert.equal(next[0]?.body, "Custom note");
  assert.equal(next[0]?.templateName, "Short introduction");
  assert.equal(next[0]?.fields.estimated_mrr, "<$5K");
  assert.equal(next[1]?.id, "row-3");
  assert.equal(next[1]?.rowIndex, 2);
  assert.equal(next[1]?.review, "approved");
  assert.equal(next[2]?.body, "New lead");
  assert.notEqual(next[2]?.id, "row-3");
  assert.equal(new Set(next.map((item) => item.id)).size, 3);
});

test("a live status read updates the sheet status and keeps the message", () => {
  const headers = ["Email", "Contact", "App Name", "Status"];
  const mappings = suggestMappings(headers, [["maya@northstar.example", "Maya Ellison", "Sylvi", "To Contact"]]);
  const maya = lead({
    id: "row-1",
    to: "maya@northstar.example",
    rowIndex: 1,
    review: "approved",
    body: "Custom note",
    fields: { email: "maya@northstar.example", full_name: "Maya Ellison", app_name: "Sylvi", status: "To Contact" },
  });
  const next = applyLiveStatuses([maya], headers, [["maya@northstar.example", "Maya Ellison", "Sylvi", "Follow-Up"]], mappings);
  assert.equal(next[0]?.fields.status, "Follow-Up");
  assert.equal(next[0]?.review, "approved");
  assert.equal(next[0]?.body, "Custom note");
  assert.equal(applyLiveStatuses(next, headers, [["maya@northstar.example", "Maya Ellison", "Sylvi", "Follow-Up"]], mappings), next);
  assert.equal(matchesReviewQuery(maya, "sylvi"), true);
  assert.equal(matchesReviewQuery(maya, "MAYA@"), true);
  assert.equal(matchesReviewQuery(maya, "ellison"), true);
  assert.equal(matchesReviewQuery(maya, "nope"), false);
  assert.equal(matchesReviewQuery(maya, "  "), true);
});

test("a sheet refresh keeps the field chosen for an existing column", () => {
  const existing = suggestMappings(["Email", "Contact"], [["maya@northstar.example", "Maya Ellison"]]);
  const suggested = suggestMappings(["Email", "Contact", "App"], [["maya@northstar.example", "Maya Ellison", "Sylvi"]]);
  const kept = keepColumnMappings(existing, suggested);
  assert.equal(kept.find((item) => item.column === "Email")?.field, existing.find((item) => item.column === "Email")?.field);
  assert.equal(kept.find((item) => item.column === "Contact")?.field, "full_name");
  assert.equal(kept.find((item) => item.column === "App")?.field, "app_name");
});

test("turns an App Store name and id into an App Store Tracker link", () => {
  assert.equal(
    appStoreTrackerLink("https://apps.apple.com/us/app/northstar-focus/id6754189283?uo=4"),
    "https://www.appstoretracker.com/app/northstar-focus-6754189283",
  );
  assert.equal(
    appStoreTrackerLink("https://apps.apple.com/us/app/sylvi-language-penpals/id6478706305"),
    "https://www.appstoretracker.com/app/sylvi-language-penpals-6478706305",
  );
  assert.equal(appStoreTrackerLink("https://apps.apple.com/app/id6754189283"), "https://www.appstoretracker.com/app/6754189283");
  assert.equal(
    appStoreTrackerLink("https://apps.apple.com/us/app/id6743547737", "PowNap"),
    "https://www.appstoretracker.com/app/pownap-6743547737",
  );
  assert.equal(
    appStoreTrackerLink("https://apps.apple.com/us/app/pownap/id6743547737?uo=4", "Something Else"),
    "https://www.appstoretracker.com/app/pownap-6743547737",
  );
  assert.equal(appStoreTrackerLink("https://play.google.com/store/apps/details?id=app.northstar"), "");
});

test("maps First contacted and does not add a second date column", () => {
  const mappings = suggestMappings(["Email", "First contacted"], [["maya@northstar.example", ""]]);
  assert.equal(mappings.find((item) => item.column === "First contacted")?.field, "first_contacted");
  const tracked = withTrackedColumns({ headers: ["Email", "First contacted"], rows: [["maya@northstar.example", ""]] }, mappings);
  assert.deepEqual(tracked.added, ["Status", "Template"]);
});

test("an empty Last contacted column does not take the send date from First contacted", () => {
  const mappings = suggestMappings(
    ["Email", "First contacted", "Last contacted"],
    [["maya@northstar.example", "2026-04-02", ""]],
  );
  assert.equal(mappings.find((item) => item.column === "First contacted")?.field, "first_contacted");
  assert.equal(mappings.find((item) => item.column === "Last contacted")?.field, "last_contacted");
  assert.equal(dateGate(mappings).ok, true);
  const written = writeLocalColumn(
    { spreadsheetId: "s", title: "CRM", sheetTitle: "Feuille 1", headers: ["Email", "First contacted", "Last contacted"], rows: [["maya@northstar.example", "", ""]], mode: "live" },
    mappings,
    "first_contacted",
    1,
    "=DATE(2026,12,9)",
  );
  assert.equal(written.rows[0]?.[1], "=DATE(2026,12,9)");
  assert.equal(written.rows[0]?.[2], "");
});

test("asks for a choice when two First contacted columns both have dates", () => {
  const mappings = suggestMappings(
    ["Email", "First contacted", "Premier contact"],
    [["maya@northstar.example", "2026-04-02", "2026-05-01"]],
  );
  assert.equal(mappings.some((item) => item.field === "first_contacted"), false);
  assert.equal(dateGate(mappings).ok, false);
  const tracked = withTrackedColumns(
    { headers: ["Email", "First contacted", "Premier contact"], rows: [["maya@northstar.example", "2026-04-02", "2026-05-01"]] },
    mappings,
  );
  assert.deepEqual(tracked.added, ["Status", "Template"]);
});

test("keeps the send date on First contacted when Last contacted is inserted", () => {
  const headers = ["Email", "First contacted"];
  const rows = [["maya@northstar.example", "2026-04-02"]];
  const existing = suggestMappings(headers, rows);
  const nextHeaders = ["Email", "Last contacted", "First contacted"];
  const nextRows = [["maya@northstar.example", "", "2026-04-02"]];
  const held = holdMappedFields(existing, suggestMappings(nextHeaders, nextRows));
  assert.equal(held.find((item) => item.column === "First contacted")?.field, "first_contacted");
  assert.equal(held.find((item) => item.column === "Last contacted")?.field, "last_contacted");
  const sheet = {
    spreadsheetId: "sheet",
    title: "CRM",
    sheetTitle: "Feuille 1",
    headers: nextHeaders,
    rows: nextRows,
    mode: "live" as const,
  };
  const written = writeLocalColumn(sheet, held, "first_contacted", 1, "=DATE(2026,12,9)");
  assert.equal(written.rows[0]?.[1], "");
  assert.equal(written.rows[0]?.[2], "=DATE(2026,12,9)");
  const baseline = captureBaseline({ spreadsheetId: "sheet", sheetTitle: "Feuille 1", headers, rows }, existing);
  const changes = diffSheet(baseline, nextHeaders, nextRows);
  assert.equal(changes.some((item) => item.kind === "added" && item.column === "Last contacted"), true);
  assert.equal(changes.some((item) => item.kind === "data"), false);
  assert.match(describeSheetChanges(changes).join(" "), /Last contacted/);
});

test("a data change outside status and the send date asks for a mapping check", () => {
  const headers = ["Email", "Status", "First contacted"];
  const rows = [["maya@northstar.example", "to contact", "2026-04-02"]];
  const mappings = suggestMappings(headers, rows);
  const baseline = captureBaseline({ spreadsheetId: "s", sheetTitle: "t", headers, rows }, mappings);
  assert.deepEqual(diffSheet(baseline, headers, [["maya@northstar.example", "Sent", "2026-04-02"]]), []);
  assert.deepEqual(diffSheet(baseline, headers, [["maya@northstar.example", "to contact", "2026-05-01"]]), []);
  const emailChanged = diffSheet(baseline, headers, [["ada@northstar.example", "to contact", "2026-04-02"]]);
  assert.equal(emailChanged.some((item) => item.kind === "data" && item.column === "Email"), true);
  assert.deepEqual(diffSheet(baseline, headers, [...rows, ["ada@northstar.example", "to contact", ""]]), []);
  assert.deepEqual(reviewSheetChanges(baseline, { spreadsheetId: "s", sheetTitle: "t", headers, rows }, mappings), []);
  const separate = reviewSheetChanges(null, { spreadsheetId: "s", sheetTitle: "t", headers: ["Email", "First contacted", "Last contacted"], rows: [["maya@northstar.example", "2026-04-02", ""]] }, mappings);
  assert.equal(separate.some((item) => item.kind === "conflict"), false);
  const fresh = reviewSheetChanges(null, { spreadsheetId: "s", sheetTitle: "t", headers: ["Email", "First contacted", "Premier contact"], rows: [["maya@northstar.example", "2026-04-02", "2026-05-01"]] }, mappings);
  assert.equal(fresh.some((item) => item.kind === "conflict"), true);
});

test("an inserted column moves the send-date cell with its header", () => {
  const before = {
    spreadsheetId: "s",
    title: "CRM",
    sheetTitle: "Feuille 1",
    headers: ["Email", "First contacted"],
    rows: [["maya@northstar.example", "2026-04-02"]],
    mode: "live" as const,
    headerRow: 0,
  };
  const mappings = suggestMappings(before.headers, before.rows);
  const prospect = lead({ id: "row-1", to: "maya@northstar.example", rowIndex: 1, statusA1: "'Feuille 1'!A2", lastContactedA1: "'Feuille 1'!B2" });
  const nextSheet = { ...before, headers: ["Email", "Last contacted", "First contacted"] };
  const retargeted = refreshWriteTargets([prospect], nextSheet, holdMappedFields(mappings, suggestMappings(nextSheet.headers, [["maya@northstar.example", "", "2026-04-02"]])));
  assert.equal(retargeted[0]?.firstContactedA1, "'Feuille 1'!C2");
  assert.equal(retargeted[0]?.lastContactedA1, undefined);
  assert.equal(retargeted[0]?.statusA1, undefined);
  const moved = claimFirstContacted([
    { column: "Last contacted", field: "last_contacted", customKey: "last-contacted", confidence: 1, ambiguous: false, manual: true, reason: "Chosen by you.", samples: [] },
    { column: "First contacted", field: "custom", customKey: "first-contacted", confidence: 0.3, ambiguous: false, manual: false, reason: "No confident match.", samples: [] },
  ]);
  assert.equal(moved.find((item) => item.column === "First contacted")?.field, "first_contacted");
  assert.equal(moved.find((item) => item.column === "Last contacted")?.field, "last_contacted");
  assert.equal(sheetDateSerial(new Date(2026, 10, 16)), 46342);
  assert.equal(sheetDateSerial(new Date(2026, 11, 14)), 46370);
  assert.equal(sheetDateSerial(new Date(2026, 11, 9)), 46365);
  assert.equal(sheetDateLabel(new Date(2026, 11, 14)), "2026-12-14");
});
