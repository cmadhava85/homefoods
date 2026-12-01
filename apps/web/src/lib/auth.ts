import { localeHeaders } from "./locale";
import { apiFetch } from "./http";
import { requestIdFromResponse, withRequestRef } from "./requestRef";

export type AuthRole = "CUSTOMER" | "COOK" | "ADMIN";

export type AuthUser = {
  mobile: string;
  role: AuthRole;
  fullName: string;
  pinCode?: string;
  cookSlug?: string;
  cookId?: string;
};

/** Profile cache only — session token lives in HttpOnly `lm_session` cookie. */
const USER_KEY = "lm_user";
/** Legacy Bearer token (migrated away; still sent if present). */
const TOKEN_KEY = "lm_token";

/** Some browsers / webviews throw on any localStorage access; the cookie session still works. */
function storage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function getToken(): string | null {
  try {
    return storage()?.getItem(TOKEN_KEY) ?? null;
  } catch {
    return null;
  }
}

export function getStoredUser(): AuthUser | null {
  try {
    const raw = storage()?.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as AuthUser) : null;
  } catch {
    return null;
  }
}

export function setSession(_token: string | null, user: AuthUser) {
  // Prefer cookie session; drop any legacy Bearer token from localStorage.
  try {
    storage()?.removeItem(TOKEN_KEY);
    storage()?.setItem(USER_KEY, JSON.stringify(user));
  } catch {
    /* storage blocked or full — the HttpOnly session cookie still signs the user in */
  }
}

export function clearSession() {
  try {
    storage()?.removeItem(TOKEN_KEY);
    storage()?.removeItem(USER_KEY);
  } catch {
    /* storage blocked */
  }
}

export async function authFetch(path: string, init: RequestInit = {}) {
  const token = getToken();
  const headers = new Headers(localeHeaders());
  new Headers(init.headers).forEach((v, k) => headers.set(k, v));
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (
    init.body &&
    typeof init.body === "string" &&
    !headers.has("Content-Type")
  ) {
    headers.set("Content-Type", "application/json");
  }
  return apiFetch(path, { ...init, headers, credentials: "include" });
}

export async function requestOtp(mobile: string, role: AuthRole) {
  const res = await apiFetch(`/auth/otp/request`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", ...localeHeaders() },
    body: JSON.stringify({ mobile, role }),
  });
  const json = await res.json();
  if (!res.ok) {
    throw new Error(
      withRequestRef(json.error ?? "Could not send OTP", requestIdFromResponse(res, json)),
    );
  }
  return json as { mobile: string; mockCode?: string };
}

export async function verifyOtp(mobile: string, role: AuthRole, code: string) {
  const res = await apiFetch(`/auth/otp/verify`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", ...localeHeaders() },
    body: JSON.stringify({ mobile, role, code }),
  });
  const json = await res.json();
  if (!res.ok) {
    throw new Error(
      withRequestRef(json.error ?? "Invalid OTP", requestIdFromResponse(res, json)),
    );
  }
  setSession(null, json.user);
  return json.user as AuthUser;
}

/**
 * Current session user. Signs out only when the API says the session is invalid (401/403); when the
 * API is unreachable or failing, the cached user is kept so a network blip never logs anyone out.
 */
export async function fetchMe() {
  const res = await authFetch("/auth/me");
  if (res.status === 401 || res.status === 403) {
    clearSession();
    return null;
  }
  if (!res.ok) return getStoredUser();
  const json = await res.json();
  if (!json?.user) return getStoredUser();
  setSession(null, json.user);
  return json.user as AuthUser;
}

export async function logout() {
  try {
    await authFetch("/auth/logout", { method: "POST" });
  } finally {
    clearSession();
  }
}

export function loginPath(role: AuthRole, next?: string, switchAccount = false) {
  const q = new URLSearchParams({ role: role.toLowerCase() });
  if (next) q.set("next", next);
  if (switchAccount) q.set("switch", "1");
  return `/login?${q}`;
}
