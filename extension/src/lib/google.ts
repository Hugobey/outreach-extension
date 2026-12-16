import type { ErrorClass } from "./types.ts";

export class GoogleApiError extends Error {
  status: number;
  retryAfterMs?: number;

  constructor(status: number, message: string, retryAfterMs?: number) {
    super(message);
    this.name = "GoogleApiError";
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export function parseSheetUrl(value: string): { spreadsheetId: string; gid?: string } | null {
  const match = value.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (!match) return null;
  const gid = value.match(/[#&?]gid=([0-9]+)/)?.[1];
  return { spreadsheetId: match[1], gid };
}

export function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return undefined;
}

export function classifyGmailFailure(status: number, body: string): ErrorClass {
  const text = body.toLowerCase();
  if (status === 401) return "auth";
  if (status === 429) return "rate_limit";
  if (status === 403) return /quota|rate limit|ratelimit|userratelimit/.test(text) ? "rate_limit" : "permission";
  if (status >= 500) return "temporary";
  if (/invalid to header|invalid recipient|recipient address rejected|invalid email/.test(text)) return "invalid_recipient";
  return "permanent";
}

export async function googleJson<T>(token: string, url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!response.ok) {
    const body = await response.text();
    throw new GoogleApiError(response.status, body.slice(0, 280) || response.statusText, parseRetryAfter(response.headers.get("Retry-After")));
  }
  if (response.status === 204) return {} as T;
  return (await response.json()) as T;
}

export type SpreadsheetFile = { id: string; name: string };
export type SheetTab = { title: string; sheetId: number };

export async function listSpreadsheets(token: string): Promise<SpreadsheetFile[]> {
  const data = await googleJson<{ files?: SpreadsheetFile[] }>(
    token,
    "https://www.googleapis.com/drive/v3/files?q=mimeType%3D'application%2Fvnd.google-apps.spreadsheet'&fields=files(id%2Cname)&pageSize=25&orderBy=viewedByMeTime%20desc",
  );
  return data.files ?? [];
}

export async function listTabs(token: string, spreadsheetId: string): Promise<{ title: string; tabs: SheetTab[] }> {
  const data = await googleJson<{ properties?: { title?: string }; sheets?: { properties?: { title?: string; sheetId?: number } }[] }>(
    token,
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}?fields=properties.title,sheets.properties(title,sheetId)`,
  );
  return {
    title: data.properties?.title || "Spreadsheet",
    tabs: (data.sheets ?? []).map((sheet) => ({
      title: sheet.properties?.title || "Sheet",
      sheetId: sheet.properties?.sheetId ?? 0,
    })),
  };
}

export async function readGrid(token: string, spreadsheetId: string, sheetTitle: string): Promise<string[][]> {
  const range = `'${sheetTitle.replace(/'/g, "''")}'!A1:ZZ1001`;
  const data = await googleJson<{ values?: string[][] }>(
    token,
    `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(range)}`,
  );
  return data.values ?? [];
}

/** The CRM tab was renamed. A saved "Feuille 1" read becomes Main when that tab is present. */
export function replacementSheetTitle(saved: string, tabs: { title: string }[]): string | null {
  if (tabs.some((tab) => tab.title === saved)) return null;
  if (saved === "Feuille 1" && tabs.some((tab) => tab.title === "Main")) return "Main";
  return null;
}

export function missingSheetRange(error: unknown): boolean {
  return error instanceof GoogleApiError && error.status === 400 && /unable to parse range/i.test(error.message);
}

/** Read a tab, and if it was renamed from Feuille 1 to Main, read Main and report that title. */
export async function readLiveGrid(
  token: string,
  spreadsheetId: string,
  sheetTitle: string,
): Promise<{ sheetTitle: string; values: string[][] }> {
  try {
    return { sheetTitle, values: await readGrid(token, spreadsheetId, sheetTitle) };
  } catch (error) {
    if (!missingSheetRange(error)) throw error;
    const meta = await listTabs(token, spreadsheetId);
    const next = replacementSheetTitle(sheetTitle, meta.tabs);
    if (!next) throw error;
    return { sheetTitle: next, values: await readGrid(token, spreadsheetId, next) };
  }
}

export async function gmailAddress(token: string): Promise<string> {
  const data = await googleJson<{ emailAddress?: string }>(token, "https://gmail.googleapis.com/gmail/v1/users/me/profile");
  return data.emailAddress ?? "";
}

export async function sendRaw(token: string, raw: string): Promise<{ id: string }> {
  return googleJson<{ id: string }>(token, "https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    body: JSON.stringify({ raw }),
  });
}

export async function findSentMessage(token: string, headerId: string): Promise<string> {
  const query = encodeURIComponent(`rfc822msgid:${headerId}`);
  const data = await googleJson<{ messages?: { id: string }[] }>(
    token,
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${query}&maxResults=1`,
  );
  return data.messages?.[0]?.id ?? "";
}

export function columnLetter(index: number): string {
  let n = index + 1;
  let letters = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters || "A";
}

export function quoteSheet(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

/** 1-based spreadsheet line. headerRow is the 0-based header index. rowIndex is 1-based among imported data rows. */
export function sheetLine(headerRow: number, rowIndex: number): number {
  return headerRow + 1 + rowIndex;
}

export function statusRange(sheetTitle: string, headerRow: number, columnIndex: number, rowIndex: number): string {
  return `${quoteSheet(sheetTitle)}!${columnLetter(columnIndex)}${sheetLine(headerRow, rowIndex)}`;
}

export async function addSheetColumn(
  token: string,
  spreadsheetId: string,
  sheetTitle: string,
  headerRow: number,
  columnIndex: number,
  header: string,
): Promise<void> {
  const range = `${quoteSheet(sheetTitle)}!${columnLetter(columnIndex)}${headerRow + 1}`;
  await writeSheetCell(token, spreadsheetId, range, header);
}

export async function writeSheetCell(token: string, spreadsheetId: string, range: string, value: string | number): Promise<void> {
  await writeSheetCells(token, spreadsheetId, [{ range, value }]);
}

/** Turn one A1 cell, including a quoted sheet name, into a 0-based grid cell. */
export function a1GridCell(range: string): { row: number; column: number } | null {
  const match = range.match(/!([A-Z]+)(\d+)$/i);
  if (!match) return null;
  let column = 0;
  for (const char of match[1].toUpperCase()) column = column * 26 + char.charCodeAt(0) - 64;
  const row = Number(match[2]);
  if (!row || column < 1) return null;
  return { row: row - 1, column: column - 1 };
}

/** Show a First contacted serial with the same date format as the recent rows. Does not change any other column. */
export async function formatDateCell(token: string, spreadsheetId: string, sheetTitle: string, range: string, pattern: string): Promise<void> {
  const cell = a1GridCell(range);
  if (!cell) return;
  const tabs = await listTabs(token, spreadsheetId);
  const sheetId = tabs.tabs.find((tab) => tab.title === sheetTitle)?.sheetId;
  if (sheetId === undefined) return;
  await googleJson(token, `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}:batchUpdate`, {
    method: "POST",
    body: JSON.stringify({
      requests: [
        {
          repeatCell: {
            range: {
              sheetId,
              startRowIndex: cell.row,
              endRowIndex: cell.row + 1,
              startColumnIndex: cell.column,
              endColumnIndex: cell.column + 1,
            },
            cell: { userEnteredFormat: { numberFormat: { type: "DATE", pattern } } },
            fields: "userEnteredFormat.numberFormat",
          },
        },
      ],
    }),
  });
}

export async function writeSheetCells(
  token: string,
  spreadsheetId: string,
  updates: { range: string; value: string | number; input?: "RAW" | "USER_ENTERED" }[],
): Promise<void> {
  if (!updates.length) return;
  const groups = new Map<"RAW" | "USER_ENTERED", { range: string; value: string | number }[]>();
  for (const item of updates) {
    const input = item.input ?? "RAW";
    const list = groups.get(input) ?? [];
    list.push({ range: item.range, value: item.value });
    groups.set(input, list);
  }
  for (const [valueInputOption, data] of groups) {
    await googleJson(token, `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values:batchUpdate`, {
      method: "POST",
      body: JSON.stringify({
        valueInputOption,
        data: data.map((item) => ({ range: item.range, values: [[item.value]] })),
      }),
    });
  }
}

type GmailHeader = { name?: string; value?: string };
type GmailPart = { mimeType?: string; body?: { data?: string }; parts?: GmailPart[]; headers?: GmailHeader[] };

export function decodeBase64Url(data: string): string {
  const normalized = data.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function decodeRfc2047(value: string): string {
  const joined = value.replace(/\?=\s+=\?/g, "?==?");
  return joined.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_all, _charset: string, encoding: string, text: string) => {
    try {
      if (encoding.toUpperCase() === "B") return decodeBase64Url(text);
      const bytes: number[] = [];
      const source = text.replace(/_/g, " ");
      for (let index = 0; index < source.length; index += 1) {
        if (source[index] === "=" && /[0-9A-Fa-f]{2}/.test(source.slice(index + 1, index + 3))) {
          bytes.push(Number.parseInt(source.slice(index + 1, index + 3), 16));
          index += 2;
        } else {
          bytes.push(source.charCodeAt(index));
        }
      }
      return new TextDecoder().decode(Uint8Array.from(bytes));
    } catch {
      return text;
    }
  });
}

/** Drop ProseMirror paste markers so a message does not show data-pm-slice="1 1 [". */
export function stripPasteJunk(value: string): string {
  return value
    .replace(/\s+data-pm-[\w-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/gi, "")
    .replace(/d?ata-pm-slice\s*=\s*"(?:\d+\s+\d+\s*(?:\[(?:\]|"[^"]{0,200}"\])?)?)?"?/gi, "");
}

/** A trailing break inside a line is only the editor caret. An empty line keeps its break. */
export function stripCaretBreaks(html: string): string {
  return html.replace(/(?:<br\s*\/?>\s*)+(<\/(?:div|p|li|h[1-6])>)/gi, (breaks, close: string, offset: number, whole: string) => {
    const before = whole.slice(0, offset);
    const tail = before.replace(/[\s\S]*<(?:div|p|li|h[1-6])\b[^>]*>/i, "");
    const text = tail.replace(/<br\s*\/?>/gi, "").trim();
    return text ? close : breaks;
  });
}

export function htmlToText(html: string): string {
  return stripCaretBreaks(stripPasteJunk(html))
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n\n")
    .replace(/<\/div>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function findMime(part: GmailPart | undefined, mime: string): string {
  if (!part) return "";
  if (part.mimeType === mime && part.body?.data) return decodeBase64Url(part.body.data);
  for (const child of part.parts ?? []) {
    const found = findMime(child, mime);
    if (found) return found;
  }
  return "";
}

export function draftText(payload: GmailPart | undefined): string {
  const plain = findMime(payload, "text/plain").trim();
  if (plain) return plain;
  const html = findMime(payload, "text/html");
  return html ? htmlToText(html) : "";
}

export type GmailIdentity = { email: string; displayName: string; signatureHtml: string };

/** The account's send-as name and signature, including fonts and pictures. */
export async function readGmailIdentity(token: string): Promise<GmailIdentity> {
  const data = await googleJson<{
    sendAs?: { sendAsEmail?: string; displayName?: string; signature?: string; isPrimary?: boolean; isDefault?: boolean }[];
  }>(token, "https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs");
  const list = data.sendAs ?? [];
  const chosen = list.find((item) => item.isDefault) ?? list.find((item) => item.isPrimary) ?? list[0];
  return {
    email: chosen?.sendAsEmail ?? "",
    displayName: chosen?.displayName ?? "",
    signatureHtml: chosen?.signature ?? "",
  };
}

/** Sets the name recipients see on mail sent from this account. */
export async function updateSendAsName(token: string, email: string, displayName: string): Promise<string> {
  const address = email.trim();
  const name = displayName.trim();
  if (!address || !name) return "";
  const updated = await googleJson<{ displayName?: string }>(
    token,
    `https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs/${encodeURIComponent(address)}`,
    { method: "PATCH", body: JSON.stringify({ displayName: name }) },
  );
  return (updated.displayName ?? "").trim();
}
