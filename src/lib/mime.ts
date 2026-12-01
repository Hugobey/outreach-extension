import { htmlToText, stripCaretBreaks, stripPasteJunk } from "./google.ts";
import { looksLikeHtml } from "./signature.ts";

export function base64UrlUtf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function base64Utf8(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function encodeHeader(value: string): string {
  if (/^[\u0020-\u007e]*$/.test(value)) return value;
  return `=?UTF-8?B?${base64Utf8(value)}?=`;
}

export function messageHeaderId(campaignId: string, prospectId: string): string {
  const clean = (value: string) => value.replace(/[^a-z0-9.-]/gi, "");
  return `${clean(campaignId)}.${clean(prospectId)}@outreach.mobilegems`;
}

function formatFrom(name: string, email: string): string {
  const address = email.trim();
  const display = name.trim();
  if (!address) return "";
  if (!display || /^(moi|me)$/i.test(display)) return `From: ${address}`;
  const encoded = encodeHeader(display);
  if (encoded.startsWith("=?")) return `From: ${encoded} <${address}>`;
  return `From: "${display.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}" <${address}>`;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function plainToHtml(value: string): string {
  return value.split("\n").map((line) => (line ? escapeHtml(line) : "")).join("<br>");
}

function tightenMailHtml(html: string): string {
  return stripCaretBreaks(html).replace(/<\s*(div|p)\b([^>]*)>/gi, (_match, tag: string, attrs: string) => {
    const spacing = "margin:0;padding:0";
    if (/style\s*=\s*"/i.test(attrs)) return `<${tag}${attrs.replace(/style\s*=\s*"/i, `style="${spacing};`)}>`;
    if (/style\s*=\s*'/i.test(attrs)) return `<${tag}${attrs.replace(/style\s*=\s*'/i, `style='${spacing};`)}>`;
    return `<${tag}${attrs} style="${spacing}">`;
  });
}

export function buildRawMessage(input: {
  to: string;
  subject: string;
  body: string;
  messageId: string;
  campaignKey: string;
  fromName?: string;
  fromEmail?: string;
  signatureHtml?: string;
}): string {
  const from = formatFrom(input.fromName ?? "", input.fromEmail ?? "");
  const body = stripPasteJunk(input.body);
  const signature = stripPasteJunk(input.signatureHtml ?? "").trim();
  const rich = looksLikeHtml(body) || signature.length > 0;
  const headers = [
    from,
    `To: ${input.to}`,
    `Subject: ${encodeHeader(input.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${input.messageId}>`,
    `X-MobileGems-Key: ${input.campaignKey}`,
    "MIME-Version: 1.0",
  ].filter(Boolean);

  if (!rich) {
    return base64UrlUtf8([...headers, "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: 8bit", "", body].join("\r\n"));
  }

  const boundary = `mg_${input.messageId.replace(/[^a-z0-9]/gi, "").slice(0, 24) || "mail"}`;
  const plainBody = looksLikeHtml(body) ? htmlToText(body) : body;
  const htmlBody = tightenMailHtml(looksLikeHtml(body) ? body : plainToHtml(body));
  const signatureHtml = signature ? tightenMailHtml(signature) : "";
  const html = `<div style="margin:0;padding:0;font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222222">${htmlBody}${signatureHtml ? `<br><br>${signatureHtml}` : ""}</div>`;
  const plain = signature ? `${plainBody}\n\n${htmlToText(signature)}`.trim() : plainBody;
  return base64UrlUtf8(
    [
      ...headers,
      `Content-Type: multipart/alternative; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      plain,
      `--${boundary}`,
      "Content-Type: text/html; charset=UTF-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      html,
      `--${boundary}--`,
      "",
    ].join("\r\n"),
  );
}
