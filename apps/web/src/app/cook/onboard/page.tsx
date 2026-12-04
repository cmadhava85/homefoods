"use client";

import { apiFetch } from "@/lib/http";
import Link from "next/link";
import { useState } from "react";
import {
  isLikelyUpiVpa,
  isValidFssaiNumber,
  isValidIndianMobile,
  isValidPinCode,
  KITCHEN_NAME_MAX,
  KITCHEN_NAME_MIN,
  SERVICE_AREAS_INPUT_MAX,
} from "@localmeals/domain";
import { useLocale } from "@/components/LocaleProvider";
import { BRAND_NAME } from "@/lib/brand";
import { localeHeaders } from "@/lib/locale";
import { readDevicePosition } from "@/lib/geolocation";
import { AreaPinInput, pinNear } from "@/components/AreaPinInput";
import { BankAccountFields, type BankValue } from "@/components/BankAccountFields";
import { flagOn, useFeatureFlags } from "@/lib/features";

type ApplyResult = {
  ok: true;
  slugHandle: string;
  kitchenName: string;
  onboardingStatus: string;
  message: string;
};

const STANDARD_KEYS = [
  "onboard.stdHygiene",
  "onboard.stdTaste",
  "onboard.stdHygieneRefund",
  "onboard.stdCommission",
  "onboard.stdClawback",
  "onboard.stdPlatform",
  "onboard.stdPause",
  "onboard.stdCutoff",
  "onboard.stdPhotos",
] as const;

export default function CookOnboardPage() {
  const { t } = useLocale();
  const [mobile, setMobile] = useState("");
  const [kitchenName, setKitchenName] = useState("");
  const [pinCode, setPinCode] = useState("");
  const [fssaiNumber, setFssaiNumber] = useState("");
  const [payoutUpiId, setPayoutUpiId] = useState("");
  const [bank, setBank] = useState<BankValue>({ note: null, error: null });
  const [pickupLandmark, setPickupLandmark] = useState("");
  const [areaName, setAreaName] = useState("");
  const [serviceAreas, setServiceAreas] = useState("");
  const servedAreasOn = flagOn(useFeatureFlags(), "cook_service_areas_enabled");
  const [kitchenAt, setKitchenAt] = useState<{ lat: number; lng: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [locErr, setLocErr] = useState<string | null>(null);
  const [acceptedStandards, setAcceptedStandards] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [fieldErr, setFieldErr] = useState<{
    mobile?: string;
    kitchen?: string;
    pin?: string;
    fssai?: string;
    payout?: string;
    upi?: string;
  }>({});
  const [done, setDone] = useState<ApplyResult | null>(null);

  function validateLocal(): boolean {
    const next: typeof fieldErr = {};
    if (!isValidIndianMobile(mobile)) next.mobile = t("login.mobileInvalid");
    if (kitchenName.trim().length < KITCHEN_NAME_MIN) next.kitchen = t("onboard.kitchenShort");
    if (!isValidPinCode(pinCode.trim())) next.pin = t("account.pinInvalid");
    const fssai = fssaiNumber.replace(/\s+/g, "").trim();
    if (fssai && !isValidFssaiNumber(fssai)) next.fssai = t("onboard.fssaiInvalid");
    const upi = payoutUpiId.trim();
    if (bank.error) next.payout = t("onboard.bankIncomplete");
    else if (!upi && !bank.note) next.payout = t("onboard.payoutRequired");
    if (upi && !isLikelyUpiVpa(upi)) next.upi = t("onboard.upiInvalid");
    setFieldErr(next);
    return Object.keys(next).length === 0;
  }

  async function captureKitchenLocation() {
    setLocErr(null);
    setLocating(true);
    try {
      const at = await readDevicePosition({ enableHighAccuracy: true, maximumAge: 0, timeout: 15_000 });
      setKitchenAt(at);
      if (!/^\d{6}$/.test(pinCode.trim())) {
        const pin = await pinNear(at.lat, at.lng);
        if (pin) setPinCode(pin);
      }
    } catch (e) {
      setLocErr(
        (e as Error).message === "denied" ? t("onboard.locationDenied") : t("onboard.locationUnavailable"),
      );
    } finally {
      setLocating(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!acceptedStandards) {
      setErr(t("onboard.acceptRequired"));
      return;
    }
    if (!validateLocal()) {
      setErr(null);
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const res = await apiFetch(`/cooks/apply`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", ...localeHeaders() },
        body: JSON.stringify({
          mobile,
          kitchenName,
          pinCode: pinCode.trim(),
          fssaiNumber: fssaiNumber.trim() || null,
          payoutUpiId: payoutUpiId.trim() || null,
          payoutAccountNote: bank.note,
          pickupLandmark: pickupLandmark.trim() || null,
          areaName: areaName.trim() || null,
          serviceAreas: (servedAreasOn && serviceAreas.trim()) || null,
          ...(kitchenAt ? { lat: kitchenAt.lat, lng: kitchenAt.lng } : {}),
          acceptedKitchenStandards: true,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? t("onboard.errorGeneric"));
      setDone(json as ApplyResult);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <main className="onboard-page">
        <div className="onboard-shell onboard-done">
          <p className="onboard-brand">{BRAND_NAME}</p>
          <p className="chip tone-go">{t("onboard.chipDone")}</p>
          <h1>{t("onboard.thanksTitle")}</h1>
          <p className="onboard-lead">{done.message || t("onboard.thanksBody")}</p>
          <p className="ok onboard-slug">
            {t("onboard.slugLabel")}: /{done.slugHandle}
          </p>
          <p className="muted">{t("onboard.nextSteps")}</p>
          <ul className="onboard-steps">
            <li>{t("onboard.checkReceived")}</li>
            <li>{done.onboardingStatus === "DRAFT" ? t("onboard.checkFssaiPending") : t("onboard.checkFssaiDone")}</li>
            <li>{t("onboard.checkOpsReview")}</li>
          </ul>
          <p className="muted">{t("onboard.statusOnWhatsApp")}</p>
          <div className="onboard-actions">
            <Link className="btn secondary" href="/">
              {t("onboard.home")}
            </Link>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="onboard-page">
      <div className="onboard-shell">
        <header className="onboard-hero">
          <p className="onboard-brand">{BRAND_NAME}</p>
          <p className="chip">{t("onboard.chip")}</p>
          <h1>{t("onboard.title")}</h1>
          <p className="onboard-lead">{t("onboard.blurb")}</p>
          <ul className="onboard-trust" aria-label={t("onboard.chip")}>
            <li>{t("onboard.pointFssai")}</li>
            <li>{t("onboard.pointPayout")}</li>
            <li>{t("onboard.pointNoAadhaar")}</li>
          </ul>
        </header>

        <form className="onboard-form" onSubmit={submit} noValidate>
          <section className="onboard-section" aria-labelledby="onboard-kitchen">
            <h2 id="onboard-kitchen">{t("onboard.sectionKitchen")}</h2>
            <label className="onboard-field">
              <span>{t("onboard.mobile")}</span>
              <input
                value={mobile}
                onChange={(e) => setMobile(e.target.value)}
                placeholder="+91…"
                autoComplete="tel"
                inputMode="tel"
                maxLength={20}
                required
                disabled={busy}
                aria-invalid={Boolean(fieldErr.mobile)}
              />
              {fieldErr.mobile ? <span className="onboard-field-err">{fieldErr.mobile}</span> : null}
            </label>
            <label className="onboard-field">
              <span>{t("onboard.kitchenName")}</span>
              <input
                value={kitchenName}
                onChange={(e) => setKitchenName(e.target.value)}
                placeholder={t("onboard.kitchenPlaceholder")}
                maxLength={KITCHEN_NAME_MAX}
                required
                disabled={busy}
                aria-invalid={Boolean(fieldErr.kitchen)}
              />
              {fieldErr.kitchen ? <span className="onboard-field-err">{fieldErr.kitchen}</span> : null}
            </label>
            <div className="onboard-field-row">
              <label className="onboard-field">
                <span>{t("onboard.pin")}</span>
                <AreaPinInput
                  value={pinCode}
                  onChange={setPinCode}
                  disabled={busy}
                  invalid={Boolean(fieldErr.pin)}
                  onPickArea={(name) => setAreaName((cur) => cur || name)}
                />
                {fieldErr.pin ? <span className="onboard-field-err">{fieldErr.pin}</span> : null}
              </label>
              <label className="onboard-field">
                <span>{t("onboard.fssai")}</span>
                <input
                  value={fssaiNumber}
                  onChange={(e) => setFssaiNumber(e.target.value)}
                  placeholder={t("onboard.fssaiPlaceholder")}
                  inputMode="numeric"
                  maxLength={32}
                  disabled={busy}
                  aria-invalid={Boolean(fieldErr.fssai)}
                />
                {fieldErr.fssai ? <span className="onboard-field-err">{fieldErr.fssai}</span> : null}
              </label>
            </div>
            <label className="onboard-field">
              <span>{t("onboard.areaName")}</span>
              <input
                value={areaName}
                onChange={(e) => setAreaName(e.target.value)}
                placeholder={t("onboard.areaNamePlaceholder")}
                maxLength={80}
                disabled={busy}
                aria-describedby="onboard-area-help"
              />
              <span id="onboard-area-help" className="onboard-hint">
                {t("onboard.areaNameHelp")}
              </span>
            </label>
            {servedAreasOn ? (
            <label className="onboard-field">
              <span>{t("onboard.serviceAreas")}</span>
              <textarea
                value={serviceAreas}
                onChange={(e) => setServiceAreas(e.target.value)}
                placeholder={t("onboard.serviceAreasPlaceholder")}
                maxLength={SERVICE_AREAS_INPUT_MAX}
                rows={2}
                disabled={busy}
                aria-describedby="onboard-service-help"
              />
              <span id="onboard-service-help" className="onboard-hint">
                {t("onboard.serviceAreasHelp")}
              </span>
            </label>
            ) : null}
            <div className="onboard-field">
              <span>{t("onboard.kitchenLocation")}</span>
              <button
                type="button"
                className="btn sm secondary"
                onClick={() => void captureKitchenLocation()}
                disabled={busy || locating}
              >
                {locating
                  ? t("onboard.locating")
                  : kitchenAt
                    ? t("onboard.locationRetake")
                    : t("onboard.locationCapture")}
              </button>
              <span className="onboard-hint" role="status">
                {kitchenAt ? t("onboard.locationSaved") : t("onboard.locationHelp")}
              </span>
              {locErr ? <span className="onboard-field-err">{locErr}</span> : null}
            </div>
            <details className="onboard-help">
              <summary>{t("onboard.fssaiHelpTitle")}</summary>
              <p className="muted">{t("onboard.fssaiHelpLead")}</p>
              <ol className="onboard-steps">
                <li>{t("onboard.fssaiStep1")}</li>
                <li>{t("onboard.fssaiStep2")}</li>
                <li>{t("onboard.fssaiStep3")}</li>
                <li>{t("onboard.fssaiStep4")}</li>
              </ol>
              <p>
                <a
                  className="btn sm secondary"
                  href="https://foscos.fssai.gov.in/"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {t("onboard.fssaiLink")}
                </a>
              </p>
            </details>
          </section>

          <section className="onboard-section onboard-payout" aria-labelledby="onboard-payout">
            <h2 id="onboard-payout">{t("onboard.sectionPayout")}</h2>
            <p className="muted onboard-section-help">{t("onboard.payoutHelp")}</p>
            <label className="onboard-field">
              <span>{t("onboard.upi")}</span>
              <input
                value={payoutUpiId}
                onChange={(e) => setPayoutUpiId(e.target.value)}
                placeholder="name@upi"
                autoComplete="off"
                inputMode="email"
                maxLength={80}
                spellCheck={false}
                disabled={busy}
                aria-invalid={Boolean(fieldErr.upi || fieldErr.payout)}
                aria-describedby="onboard-upi-help"
              />
              <span id="onboard-upi-help" className="onboard-hint">
                {t("onboard.upiHelp")}
              </span>
              {fieldErr.upi ? <span className="onboard-field-err">{fieldErr.upi}</span> : null}
            </label>
            <p className="onboard-or" role="presentation">
              {t("onboard.orBank")}
            </p>
            <div className="onboard-field">
              <span>{t("onboard.bankNote")}</span>
              <BankAccountFields onChange={setBank} disabled={busy} showErrors={Boolean(fieldErr.payout)} />
            </div>
            {fieldErr.payout ? <p className="onboard-field-err">{fieldErr.payout}</p> : null}
          </section>

          <section className="onboard-section" aria-labelledby="onboard-pickup">
            <h2 id="onboard-pickup">{t("onboard.sectionPickup")}</h2>
            <label className="onboard-field">
              <span>{t("onboard.landmark")}</span>
              <input
                value={pickupLandmark}
                onChange={(e) => setPickupLandmark(e.target.value)}
                placeholder={t("onboard.landmarkPlaceholder")}
                maxLength={300}
                disabled={busy}
              />
            </label>
          </section>

          <details className="onboard-standards">
            <summary className="onboard-standards-title">{t("onboard.standardsTitle")}</summary>
            <p className="muted">{t("onboard.standardsLead")}</p>
            <ul className="onboard-steps">
              {STANDARD_KEYS.map((key) => (
                <li key={key}>{t(key)}</li>
              ))}
            </ul>
          </details>

          <label className="onboard-accept">
            <input
              type="checkbox"
              checked={acceptedStandards}
              onChange={(e) => setAcceptedStandards(e.target.checked)}
              disabled={busy}
              required
            />
            <span>
              {t("onboard.acceptLabel")}{" "}
              <Link href="/legal/cook-terms" target="_blank" rel="noopener noreferrer">
                {t("onboard.acceptLink")}
              </Link>
            </span>
          </label>

          {err ? <p className="err onboard-form-err">{err}</p> : null}

          <div className="onboard-actions">
            <button className="btn" type="submit" disabled={busy || !acceptedStandards}>
              {busy ? t("onboard.submitting") : t("onboard.submit")}
            </button>
            <Link className="btn secondary" href="/login?role=cook">
              {t("onboard.alreadyCook")}
            </Link>
          </div>
        </form>
      </div>
    </main>
  );
}
