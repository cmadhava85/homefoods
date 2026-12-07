/**
 * Verify Google-signed OIDC ID tokens (Cloud Scheduler → API).
 * Audience + service-account email must match INTERNAL_OIDC_* env.
 */

import { OAuth2Client } from "google-auth-library";

export type OidcPayload = { email?: string; aud?: string | string[] };

/** Injectable for unit tests (avoids live JWKS). */
export type OidcTokenVerifier = (token: string, audience: string) => Promise<OidcPayload | null>;

let testVerifier: OidcTokenVerifier | null = null;

export function setOidcTokenVerifierForTests(v: OidcTokenVerifier | null): void {
  testVerifier = v;
}

const client = new OAuth2Client();

async function defaultVerify(token: string, audience: string): Promise<OidcPayload | null> {
  try {
    const ticket = await client.verifyIdToken({ idToken: token, audience });
    const payload = ticket.getPayload();
    if (!payload) return null;
    return { email: payload.email, aud: payload.aud };
  } catch {
    return null;
  }
}

/**
 * Returns true when Authorization Bearer is a Google ID token for our run SA
 * and INTERNAL_OIDC_AUDIENCE is configured. No-op (false) when audience unset.
 */
export async function googleOidcAccepted(
  headers: Record<string, string | string[] | undefined>,
): Promise<boolean> {
  const audience = process.env.INTERNAL_OIDC_AUDIENCE?.trim();
  if (!audience) return false;

  const raw = headers.authorization ?? headers.Authorization;
  const auth = typeof raw === "string" ? raw : Array.isArray(raw) ? raw[0] : undefined;
  if (!auth?.startsWith("Bearer ")) return false;
  const token = auth.slice("Bearer ".length).trim();
  if (token.length < 20) return false;

  const verify = testVerifier ?? defaultVerify;
  const payload = await verify(token, audience);
  if (!payload?.email) return false;

  const expectedEmail = process.env.INTERNAL_OIDC_SA_EMAIL?.trim();
  // Production must pin the Scheduler SA; without it any token for this audience would pass.
  if (!expectedEmail) {
    if (process.env.NODE_ENV === "production") return false;
    return true;
  }
  if (payload.email !== expectedEmail) return false;

  return true;
}
