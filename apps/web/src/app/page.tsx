"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale } from "@/components/LocaleProvider";
import { BRAND_NAME } from "@/lib/brand";
import { flagOn, useFeatureFlags } from "@/lib/features";
import { hideCookOnboard, kitchensBrowseHref } from "@/lib/soloKitchen";

const PIN_KEY = "lm_pin";

export default function HomePage() {
  const { t } = useLocale();
  const router = useRouter();
  const flags = useFeatureFlags();
  const browse = kitchensBrowseHref();
  const showCookCta = !hideCookOnboard() && flagOn(flags, "cook_apply_enabled");
  const byName = flagOn(flags, "area_name_search_enabled");
  const nearMe = flagOn(flags, "location_search_enabled");
  const [pinDraft, setPinDraft] = useState("");
  const [pinErr, setPinErr] = useState<string | null>(null);

  useEffect(() => {
    try {
      const raw = localStorage.getItem("lm_place");
      const place = raw ? (JSON.parse(raw) as { label?: string | null; pinCode?: string }) : null;
      const saved = place?.pinCode || place?.label || localStorage.getItem(PIN_KEY);
      if (saved) setPinDraft(saved);
    } catch {
      /* ignore */
    }
  }, []);

  /** Area name or PIN → Discover runs the search (shared logic, suggestions, errors). */
  function findCooks() {
    const q = pinDraft.trim();
    if (!q) {
      setPinErr(t(byName ? "home.areaRequired" : "home.pinRequired"));
      return;
    }
    if ((/^\d+$/.test(q) || !byName) && !/^\d{6}$/.test(q)) {
      setPinErr(t("home.pinInvalid"));
      return;
    }
    setPinErr(null);
    router.push(`/discover?q=${encodeURIComponent(q)}`);
  }

  return (
    <main className="home">
      <section className="bleed hero landing-hero" aria-label={BRAND_NAME}>
        <div className="hero-copy">
          <p className="hero-kicker">{t("home.kicker")}</p>
          <h1 className="hero-brand">{t("home.tagline")}</h1>
          <p className="hero-sub">{t("home.sub")}</p>
          <form
            className="hero-pin"
            onSubmit={(e) => {
              e.preventDefault();
              findCooks();
            }}
          >
            <label className="hero-pin-field">
              <span className="hero-pin-label">{t("home.pinLabel")}</span>
              <input
                type="text"
                inputMode={byName ? "text" : "numeric"}
                maxLength={80}
                autoComplete="off"
                placeholder={t(byName ? "discover.pinPlaceholder" : "discover.pinPlaceholderShort")}
                value={pinDraft}
                onChange={(e) => {
                  setPinDraft(e.target.value);
                  if (pinErr) setPinErr(null);
                }}
                aria-invalid={pinErr ? true : undefined}
                aria-describedby={pinErr ? "home-pin-err" : "home-pin-hint"}
              />
            </label>
            <p id="home-pin-hint" className="hero-pin-hint">
              {t(byName ? "home.pinHint" : "home.pinHintPinOnly")}
            </p>
            {pinErr ? (
              <p id="home-pin-err" className="hero-pin-err" role="alert">
                {pinErr}
              </p>
            ) : null}
            <div className="hero-actions">
              <button className="btn mustard" type="submit">
                {t("home.findCooks")}
              </button>
              {nearMe ? (
                <Link className="btn ghost" href="/discover?near=1">
                  {t("discover.useLocation")}
                </Link>
              ) : null}
              <Link className="btn ghost" href={browse}>
                {t("home.browse")}
              </Link>
            </div>
          </form>
        </div>
        <div className="landing-hero-art" aria-hidden="true">
          <div className="landing-art-kicker">{t("home.artKicker")}</div>
          <div className="landing-plate">
            <span className="landing-plate-rice" />
            <span className="landing-plate-curry" />
            <span className="landing-plate-side" />
            <span className="landing-plate-leaf" />
          </div>
          <p className="landing-art-caption">{t("home.artCaption")}</p>
        </div>
      </section>

      <section className="home-promise" aria-label={`How ${BRAND_NAME} works`}>
        <h2 className="home-promise-title">{t("home.promiseTitle")}</h2>
        <p className="muted home-promise-lead">{t("home.promiseLead")}</p>
        <ol className="home-steps">
          <li>
            <span className="home-step-num">1</span>
            <div>
              <strong>{t("home.step1Title")}</strong>
              <p className="muted">{t("home.step1Body")}</p>
            </div>
          </li>
          <li>
            <span className="home-step-num">2</span>
            <div>
              <strong>{t("home.step2Title")}</strong>
              <p className="muted">{t("home.step2Body")}</p>
            </div>
          </li>
          <li>
            <span className="home-step-num">3</span>
            <div>
              <strong>{t("home.step3Title")}</strong>
              <p className="muted">{t("home.step3Body")}</p>
            </div>
          </li>
        </ol>
      </section>

      {showCookCta ? (
        <section className="home-cook-cta" aria-label="Cook enrollment">
          <div className="home-cook-cta-copy">
            <h2 className="home-promise-title">{t("home.cookCtaTitle")}</h2>
            <p className="muted home-promise-lead">{t("home.cookCtaBody")}</p>
          </div>
          <Link className="btn" href="/cook/onboard">
            {t("home.cookCta")}
          </Link>
        </section>
      ) : null}
    </main>
  );
}
