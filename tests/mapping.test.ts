import assert from "node:assert/strict";
import test from "node:test";
import { fieldsFromRow, prospectStatusA1, writeLocalStatus } from "../src/lib/campaign.ts";
import { applySavedMapping, assignField, emailGate, extractTable, findSavedMapping, suggestMappings } from "../src/lib/mapping.ts";
import { AWKWARD_SAMPLE, STANDARD_SAMPLE } from "../src/lib/sample.ts";
import type { SavedMapping } from "../src/lib/types.ts";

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
    "'O''Brien'!G4",
  );
  const next = writeLocalStatus(sheet, [status], 2, "Approved");
  assert.equal(next.rows[1]?.at(-1), "Approved");
  assert.equal(next.rows[0]?.at(-1), "Keep");
  assert.equal(next.rows[2]?.at(-1), "Keep");
});
