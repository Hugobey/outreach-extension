import assert from "node:assert/strict";
import test from "node:test";
import { appStoreTrackerLink } from "../src/lib/mapping.ts";
import { softenCaps } from "../src/lib/names.ts";
import { personalizeMessage, withoutCompanyTeam, withoutTrackerCopy } from "../src/lib/personalize.ts";
import { LOCKED_RULES, withVariants } from "../src/lib/style.ts";
import type { Rule, Template } from "../src/lib/types.ts";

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
  assert.equal(message.context.name_kind, "company");
  assert.match(message.body, /^Hi Northstar Lab,/);
  assert.doesNotMatch(message.body, /\bteam,/);
  assert.doesNotMatch(message.body, /The site on file/);
  assert.equal(withoutCompanyTeam("Hi Northstar Lab team,\n\nHello.", ["Northstar Lab"]), "Hi Northstar Lab,\n\nHello.");
  assert.equal(withoutCompanyTeam("Hi Maya,", ["Maya"]), "Hi Maya,");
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

function variantTemplate(body = `{{greeting}}\n\nHello {{app_label}}.`): Template {
  return withVariants({ id: "t", name: "T", subject, body });
}

test("a first name uses the first-name version of one template", () => {
  const template = variantTemplate();
  const message = personalizeMessage(subject, template.body, { full_name: "Maya Ellison", company_name: "Northstar Lab", app_name: "Focus", sender_name: "Hugo" }, LOCKED_RULES, template.variants);
  assert.equal(message.context.name_kind, "first_name");
  assert.match(message.body, /^Hi Maya,/);
});

test("a single word in the full name is treated as a first name", () => {
  const message = render({ full_name: "Maya", company_name: "Northstar Lab" });
  assert.equal(message.context.name_kind, "first_name");
  assert.equal(message.context.first_name, "Maya");
  assert.match(message.body, /^Hi Maya,/);
});

test("a three-part name keeps the first-name greeting and the last word", () => {
  const message = render({ full_name: "Maya Ellison Chen", company_name: "Northstar Lab" });
  assert.equal(message.context.name_kind, "first_name");
  assert.equal(message.context.last_name, "Chen");
  assert.match(message.body, /^Hi Maya,/);
});

test("a last name with no first name uses the last-name version", () => {
  const template = variantTemplate();
  const variants = template.variants?.map((item) => (item.kind === "last_name" ? { ...item, body: "Hi {{last_name}},\n\nCustom last." } : item));
  const message = personalizeMessage(subject, template.body, { last_name: "Ellison", company_name: "Northstar Lab" }, LOCKED_RULES, variants);
  assert.equal(message.context.name_kind, "last_name");
  assert.match(message.body, /^Hi Ellison,/);
  assert.match(message.body, /Custom last/);
});

test("a company contact and a missing name use different versions", () => {
  const template = variantTemplate();
  const company = personalizeMessage(subject, template.body, { full_name: "Northstar Lab", company_name: "Northstar Lab", app_name: "Focus" }, LOCKED_RULES, template.variants);
  assert.equal(company.context.name_kind, "company");
  assert.match(company.body, /^Hi Northstar Lab,/);
  const missing = personalizeMessage(subject, template.body, { company_name: "Kindred Walks", app_name: "Kindred" }, LOCKED_RULES, template.variants);
  assert.equal(missing.context.name_kind, "none");
  assert.match(missing.body, /^Hi,/);
});

test("a company written in the first-name column is not greeted as a person", () => {
  const message = render({ first_name: "Northstar Lab", company_name: "Northstar Lab", app_name: "Focus" });
  assert.equal(message.context.name_kind, "company");
  assert.match(message.body, /^Hi Northstar Lab,/);
});

test("a disabled condition falls back to the base template", () => {
  const template = variantTemplate();
  const variants = template.variants?.map((item) => (item.kind === "first_name" ? { ...item, enabled: false, body: "SHOULD NOT APPEAR" } : item));
  const message = personalizeMessage(subject, template.body, { full_name: "Maya Ellison", company_name: "Northstar" }, LOCKED_RULES, variants);
  assert.match(message.body, /^Hi Maya,/);
  assert.doesNotMatch(message.body, /SHOULD NOT APPEAR/);
});

test("softens a shouted name and keeps a short company suffix", () => {
  assert.equal(softenCaps("MUZZA"), "Muzza");
  assert.equal(softenCaps("HQ LLC"), "HQ LLC");
  assert.equal(softenCaps("MAYA ELLISON"), "Maya Ellison");
  assert.equal(softenCaps("NORTHSTAR LAB"), "Northstar Lab");
  assert.equal(softenCaps("iPhone"), "iPhone");
  const company = personalizeMessage(subject, "Hello {{company_name}}.", { full_name: "MUZZA", company_name: "MUZZA", app_name: "MUZZA" }, LOCKED_RULES);
  assert.equal(company.context.company_name, "Muzza");
  assert.match(company.body, /^Hi Muzza,/);
  const legal = personalizeMessage(subject, "Hello {{company_name}}.", { full_name: "HQ LLC", company_name: "HQ LLC" }, LOCKED_RULES);
  assert.equal(legal.context.company_name, "HQ");
  assert.match(legal.body, /^Hi HQ,/);
});

test("one template greets a first name, a last name, a company, and no name", () => {
  const body = "Hi {{first_name}},\n\nI saw {{app_label}}.";
  const person = personalizeMessage(subject, body, { full_name: "Maya Ellison", company_name: "Northstar Lab", app_name: "Focus" }, LOCKED_RULES);
  assert.match(person.body, /^Hi Maya,/);
  const last = personalizeMessage(subject, body, { last_name: "Ellison", company_name: "Northstar Lab" }, LOCKED_RULES);
  assert.match(last.body, /^Hi Ellison,/);
  const company = personalizeMessage(subject, "Hello there,\n\nI saw {{app_label}}.", { full_name: "Northstar Lab", company_name: "Northstar Lab", app_name: "Focus" }, LOCKED_RULES);
  assert.match(company.body, /^Hi Northstar Lab,/);
  const none = personalizeMessage(subject, "I saw {{app_label}}.", { company_name: "Kindred", app_name: "Kindred" }, LOCKED_RULES);
  assert.match(none.body, /^Hi,\n\nI saw Kindred/);
});

test("name or company reads the contact column, and app name stays its own field", () => {
  const person = personalizeMessage("Hello", "For {{name_or_company}}.", { full_name: "Maya Ellison" }, LOCKED_RULES);
  assert.equal(person.context.first_name, "Maya");
  assert.equal(person.context.name_or_company, "Maya");
  assert.match(person.body, /For Maya\./);
  const single = personalizeMessage("Hello", "{{name_or_company}}", { full_name: "Maya" }, LOCKED_RULES);
  assert.equal(single.context.name_or_company, "Maya");
  const company = personalizeMessage("Hello", "For {{name_or_company}}.", { full_name: "Northstar Lab" }, LOCKED_RULES);
  assert.equal(company.context.name_kind, "company");
  assert.equal(company.context.company_name, "Northstar Lab");
  assert.equal(company.context.name_or_company, "Northstar Lab");
  const last = personalizeMessage("Hello", "{{name_or_company}}", { last_name: "Ellison" }, LOCKED_RULES);
  assert.equal(last.context.name_or_company, "Ellison");
  const onlyCompany = personalizeMessage("Hello", "{{name_or_company}}", { company_name: "Kindred Walks" }, LOCKED_RULES);
  assert.equal(onlyCompany.context.name_or_company, "Kindred Walks");
  const brand = personalizeMessage("Hello", "{{name_or_company}} about {{app_name}}", { full_name: "Kindred", app_name: "Kindred" }, LOCKED_RULES);
  assert.equal(brand.context.name_kind, "company");
  assert.equal(brand.context.name_or_company, "Kindred");
  assert.match(brand.body, /Kindred about Kindred/);
});

test("a contact that is a person uses the first name, and a company contact uses the company name", () => {
  const person = personalizeMessage(
    "Note for {{company_name}}",
    "Hi {{company_name}},\n\nI wrote to {{company_name}} about {{app_name}}.",
    { full_name: "Maya Ellison", app_name: "Focus" },
    LOCKED_RULES,
  );
  assert.equal(person.context.name_kind, "first_name");
  assert.equal(person.subject, "Note for Maya");
  assert.match(person.body, /^Hi Maya,\n\nI wrote to Maya about Focus\./);
  const withCompany = personalizeMessage(
    "Note",
    "Hi {{first_name}},\n\nI saw {{company_name}}.",
    { full_name: "Maya Ellison", company_name: "Northstar Lab", app_name: "Focus" },
    LOCKED_RULES,
  );
  assert.match(withCompany.body, /^Hi Maya,\n\nI saw Northstar Lab\./);
  const company = personalizeMessage(
    "Note for {{first_name}}",
    "Hi {{first_name}},\n\nI wrote to {{first_name}} about {{app_name}}.",
    { full_name: "Northstar Lab", app_name: "Focus" },
    LOCKED_RULES,
  );
  assert.equal(company.context.name_kind, "company");
  assert.equal(company.context.company_name, "Northstar Lab");
  assert.equal(company.context.first_name ?? "", "");
  assert.equal(company.subject, "Note for Northstar Lab");
  assert.match(company.body, /^Hi Northstar Lab,\n\nI wrote to Northstar Lab about Focus\./);
  const plainCompany = personalizeMessage(
    "Note for {{first_name}}",
    "I wrote to {{first_name}}.",
    { full_name: "Bright Pixel Arcade Works" },
    LOCKED_RULES,
  );
  assert.equal(plainCompany.context.name_kind, "company");
  assert.equal(plainCompany.context.company_name, "Bright Pixel Arcade Works");
  assert.equal(plainCompany.context.first_name ?? "", "");
  assert.equal(plainCompany.subject, "Note for Bright Pixel Arcade Works");
  assert.match(plainCompany.body, /^Hi Bright Pixel Arcade Works,\n\nI wrote to Bright Pixel Arcade Works\./);
});

test("a person contact shows the first word with a capital letter", () => {
  const ali = personalizeMessage("Hello", "Hi {{first_name}},", { full_name: "Ali Umer" }, LOCKED_RULES);
  assert.equal(ali.context.name_kind, "first_name");
  assert.equal(ali.context.first_name, "Ali");
  assert.equal(ali.context.company_name ?? "", "");
  assert.match(ali.body, /Hi Ali,/);
  const named = personalizeMessage("Hello", "Hi {{first_name}},", { full_name: "abderrahim lachgar" }, LOCKED_RULES);
  assert.equal(named.context.name_kind, "first_name");
  assert.equal(named.context.first_name, "Abderrahim");
  assert.equal(named.context.full_name, "Abderrahim lachgar");
  assert.equal(named.context.company_name ?? "", "");
  assert.match(named.body, /Hi Abderrahim,/);
});

test("a legal suffix marks a company and stays out of the name", () => {
  const ltd = personalizeMessage("Hello", "Hello {{company_name}}.", { full_name: "Sylvi Ltd" }, LOCKED_RULES);
  assert.equal(ltd.context.name_kind, "company");
  assert.equal(ltd.context.company_name, "Sylvi");
  assert.equal(ltd.context.first_name ?? "", "");
  assert.match(ltd.body, /^Hi Sylvi,/);
  const limited = personalizeMessage("Hello", "{{company_name}}", { full_name: "Northwind Limited" }, LOCKED_RULES);
  assert.equal(limited.context.company_name, "Northwind");
  const dotted = personalizeMessage("Hello", "{{company_name}}", { full_name: "Acme L.L.C." }, LOCKED_RULES);
  assert.equal(dotted.context.name_kind, "company");
  assert.equal(dotted.context.company_name, "Acme");
  const lab = personalizeMessage("Hello", "{{company_name}}", { full_name: "Northstar Lab" }, LOCKED_RULES);
  assert.equal(lab.context.company_name, "Northstar Lab");
});

test("an app title with a colon uses the shorter side in the email and keeps the full name for the tracker", () => {
  const message = personalizeMessage("Hello", "I saw {{app_name}} ({{app_label}}).", {
    app_name: "Sylvi: Language Penpals",
    app_store_url: "https://apps.apple.com/us/app/id6478706305",
  }, LOCKED_RULES);
  assert.equal(message.context.app_name, "Sylvi: Language Penpals");
  assert.equal(message.context.appstoretracker_url, "https://www.appstoretracker.com/app/sylvi-language-penpals-6478706305");
  assert.match(message.body, /I saw Sylvi \(Sylvi\)/);
  const tied = personalizeMessage("Hello", "{{app_name}}", { app_name: "Chat:Mate" }, LOCKED_RULES);
  assert.equal(tied.context.app_name, "Chat:Mate");
  assert.match(tied.body, /^Hi,\n\nChat$/);
  const right = personalizeMessage("Hello", "{{app_label}}", { app_name: "Language Penpals: Sylvi" }, LOCKED_RULES);
  assert.match(right.body, /Sylvi/);
  assert.doesNotMatch(right.body, /:/);
  const dashed = personalizeMessage("Hello", "I saw {{app_name}}.", {
    app_name: "Language Penpals - Sylvi",
    app_store_url: "https://apps.apple.com/us/app/id6478706305",
  }, LOCKED_RULES);
  assert.equal(dashed.context.app_name, "Language Penpals - Sylvi");
  assert.equal(dashed.context.appstoretracker_url, "https://www.appstoretracker.com/app/language-penpals-sylvi-6478706305");
  assert.match(dashed.body, /I saw Sylvi\./);
  assert.doesNotMatch(dashed.body, /-/);
  const dashTie = personalizeMessage("Hello", "{{app_name}}", { app_name: "Chat-Mate" }, LOCKED_RULES);
  assert.equal(dashTie.context.app_name, "Chat-Mate");
  assert.match(dashTie.body, /^Hi,\n\nChat$/);
});

test("a styled message still receives the greeting", () => {
  const message = personalizeMessage("Hello", `<div><span style="font-size:16px">I saw {{app_label}}.</span></div>`, { app_name: "Focus" }, LOCKED_RULES);
  assert.match(message.body, /\{\{greeting\}\}|Hi,/);
  assert.match(message.body, /font-size:16px/);
  assert.match(message.body, /I saw Focus/);
});

test("keeps the App Store Tracker link off the email", () => {
  const url = "https://apps.apple.com/us/app/sylvi-language-penpals/id6478706305";
  const message = personalizeMessage("Hello", "I saw {{app_label}}.\n\nBest,\nHugo", {
    app_name: "Sylvi",
    app_store_url: url,
  }, LOCKED_RULES);
  assert.equal(message.context.appstoretracker_url, "https://www.appstoretracker.com/app/sylvi-language-penpals-6478706305");
  assert.equal(message.context.appstoretracker_url, appStoreTrackerLink(url));
  const pownap = personalizeMessage("Hello", "I saw {{app_label}}.\n\nBest,\nHugo", {
    app_name: "PowNap",
    app_store_url: "https://apps.apple.com/us/app/id6743547737",
  }, LOCKED_RULES);
  assert.equal(pownap.context.appstoretracker_url, "https://www.appstoretracker.com/app/pownap-6743547737");
  assert.doesNotMatch(pownap.body, /appstoretracker\.com/);
  assert.doesNotMatch(message.body, /appstoretracker\.com/);
  assert.match(message.body, /Best,\nHugo/);
  const again = personalizeMessage(
    "Hello",
    "See {{appstoretracker_url}}.\n\n{{#if appstoretracker_url}}\nThe App Store Tracker page is {{appstoretracker_url}}.\n{{/if}}\n\nBest,\nHugo",
    { app_store_url: url, company_name: "Northstar Lab" },
    LOCKED_RULES,
  );
  assert.equal(again.body.match(/appstoretracker\.com/g), null);
  assert.equal(again.body, "Hi,\n\nBest,\nHugo");
  const saved = withoutTrackerCopy("I saw Sylvi.\n\nThe App Store Tracker page is https://www.appstoretracker.com/app/sylvi-language-penpals-6478706305.\n\nBest,\nHugo");
  assert.equal(saved, "I saw Sylvi.\n\nBest,\nHugo");
  const appended = withoutTrackerCopy("I saw Sylvi.\n\nApp Store Tracker: https://www.appstoretracker.com/app/sylvi-language-penpals-6478706305\n\nBest,\nHugo");
  assert.equal(appended, "I saw Sylvi.\n\nBest,\nHugo");
});

test("an imported draft without a greeting token stays as written for every condition", () => {
  const imported = withVariants({ id: "d", name: "D", subject: "Hello", body: "Hello there,\n\nThis is the draft." });
  const person = personalizeMessage(imported.subject, imported.body, { full_name: "Maya" }, LOCKED_RULES, imported.variants);
  const company = personalizeMessage(imported.subject, imported.body, { company_name: "Northstar Lab" }, LOCKED_RULES, imported.variants);
  assert.equal(person.body, "Hello there,\n\nThis is the draft.");
  assert.equal(company.body, person.body);
  assert.equal(company.context.name_kind, "none");
});
