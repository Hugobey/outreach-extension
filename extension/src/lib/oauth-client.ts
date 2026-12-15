const CLIENT_SUFFIX = ".apps.googleusercontent.com";

export function usableClientId(value: unknown): string {
  if (typeof value !== "string") return "";
  let id = value.trim();
  if (!id || id.includes("REPLACE_WITH") || /\s/.test(id)) return "";
  while (id.endsWith(`${CLIENT_SUFFIX}${CLIENT_SUFFIX}`)) id = id.slice(0, -CLIENT_SUFFIX.length);
  if (!/^[0-9]+-[a-z0-9-]+\.apps\.googleusercontent\.com$/i.test(id)) return "";
  return id;
}

export function chooseClientId(input: { local?: string; built?: string; source?: string }): string {
  return usableClientId(input.local) || usableClientId(input.built) || usableClientId(input.source);
}
