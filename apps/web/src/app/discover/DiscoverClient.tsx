"use client";

import { apiFetch } from "@/lib/http";
import { formatInrAmount } from "@/lib/money";
import { uploadSrc } from "@/lib/uploadUrl";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/components/AuthProvider";
import { useLocale } from "@/components/LocaleProvider";
import { authFetch, loginPath } from "@/lib/auth";
import { flagOn, useFeatureFlags } from "@/lib/features";
import { friendlyServiceDate } from "@/lib/serviceDate";

type Cook = {
  id: string;
  kitchenName: string;
  slugHandle: string;
  pinCode: string;
  fssaiNumber: string | null;
  lunchCutoff?: string;
  deliveryWindow?: string | null;
  orderingOpen?: boolean;
  nextServiceDate?: string | null;
  openStatusLabel?: string;
  coverImageUrl?: string | null;
  photoUrl?: string | null;
  fromPricePaise?: number | null;
  cuisineTags?: string[];
  bio?: string | null;
  platesThisWeek?: number;
  reviews?: { average: number | null; count: number; public: boolean };
  sponsored?: boolean;
};

function kitchenInitials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
}

type ExternalAd = {
  id: number;
  title: string;
  body: string | null;
  ctaUrl: string | null;
  imageUrl: string | null;
};

type MyKitchen = {
  id: string;
  kitchenName: string;
  slugHandle: string;
  followed?: boolean;
  favorited?: boolean;
  recent?: boolean;
  orderingOpen?: boolean;
  nextServiceDate?: string | null;
  openStatusLabel?: string;
};

type Recommendation = {
  slugHandle: string;
  kitchenName: string;
  orderingOpen: boolean;
  reason: "cuisine" | "rated" | "nearby";
  sharedTags: string[];
};

const PIN_KEY = "lm_pin";

export function DiscoverClient() {
  const { user } = useAuth();
  const { t, locale } = useLocale();

  function openLabel(
    k: Pick<Cook, "orderingOpen" | "openStatusLabel" | "nextServiceDate" | "lunchCutoff">,
  ) {
    // Prefer localized copy — API openStatusLabel is English-only.
    if (k.orderingOpen) {
      return t("discover.openBy", { cutoff: k.lunchCutoff ?? "08:00" });
    }
    if (k.nextServiceDate) {
      return t("discover.closedNext", {
        date: friendlyServiceDate(k.nextServiceDate, locale, {
          today: t("common.today"),
          tomorrow: t("common.tomorrow"),
        }),
      });
    }
    return t("discover.closedNow");
  }
  const [pin, setPin] = useState("");
  const [pinDraft, setPinDraft] = useState("");
  const [pinReady, setPinReady] = useState(false);
  const [kitchens, setKitchens] = useState<Cook[]>([]);
  const [externalAds, setExternalAds] = useState<ExternalAd[]>([]);
  const [mine, setMine] = useState<MyKitchen[]>([]);
  const flags = useFeatureFlags();
  const recsOn = flagOn(flags, "recommendations_enabled");
  const waitlistOn = flagOn(flags, "area_waitlist_enabled");
  const [recs, setRecs] = useState<Recommendation[]>([]);
  const [waitlisted, setWaitlisted] = useState<string | null>(null);
  const [waitlistBusy, setWaitlistBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [pinErr, setPinErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(PIN_KEY);
      if (saved && /^\d{6}$/.test(saved)) {
        setPin(saved);
        setPinDraft(saved);
      }
    } catch {
      /* ignore */
    } finally {
      setPinReady(true);
    }
  }, []);

  const load = useCallback((p: string) => {
    if (!/^\d{6}$/.test(p)) {
      setLoading(false);
      setKitchens([]);
      setExternalAds([]);
      return;
    }
    setLoading(true);
    setErr(null);
    Promise.all([
      apiFetch(`/kitchens?pin=${encodeURIComponent(p)}`).then(async (r) => {
        const json = await r.json();
        if (!r.ok) throw new Error(json.error ?? "Could not load kitchens");
        return Array.isArray(json) ? (json as Cook[]) : [];
      }),
      apiFetch(`/ads?pin=${encodeURIComponent(p)}`)
        .then(async (r) => {
          const json = await r.json();
          if (!r.ok) return [] as ExternalAd[];
          return json.adsEnabled && Array.isArray(json.external)
            ? (json.external as ExternalAd[])
            : [];
        })
        .catch(() => [] as ExternalAd[]),
    ])
      .then(([ks, ads]) => {
        setKitchens(ks);
        setExternalAds(ads);
      })
      .catch((e) => setErr((e as Error).message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!pinReady) return;
    load(pin);
  }, [pin, pinReady, load]);

  useEffect(() => {
    if (!user || user.role !== "CUSTOMER") {
      setMine([]);
      return;
    }
    let cancelled = false;
    authFetch("/me/profile")
      .then(async (r) => {
        const json = await r.json();
        if (!r.ok || cancelled) return;
        const p = String(json.pinCode ?? "");
        if (/^\d{6}$/.test(p)) {
          try {
            localStorage.setItem(PIN_KEY, p);
          } catch {
            /* ignore */
          }
          setPin(p);
          setPinDraft(p);
        }
      })
      .catch(() => undefined);
    authFetch("/me/kitchens")
      .then(async (r) => {
        const json = await r.json();
        if (!r.ok || cancelled) return;
        setMine((json.kitchens as MyKitchen[]) ?? []);
      })
      .catch(() => {
        if (!cancelled) setMine([]);
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  useEffect(() => {
    if (!recsOn || user?.role !== "CUSTOMER") {
      setRecs([]);
      return;
    }
    let cancelled = false;
    authFetch("/me/recommendations")
      .then(async (r) => {
        if (!r.ok || cancelled) return;
        setRecs(((await r.json()).kitchens as Recommendation[]) ?? []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [recsOn, user, pin]);

  async function joinWaitlist() {
    setWaitlistBusy(true);
    setErr(null);
    try {
      const res = await authFetch("/me/area-waitlist", {
        method: "POST",
        body: JSON.stringify({ pinCode: pin }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? t("error.generic"));
      setWaitlisted(pin);
    } catch (e) {
      setErr(e instanceof Error ? e.message : t("error.generic"));
    } finally {
      setWaitlistBusy(false);
    }
  }

  async function applyPin() {
    const next = pinDraft.trim();
    if (!/^\d{6}$/.test(next)) {
      setPinErr(t("home.pinInvalid"));
      return;
    }
    setPinErr(null);
    setErr(null);
    try {
      localStorage.setItem(PIN_KEY, next);
    } catch {
      /* ignore */
    }
    setPin(next);
    if (user?.role === "CUSTOMER") {
      try {
        const res = await authFetch("/me/profile", {
          method: "PATCH",
          body: JSON.stringify({ pinCode: next }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error ?? "Could not save pin");
      } catch (e) {
        setErr(e instanceof Error ? e.message : "Could not save pin to account");
      }
    }
  }

  return (
    <main className="discover-page" aria-busy={loading}>
      <header className="discover-hero">
        <div className="discover-hero-copy">
          <p className="discover-kicker">
            {t("discover.areaKicker", { area: pin ? `PIN ${pin}` : t("discover.areaPrompt") })}
          </p>
          <h1>{t("discover.title")}</h1>
          <p className="discover-lead">{t("discover.lead")}</p>
          <form
            className="discover-pin"
            onSubmit={(event) => {
              event.preventDefault();
              void applyPin();
            }}
          >
            <label>
              <span className="muted">{t("discover.yourPin")}</span>
              <input
                type="text"
                inputMode="numeric"
                maxLength={20}
                placeholder={t("discover.pinPlaceholder")}
                value={pinDraft}
                onChange={(e) => {
                  setPinDraft(e.target.value);
                  if (pinErr) setPinErr(null);
                }}
                aria-label={t("discover.yourPin")}
                aria-invalid={pinErr ? true : undefined}
                aria-describedby={pinErr ? "discover-pin-error" : undefined}
              />
            </label>
            <button className="btn sm" type="submit">
              {pin ? t("common.update") : t("discover.noPinCta")}
            </button>
          </form>
        </div>
      </header>

      {mine.length > 0 ? (
        <section className="discover-yours" aria-label={t("discover.yours")}>
          <div className="discover-section-head">
            <h2>{t("discover.yours")}</h2>
            <p className="muted">{t("discover.yoursMeta")}</p>
          </div>
          <div className="discover-yours-strip">
            {mine.map((k) => (
              <Link
                key={k.id}
                href={`/kitchen/${k.slugHandle}`}
                className={`discover-yours-chip${k.orderingOpen ? " open" : ""}`}
              >
                <span className="discover-yours-name">{k.kitchenName}</span>
                <span className="discover-yours-meta">
                  {k.favorited
                    ? t("kitchen.saved")
                    : k.followed
                      ? t("common.following")
                      : t("common.recent")}
                  {" · "}
                  {k.orderingOpen
                    ? t("common.open")
                    : k.nextServiceDate
                      ? t("discover.next", { date: k.nextServiceDate.slice(5) })
                      : t("common.closed")}
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {recs.length > 0 ? (
        <section className="discover-yours" aria-label={t("growth.recTitle")}>
          <div className="discover-section-head">
            <h2>{t("growth.recTitle")}</h2>
          </div>
          <div className="discover-yours-strip">
            {recs.map((k) => (
              <Link
                key={k.slugHandle}
                href={`/kitchen/${k.slugHandle}`}
                className={`discover-yours-chip${k.orderingOpen ? " open" : ""}`}
              >
                <span className="discover-yours-name">{k.kitchenName}</span>
                <span className="discover-yours-meta">
                  {k.reason === "cuisine"
                    ? t("growth.recCuisine", { tags: k.sharedTags.join(", ") })
                    : k.reason === "rated"
                      ? t("growth.recRated")
                      : t("growth.recNearby")}
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {loading ? (
        <p className="muted discover-status" role="status" aria-live="polite">
          {t("discover.loading")}
        </p>
      ) : null}
      {pinErr ? (
        <p className="err" id="discover-pin-error" role="alert">
          {pinErr}
        </p>
      ) : null}
      {err ? (
        <p className="err" role="alert">
          {err}
        </p>
      ) : null}

      {!loading && externalAds.length > 0 ? (
        <section className="discover-ads" aria-label={t("discover.sponsored")}>
          {externalAds.map((ad) => {
            const inner = (
              <>
                <strong>{ad.title}</strong>
                {ad.body ? <p className="muted">{ad.body}</p> : null}
                <span className="discover-ad-badge">{t("discover.sponsored")}</span>
              </>
            );
            return ad.ctaUrl ? (
              <a
                key={ad.id}
                className="discover-ad-card"
                href={ad.ctaUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                {inner}
              </a>
            ) : (
              <div key={ad.id} className="discover-ad-card">
                {inner}
              </div>
            );
          })}
        </section>
      ) : null}

      {!loading && !err && !pin ? (
        <div className="card empty-card" role="status">
          <h2>{t("discover.noPinTitle")}</h2>
          <p className="muted">{t("discover.noPinHint")}</p>
        </div>
      ) : null}

      {!loading && !err && pin && kitchens.length === 0 ? (
        <div className="card empty-card">
          <h2>{t("discover.emptyTitle", { pin })}</h2>
          <p className="muted">{t("discover.emptyHint", { pin })}</p>
          {waitlistOn ? (
            waitlisted === pin ? (
              <p className="ok" role="status">{t("growth.waitlistDone", { pin })}</p>
            ) : user?.role === "CUSTOMER" ? (
              <button
                type="button"
                className="btn"
                disabled={waitlistBusy}
                onClick={() => void joinWaitlist()}
              >
                {t("growth.waitlistCta", { pin })}
              </button>
            ) : (
              <Link className="btn secondary" href={loginPath("CUSTOMER", "/discover")}>
                {t("growth.waitlistSignIn", { pin })}
              </Link>
            )
          ) : null}
        </div>
      ) : null}

      <div className="discover-grid">
        {kitchens.map((k, i) => {
          const portrait = uploadSrc(k.photoUrl) || uploadSrc(k.coverImageUrl);
          return (
          <Link
            key={k.id}
            href={`/kitchen/${k.slugHandle}`}
            className={`kitchen-tile${k.sponsored ? " sponsored" : ""}`}
            style={{ animationDelay: `${i * 70}ms` }}
          >
            <div className="kitchen-tile-media-wrap">
              {uploadSrc(k.coverImageUrl) ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  className="kitchen-tile-media"
                  src={uploadSrc(k.coverImageUrl) ?? undefined}
                  alt=""
                />
              ) : (
                // No stock food photos: they could be mistaken for this kitchen's meals.
                <div className="kitchen-tile-media kitchen-tile-placeholder">
                  <span>{t("discover.photoPending")}</span>
                </div>
              )}
              <div className="kitchen-tile-shade" />
              {k.sponsored ? (
                <span className="kitchen-tile-sponsored">{t("discover.sponsored")}</span>
              ) : null}
              {portrait ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  className="kitchen-tile-avatar"
                  src={portrait}
                  alt=""
                />
              ) : (
                <span className="kitchen-tile-avatar kitchen-tile-avatar-fallback" aria-hidden>
                  {kitchenInitials(k.kitchenName)}
                </span>
              )}
              <h2 className="kitchen-tile-title">{k.kitchenName}</h2>
            </div>
            <div className="kitchen-tile-body">
              <ul className="meta-list tile-meta">
                {k.cuisineTags && k.cuisineTags.length > 0 ? (
                  <li>{k.cuisineTags.slice(0, 3).join(" · ")}</li>
                ) : null}
                <li>{openLabel(k)}</li>
                {typeof k.fromPricePaise === "number" && k.fromPricePaise > 0 ? (
                  <li>{t("discover.fromPrice", { amount: formatInrAmount(k.fromPricePaise) })}</li>
                ) : null}
                {k.deliveryWindow ? (
                  <li>{t("discover.window", { window: k.deliveryWindow })}</li>
                ) : null}
                {typeof k.platesThisWeek === "number" && k.platesThisWeek > 0 ? (
                  <li>{t("discover.platesWeek", { n: k.platesThisWeek })}</li>
                ) : null}
                {k.bio ? <li className="kitchen-tile-bio">{k.bio}</li> : null}
                {k.reviews?.public && k.reviews.average != null ? (
                  <li>
                    {t("discover.reviews", {
                      avg: k.reviews.average.toFixed(1),
                      count: k.reviews.count,
                    })}
                  </li>
                ) : null}
              </ul>
              <span className="tile-cta-link">{t("discover.seeMenu")}</span>
            </div>
          </Link>
          );
        })}
      </div>
    </main>
  );
}
