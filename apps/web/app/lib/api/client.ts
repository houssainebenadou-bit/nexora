/**
 * Low-level API client: in-memory access token, one cookie-refresh
 * retry on 401, JSON/blob requests and error mapping. Endpoint
 * methods live in ./endpoints-* and are assembled in ./index.
 */
import type {
  Role,
  Session,
} from "./types";

/* ------------------------------------------------------------ permissions */

/** MEMBER and above may create records / record movements / ask the AI. */
export function canWrite(role: Role): boolean {
  return role !== "VIEWER";
}

/** ADMIN and above: edit, archive/delete, categories, members, import, cancel orders. */
export function canManage(role: Role): boolean {
  return role === "ADMIN" || role === "OWNER";
}

export function isOwner(role: Role): boolean {
  return role === "OWNER";
}

/* -------------------------------------------------------------- API client */

const API_BASE = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000/api").replace(
  /\/+$/,
  "",
);

export class ApiError extends Error {
  status: number;
  isNetwork: boolean;
  constructor(message: string, status: number, isNetwork = false) {
    super(message);
    this.status = status;
    this.isNetwork = isNetwork;
  }
}

/** Access token lives in memory only — never in localStorage/sessionStorage. */
let accessToken: string | null = null;
let onSessionRefreshed: ((session: Session) => void) | null = null;
let onUnauthorized: (() => void) | null = null;
let refreshInFlight: Promise<Session> | null = null;

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function setSessionHandlers(handlers: {
  onSessionRefreshed: (session: Session) => void;
  onUnauthorized: () => void;
}): void {
  onSessionRefreshed = handlers.onSessionRefreshed;
  onUnauthorized = handlers.onUnauthorized;
}

async function parseError(res: Response): Promise<ApiError> {
  let message = `HTTP ${res.status}`;
  try {
    const body = (await res.json()) as { message?: string | string[] };
    if (Array.isArray(body.message)) message = body.message.join(" · ");
    else if (typeof body.message === "string" && body.message) message = body.message;
  } catch {
    // non-JSON error body: keep the HTTP status message
  }
  return new ApiError(message, res.status);
}

/** Internal: no 401-refresh retry (auth endpoints). Not re-exported by ./index. */
export async function rawRequest<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: init.method ?? "GET",
      credentials: "include", // refresh-token httpOnly cookie
      headers: {
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new ApiError("network", 0, true);
  }
  if (!res.ok) throw await parseError(res);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** POST /auth/refresh using the httpOnly cookie; deduped while in flight. */
export function refreshSession(): Promise<Session> {
  if (!refreshInFlight) {
    refreshInFlight = rawRequest<Session>("/auth/refresh", { method: "POST" })
      .then((session) => {
        accessToken = session.accessToken;
        return session;
      })
      .finally(() => {
        refreshInFlight = null;
      });
  }
  return refreshInFlight;
}

const AUTH_PATHS = ["/auth/login", "/auth/register", "/auth/refresh", "/auth/logout"];

/**
 * Authenticated request. On 401 (outside auth endpoints) it tries one
 * cookie refresh, retries the original request once, and if the refresh
 * fails it clears the token and notifies the app to return to login.
 */
export async function request<T>(
  path: string,
  init: { method?: string; body?: unknown } = {},
): Promise<T> {
  try {
    return await rawRequest<T>(path, init);
  } catch (err) {
    const is401 = err instanceof ApiError && err.status === 401;
    const isAuthPath = AUTH_PATHS.some((p) => path.startsWith(p));
    if (!is401 || isAuthPath) throw err;
    let session: Session;
    try {
      session = await refreshSession();
    } catch (refreshErr) {
      if (refreshErr instanceof ApiError && refreshErr.isNetwork) {
        // Offline, not unauthorized: keep the in-memory session and let
        // the caller surface the network error / queue the work.
        throw refreshErr;
      }
      accessToken = null;
      onUnauthorized?.();
      throw err;
    }
    onSessionRefreshed?.(session);
    return rawRequest<T>(path, init);
  }
}

async function rawBlob(path: string): Promise<Blob> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: "GET",
      credentials: "include",
      headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
    });
  } catch {
    throw new ApiError("network", 0, true);
  }
  if (!res.ok) throw await parseError(res);
  return res.blob();
}

/** Authenticated binary download with the same one-refresh retry as request(). */
export async function requestBlob(path: string): Promise<Blob> {
  try {
    return await rawBlob(path);
  } catch (err) {
    if (!(err instanceof ApiError) || err.status !== 401) throw err;
    let session: Session;
    try {
      session = await refreshSession();
    } catch (refreshErr) {
      if (refreshErr instanceof ApiError && refreshErr.isNetwork) throw refreshErr;
      accessToken = null;
      onUnauthorized?.();
      throw err;
    }
    onSessionRefreshed?.(session);
    return rawBlob(path);
  }
}

/** Human-readable message for an unknown thrown error, honouring i18n. */
export function errorMessage(
  err: unknown,
  dict: { common: { genericError: string; apiUnavailable: string } },
): string {
  if (err instanceof ApiError) {
    if (err.isNetwork) return dict.common.apiUnavailable;
    if (err.message && err.message !== "network") return err.message;
  }
  return dict.common.genericError;
}
