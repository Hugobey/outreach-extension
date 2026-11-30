import assert from "node:assert/strict";
import test from "node:test";
import { personalizeMessage } from "../src/lib/personalize.ts";
import { LOCKED_RULES } from "../src/lib/style.ts";
import type { Rule } from "../src/lib/types.ts";

const subject = "A note about {{app_label}}";
const body = `{{greeting}}

{{#if industry}}
I came across {{app_label}} while looking through independent {{industry}} apps.
{{/if}}
{{#unless industry}}
I came across {{app_label}}.
{{/unless}}

{{#if website}}
The site on file is {{website}}.
{{/if}}

{{#if intro}}
{{intro}}
{{/if}}`;

function render(fields: Record<string, string>, rules: Rule[] = LOCKED_RULES) {
  return personalizeMessage(subject, body, { sender_name: "Hugo", ...fields }, rules);
}

test("greets a person by first name", () => {
  const message = render({
    full_name: "Maya Ellison",
    company_name: "Northstar Lab",
    app_name: "Northstar Focus",
    industry: "Fitness",
    website: "https://northstar.example",
  });
  assert.equal(message.subject, "A note about Northstar Focus");
  assert.match(message.body, /^Hi Maya,/);
  assert.match(message.body, /independent Fitness apps/);
  assert.match(message.body, /northstar\.example/);
});

test("greets a company when the contact name is the company", () => {
  const message = render({
    full_name: "Northstar Lab",
    company_name: "Northstar Lab",
    app_name: "Northstar Focus",
    industry: "Fitness",
  });
  assert.match(message.body, /^Hi Northstar Lab team,/);
  assert.doesNotMatch(message.body, /The site on file/);
});

test("uses a neutral greeting when the name is missing", () => {
  const message = render({ company_name: "Kindred Walks", app_name: "Kindred", industry: "Health" });
  assert.match(message.body, /^Hi,/);
  assert.doesNotMatch(message.body, /\{\{/);
});

test("uses the company name when the app name is missing", () => {
  const message = render({ full_name: "Hannah Cho", company_name: "Lumen Studio", industry: "Lifestyle" });
  assert.equal(message.subject, "A note about Lumen Studio");
  assert.match(message.body, /I came across Lumen Studio/);
});

test("a parenthetical contact keeps the person and fills a missing company", () => {
  const message = render({ full_name: "Maya Ellison (Tideform)", app_name: "Tideform", industry: "Fitness" });
  assert.equal(message.context.company_name, "Tideform");
  assert.match(message.body, /^Hi Maya,/);
});

test("the first matching user rule wins and does not invent a greeting over it", () => {
  const fitness: Rule = {
    id: "fit",
    label: "Fitness intro",
    enabled: true,
    when: { op: "equals", field: "industry", value: "Fitness" },
    setField: "intro",
    setValue: "Fitness is the category on file.",
  };
  const later: Rule = {
    id: "fit-2",
    label: "Later fitness intro",
    enabled: true,
    when: { op: "equals", field: "industry", value: "fitness" },
    setField: "intro",
    setValue: "This later rule must not win.",
  };
  const message = render({ full_name: "Maya Ellison", company_name: "Northstar", app_name: "Northstar", industry: "Fitness" }, [
    fitness,
    later,
    ...LOCKED_RULES,
  ]);
  assert.match(message.body, /Fitness is the category on file/);
  assert.doesNotMatch(message.body, /must not win/);
});
