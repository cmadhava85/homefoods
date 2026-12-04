/**
 * Ops roles. ADMIN_SCOPES="+919900000001=OWNER;+919811111111=SUPPORT;+919822222222=FINANCE,SUPPORT".
 * When ADMIN_SCOPES is unset, every admin is OWNER. When it is set, unlisted admin mobiles
 * get no scopes (fail closed) — add them explicitly.
 */
export type AdminScope = "OWNER" | "SUPPORT" | "FINANCE" | "PLATFORM";

const ALL_SCOPES: readonly AdminScope[] = ["OWNER", "SUPPORT", "FINANCE", "PLATFORM"];

/** First matching rule wins; other /admin routes need SUPPORT. */
const RULES: ReadonlyArray<{ method?: string; pattern: RegExp; anyOf: AdminScope[] }> = [
  { pattern: /^\/admin\/(me|audit)$/, anyOf: ["SUPPORT", "FINANCE", "PLATFORM"] },
  { pattern: /^\/admin\/(features|pricing|session-policy|ads)(\/|$)/, anyOf: ["PLATFORM"] },
  { pattern: /^\/admin\/settlements(\/|$)/, anyOf: ["FINANCE"] },
  { pattern: /^\/admin\/cooks\/:id\/(payout-details|commission)$/, anyOf: ["FINANCE"] },
  { pattern: /^\/admin\/analytics\//, anyOf: ["FINANCE"] },
  {
    pattern: /^\/admin\/catering\/bookings\/:publicId\/(manual-payment|cook-paid|retry-refund)$/,
    anyOf: ["FINANCE"],
  },
  { pattern: /^\/admin\/orders\/:publicId\/reconcile-payment$/, anyOf: ["FINANCE"] },
  { method: "POST", pattern: /^\/orders\/:publicId\/refund$/, anyOf: ["FINANCE", "SUPPORT"] },
  // Scheduler/job token callers are not ADMIN — these rules only bind ADMIN sessions.
  { pattern: /^\/internal\/settlements(\/|$)/, anyOf: ["FINANCE"] },
  { pattern: /^\/internal\/ops\/(refunds|holds)$/, anyOf: ["FINANCE", "SUPPORT"] },
  { pattern: /^\/internal\/ops\/cooks\/:id\/pause$/, anyOf: ["SUPPORT"] },
  { pattern: /^\/internal\/ops\/(expire-unpaid|retention|webhooks|logistics)(\/|$)/, anyOf: ["FINANCE"] },
  { pattern: /^\/admin\//, anyOf: ["SUPPORT"] },
];

export function parseAdminScopes(
  raw: string | undefined,
  normalize: (m: string) => string,
): Map<string, Set<AdminScope>> {
  const out = new Map<string, Set<AdminScope>>();
  for (const entry of (raw ?? "").split(";")) {
    const [mobile, scopes] = entry.split("=");
    if (!mobile?.trim() || !scopes?.trim()) continue;
    const set = new Set(
      scopes
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter((s): s is AdminScope => (ALL_SCOPES as readonly string[]).includes(s)),
    );
    if (set.size) out.set(normalize(mobile.trim()), set);
  }
  return out;
}

/** Scopes needed for a route (null = not an ops-scoped route). */
export function requiredAdminScopes(method: string, routeUrl: string): AdminScope[] | null {
  for (const r of RULES) {
    if (r.method && r.method !== method.toUpperCase()) continue;
    if (r.pattern.test(routeUrl)) return r.anyOf;
  }
  return null;
}

export function adminMayAccess(granted: ReadonlySet<AdminScope>, required: AdminScope[] | null): boolean {
  if (!required || granted.has("OWNER")) return true;
  return required.some((s) => granted.has(s));
}
