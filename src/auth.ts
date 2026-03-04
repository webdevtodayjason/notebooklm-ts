import { readFile } from "node:fs/promises";

import { getStoragePath } from "./paths.js";
import { containsGoogleAuthRedirect, isGoogleAuthRedirect } from "./url-utils.js";

const MINIMUM_REQUIRED_COOKIES = new Set(["SID"]);
const ALLOWED_COOKIE_DOMAINS = new Set([
  ".google.com",
  "notebooklm.google.com",
  ".googleusercontent.com",
]);

export type CookieMap = Record<string, string>;

export interface StorageCookie {
  name?: unknown;
  value?: unknown;
  domain?: unknown;
}

export interface StorageState {
  cookies?: StorageCookie[];
  [key: string]: unknown;
}

export class AuthTokens {
  cookies: CookieMap;
  csrfToken: string;
  sessionId: string;

  constructor(cookies: CookieMap, csrfToken: string, sessionId: string) {
    this.cookies = cookies;
    this.csrfToken = csrfToken;
    this.sessionId = sessionId;
  }

  get cookieHeader(): string {
    return Object.entries(this.cookies)
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");
  }

  static async fromStorage(path?: string): Promise<AuthTokens> {
    const cookies = await loadAuthFromStorage(path);
    const { csrfToken, sessionId } = await fetchTokens(cookies);
    return new AuthTokens(cookies, csrfToken, sessionId);
  }
}

function isGoogleDomain(domain: string): boolean {
  if (domain === ".google.com") {
    return true;
  }

  // Accept common regional domains like .google.de, .google.co.uk, .google.com.sg.
  return /^\.google\.(?:[a-z]{2,3}|co\.[a-z]{2}|com\.[a-z]{2})$/i.test(domain);
}

function isAllowedAuthDomain(domain: string): boolean {
  return ALLOWED_COOKIE_DOMAINS.has(domain) || isGoogleDomain(domain);
}

export function extractCookiesFromStorage(storageState: StorageState): CookieMap {
  const cookies: CookieMap = {};
  const cookieDomains: Record<string, string> = {};

  for (const cookie of storageState.cookies ?? []) {
    const domain = typeof cookie.domain === "string" ? cookie.domain : "";
    const name = typeof cookie.name === "string" ? cookie.name : "";
    const value = typeof cookie.value === "string" ? cookie.value : "";

    if (!name || !value || !isAllowedAuthDomain(domain)) {
      continue;
    }

    const isBaseDomain = domain === ".google.com";
    if (!(name in cookies) || isBaseDomain) {
      cookies[name] = value;
      cookieDomains[name] = domain;
    }
  }

  const missing = [...MINIMUM_REQUIRED_COOKIES].filter((cookie) => !(cookie in cookies));
  if (missing.length > 0) {
    const found = Object.keys(cookies).slice(0, 8).join(", ") || "none";
    throw new Error(
      `Missing required cookies: ${missing.join(", ")}. Found: ${found}. Run login again.`,
    );
  }

  return cookies;
}

function parseStorageState(raw: string): StorageState {
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Storage state must be a JSON object.");
  }

  const state = parsed as StorageState;
  if (!Array.isArray(state.cookies)) {
    throw new Error("Storage state must include a cookies array.");
  }

  return state;
}

async function loadStorageState(path?: string): Promise<StorageState> {
  if (path) {
    const raw = await readFile(path, "utf8");
    return parseStorageState(raw);
  }

  if (Object.prototype.hasOwnProperty.call(process.env, "NOTEBOOKLM_AUTH_JSON")) {
    const authJson = process.env.NOTEBOOKLM_AUTH_JSON?.trim() ?? "";
    if (!authJson) {
      throw new Error("NOTEBOOKLM_AUTH_JSON is set but empty.");
    }
    return parseStorageState(authJson);
  }

  const raw = await readFile(getStoragePath(), "utf8");
  return parseStorageState(raw);
}

export async function loadAuthFromStorage(path?: string): Promise<CookieMap> {
  const storageState = await loadStorageState(path);
  return extractCookiesFromStorage(storageState);
}

export function extractCsrfFromHtml(html: string, finalUrl = ""): string {
  const match = html.match(/"SNlM0e"\s*:\s*"([^"]+)"/);
  if (!match) {
    if (isGoogleAuthRedirect(finalUrl) || containsGoogleAuthRedirect(html)) {
      throw new Error("Authentication expired or invalid.");
    }
    throw new Error(`CSRF token not found in NotebookLM HTML. URL: ${finalUrl}`);
  }
  return match[1];
}

export function extractSessionIdFromHtml(html: string, finalUrl = ""): string {
  const match = html.match(/"FdrFJe"\s*:\s*"([^"]+)"/);
  if (!match) {
    if (isGoogleAuthRedirect(finalUrl) || containsGoogleAuthRedirect(html)) {
      throw new Error("Authentication expired or invalid.");
    }
    throw new Error(`Session ID not found in NotebookLM HTML. URL: ${finalUrl}`);
  }
  return match[1];
}

export async function fetchTokens(
  cookies: CookieMap,
): Promise<{ csrfToken: string; sessionId: string }> {
  const cookieHeader = Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");

  const response = await fetch("https://notebooklm.google.com/", {
    method: "GET",
    headers: {
      Cookie: cookieHeader,
    },
    redirect: "follow",
  });

  if (!response.ok) {
    throw new Error(`Token fetch failed with HTTP ${response.status}`);
  }

  const finalUrl = response.url;
  if (isGoogleAuthRedirect(finalUrl)) {
    throw new Error(`Authentication expired. Redirected to ${finalUrl}`);
  }

  const html = await response.text();
  const csrfToken = extractCsrfFromHtml(html, finalUrl);
  const sessionId = extractSessionIdFromHtml(html, finalUrl);

  return { csrfToken, sessionId };
}
