import { timingSafeEqual } from "node:crypto";
import type { Db } from "@localmeals/db";
import {
  getSessionUserFromRequestAsync,
  requireRole,
  type AuthRole,
  type SessionUser,
} from "./auth.js";
import { googleOidcAccepted } from "./googleOidc.js";

export type InternalAuthResult =
  | { kind: "token"; caller: JobCaller }
  | { kind: "session"; user: SessionUser };

/** Allowed values for `X-Job-Caller` on internal-token / OIDC job traffic. */
export const JOB_CALLERS = ["scheduler", "worker", "owner"] as const;
export type JobCaller = (typeof JOB_CALLERS)[number];

function headerValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const lower = name.toLowerCase();
  const raw = headers[lower] ?? headers[name];
  return typeof raw === "string" ? raw : Array.isArray(raw) ? raw[0] : undefined;
}

function headerToken(
  headers: Record<string, string | string[] | undefined>,
): string | undefined {
  return headerValue(headers, "x-internal-token");
}

function tokensEqual(a: string, b: string) {
  try {
    const ba = Buffer.from(a);
    const bb = Buffer.from(b);
    if (ba.length !== bb.length) return false;
    return timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}

/**
 * Resolve audit actor for Scheduler / worker jobs.
 * Unknown or missing header → `"owner"` (legacy internal-token callers).
 */
export function resolveJobCaller(
  headers: Record<string, string | string[] | undefined>,
): JobCaller {
  const raw = (headerValue(headers, "x-job-caller") ?? "").trim().toLowerCase();
  if ((JOB_CALLERS as readonly string[]).includes(raw)) return raw as JobCaller;
  return "owner";
}

/**
 * Migration stub: when `INTERNAL_OIDC_STUB=true`, accept any non-empty
 * `Authorization: Bearer …` as Scheduler OIDC. Prefer real JWKS via
 * `INTERNAL_OIDC_AUDIENCE` (+ optional `INTERNAL_OIDC_SA_EMAIL`). Never leave
 * the stub on in long-lived prod.
 */
export function oidcStubAccepted(
  headers: Record<string, string | string[] | undefined>,
): boolean {
  if (process.env.INTERNAL_OIDC_STUB !== "true") return false;
  const auth = headerValue(headers, "authorization");
  if (!auth?.startsWith("Bearer ")) return false;
  const token = auth.slice("Bearer ".length).trim();
  return token.length >= 20;
}

/**
 * Cloud Scheduler / worker shared secret, Google OIDC, stub, **or** cook/admin session.
 *
 * - Matching `X-Internal-Token` when `INTERNAL_JOB_TOKEN` is set.
 * - Google-signed OIDC when `INTERNAL_OIDC_AUDIENCE` is set (Scheduler / Pub/Sub).
 * - Optional stub (`INTERNAL_OIDC_STUB=true`) for local migration only.
 * - Local/dev with no token configured stays open (tests / cook desk without auth).
 * - Production requires job token and/or OIDC audience, or a valid staff session.
 */
export async function assertInternalOrRoles(
  db: Db,
  headers: Record<string, string | string[] | undefined>,
  roles: AuthRole[],
): Promise<InternalAuthResult> {
  const expected = process.env.INTERNAL_JOB_TOKEN?.trim();
  const got = headerToken(headers);
  const caller = resolveJobCaller(headers);
  const jobCaller = (fallback: JobCaller): JobCaller =>
    caller === "owner" ? fallback : caller;

  if (expected && got && tokensEqual(expected, got)) {
    return { kind: "token", caller };
  }

  if (await googleOidcAccepted(headers)) {
    return { kind: "token", caller: jobCaller("scheduler") };
  }

  if (oidcStubAccepted(headers)) {
    return { kind: "token", caller: jobCaller("scheduler") };
  }

  if (!expected && process.env.NODE_ENV !== "production") {
    return { kind: "token", caller };
  }

  if (process.env.NODE_ENV === "production" && !expected && !process.env.INTERNAL_OIDC_AUDIENCE?.trim()) {
    throw new Error("INTERNAL_JOB_TOKEN or INTERNAL_OIDC_AUDIENCE is required in production");
  }

  const user = requireRole(await getSessionUserFromRequestAsync(db, headers), roles);
  return { kind: "session", user };
}
