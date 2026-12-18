import { htmlToText, stripPasteJunk } from "./google.ts";

/** Names Gmail uses for the signed-in user. They are not a sender name. */
export function usableSenderName(value: string | undefined): string {
  const name = (value ?? "").trim().replace(/\s+/g, " ");
  if (!name || /^(moi|me)$/i.test(name)) return "";
  return name.slice(0, 80);
}

const DROP_TAG = /<(script|style|iframe|object|embed|link|meta|form)\b[^>]*>[\s\S]*?<\/\1>/gi;
const DROP_VOID = /<(script|style|iframe|object|embed|link|meta|form)\b[^>]*\/?>/gi;

/** Keep a Gmail signature's fonts, colors, and pictures. Drop scripts and unsafe links. */
export function sanitizeMailHtml(input: string): string {
  let html = stripPasteJunk(input ?? "").replace(/<!--[\s\S]*?-->/g, "");
  html = html.replace(DROP_TAG, "").replace(DROP_VOID, "");
  html = html.replace(/\s+on\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  html = html.replace(/\s(href|src)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi, (match, attr: string, _quoted: string, doubleQuoted?: string, singleQuoted?: string, bare?: string) => {
    const value = (doubleQuoted ?? singleQuoted ?? bare ?? "").trim();
    const source = attr.toLowerCase() === "src";
    const allowed = source
      ? /^(https:\/\/|data:image\/(?:png|jpeg|jpg|gif|webp);base64,)/i.test(value)
      : /^(https:\/\/|mailto:)/i.test(value);
    return allowed ? match : "";
  });
  html = html.replace(/<img\b[^>]*>/gi, (tag) => {
    if (!/\ssrc\s*=/i.test(tag)) return tag;
    let next = /referrerpolicy\s*=/i.test(tag) ? tag : tag.replace(/<img\b/i, '<img referrerpolicy="no-referrer"');
    const width = /\swidth\s*=\s*["']?(\d+)/i.exec(next)?.[1];
    const height = /\sheight\s*=\s*["']?(\d+)/i.exec(next)?.[1];
    if (!width || !height || /style\s*=\s*["'][^"']*\b(?:width|height)\s*:/i.test(next)) return next;
    const size = `width:${width}px;height:${height}px;`;
    if (/style\s*=\s*"/i.test(next)) return next.replace(/style\s*=\s*"/i, `style="${size}`);
    if (/style\s*=\s*'/i.test(next)) return next.replace(/style\s*=\s*'/i, `style='${size}`);
    return next.replace(/<img\b/i, `<img style="${size}"`);
  });
  return html.trim();
}

export function looksLikeHtml(value: string): boolean {
  return /<\/?[a-z][^>]*>/i.test(value);
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Styled mail stays HTML. A plain message stays text so the greeting rules keep working. */
export function editorToStored(html: string): string {
  const clean = sanitizeMailHtml(html);
  if (/<(img|font|a|b|strong|i|em|u|span|ul|ol|li|table)\b/i.test(clean) || /\sstyle\s*=/i.test(clean)) return clean;
  return htmlToText(clean);
}

export function storedToEditor(value: string): string {
  if (!value) return "";
  if (looksLikeHtml(value)) return sanitizeMailHtml(value);
  const plain = stripPasteJunk(value);
  return plain
    .split("\n")
    .map((line) => `<div>${line ? escapeHtml(line) : "<br>"}</div>`)
    .join("");
}
