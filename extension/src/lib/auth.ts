import { usableClientId } from "./oauth-client.ts";

export type QueueCommand =
  | { type: "queue:start" | "queue:pause" | "queue:resume" | "queue:stop" | "queue:retry" }
  | { type: "queue:resolve"; id: string }
  | { type: "mail:test"; to: string; subject: string; body: string };

type TokenDetails = string | { token?: string };

type ChromeApi = {
  runtime?: {
    id?: string;
    lastError?: { message?: string };
    getManifest?: () => { oauth2?: { client_id?: string } };
    sendMessage?: (message: QueueCommand, response?: (value: { ok: boolean; error?: string }) => void) => void;
    onMessage?: {
      addListener: (
        fn: (message: QueueCommand, sender: unknown, sendResponse: (value: { ok: boolean; error?: string }) => void) => boolean | void,
      ) => void;
    };
  };
  identity?: {
    getAuthToken: (details: { interactive: boolean }, callback: (token: TokenDetails) => void) => void;
    removeCachedAuthToken: (details: { token: string }, callback?: () => void) => void;
    clearAllCachedAuthTokens?: (callback?: () => void) => void;
  };
  alarms?: {
    create: (name: string, info: { when: number }) => void;
    clear: (name: string, callback?: () => void) => void;
    onAlarm: { addListener: (fn: (alarm: { name: string }) => void) => void };
  };
  sidePanel?: { setPanelBehavior: (behavior: { openPanelOnActionClick: boolean }) => Promise<void> | void };
  storage?: {
    onChanged?: {
      addListener: (fn: (changes: Record<string, { newValue?: unknown }>, area: string) => void) => void;
      removeListener: (fn: (changes: Record<string, { newValue?: unknown }>, area: string) => void) => void;
    };
  };
};

export const WEB_RUNTIME_ID = "web";
export const WEB_CLIENT_STORAGE_KEY = "mg-outreach-web-client-id";

export function extensionChrome(): ChromeApi | null {
  const chromeApi = (globalThis as { chrome?: ChromeApi }).chrome;
  if (!chromeApi?.runtime?.id) return null;
  return chromeApi;
}

export function isWebApp(): boolean {
  return extensionChrome()?.runtime?.id === WEB_RUNTIME_ID;
}

export function oauthClientId(): string {
  return extensionChrome()?.runtime?.getManifest?.().oauth2?.client_id ?? "";
}

export function clientIdProblem(clientId: string): string {
  if (isWebApp()) {
    const trimmed = clientId.trim();
    if (!trimmed || trimmed.includes("REPLACE_WITH")) {
      return "Paste a Google OAuth client id of type Web application. Add this site under Authorized JavaScript origins, then connect again.";
    }
    if (!usableClientId(trimmed)) {
      return "That is not a client id. Paste the Client ID, one line ending in .apps.googleusercontent.com. An API key starts with AIza. A client secret starts with GOCSPX-.";
    }
    return "";
  }
  if (!clientId || clientId.includes("REPLACE_WITH")) {
    return "Google never opens because this build still has the placeholder OAuth client. Paste the Chrome extension client id into oauth.local.json, run npm run build, and reload the extension. An id typed only into dist/manifest.json is wiped on the next build.";
  }
  return "";
}

export function explainAuthError(message: string): string {
  if (/origin_mismatch|javascript origin/i.test(message)) {
    const origin = globalThis.location?.origin || "this page";
    return `Google refused ${origin}. On a Web application client, add that exact address under Authorized JavaScript origins. No path and no trailing slash. A Chrome extension client cannot be used here.`;
  }
  if (/bad client id|invalid_client/i.test(message)) {
    if (isWebApp()) {
      return "Google does not recognize this client id (401 invalid_client). Paste the Client ID from a Web application client in project 1032491132358. It starts with 1032491132358- and ends once in .apps.googleusercontent.com. In that project, set the app name and your support email under Google Auth Platform, then Branding.";
    }
    return "Google rejected this OAuth client. The Cloud client must be type Chrome extension, and its application id must match the id on chrome://extensions. Then rebuild and reload.";
  }
  if (/did not approve|canceled|cancelled|closed the/i.test(message)) {
    if (isWebApp()) {
      return "The Google window closed before access was granted. If it said 401 invalid_client, the value in Google client id is not a live Web application client. Paste the Client ID from project 1032491132358, not the secret and not an API key.";
    }
    return "The Google window closed before access was granted. Click Connect Gmail again. If you did not see a window, check behind this browser and on other desktops.";
  }
  if (/not signed in|sign in/i.test(message)) {
    if (isWebApp()) return "Connect Gmail again. This tab keeps the Google token only until you close it.";
    return "Sign in to Chrome with the Google account you want to send from, then click Connect Gmail again.";
  }
  return message;
}

export function getAuthToken(interactive: boolean): Promise<string> {
  const chromeApi = extensionChrome();
  if (!chromeApi?.identity?.getAuthToken) {
    return Promise.reject(new Error("Google sign-in is available after the extension is installed."));
  }
  return new Promise((resolve, reject) => {
    chromeApi.identity?.getAuthToken({ interactive }, (result) => {
      const message = chromeApi.runtime?.lastError?.message;
      if (message) {
        reject(new Error(explainAuthError(message)));
        return;
      }
      const token = typeof result === "string" ? result : result?.token;
      if (!token) reject(new Error("Google did not return a token."));
      else resolve(token);
    });
  });
}

export function removeCachedToken(token: string): Promise<void> {
  const chromeApi = extensionChrome();
  if (!chromeApi?.identity?.removeCachedAuthToken) return Promise.resolve();
  return new Promise((resolve) => {
    chromeApi.identity?.removeCachedAuthToken({ token }, () => resolve());
  });
}

/** Drop the cached Google grant so the next connect can choose another account. */
export async function signOutGoogle(): Promise<void> {
  let token = "";
  try {
    token = await getAuthToken(false);
  } catch {
    token = "";
  }
  if (token) {
    try {
      await fetch(`https://accounts.google.com/o/oauth2/revoke?token=${encodeURIComponent(token)}`);
    } catch {
      // The cached token is still removed when Google cannot be reached.
    }
    await removeCachedToken(token);
  }
  const clear = extensionChrome()?.identity?.clearAllCachedAuthTokens;
  if (!clear) return;
  await new Promise<void>((resolve) => clear(() => resolve()));
}

export function sendCommand(message: QueueCommand): Promise<{ ok: boolean; error?: string }> {
  const chromeApi = extensionChrome();
  if (!chromeApi?.runtime?.sendMessage) return Promise.resolve({ ok: false, error: "The sending queue runs inside the installed extension." });
  return new Promise((resolve) => {
    chromeApi.runtime?.sendMessage?.(message, (value) => {
      const error = chromeApi.runtime?.lastError?.message;
      if (error) resolve({ ok: false, error });
      else resolve(value ?? { ok: false, error: "No response from the sending queue." });
    });
  });
}
