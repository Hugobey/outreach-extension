import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeImportedTemplates } from "../src/import-templates.ts";

const REGULAR = "0aaff984-30e0-4ffc-be41-ed9a4538ce45";

const payload = {
  templateId: REGULAR,
  templates: [
    { id: "intro", name: "Short introduction", subject: "A note about {{app_label}}", body: "intro-body" },
    { id: "followup", name: "Short follow-up", subject: "Re: {{app_label}}", body: "follow-body" },
    { id: REGULAR, name: "Regular", subject: "Taking {{app_name}} to $100k+ MRR", body: "<p>Hi {{first_name}}!</p>" },
  ],
};

test("an empty web app receives the extension templates and selects Regular", () => {
  const next = mergeImportedTemplates(null, payload);
  assert.ok(next);
  assert.deepEqual(
    (next.templates as { id: string }[]).map((item) => item.id),
    ["intro", "followup", REGULAR],
  );
  assert.equal(next.templateId, REGULAR);
  assert.equal((next.templates as { name: string }[])[2].name, "Regular");
});

test("account, sheet, and queue stay put while Regular is added", () => {
  const campaign = { id: "camp", prospects: [{ id: "row-391" }] };
  const queue = { running: true, paused: true, batchTotal: 30, currentId: "row-391" };
  const sheet = { sheetTitle: "Main", rows: [["kept"]] };
  const saved = {
    account: { email: "hugo@helixgrowth.io" },
    settings: { senderName: "Hugo B", dailyLimit: 30 },
    templates: [
      { id: "intro", name: "Short introduction", subject: "old", body: "old-intro" },
      { id: "followup", name: "Short follow-up", subject: "old", body: "old-follow" },
    ],
    templateId: "intro",
    sheet,
    campaign,
    queue,
    step: "review",
  };
  const next = mergeImportedTemplates(saved, payload);
  assert.ok(next);
  assert.equal(next.account, saved.account);
  assert.equal(next.sheet, sheet);
  assert.equal(next.campaign, campaign);
  assert.equal(next.queue, queue);
  assert.equal(next.step, "review");
  assert.equal(next.settings, saved.settings);
  assert.equal(next.templateId, REGULAR);
  assert.equal((next.templates as { body: string }[])[0].body, "intro-body");
  assert.equal((next.templates as { name: string }[])[2].name, "Regular");
});

test("a chosen template stays chosen, and a web-only template stays in the list", () => {
  const custom = { id: "mine", name: "Mine", subject: "Hello", body: "Keep me", variants: [{ kind: "company", enabled: true }] };
  const saved = {
    templates: [custom],
    templateId: "mine",
  };
  const next = mergeImportedTemplates(saved, payload);
  assert.ok(next);
  assert.equal(next.templateId, "mine");
  const ids = (next.templates as { id: string }[]).map((item) => item.id);
  assert.deepEqual(ids, ["intro", "followup", REGULAR, "mine"]);
  assert.equal(next.templates && (next.templates as unknown[])[3], custom);
});

test("Regular already on the web is not made the selection again", () => {
  const saved = {
    templates: [
      { id: "intro", name: "Short introduction", subject: "old", body: "old" },
      { id: REGULAR, name: "Regular", subject: "old subject", body: "old body" },
    ],
    templateId: "intro",
  };
  const next = mergeImportedTemplates(saved, payload);
  assert.ok(next);
  assert.equal(next.templateId, "intro");
  const regular = (next.templates as { id: string; subject: string }[]).find((item) => item.id === REGULAR);
  assert.equal(regular?.subject, "Taking {{app_name}} to $100k+ MRR");
});

test("a bad file does not replace the saved state", () => {
  assert.equal(mergeImportedTemplates({ templateId: "intro", templates: [] }, null), null);
  assert.equal(mergeImportedTemplates({ templateId: "intro" }, { templates: [] }), null);
  assert.equal(mergeImportedTemplates({ templateId: "intro" }, { templates: [{ id: "", name: "x", subject: "y", body: "z" }] }), null);
});
