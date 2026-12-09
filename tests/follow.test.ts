import assert from "node:assert/strict";
import test from "node:test";
import { createdStamp, followUpKey, groupHotLeads } from "../src/lib/follow.ts";
import { suggestMappings } from "../src/lib/mapping.ts";
import type { Mapping } from "../src/lib/types.ts";

test("recognizes the follow-up statuses and ignores the rest", () => {
  assert.equal(followUpKey("Replied"), "replied");
  assert.equal(followUpKey("Follow-Up 1"), "follow up 1");
  assert.equal(followUpKey("follow_up 2"), "follow up 2");
  assert.equal(followUpKey("In discussion"), "in discussion");
  assert.equal(followUpKey("Booked"), "booked");
  assert.equal(followUpKey("Proposal sent"), "proposal sent");
  assert.equal(followUpKey("to contact"), null);
  assert.equal(followUpKey("Follow-Up"), null);
  assert.equal(followUpKey("Sent"), null);
});

test("reads a created date without imposing a display format", () => {
  assert.equal(createdStamp("2026-01-15"), Date.UTC(2026, 0, 15));
  assert.equal(createdStamp("09/12/2026"), Date.UTC(2026, 11, 9));
  assert.equal(createdStamp("01/13/2026"), Date.UTC(2026, 0, 13));
  assert.equal(createdStamp("9 déc. 2026"), Date.UTC(2026, 11, 9));
  assert.equal(createdStamp("December 9, 2026"), Date.UTC(2026, 11, 9));
  assert.equal(createdStamp(""), null);
  assert.equal(createdStamp("soon"), null);
});

test("groups hot leads by status and ranks each group by created date", () => {
  const headers = ["App Name", "Contact", "Email", "Status", "Created date", "Estimated MRR"];
  const rows = [
    ["Sylvi", "Maya", "maya@sylvi.app", "Replied", "2026-06-01", "$12K"],
    ["Muzza", "Ali", "ali@muzza.app", "Replied", "2026-01-02", ""],
    ["Harbor", "Ada", "ada@harbor.app", "to contact", "2026-01-01", ""],
    ["Orbit", "Sam", "sam@orbit.app", "Follow up 1", "", "$5K"],
    ["Lumen", "Hannah", "hannah@lumen.app", "Booked", "09/03/2026", ""],
    ["Pico", "Ada", "ada@pico.app", "Proposal sent", "2026-02-01", ""],
    ["Kindred", "Jon", "jon@kindred.app", "In discussion", "2026-04-04", ""],
    ["Paper", "Jonah", "jonah@paper.app", "Follow up 2", "2025-12-01", ""],
  ];
  const mappings = suggestMappings(headers, rows);
  assert.equal(mappings.find((item) => item.column === "Created date")?.field, "created");
  const { groups, usesCreatedDate } = groupHotLeads({ headers, rows, mappings });
  assert.equal(usesCreatedDate, true);
  assert.deepEqual(groups.map((group) => group.label), ["Replied", "Follow up 1", "Follow up 2", "In discussion", "Booked", "Proposal sent"]);
  assert.deepEqual(groups[0]?.leads.map((lead) => lead.title), ["Muzza", "Sylvi"]);
  assert.equal(groups[0]?.leads[1]?.created, "2026-06-01");
  assert.equal(groups[0]?.leads[1]?.mrr, "MRR $12K");
  assert.equal(groups[1]?.leads[0]?.created, "");
  assert.equal(groups.find((group) => group.key === "booked")?.leads[0]?.title, "Lumen");
  const replied = groups[0]?.leads ?? [];
  assert.ok((replied[0]?.createdAt ?? 0) < (replied[1]?.createdAt ?? 0));
});

test("a live status moves a lead into the follow-up group", () => {
  const headers = ["Email", "Status", "Created"];
  const rows = [["maya@sylvi.app", "to contact", "2026-03-01"]];
  const mappings: Mapping[] = [
    { column: "Email", field: "email", customKey: "email", confidence: 1, ambiguous: false, manual: true, reason: "", samples: [] },
    { column: "Status", field: "status", customKey: "status", confidence: 1, ambiguous: false, manual: true, reason: "", samples: [] },
    { column: "Created", field: "custom", customKey: "created", confidence: 0.3, ambiguous: false, manual: false, reason: "", samples: [] },
  ];
  const { groups, usesCreatedDate } = groupHotLeads({
    headers,
    rows,
    mappings,
    prospects: [{ rowIndex: 1, fields: { status: "In discussion", email: "maya@sylvi.app" } }],
  });
  assert.equal(usesCreatedDate, true);
  assert.equal(groups[0]?.label, "In discussion");
  assert.equal(groups[0]?.leads[0]?.created, "2026-03-01");
});
