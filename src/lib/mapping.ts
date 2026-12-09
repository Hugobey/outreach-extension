import { slugify } from "./names.ts";
import { FIELD_IDS, FIELD_LABELS, type CanonicalField, type Mapping, type MappingField, type SavedMapping, type SheetBaseline, type SheetChange } from "./types.ts";

const SYNONYMS: Record<CanonicalField, string[]> = {
  email: ["email", "e mail", "email address", "contact email", "target email", "mail"],
  first_name: ["first name", "firstname", "given name", "contact first name", "prenom"],
  last_name: ["last name", "lastname", "surname", "family name", "nom de famille"],
  full_name: ["full name", "contact name", "contact", "founder", "prospect name", "person name", "nom complet"],
  company_name: [
    "company",
    "company name",
    "developer",
    "developer seller",
    "seller",
    "studio",
    "publisher",
    "organization",
    "organisation",
    "brand",
    "societe",
    "entreprise",
  ],
  app_name: ["app name", "application name", "product name", "app", "product", "application", "game"],
  website: ["website", "website url", "web site", "site", "developer website", "company website", "homepage", "domain"],
  app_store_url: ["app store url", "app store", "appstore url", "appstore", "ios url", "itunes url", "apple url"],
  play_store_url: ["play store url", "google play url", "google play", "play store", "play url", "android url"],
  industry: ["industry", "category", "vertical", "genre", "niche"],
  country: ["country", "nation", "hq country"],
  estimated_mrr: [
    "estimated mrr",
    "est mrr",
    "est. mrr",
    "mrr",
    "monthly recurring revenue",
    "estimated monthly revenue",
    "estimated revenue",
    "est revenue",
    "est. revenue",
  ],
  status: ["status", "outreach status", "email status", "lead status", "crm status", "statut", "etat"],
  created: ["created", "created date", "created at", "created on", "date created", "creation date", "date added", "added on", "lead created"],
  first_contacted: ["first contacted", "first contact", "first contact date", "premier contact"],
  last_contacted: ["last contacted", "last contact", "last contact date", "dernier contact", "date de contact"],
};

const INDUSTRY_HINT =
  /fitness|health|game|educat|productiv|finance|lifestyle|social|travel|food|music|photo|weather|utilit|business|news|shop|sport|medical|reference|navigation|entertainment/i;

const COUNTRIES = new Set([
  "united states",
  "usa",
  "us",
  "united kingdom",
  "uk",
  "france",
  "germany",
  "spain",
  "italy",
  "canada",
  "australia",
  "brazil",
  "india",
  "japan",
  "netherlands",
  "sweden",
  "norway",
  "denmark",
  "finland",
  "portugal",
  "ireland",
  "mexico",
  "singapore",
]);

export function normalizeHeader(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[_/]+/g, " ")
    .replace(/-/g, " ")
    .replace(/[^a-z0-9.+@ ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function isEmailAddress(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

export function normalizeEmail(value: string): string {
  const match = value.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return match ? match[0].toLowerCase() : value.trim();
}

export function isToContact(value: string | undefined): boolean {
  const text = (value ?? "").trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ");
  return text === "to contact" || text === "a contacter" || text === "to discuss" || text === "a discuter";
}

export function isAppStoreUrl(value: string): boolean {
  return /apps\.apple\.com|itunes\.apple\.com/i.test(value);
}

function trackerSlug(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Apple `.../app/{slug}/id{digits}` becomes `https://www.appstoretracker.com/app/{slug}-{digits}`.
 * A sheet URL that kept only the id uses the app name: PowNap + id6743547737 becomes pownap-6743547737.
 */
export function appStoreTrackerLink(url: string | undefined, appName?: string): string {
  const text = url ?? "";
  const named = text.match(/\/app\/([^/?#]+)\/id(\d+)/i);
  if (named) {
    let slug = named[1];
    try {
      slug = decodeURIComponent(slug);
    } catch {
      slug = named[1];
    }
    if (slug && !/^id\d+$/i.test(slug)) return `https://www.appstoretracker.com/app/${slug}-${named[2]}`;
  }
  const bare = text.match(/\/id(\d+)/i);
  const id = named?.[2] || bare?.[1] || "";
  if (!id) return "";
  const name = trackerSlug(appName ?? "");
  if (name) return `https://www.appstoretracker.com/app/${name}-${id}`;
  return `https://www.appstoretracker.com/app/${id}`;
}

export function isPlayStoreUrl(value: string): boolean {
  return /play\.google\.com/i.test(value);
}

export function isWebUrl(value: string): boolean {
  const text = value.trim();
  if (!text || isEmailAddress(text)) return false;
  return /^https?:\/\//i.test(text) || /^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(text);
}

function includesPhrase(header: string, phrase: string): boolean {
  return ` ${header} `.includes(` ${phrase} `);
}

function headerScore(header: string, field: CanonicalField): number {
  const synonyms = SYNONYMS[field].filter((phrase) => {
    const headerIsLink = /\b(url|link)\b/.test(header);
    return !(headerIsLink && field === "app_name" && !phrase.includes(" "));
  });
  if (synonyms.includes(header)) return 0.97;
  const contained = synonyms.filter((phrase) => phrase.length >= 3 && includesPhrase(header, phrase));
  if (contained.length) return 0.84;
  if ((header === "name" || header === "names") && field === "full_name") return 0.42;
  if ((header === "url" || header === "link") && field === "website") return 0.36;
  if (/^(app|store|listing) (url|link)$/.test(header) && (field === "app_store_url" || field === "play_store_url")) {
    return 0.58;
  }
  return 0;
}

function sampleMatches(value: string, field: CanonicalField): boolean {
  const text = value.trim();
  if (!text) return false;
  if (field === "email") return isEmailAddress(text);
  if (field === "app_store_url") return isAppStoreUrl(text);
  if (field === "play_store_url") return isPlayStoreUrl(text);
  if (field === "website") return isWebUrl(text) && !isAppStoreUrl(text) && !isPlayStoreUrl(text);
  if (field === "country") return COUNTRIES.has(text.toLowerCase());
  if (field === "industry") return INDUSTRY_HINT.test(text) && !isWebUrl(text) && !isEmailAddress(text);
  if (field === "first_name" || field === "last_name") return isPersonSample(text) && text.split(/\s+/).length === 1;
  if (field === "status") {
    const plain = text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ");
    return /^(to contact|a contacter|to discuss|a discuter|pending|sent|approved|skipped|invalid|failed|draft|new|contacted|replied|bounced|queued|opened)$/.test(plain);
  }
  if (field === "created" || field === "first_contacted" || field === "last_contacted") {
    return /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(text) || /^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}$/.test(text);
  }
  if (field === "estimated_mrr") return looksLikeMrr(text);
  if (field === "full_name") return isPersonSample(text);
  if (field === "company_name") return looksLikeOrg(text);
  return !isEmailAddress(text) && !isWebUrl(text);
}

function isPersonSample(value: string): boolean {
  if (value.includes("@") || isWebUrl(value) || looksLikeOrg(value)) return false;
  const words = value.trim().split(/\s+/);
  if (words.length < 1 || words.length > 4) return false;
  return words.every((word) => /^[\p{L}][\p{L}'’.-]*$/u.test(word.replace(/[()]/g, "")));
}

function looksLikeMrr(value: string): boolean {
  const text = value.trim();
  if (!text || text.length > 32 || !/\d/.test(text)) return false;
  const compact = text.replace(/[<>~+\s]/g, "");
  return /^(?:[$€£¥]\d[\d,.]*(?:[kmb])?|\d[\d,.]*[kmb])(?:-(?:[$€£¥]?\d[\d,.]*(?:[kmb])?|\d[\d,.]*[kmb]))?$/i.test(compact);
}

function looksLikeOrg(value: string): boolean {
  if (isEmailAddress(value) || isWebUrl(value)) return false;
  return /inc\b|llc\b|ltd\b|gmbh|corp|studio|labs|games|holdings|\d/i.test(value);
}

function sampleScore(values: string[], field: CanonicalField, headerForField: number): number {
  const filled = values.map((value) => value.trim()).filter(Boolean).slice(0, 8);
  if (!filled.length) return 0;
  if (field === "app_name") {
    if (headerForField === 0) return 0;
    const plain = filled.filter((value) => !isEmailAddress(value) && !isWebUrl(value)).length;
    return plain / filled.length;
  }
  const hits = filled.filter((value) => sampleMatches(value, field)).length;
  return hits / filled.length;
}

function combine(header: number, sample: number, field: CanonicalField): number {
  if ((field === "email" || field === "app_store_url" || field === "play_store_url" || field === "website") && sample >= 0.75) {
    return Math.max(header, sample);
  }
  if (sample >= 0.75 && header < 0.7) return Math.max(header, round(sample * 0.92));
  if (sample >= 0.6 && header >= 0.7) return Math.min(1, round(header + 0.02));
  return header;
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function reasonFor(field: MappingField, header: number, sample: number, ambiguous: boolean): string {
  if (field === "custom") return "No confident match. Kept as a custom field.";
  if (field === "ignore") return "Left out.";
  if (ambiguous && header >= 0.84 && sample > 0 && sample < 0.34) {
    return "The header and the sample values disagree. Choose the field yourself.";
  }
  if (ambiguous) return "More than one field fits. Confirm this column.";
  if (sample >= 0.75 && header < 0.7) return "Sample values match this field more strongly than the header.";
  if (header >= 0.9 && sample >= 0.6) return "The header and sample values agree.";
  if (header >= 0.84) return "The header matches a common name for this field.";
  return "Suggested from the header and a few sample cells.";
}

type Scored = { field: CanonicalField; score: number; header: number; sample: number };

const VALUE_FIELDS = new Set<CanonicalField>(["email", "website", "app_store_url", "play_store_url", "country"]);

function conflictsWithValues(scored: Scored[], item: { field: CanonicalField; sample: number }): boolean {
  return scored.some(
    (other) => other.field !== item.field && VALUE_FIELDS.has(other.field) && other.sample >= 0.75 && item.sample < 0.5,
  );
}

function scoreColumn(header: string, values: string[]): Scored[] {
  const scored = FIELD_IDS.map((field) => {
    const headerValue = headerScore(header, field);
    const sample = sampleScore(values, field, headerValue);
    return { field, header: headerValue, sample, score: combine(headerValue, sample, field) };
  });
  return scored
    .map((item) => {
      const contradicted = item.header >= 0.84 && conflictsWithValues(scored, item);
      const score = contradicted ? Math.min(item.score, 0.62) : item.score;
      return { ...item, score: round(score) };
    })
    .sort((a, b) => b.score - a.score || a.field.localeCompare(b.field));
}

function bareHeader(column: string): string {
  return normalizeHeader(column.replace(/ \(\d+\)$/, ""));
}

function contactDateHeader(column: string): boolean {
  return headerScore(bareHeader(column), "first_contacted") >= 0.84;
}

export function contactDateColumns(columns: string[]): string[] {
  return columns.filter((column) => contactDateHeader(column));
}

/** Column that holds the lead’s created date. A matching header is used even before it is mapped. */
export function createdColumnIndex(headers: string[], mappings: Mapping[]): number {
  const mapped = mappings.find((mapping) => mapping.field === "created");
  if (mapped) {
    const index = headers.indexOf(mapped.column);
    if (index >= 0) return index;
  }
  return headers.findIndex((header) => headerScore(bareHeader(header), "created") >= 0.84);
}

function dateRivals(scored: { column: string; ranked: Scored[] }[], column: string): Scored[] {
  return scored
    .filter((item) => item.column !== column)
    .map((item) => item.ranked.find((ranked) => ranked.field === "first_contacted" && ranked.header >= 0.84))
    .filter((item): item is Scored => Boolean(item));
}

function uniqueHeaders(headers: string[]): string[] {
  const seen = new Map<string, number>();
  return headers.map((header) => {
    const label = header.trim() || "Untitled";
    const count = (seen.get(label) ?? 0) + 1;
    seen.set(label, count);
    return count === 1 ? label : `${label} (${count})`;
  });
}

export function suggestMappings(headers: string[], rows: string[][]): Mapping[] {
  const columns = uniqueHeaders(headers);
  const scored = columns.map((column, index) => {
    const values = rows.map((row) => row[index] ?? "");
    const ranked = scoreColumn(normalizeHeader(column.replace(/ \(\d+\)$/, "")), values);
    const samples = [...new Set(values.map((value) => value.trim()).filter(Boolean))].slice(0, 3);
    const mixedStore = values.some((value) => isAppStoreUrl(value)) && values.some((value) => isPlayStoreUrl(value));
    return { column, ranked, samples, mixedStore };
  });

  const used = new Set<CanonicalField>();
  const assigned = new Map<string, Mapping>();

  const pairs = scored.flatMap((column) => column.ranked.map((item) => ({ column: column.column, samples: column.samples, ...item })));
  pairs.sort((a, b) => b.score - a.score || a.column.localeCompare(b.column));

  for (const pair of pairs) {
    if (assigned.has(pair.column) || used.has(pair.field) || pair.score < 0.5) continue;
    if (pair.field === "first_contacted") {
      const rivals = dateRivals(scored, pair.column);
      const rivalHasDates = rivals.some((item) => item.sample >= 0.6);
      // Two First contacted headers wait for a choice unless only one of them already holds dates.
      if (rivals.length && !(pair.sample >= 0.6 && !rivalHasDates)) continue;
    }
    const header = normalizeHeader(pair.column.replace(/ \(\d+\)$/, ""));
    const columnScore = scored.find((item) => item.column === pair.column);
    let ambiguous = pair.header >= 0.84 && conflictsWithValues(columnScore?.ranked ?? [], pair);
    let score = pair.score;
    const runner = columnScore?.ranked[1];
    if (runner && pair.score - runner.score < 0.08 && runner.score >= 0.5 && pair.score < 0.9) ambiguous = true;
    if (header === "name" || header === "names") {
      ambiguous = true;
      score = Math.min(score, pair.field === "email" ? 0.8 : 0.58);
    }
    if (pair.field === "email" && pair.sample < 0.75) {
      ambiguous = true;
      score = Math.min(score, 0.7);
    }
    const mixedStore = Boolean(columnScore?.mixedStore) && (pair.field === "app_store_url" || pair.field === "play_store_url");
    assigned.set(pair.column, {
      column: pair.column,
      field: pair.field,
      customKey: slugify(pair.column),
      confidence: round(score),
      ambiguous,
      manual: false,
      reason: mixedStore
        ? "This column mixes App Store and Google Play links. Each row is filed under the store the link opens."
        : reasonFor(pair.field, pair.header, pair.sample, ambiguous),
      samples: pair.samples,
    });
    used.add(pair.field);
  }

  const dateColumns = columns.filter((column) => contactDateHeader(column));
  const chosenDate = dateColumns.find((column) => assigned.get(column)?.field === "first_contacted");
  return claimFirstContacted(columns.map((column) => {
    const existing = assigned.get(column);
    const samples = existing?.samples ?? scored.find((item) => item.column === column)?.samples ?? [];
    let mapping: Mapping = existing ?? {
      column,
      field: "custom",
      customKey: uniqueCustomKey(slugify(column), assigned),
      confidence: 0.3,
      ambiguous: false,
      manual: false,
      reason: "No confident match. Kept as a custom field.",
      samples,
    };
    if (dateColumns.length >= 2 && dateColumns.includes(column)) {
      mapping = {
        ...mapping,
        ambiguous: true,
        reason:
          mapping.field === "first_contacted"
            ? "Another column also looks like First contacted. Confirm this is the one that receives the date."
            : chosenDate
              ? `This also looks like First contacted. The date stays on “${chosenDate}” until you choose this column.`
              : "This sheet has more than one First contacted column. Choose which one receives the date.",
      };
    }
    return mapping;
  }));
}

function uniqueCustomKey(base: string, assigned: Map<string, Mapping>): string {
  const taken = new Set<string>([...FIELD_IDS, ...[...assigned.values()].map((item) => item.customKey)]);
  if (!taken.has(base)) return base;
  const prefixed = `custom_${base}`;
  if (!taken.has(prefixed)) return prefixed;
  let index = 2;
  while (taken.has(`${prefixed}_${index}`)) index += 1;
  return `${prefixed}_${index}`;
}

export function assignField(mappings: Mapping[], column: string, field: MappingField): Mapping[] {
  return mappings.map((mapping) => {
    if (mapping.column === column) {
      return {
        ...mapping,
        field,
        customKey: field === "custom" ? slugify(mapping.column) : mapping.customKey,
        manual: true,
        ambiguous: false,
        confidence: 1,
        reason: "Chosen by you.",
      };
    }
    if (field !== "custom" && field !== "ignore" && mapping.field === field) {
      return {
        ...mapping,
        field: "custom",
        customKey: slugify(mapping.column),
        manual: true,
        ambiguous: false,
        confidence: 1,
        reason: "This field was assigned to another column.",
      };
    }
    return mapping;
  });
}

const OTHER_FIELD = new Set<MappingField>(FIELD_IDS.filter((field) => field !== "first_contacted" && field !== "last_contacted"));

/** Point a First contacted header at that field. Last contacted is a different column and is not written on send. */
export function claimFirstContacted(mappings: Mapping[]): Mapping[] {
  const dates = contactDateColumns(mappings.map((mapping) => mapping.column));
  const already = mappings.find((mapping) => mapping.field === "first_contacted");
  if (dates.length >= 2 && !already) return mappings;
  const target = already ?? dates.map((column) => mappings.find((mapping) => mapping.column === column)).find((mapping) => mapping && !(mapping.manual && OTHER_FIELD.has(mapping.field as CanonicalField)));
  if (!target) return mappings;
  return mappings.map((mapping) => {
    if (mapping.column === target.column) {
      if (mapping.field === "first_contacted") return mapping;
      return {
        ...mapping,
        field: "first_contacted",
        ambiguous: false,
        reason: "First contacted receives the date when status becomes Sent. The sheet formats that date.",
      };
    }
    if (mapping.field !== "first_contacted") return mapping;
    return {
      ...mapping,
      field: "custom",
      customKey: slugify(mapping.column),
      ambiguous: true,
      reason: `First contacted is already mapped to “${target.column}”.`,
    };
  });
}

export function dateGate(mappings: Mapping[]): { ok: boolean; message: string } {
  const dates = contactDateColumns(mappings.map((mapping) => mapping.column));
  if (dates.length < 2) return { ok: true, message: "" };
  if (mappings.some((mapping) => mapping.field === "first_contacted")) return { ok: true, message: "" };
  return { ok: false, message: "Choose which First contacted column receives the date. This sheet has more than one." };
}

export function emailGate(mappings: Mapping[]): { ok: boolean; message: string } {
  const email = mappings.find((mapping) => mapping.field === "email");
  if (!email) return { ok: false, message: "Choose the email column before continuing." };
  if (email.manual) return { ok: true, message: "" };
  if (email.ambiguous || email.confidence < 0.85) {
    return { ok: false, message: "Confirm the email column. The suggestion is not certain enough to send." };
  }
  return { ok: true, message: "" };
}

export function headerSignature(headers: string[]): string[] {
  return [...headers].map((header) => normalizeHeader(header)).sort();
}

export function findSavedMapping(saved: SavedMapping[], headers: string[]): SavedMapping | null {
  const signature = headerSignature(headers).join("|");
  return saved.find((item) => headerSignature(item.headers).join("|") === signature) ?? null;
}

/** Keep a column's chosen field when the sheet is read again. New columns use the suggestion. */
export function keepColumnMappings(existing: Mapping[], suggested: Mapping[]): Mapping[] {
  return suggested.map((item) => {
    const kept = existing.find((mapping) => mapping.column === item.column);
    if (!kept) return item;
    return { ...kept, samples: item.samples };
  });
}

/** A new column cannot take a field that an existing column already has. */
export function holdMappedFields(existing: Mapping[], suggested: Mapping[]): Mapping[] {
  const kept = keepColumnMappings(existing, suggested);
  const heldFields = new Set(
    kept
      .filter((item) => {
        const prior = existing.find((mapping) => mapping.column === item.column);
        return prior && prior.field === item.field && prior.field !== "custom" && prior.field !== "ignore";
      })
      .map((item) => item.field),
  );
  return claimFirstContacted(kept.map((item) => {
    const prior = existing.find((mapping) => mapping.column === item.column);
    if (prior || item.field === "custom" || item.field === "ignore" || !heldFields.has(item.field)) return item;
    const owner = kept.find((mapping) => mapping.field === item.field && existing.some((prev) => prev.column === mapping.column));
    const label = FIELD_LABELS[item.field];
    return {
      ...item,
      field: "custom",
      customKey: slugify(item.column),
      ambiguous: true,
      manual: false,
      reason: `${label} is already mapped to “${owner?.column ?? "another column"}”.`,
    };
  }));
}

export function applySavedMapping(mappings: Mapping[], saved: SavedMapping): Mapping[] {
  let next = mappings;
  for (const assignment of saved.assignments) {
    if (!next.some((mapping) => mapping.column === assignment.column)) continue;
    next = assignField(next, assignment.column, assignment.field).map((mapping) =>
      mapping.column === assignment.column ? { ...mapping, customKey: assignment.customKey || mapping.customKey } : mapping,
    );
  }
  return claimFirstContacted(next);
}

export function withTrackedColumns(sheet: { headers: string[]; rows: string[][] }, mappings: Mapping[]): { headers: string[]; rows: string[][]; mappings: Mapping[]; added: string[] } {
  const headers = sheet.headers.slice();
  let rows = sheet.rows.map((row) => row.slice());
  const next = mappings.slice();
  const added: string[] = [];
  const specs = [
    { field: "status" as const, header: "Status", reason: "Status is read from the sheet. Only “to contact” or “to discuss” can be sent." },
    { field: "first_contacted" as const, header: "First contacted", reason: "The date is stored here when status becomes Sent. The sheet formats it." },
  ];
  for (const spec of specs) {
    if (next.some((mapping) => mapping.field === spec.field)) continue;
    if (spec.field === "first_contacted" && contactDateColumns(headers).length >= 1) continue;
    let name = spec.header;
    let count = 2;
    while (headers.includes(name)) {
      name = `${spec.header} (${count})`;
      count += 1;
    }
    headers.push(name);
    rows = rows.map((row) => [...row, ""]);
    next.push({
      column: name,
      field: spec.field,
      customKey: slugify(name),
      confidence: 1,
      ambiguous: false,
      manual: true,
      reason: spec.reason,
      samples: [],
    });
    added.push(name);
  }
  return { headers, rows, mappings: next, added };
}

function cellHash(value: string): string {
  let hash = 5381;
  const text = value.trim();
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash, 33) + text.charCodeAt(index);
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function columnDigest(values: string[]): string {
  return values.map((value) => cellHash(value)).join("");
}

const QUIET_FIELDS = new Set<MappingField>(["status", "first_contacted", "last_contacted"]);

export function captureBaseline(
  sheet: { spreadsheetId: string; sheetTitle: string; headers: string[]; rows: string[][] },
  mappings: Mapping[],
): SheetBaseline {
  return {
    spreadsheetId: sheet.spreadsheetId,
    sheetTitle: sheet.sheetTitle,
    headers: sheet.headers.slice(),
    rowCount: sheet.rows.length,
    columns: sheet.headers.map((column, index) => ({
      column,
      index,
      field: mappings.find((mapping) => mapping.column === column)?.field ?? "custom",
      digest: columnDigest(sheet.rows.map((row) => row[index] ?? "")),
    })),
  };
}

export function baselineSignature(baseline: SheetBaseline | null): string {
  if (!baseline) return "";
  return [
    baseline.spreadsheetId,
    baseline.sheetTitle,
    String(baseline.rowCount),
    baseline.headers.join("\t"),
    baseline.columns.map((column) => `${column.index}:${column.column}:${column.field}:${column.digest}`).join("|"),
  ].join("\n");
}

export function diffSheet(baseline: SheetBaseline, headers: string[], rows: string[][]): SheetChange[] {
  const changes: SheetChange[] = [];
  const currentIndex = new Map(headers.map((header, index) => [header, index]));
  for (const column of baseline.columns) {
    if (!currentIndex.has(column.column)) {
      changes.push({ kind: "removed", column: column.column, detail: `“${column.column}” was removed.` });
    }
  }
  headers.forEach((header, index) => {
    const prior = baseline.columns.find((column) => column.column === header);
    if (!prior) {
      changes.push({ kind: "added", column: header, detail: `“${header}” is a new column.` });
      return;
    }
    if (prior.index !== index) changes.push({ kind: "moved", column: header, detail: `“${header}” moved.` });
    if (QUIET_FIELDS.has(prior.field)) return;
    const overlap = Math.min(baseline.rowCount, rows.length);
    const nextDigest = columnDigest(rows.slice(0, overlap).map((row) => row[index] ?? ""));
    if (prior.digest.slice(0, overlap * 8) !== nextDigest) {
      changes.push({ kind: "data", column: header, detail: `“${header}” has different values.` });
    }
  });
  return changes;
}

export function unconfirmedDateColumns(headers: string[], mappings: Mapping[]): SheetChange[] {
  const dates = contactDateColumns(headers);
  if (dates.length < 2) return [];
  const chosen = mappings.find((mapping) => mapping.field === "first_contacted");
  if (chosen?.manual) return [];
  if (chosen) {
    return dates
      .filter((column) => column !== chosen.column)
      .map((column) => ({
        kind: "conflict" as const,
        column,
        detail: `“${column}” also looks like a contact date. Send dates stay on “${chosen.column}” until you choose otherwise.`,
      }));
  }
  return [
    {
      kind: "conflict",
      column: dates[0] ?? "",
      detail: `${dates.map((column) => `“${column}”`).join(" and ")} both look like the send date. Choose one before sending.`,
    },
  ];
}

export function reviewSheetChanges(
  baseline: SheetBaseline | null,
  sheet: { spreadsheetId: string; sheetTitle: string; headers: string[]; rows: string[][] },
  mappings: Mapping[],
): SheetChange[] {
  const sameDoc = Boolean(baseline && baseline.spreadsheetId === sheet.spreadsheetId && baseline.sheetTitle === sheet.sheetTitle);
  const structural = sameDoc && baseline ? diffSheet(baseline, sheet.headers, sheet.rows) : [];
  const sameLayout = sameDoc && baseline?.headers.join("\n") === sheet.headers.join("\n");
  if (sameLayout) return structural;
  const named = new Set(structural.map((item) => item.column));
  const conflict = unconfirmedDateColumns(sheet.headers, mappings).filter((item) => !named.has(item.column));
  return [...structural, ...conflict];
}

function nameList(names: string[]): string {
  if (names.length <= 6) return names.join(", ");
  return `${names.slice(0, 6).join(", ")}, and ${names.length - 6} more`;
}

export function describeSheetChanges(changes: SheetChange[]): string[] {
  const lines: string[] = [];
  const group = (kind: SheetChange["kind"], label: string) => {
    const names = changes.filter((item) => item.kind === kind).map((item) => item.column);
    if (names.length) lines.push(`${label}: ${nameList(names)}.`);
  };
  group("added", "Added column");
  group("removed", "Removed column");
  group("moved", "Moved column");
  group("data", "Data changed");
  for (const item of changes) {
    if (item.kind === "conflict") lines.push(item.detail);
  }
  return lines;
}

export function extractTable(values: string[][]): { headers: string[]; rows: string[][]; headerRow: number } {
  const limited = values.slice(0, 1001);
  const candidates = limited.slice(0, 10).map((row, index) => ({
    index,
    cells: row.filter((cell) => String(cell ?? "").trim()).length,
  }));
  const richest = candidates.reduce((best, item) => Math.max(best, item.cells), 0);
  if (!richest) return { headers: [], rows: [], headerRow: 0 };
  const headerIndex = candidates.find((item) => item.cells === richest)?.index ?? 0;
  const headers = uniqueHeaders(limited[headerIndex].map((cell) => String(cell ?? "").trim()));
  while (headers.length > 0 && !headers[headers.length - 1].trim()) headers.pop();
  const rows = limited
    .slice(headerIndex + 1)
    .filter((row) => row.some((cell) => String(cell ?? "").trim()))
    .map((row) => headers.map((_, index) => String(row[index] ?? "").trim()));
  return { headers, rows, headerRow: headerIndex };
}
