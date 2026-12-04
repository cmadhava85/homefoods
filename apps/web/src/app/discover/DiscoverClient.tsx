"use client";

import { apiFetch } from "@/lib/http";
import { formatInrAmount } from "@/lib/money";
import { uploadSrc } from "@/lib/uploadUrl";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { normalizeAreaName } from "@localmeals/domain";
import { useAuth } from "@/components/AuthProvider";
import { useLocale } from "@/components/LocaleProvider";
import { authFetch, loginPath } from "@/lib/auth";
import { flagOn, loadFeatureFlags, useFeatureFlags } from "@/lib/features";
import { friendlyServiceDate } from "@/lib/serviceDate";
import { readDevicePosition } from "@/lib/geolocation";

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
  distanceKm?: number | null;
  allVeg?: boolean | null;
  fulfillmentOffers?: { pickup?: boolean };
};

type SortKey = "recommended" | "nearest" | "price" | "rating";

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
type Meal = "BREAKFAST" | "LUNCH" | "DINNER";
const MEALS: Array<{ id: Meal; key: "meal.breakfast" | "meal.lunch" | "meal.dinner" }> = [
  { id: "BREAKFAST", key: "meal.breakfast" },
  { id: "LUNCH", key: "meal.lunch" },
  { id: "DINNER", key: "meal.dinner" },
];
const PLACE_KEY = "lm_place";

type Area = { name: string; pinCode: string; district: string | null; lat: number | null; lng: number | null };

/** Where we search: a PIN and/or a point (area centre or device location). */
type Place = { pinCode: string; label: string | null; lat: number | null; lng: number | null };

const hasPin = (p: Place | null): p is Place => !!p && /^\d{6}$/.test(p.pinCode);
const isSearchable = (p: Place | null): p is Place =>
  !!p && (/^\d{6}$/.test(p.pinCode) || (p.lat != null && p.lng != null));

function readSavedPlace(): Place | null {
  try {
    const raw = localStorage.getItem(PLACE_KEY);
    const p = raw ? (JSON.parse(raw) as Place) : null;
    if (p && typeof p.pinCode === "string" && isSearchable(p)) return p;
    const pin = localStorage.getItem(PIN_KEY);
    if (pin && /^\d{6}$/.test(pin)) return { pinCode: pin, label: null, lat: null, lng: null };
  } catch {
    /* ignore */
  }
  return null;
}

function savePlace(p: Place) {
  try {
    localStorage.setItem(PLACE_KEY, JSON.stringify(p));
    if (hasPin(p)) localStorage.setItem(PIN_KEY, p.pinCode);
  } catch {
    /* ignore */
  }
}

function areaLabel(a: Area) {
  return a.district && a.district !== a.name ? `${a.name}, ${a.district}` : a.name;
}

async function fetchAreas(q: string): Promise<Area[]> {
  const r = await apiFetch(`/areas?q=${encodeURIComponent(q)}`);
  if (!r.ok) return [];
  return ((await r.json()).areas as Area[]) ?? [];
}

// ~100 m precision is plenty for a 5 km search and avoids sending exact home GPS.
const round3 = (n: number) => Math.round(n * 1000) / 1000;

export function DiscoverClient() {
  const { user } = useAuth();
  const { t, locale } = useLocale();

  function openLabel(
    k: Pick<Cook, "orderingOpen" | "openStatusLabel" | "nextServiceDate" | "lunchCutoff">,
  ) {
    // Prefer localized copy — API openStatusLabel is English-only.
    if (k.orderingOpen) {
      return k.lunchCutoff ? t("discover.openBy", { cutoff: k.lunchCutoff }) : t("common.open");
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
  const [place, setPlace] = useState<Place | null>(null);
  const [pinDraft, setPinDraft] = useState("");
  const [pinReady, setPinReady] = useState(false);
  const [suggestions, setSuggestions] = useState<Area[]>([]);
  const [meal, setMeal] = useState<Meal>("LUNCH");
  const [vegOnly, setVegOnly] = useState(false);
  const [openNow, setOpenNow] = useState(false);
  const [pickupOnly, setPickupOnly] = useState(false);
  const [sort, setSort] = useState<SortKey>("recommended");
  const [locating, setLocating] = useState(false);
  const suggestSeq = useRef(0);
  const placeRef = useRef(place);
  placeRef.current = place;
  const pin = hasPin(place) ? place.pinCode : "";
  const placeLat = place?.lat ?? null;
  const placeLng = place?.lng ?? null;
  const [kitchens, setKitchens] = useState<Cook[]>([]);
  const [externalAds, setExternalAds] = useState<ExternalAd[]>([]);
  const [mine, setMine] = useState<MyKitchen[]>([]);
  const flags = useFeatureFlags();
  const recsOn = flagOn(flags, "recommendations_enabled");
  const byName = flagOn(flags, "area_name_search_enabled");
  const nearMe = flagOn(flags, "location_search_enabled");
  const mealSwitchOn = flagOn(flags, "discover_meal_switch_enabled");
  const filtersOn = flagOn(flags, "discover_filters_enabled");
  const searchMeal: Meal = mealSwitchOn ? meal : "LUNCH";
  const waitlistOn = flagOn(flags, "area_waitlist_enabled");
  const [recs, setRecs] = useState<Recommendation[]>([]);
  const [waitlisted, setWaitlisted] = useState<string | null>(null);
  const [waitlistBusy, setWaitlistBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [pinErr, setPinErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const saved = readSavedPlace();
    if (saved) {
      setPlace(saved);
      setPinDraft(saved.label ?? saved.pinCode);
    }
    setPinReady(true);
  }, []);

  // Hand-off from the home page: /discover?q=<area or PIN> or /discover?near=1.
  const handoffDone = useRef(false);
  useEffect(() => {
    if (!pinReady || handoffDone.current) return;
    handoffDone.current = true;
    const params = new URLSearchParams(window.location.search);
    const q = params.get("q")?.trim();
    const near = params.get("near") === "1";
    if (!q && !near) return;
    window.history.replaceState(null, "", window.location.pathname);
    // Flags start as defaults (all new features off) — wait for the live values.
    void loadFeatureFlags().then((live) => {
      if (near && flagOn(live, "location_search_enabled")) void locateFromDevice();
      else if (q) {
        setPinDraft(q);
        void applyPin(q, flagOn(live, "area_name_search_enabled"));
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pinReady]);

  const load = useCallback((p: Place | null, forMeal: Meal, geo: boolean) => {
    // Without near-me search, look up by PIN only (area picks also carry the area centre).
    if (p && !geo) p = hasPin(p) ? { ...p, lat: null, lng: null } : null;
    if (!isSearchable(p)) {
      setLoading(false);
      setKitchens([]);
      setExternalAds([]);
      return;
    }
    setLoading(true);
    setErr(null);
    const qs = new URLSearchParams();
    qs.set("meal", forMeal);
    if (hasPin(p)) qs.set("pin", p.pinCode);
    if (p.lat != null && p.lng != null) {
      qs.set("lat", String(p.lat));
      qs.set("lng", String(p.lng));
    }
    Promise.all([
      apiFetch(`/kitchens?${qs}`).then(async (r) => {
        const json = await r.json();
        if (!r.ok) throw new Error(json.error ?? "Could not load kitchens");
        return Array.isArray(json) ? (json as Cook[]) : [];
      }),
      hasPin(p)
        ? apiFetch(`/ads?pin=${encodeURIComponent(p.pinCode)}`)
            .then(async (r) => {
              const json = await r.json();
              if (!r.ok) return [] as ExternalAd[];
              return json.adsEnabled && Array.isArray(json.external)
                ? (json.external as ExternalAd[])
                : [];
            })
            .catch(() => [] as ExternalAd[])
        : Promise.resolve([] as ExternalAd[]),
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
    load(place, searchMeal, nearMe);
  }, [place, pinReady, load, searchMeal, nearMe]);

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
        // Account PIN wins unless the saved place is already in that PIN.
        if (/^\d{6}$/.test(p) && placeRef.current?.pinCode !== p) {
          const next = { pinCode: p, label: null, lat: null, lng: null };
          savePlace(next);
          setPlace(next);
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
    const qs = new URLSearchParams();
    if (pin) qs.set("pin", pin);
    if (nearMe && placeLat != null && placeLng != null) {
      qs.set("lat", String(placeLat));
      qs.set("lng", String(placeLng));
    }
    authFetch(`/me/recommendations${qs.size ? `?${qs}` : ""}`)
      .then(async (r) => {
        if (!r.ok || cancelled) return;
        setRecs(((await r.json()).kitchens as Recommendation[]) ?? []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [recsOn, user, pin, placeLat, placeLng, nearMe]);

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

  const visibleKitchens = useMemo(() => {
    const list = kitchens.filter(
      (k) =>
        (!vegOnly || k.allVeg === true) &&
        (!openNow || k.orderingOpen) &&
        (!pickupOnly || k.fulfillmentOffers?.pickup === true),
    );
    const rating = (k: Cook) => (k.reviews?.public && k.reviews.average != null ? k.reviews.average : -1);
    const by: Record<SortKey, ((a: Cook, b: Cook) => number) | null> = {
      recommended: null,
      nearest: (a, b) => (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity),
      price: (a, b) => (a.fromPricePaise ?? Infinity) - (b.fromPricePaise ?? Infinity),
      rating: (a, b) => rating(b) - rating(a),
    };
    const cmp = by[sort];
    return cmp ? [...list].sort(cmp) : list;
  }, [kitchens, vegOnly, openNow, pickupOnly, sort]);
  const filtersActive = vegOnly || openNow || pickupOnly;

  // PIN-only mode: show the saved PIN, not a saved area name the field can't search.
  useEffect(() => {
    if (!byName && place && hasPin(place) && pinDraft === place.label) setPinDraft(place.pinCode);
  }, [byName, place, pinDraft]);

  const draft = pinDraft.trim();
  const draftIsText = /\D/.test(draft) && normalizeAreaName(draft).length >= 2;
  useEffect(() => {
    const seq = ++suggestSeq.current;
    if (!byName || !draftIsText || draft === place?.label) {
      setSuggestions([]);
      return;
    }
    const timer = setTimeout(() => {
      fetchAreas(draft)
        .then((areas) => {
          if (seq === suggestSeq.current) setSuggestions(areas.slice(0, 6));
        })
        .catch(() => undefined);
    }, 250);
    return () => clearTimeout(timer);
  }, [draft, draftIsText, place?.label, byName]);

  const placeName = place?.label ?? (pin ? `PIN ${pin}` : place ? t("discover.yourLocation") : null);
  const placeLabel = place?.label && pin ? t("discover.areaWithPin", { area: place.label, pin }) : (placeName ?? "");

  async function applyPin(input?: string, nameSearch = byName) {
    const raw = (input ?? pinDraft).trim();
    setPinErr(null);
    if (/^\d+$/.test(raw) || !raw || !nameSearch) {
      if (!/^\d{6}$/.test(raw)) {
        setPinErr(t("home.pinInvalid"));
        return;
      }
      const centre = (await fetchAreas(raw).catch(() => [])).find((a) => a.lat != null && a.lng != null);
      await commitPlace({ pinCode: raw, label: null, lat: centre?.lat ?? null, lng: centre?.lng ?? null });
      return;
    }
    const matches = await fetchAreas(raw).catch(() => [] as Area[]);
    const q = normalizeAreaName(raw);
    const exact = matches.filter((a) => normalizeAreaName(a.name) === q);
    const pick = exact.length === 1 ? exact[0] : matches.length === 1 ? matches[0] : undefined;
    if (pick) {
      await commitArea(pick);
      return;
    }
    setSuggestions(matches.slice(0, 6));
    setPinErr(matches.length > 0 ? t("discover.areaPick") : t("discover.areaUnknown", { area: raw }));
  }

  async function commitArea(a: Area) {
    await commitPlace({ pinCode: a.pinCode, label: a.name, lat: a.lat, lng: a.lng });
  }

  async function locateFromDevice() {
    setPinErr(null);
    setLocating(true);
    try {
      const pos = await readDevicePosition();
      const point = { lat: round3(pos.lat), lng: round3(pos.lng) };
      const r = await apiFetch(`/areas/nearest?lat=${point.lat}&lng=${point.lng}`);
      const area = r.ok ? ((await r.json()).area as { name: string; pinCode: string } | null) : null;
      await commitPlace({ pinCode: area?.pinCode ?? "", label: area?.name ?? null, ...point });
    } catch (e) {
      setPinErr(
        (e as Error).message === "denied"
          ? t("discover.locationDenied")
          : t("discover.locationUnavailable"),
      );
    } finally {
      setLocating(false);
    }
  }

  async function commitPlace(next: Place) {
    setPinErr(null);
    setErr(null);
    setSuggestions([]);
    setPinDraft(next.label ?? next.pinCode);
    savePlace(next);
    setPlace(next);
    if (user?.role === "CUSTOMER" && hasPin(next)) {
      try {
        const res = await authFetch("/me/profile", {
          method: "PATCH",
          body: JSON.stringify({ pinCode: next.pinCode }),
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
            {t("discover.areaKicker", { area: placeName ?? t("discover.areaPrompt") })}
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
              <span className="muted">{t(byName ? "discover.yourArea" : "discover.yourPin")}</span>
              <input
                type="text"
                inputMode={byName ? "text" : "numeric"}
                autoComplete="off"
                maxLength={40}
                placeholder={t(byName ? "discover.pinPlaceholder" : "discover.pinPlaceholderShort")}
                value={pinDraft}
                onChange={(e) => {
                  setPinDraft(e.target.value);
                  if (pinErr) setPinErr(null);
                }}
                aria-label={t(byName ? "discover.yourArea" : "discover.yourPin")}
                aria-invalid={pinErr ? true : undefined}
                aria-describedby={pinErr ? "discover-pin-error" : undefined}
              />
            </label>
            <button className="btn sm" type="submit">
              {place ? t("common.update") : t("discover.noPinCta")}
            </button>
            {nearMe ? (
              <button
                className="btn sm secondary"
                type="button"
                disabled={locating}
                onClick={() => void locateFromDevice()}
              >
                {locating ? t("discover.locating") : t("discover.useLocation")}
              </button>
            ) : null}
          </form>
          {mealSwitchOn ? (
            <div className="seg discover-meal" role="group" aria-label={t("discover.mealFilter")}>
              {MEALS.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={meal === m.id ? "on" : ""}
                  aria-pressed={meal === m.id}
                  onClick={() => setMeal(m.id)}
                >
                  {t(m.key)}
                </button>
              ))}
            </div>
          ) : null}
          {suggestions.length > 0 ? (
            <ul className="discover-area-suggestions" aria-label={t("discover.areaSuggestions")}>
              {suggestions.map((a) => (
                <li key={`${a.name}|${a.pinCode}`}>
                  <button
                    type="button"
                    className="discover-area-chip"
                    onClick={() => void commitArea(a)}
                  >
                    {t("discover.areaWithPin", { area: areaLabel(a), pin: a.pinCode })}
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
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

      {!loading && !err && !place ? (
        <div className="card empty-card" role="status">
          <h2>{t("discover.noPinTitle")}</h2>
          <p className="muted">{t("discover.noPinHint")}</p>
        </div>
      ) : null}

      {!loading && !err && place && kitchens.length === 0 ? (
        <div className="card empty-card">
          <h2>{t("discover.emptyTitle", { pin: placeLabel })}</h2>
          <p className="muted">
            {pin ? t("discover.emptyHint", { pin }) : t("discover.locationOutside")}
          </p>
          {waitlistOn && pin ? (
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

      {filtersOn && kitchens.length > 0 ? (
        <div className="discover-filters" role="group" aria-label={t("discover.filters")}>
          {(
            [
              ["vegOnly", vegOnly, setVegOnly, "discover.filterVeg"],
              ["openNow", openNow, setOpenNow, "discover.filterOpen"],
              ["pickup", pickupOnly, setPickupOnly, "discover.filterPickup"],
            ] as const
          ).map(([id, on, set, key]) => (
            <button
              key={id}
              type="button"
              className={`discover-filter-chip${on ? " on" : ""}`}
              aria-pressed={on}
              onClick={() => set(!on)}
            >
              {t(key)}
            </button>
          ))}
          <label className="discover-sort">
            <span className="muted">{t("discover.sortBy")}</span>
            <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
              <option value="recommended">{t("discover.sortRecommended")}</option>
              {kitchens.some((k) => typeof k.distanceKm === "number") ? (
                <option value="nearest">{t("discover.sortNearest")}</option>
              ) : null}
              <option value="price">{t("discover.sortPrice")}</option>
              <option value="rating">{t("discover.sortRating")}</option>
            </select>
          </label>
        </div>
      ) : null}

      {kitchens.length > 0 && visibleKitchens.length === 0 && filtersActive ? (
        <div className="card empty-card" role="status">
          <p className="muted">{t("discover.noFilterMatches")}</p>
          <button
            type="button"
            className="btn sm secondary"
            onClick={() => {
              setVegOnly(false);
              setOpenNow(false);
              setPickupOnly(false);
            }}
          >
            {t("discover.clearFilters")}
          </button>
        </div>
      ) : null}

      <div className="discover-grid">
        {visibleKitchens.map((k, i) => {
          const portrait = uploadSrc(k.photoUrl) || uploadSrc(k.coverImageUrl);
          return (
          <Link
            key={k.id}
            href={`/kitchen/${k.slugHandle}${searchMeal === "LUNCH" ? "" : `?meal=${searchMeal}`}`}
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
                {typeof k.distanceKm === "number" ? (
                  <li>{t("discover.distance", { km: k.distanceKm.toFixed(1).replace(/\.0$/, "") })}</li>
                ) : null}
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
