import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { isAdminUiPath, toInternalAdminPath } from "./lib/adminPath";

/** Soft gate: require `lm_session` cookie for desk/account surfaces. API still enforces auth. */
const PROTECTED = [
  /^\/cook(?:\/|$)/,
  /^\/orders(?:\/|$)/,
  /^\/account(?:\/|$)/,
  /^\/family(?:\/|$)/,
  /^\/catering(?:\/|$)/,
];

/** Public cook enrollment — not a desk route. */
const PUBLIC_COOK = [/^\/cook\/onboard(?:\/|$)/];

function buildCsp(nonce: string) {
  // Next.js Fast Refresh needs 'unsafe-eval' in development only.
  const scriptSrc = [
    "'self'",
    `'nonce-${nonce}'`,
    "'strict-dynamic'",
    process.env.NODE_ENV === "production" ? null : "'unsafe-eval'",
  ]
    .filter(Boolean)
    .join(" ");

  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    // HMR websocket in next dev
    process.env.NODE_ENV === "production"
      ? "connect-src 'self'"
      : "connect-src 'self' ws: wss:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join("; ");
}

function withSecurityHeaders(res: NextResponse, nonce: string) {
  res.headers.set("Content-Security-Policy", buildCsp(nonce));
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(self)");
  // HSTS only on HTTPS production (Cloud Run / custom domain). Skip localhost.
  if (process.env.NODE_ENV === "production") {
    res.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
  }
  return res;
}

export function middleware(req: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const requestHeaders = new Headers(req.headers);
  requestHeaders.set("x-nonce", nonce);

  const { pathname } = req.nextUrl;

  // Guessable `/admin` UI is closed — use the obscure ops path instead.
  if (pathname === "/admin" || pathname.startsWith("/admin/")) {
    return withSecurityHeaders(new NextResponse("Not Found", { status: 404 }), nonce);
  }

  // Dev-only WhatsApp simulator (hard-coded test personas) — hidden on deployed builds.
  if (
    (pathname === "/wa" || pathname.startsWith("/wa/")) &&
    process.env.NODE_ENV === "production" &&
    process.env.ENABLE_WA_SIMULATOR !== "true"
  ) {
    return withSecurityHeaders(NextResponse.rewrite(new URL("/__not-found", req.url)), nonce);
  }

  // Temporary solo-kitchen launch: marketplace entry → that kitchen only.
  // Prefer SOLO_KITCHEN_SLUG (runtime Cloud Run) then NEXT_PUBLIC_ (build-time).
  const soloSlug = (
    process.env.SOLO_KITCHEN_SLUG ||
    process.env.NEXT_PUBLIC_SOLO_KITCHEN_SLUG ||
    ""
  )
    .trim()
    .toLowerCase();
  const soloOk = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(soloSlug);
  if (soloOk) {
    const kitchenPath = `/kitchen/${soloSlug}`;
    if (pathname === "/" || pathname === "/discover") {
      return withSecurityHeaders(NextResponse.redirect(new URL(kitchenPath, req.url)), nonce);
    }
    if (pathname === "/cook/onboard" || pathname.startsWith("/cook/onboard/")) {
      return withSecurityHeaders(NextResponse.redirect(new URL(kitchenPath, req.url)), nonce);
    }
    // Own-kitchen site: any other /kitchen/:slug → the solo kitchen (keep /party etc.).
    const kitchenMatch = pathname.match(/^\/kitchen\/([^/]+)(\/.*)?$/);
    if (kitchenMatch && kitchenMatch[1] !== soloSlug) {
      const rest = kitchenMatch[2] ?? "";
      return withSecurityHeaders(
        NextResponse.redirect(new URL(`${kitchenPath}${rest}${req.nextUrl.search}`, req.url)),
        nonce,
      );
    }
  } else {
    const hideOnboard = ["1", "true", "yes"].includes(
      (process.env.NEXT_PUBLIC_HIDE_COOK_ONBOARD ?? "").trim().toLowerCase(),
    );
    if (hideOnboard && (pathname === "/cook/onboard" || pathname.startsWith("/cook/onboard/"))) {
      return withSecurityHeaders(NextResponse.redirect(new URL("/", req.url)), nonce);
    }
  }

  const opsPath = isAdminUiPath(pathname);
  const needsAuth =
    (opsPath ||
      (PROTECTED.some((re) => re.test(pathname)) &&
        !PUBLIC_COOK.some((re) => re.test(pathname)))) &&
    !req.cookies.get("lm_session")?.value;
  if (needsAuth) {
    const role = opsPath
      ? "admin"
      : pathname.startsWith("/cook")
        ? "cook"
        : "customer";
    const login = new URL("/login", req.url);
    login.searchParams.set("role", role);
    login.searchParams.set("next", pathname);
    return withSecurityHeaders(NextResponse.redirect(login), nonce);
  }

  if (opsPath) {
    const internal = toInternalAdminPath(pathname);
    if (internal) {
      const url = req.nextUrl.clone();
      url.pathname = internal;
      return withSecurityHeaders(
        NextResponse.rewrite(url, { request: { headers: requestHeaders } }),
        nonce,
      );
    }
  }

  return withSecurityHeaders(
    NextResponse.next({
      request: { headers: requestHeaders },
    }),
    nonce,
  );
}

export const config = {
  matcher: [
    /*
     * Apply CSP + soft auth gate to app routes; skip static assets.
     */
    "/((?!_next/static|_next/image|favicon.ico|uploads/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
