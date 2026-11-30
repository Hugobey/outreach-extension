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

export function buildRawMessage(input: { to: string; subject: string; body: string; messageId: string; campaignKey: string }): string {
  const lines = [
    `To: ${input.to}`,
    `Subject: ${encodeHeader(input.subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${input.messageId}>`,
    `X-MobileGems-Key: ${input.campaignKey}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    input.body,
  ];
  return base64UrlUtf8(lines.join("\r\n"));
}
