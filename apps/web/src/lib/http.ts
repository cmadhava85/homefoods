import { t } from "@localmeals/i18n";
import { API_BASE } from "./api";
import { localeHeaders, readStoredLocale } from "./locale";

/**
 * Read a JSON response body without throwing: gateway / proxy error pages (HTML) and empty
 * bodies become `{}`, so callers can fall back to a friendly message instead of a parse error.
 */
export async function readJson(res: Response): Promise<Record<string, unknown>> {
  try {
    const value: unknown = await res.json();
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * The server's error text when it sent one, otherwise the given fallback. A body we could not read
 * (HTML error page) carries only a generic placeholder, so the caller's more specific fallback wins.
 */
export function errorText(json: Record<string, unknown>, fallback: string): string {
  if (json.unreadable === true) return fallback;
  return typeof json.error === "string" && json.error.trim() ? json.error : fallback;
}

/** `fetch` rejects with a TypeError when the request never got a response (offline, DNS, reset). */
export function isNetworkError(err: unknown): boolean {
  return err instanceof TypeError;
}

/** True for the synthetic response `apiFetch` returns when the request never reached the API. */
export function isNetworkFailure(json: Record<string, unknown>): boolean {
  return json.network === true;
}

function networkFailureResponse(): Response {
  return new Response(
    JSON.stringify({ error: t(readStoredLocale(), "error.network"), network: true }),
    { status: 503, headers: { "Content-Type": "application/json" } },
  );
}

/** `res.json()` that never throws: HTML / empty error pages read as a translated generic error. */
function withSafeJson(res: Response): Response {
  const original = res.json.bind(res);
  Object.defineProperty(res, "json", {
    configurable: true,
    value: async () => {
      try {
        return await original();
      } catch {
        return res.ok ? {} : { error: t(readStoredLocale(), "error.generic"), unreadable: true };
      }
    },
  });
  return res;
}

/**
 * Browser call to the API that never throws for a lost connection (returns a 503 with a translated
 * message and `network: true`) or a non-JSON error page. Aborts still reject.
 */
export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(localeHeaders());
  new Headers(init.headers).forEach((v, k) => headers.set(k, v));
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, { credentials: "include", ...init, headers });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    return networkFailureResponse();
  }
  return withSafeJson(res);
}
