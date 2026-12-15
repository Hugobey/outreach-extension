import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { chooseClientId, usableClientId } from "../src/lib/oauth-client.ts";

export const LOCAL_CLIENT_FILE = "oauth.local.json";

export function readClientId(path) {
  if (!existsSync(path)) return "";
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return usableClientId(parsed.oauth2?.client_id || parsed.client_id);
  } catch {
    return "";
  }
}

export function rememberClientId(id) {
  const clientId = usableClientId(id);
  if (!clientId) return "";
  writeFileSync(LOCAL_CLIENT_FILE, `${JSON.stringify({ client_id: clientId }, null, 2)}\n`);
  return clientId;
}

export function applyClientId(manifestPath, id) {
  const clientId = usableClientId(id);
  if (!clientId || !existsSync(manifestPath)) return false;
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.oauth2 = { ...manifest.oauth2, client_id: clientId };
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  return true;
}

export function savedClientId() {
  return rememberClientId(chooseClientId({
    local: readClientId(LOCAL_CLIENT_FILE),
    built: readClientId("dist/manifest.json"),
    source: readClientId("public/manifest.json"),
  }));
}
