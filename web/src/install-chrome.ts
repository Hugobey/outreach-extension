import { WEB_CLIENT_STORAGE_KEY, WEB_RUNTIME_ID } from "../../extension/src/lib/auth.ts";
import { usableClientId } from "../../extension/src/lib/oauth-client.ts";

const TOKEN_KEY = "mg-outreach-web-session";
const SCOPES = [
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/drive.metadata.readonly",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.metadata",
  "https://www.googleapis.com/auth/gmail.settings.basic",
].join(" ");

type TokenResponse = {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
};

type TokenClient = {
  requestAccessToken: (override?: { prompt?: string }) => void;
};

type Session = { token: string; expiresAt: number };

type StorageListener = (changes: Record<string, { newValue?: unknown }>, area: string) => void;
type AlarmListener = (alarm: { name: string }) => void;
type MessageListener = (
  message: unknown,
  sender: unknown,
  sendResponse: (value: { ok: boolean; error?: string }) => void,
) => boolean | void;

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            callback: (response: TokenResponse) => void;
            error_callback?: (error: { type?: string; message?: string }) => void;
          }) => TokenClient;
        };
      };
    };
  }
}

function readSession(): Session | null {
  const raw = sessionStorage.getItem(TOKEN_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Session;
    if (!parsed.token || parsed.expiresAt <= Date.now() + 30_000) return null;
    return parsed;
  } catch {
    return null;
  }
}

function clientId(): string {
  return usableClientId(localStorage.getItem(WEB_CLIENT_STORAGE_KEY) ?? "");
}

let gis: Promise<void> | null = null;

function ensureGis(): Promise<void> {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  if (gis) return gis;
  gis = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.onload = () => {
      if (window.google?.accounts?.oauth2) resolve();
      else reject(new Error("Google sign-in did not load."));
    };
    script.onerror = () => reject(new Error("Google sign-in did not load."));
    document.head.appendChild(script);
  });
  return gis;
}

let pendingToken: Promise<string> | null = null;

function interactiveToken(id: string): Promise<string> {
  if (pendingToken) return pendingToken;
  pendingToken = ensureGis()
    .then(
      () =>
        new Promise<string>((resolve, reject) => {
          const oauth = window.google?.accounts?.oauth2;
          if (!oauth) {
            reject(new Error("Google sign-in did not load."));
            return;
          }
          const client = oauth.initTokenClient({
            client_id: id,
            scope: SCOPES,
            callback: (response) => {
              if (response.error || !response.access_token) {
                reject(new Error(response.error_description || response.error || "The user closed the sign-in window."));
                return;
              }
              const expiresAt = Date.now() + Math.max(60, response.expires_in ?? 3600) * 1000;
              sessionStorage.setItem(TOKEN_KEY, JSON.stringify({ token: response.access_token, expiresAt }));
              resolve(response.access_token);
            },
            error_callback: (error) => {
              reject(new Error(error.type === "popup_failed_to_open" ? "Google could not open the sign-in window." : "The user closed the sign-in window."));
            },
          });
          client.requestAccessToken({ prompt: "select_account consent" });
        }),
    )
    .finally(() => {
      pendingToken = null;
    });
  return pendingToken;
}

function installChrome(): void {
  const host = globalThis as { __mgChromeShim?: boolean };
  if (host.__mgChromeShim) return;
  host.__mgChromeShim = true;

  const storageListeners = new Set<StorageListener>();
  const alarmListeners = new Set<AlarmListener>();
  const messageListeners = new Set<MessageListener>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const runtime: { id: string; lastError?: { message?: string } } = { id: WEB_RUNTIME_ID };

  function failToken(callback: (token: string) => void, message: string): void {
    runtime.lastError = { message };
    try {
      callback("");
    } finally {
      runtime.lastError = undefined;
    }
  }

  const chromeApi = {
    runtime: {
      id: WEB_RUNTIME_ID,
      get lastError() {
        return runtime.lastError;
      },
      set lastError(value: { message?: string } | undefined) {
        runtime.lastError = value;
      },
      getManifest: () => ({ oauth2: { client_id: clientId() } }),
      sendMessage: (message: unknown, response?: (value: { ok: boolean; error?: string }) => void) => {
        let settled = false;
        const sendResponse = (value: { ok: boolean; error?: string }) => {
          if (settled) return;
          settled = true;
          response?.(value);
        };
        if (!messageListeners.size) {
          sendResponse({ ok: false, error: "No response from the sending queue." });
          return;
        }
        for (const listener of messageListeners) {
          try {
            const keep = listener(message, {}, sendResponse);
            if (keep === true || settled) return;
          } catch (error) {
            const text = error instanceof Error ? error.message : "Queue error";
            runtime.lastError = { message: text };
            sendResponse({ ok: false, error: text });
            runtime.lastError = undefined;
            return;
          }
        }
        if (!settled) sendResponse({ ok: false, error: "No response from the sending queue." });
      },
      onMessage: {
        addListener: (fn: MessageListener) => {
          messageListeners.add(fn);
        },
      },
    },
    identity: {
      getAuthToken: (details: { interactive: boolean }, callback: (token: string) => void) => {
        const session = readSession();
        if (session) {
          callback(session.token);
          return;
        }
        if (!details.interactive) {
          failToken(callback, "The user is not signed in.");
          return;
        }
        const id = clientId();
        if (!id || id.includes("REPLACE_WITH")) {
          failToken(callback, "bad client id");
          return;
        }
        void interactiveToken(id).then(
          (token) => callback(token),
          (error: unknown) => failToken(callback, error instanceof Error ? error.message : "Google did not return a token."),
        );
      },
      removeCachedAuthToken: (details: { token: string }, callback?: () => void) => {
        const session = readSession();
        if (!session || session.token === details.token) sessionStorage.removeItem(TOKEN_KEY);
        callback?.();
      },
      clearAllCachedAuthTokens: (callback?: () => void) => {
        sessionStorage.removeItem(TOKEN_KEY);
        callback?.();
      },
    },
    alarms: {
      create: (name: string, info: { when: number }) => {
        const existing = timers.get(name);
        if (existing) clearTimeout(existing);
        const delay = Math.max(0, info.when - Date.now());
        const timer = setTimeout(() => {
          timers.delete(name);
          for (const listener of alarmListeners) listener({ name });
        }, delay);
        timers.set(name, timer);
      },
      clear: (name: string, callback?: () => void) => {
        const existing = timers.get(name);
        if (existing) clearTimeout(existing);
        timers.delete(name);
        callback?.();
      },
      onAlarm: {
        addListener: (fn: AlarmListener) => {
          alarmListeners.add(fn);
        },
      },
    },
    sidePanel: {
      setPanelBehavior: () => Promise.resolve(),
    },
    storage: {
      local: {
        get: (key: string, callback: (items: Record<string, unknown>) => void) => {
          const raw = localStorage.getItem(key);
          if (!raw) {
            callback({});
            return;
          }
          try {
            callback({ [key]: JSON.parse(raw) as unknown });
          } catch {
            callback({});
          }
        },
        set: (items: Record<string, unknown>, callback?: () => void) => {
          const changes: Record<string, { newValue?: unknown }> = {};
          for (const [key, value] of Object.entries(items)) {
            localStorage.setItem(key, JSON.stringify(value));
            changes[key] = { newValue: value };
          }
          callback?.();
          queueMicrotask(() => {
            for (const listener of storageListeners) listener(changes, "local");
          });
        },
      },
      onChanged: {
        addListener: (fn: StorageListener) => {
          storageListeners.add(fn);
        },
        removeListener: (fn: StorageListener) => {
          storageListeners.delete(fn);
        },
      },
    },
  };

  (globalThis as { chrome?: typeof chromeApi }).chrome = chromeApi;
}

installChrome();
