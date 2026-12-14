import assert from "node:assert/strict";
import test from "node:test";
import { copyQuietColumns } from "../src/lib/campaign.ts";
import { suggestMappings, withTrackedColumns } from "../src/lib/mapping.ts";
import { templateRate, templateReport } from "../src/lib/template-stats.ts";
import type { SheetData } from "../src/lib/types.ts";

test("maps Template, adds it once, and ignores later template writes", () => {
  const headers = ["Email", "Status", "Template"];
  const rows = [["maya@northstar.example", "to contact", ""]];
  const mappings = suggestMappings(headers, rows);
  assert.equal(mappings.find((item) => item.column === "Template")?.field, "template");
  const tracked = withTrackedColumns({ headers, rows }, mappings);
  assert.deepEqual(tracked.added, ["First contacted"]);
  const baselineHeaders = ["Email", "Status", "First contacted", "Template"];
  const baselineRows = [["maya@northstar.example", "to contact", "", ""]];
  const trackedMappings = withTrackedColumns({ headers: ["Email", "Status"], rows: [["maya@northstar.example", "to contact"]] }, suggestMappings(["Email", "Status"], [["maya@northstar.example", "to contact"]])).mappings;
  const sheet: SheetData = {
    spreadsheetId: "s",
    title: "CRM",
    sheetTitle: "Feuille 1",
    headers: baselineHeaders,
    rows: baselineRows,
    mode: "live",
  };
  const changed = copyQuietColumns(sheet, trackedMappings, baselineHeaders, [["maya@northstar.example", "Sent", "2026-12-14", "Short introduction"]]);
  assert.equal(changed.rows[0]?.[1], "Sent");
  assert.equal(changed.rows[0]?.[3], "Short introduction");
  assert.equal(copyQuietColumns(changed, trackedMappings, baselineHeaders, changed.rows), changed);
});

test("compares later outcomes by the template written at send time", () => {
  const headers = ["Email", "Status", "Template"];
  const rows = [
    ["maya@northstar.example", "To Contact", ""],
    ["ada@pico.example", "Replied", "Short introduction"],
    ["sam@lumen.example", "Booked", "Short introduction"],
    ["no@quiet.example", "Not Interested", "Short follow-up"],
    ["old@quiet.example", "Sent", ""],
    ["wait@quiet.example", "Sent", "Short follow-up"],
  ];
  const mappings = suggestMappings(headers, rows);
  const report = templateReport(headers, rows, mappings);
  const intro = report.templates.find((item) => item.name === "Short introduction");
  const follow = report.templates.find((item) => item.name === "Short follow-up");
  assert.equal(intro?.contacted, 2);
  assert.equal(intro?.replied, 2);
  assert.equal(intro?.booked, 1);
  assert.equal(follow?.contacted, 2);
  assert.equal(follow?.replied, 0);
  assert.equal(follow?.declined, 1);
  assert.equal(follow?.waiting, 1);
  assert.equal(report.templates[0]?.name, "Short introduction");
  assert.equal(report.unrecorded?.contacted, 1);
  assert.equal(templateRate(1, 2), "50%");
});
