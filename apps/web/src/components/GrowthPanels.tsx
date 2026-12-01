"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { authFetch } from "@/lib/auth";
import { flagOn, useFeatureFlags } from "@/lib/features";
import { formatInrAmount } from "@/lib/money";
import { friendlyServiceDate } from "@/lib/serviceDate";
import { addDaysISO, serviceDateISO } from "@localmeals/domain";

export type RepeatPlan = {
  id: number;
  cookSlug: string | null;
  kitchenName: string | null;
  mealType: "BREAKFAST" | "LUNCH" | "DINNER";
  daysOfWeek: number[];
  qty: number;
  spice: "NORMAL" | "LESS";
  pausedUntil: string | null;
  nextDates: string[];
};

/** Localised short weekday for 0 (Sun) … 6 (Sat). 2026-11-29 is a Sunday. */
export function weekdayShort(day: number, locale: string) {
  return new Intl.DateTimeFormat(locale === "ta" ? "ta-IN" : "en-IN", { weekday: "short" }).format(
    new Date(Date.UTC(2026, 10, 29 + day, 12)),
  );
}

export function planReviewHref(plan: Pick<RepeatPlan, "id" | "cookSlug" | "mealType">) {
  return `/kitchen/${plan.cookSlug}?meal=${plan.mealType.toLowerCase()}&plan=${plan.id}`;
}

function RepeatPlansPanel() {
  const { t, locale } = useLocale();
  const [plans, setPlans] = useState<RepeatPlan[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const apply = useCallback(
    async (res: Response) => {
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? t("error.generic"));
      setPlans((json.plans as RepeatPlan[]) ?? []);
    },
    [t],
  );

  useEffect(() => {
    authFetch("/me/repeat-plans")
      .then(apply)
      .catch((e) => setErr(e instanceof Error ? e.message : t("error.generic")));
  }, [apply, t]);

  async function act(id: number, run: () => Promise<Response>) {
    setBusy(id);
    setErr(null);
    try {
      await apply(await run());
    } catch (e) {
      setErr(e instanceof Error ? e.message : t("error.generic"));
    } finally {
      setBusy(null);
    }
  }

  const fmt = (iso: string) =>
    friendlyServiceDate(iso, locale, { today: t("common.today"), tomorrow: t("common.tomorrow") });

  return (
    <section className="account-panel" aria-labelledby="account-plans-heading">
      <div className="account-panel-head">
        <h2 id="account-plans-heading">{t("growth.plansTitle")}</h2>
        <p className="account-panel-sub">{t("growth.plansHelp")}</p>
      </div>
      {err ? <p className="err">{err}</p> : null}
      {plans === null && !err ? <p className="muted">{t("common.loading")}</p> : null}
      {plans?.length === 0 ? <p className="muted">{t("growth.plansEmpty")}</p> : null}
      <ul className="account-addr-list">
        {(plans ?? []).map((p) => {
          const skipUntil = p.nextDates.length ? addDaysISO(p.nextDates[p.nextDates.length - 1], 1) : null;
          return (
            <li key={p.id} className="growth-plan">
              <strong>{p.kitchenName ?? p.cookSlug}</strong>
              <span className="muted">
                {" · "}
                {[...p.daysOfWeek]
                  .sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
                  .map((d) => weekdayShort(d, locale))
                  .join(", ")}{" "}
                · {p.qty}×
              </span>
              <p className="muted" style={{ margin: "0.25rem 0" }}>
                {p.pausedUntil && p.pausedUntil > serviceDateISO()
                  ? t("growth.planPausedUntil", { date: fmt(p.pausedUntil) })
                  : p.nextDates.length
                    ? t("growth.planNext", { dates: p.nextDates.map(fmt).join(", ") })
                    : t("growth.planNone")}
              </p>
              <div className="growth-plan-actions">
                {p.cookSlug && p.nextDates.length ? (
                  <Link className="btn sm" href={planReviewHref(p)}>
                    {t("growth.planReview")}
                  </Link>
                ) : null}
                {p.pausedUntil && p.pausedUntil > serviceDateISO() ? (
                  <button
                    type="button"
                    className="btn sm secondary"
                    disabled={busy === p.id}
                    onClick={() =>
                      void act(p.id, () =>
                        authFetch(`/me/repeat-plans/${p.id}/pause`, {
                          method: "POST",
                          body: JSON.stringify({ pausedUntil: null }),
                        }),
                      )
                    }
                  >
                    {t("growth.planResume")}
                  </button>
                ) : skipUntil ? (
                  <button
                    type="button"
                    className="btn sm secondary"
                    disabled={busy === p.id}
                    onClick={() =>
                      void act(p.id, () =>
                        authFetch(`/me/repeat-plans/${p.id}/pause`, {
                          method: "POST",
                          body: JSON.stringify({ pausedUntil: skipUntil }),
                        }),
                      )
                    }
                  >
                    {t("growth.planSkipWeek")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn sm secondary"
                  disabled={busy === p.id}
                  onClick={() => {
                    if (!window.confirm(t("growth.planDeleteConfirm"))) return;
                    void act(p.id, () => authFetch(`/me/repeat-plans/${p.id}`, { method: "DELETE" }));
                  }}
                >
                  {t("growth.planDelete")}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

type Referral = { code: string; rewardPaise: number; invited: number; rewarded: number; joinedWithCode: boolean };

function ReferralPanel() {
  const { t } = useLocale();
  const [ref, setRef] = useState<Referral | null>(null);
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    authFetch("/me/referral")
      .then(async (r) => {
        const json = await r.json();
        if (!r.ok) throw new Error(json.error ?? t("error.generic"));
        setRef(json as Referral);
      })
      .catch((e) => setErr(e instanceof Error ? e.message : t("error.generic")));
  }, [t]);

  async function applyCode() {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await authFetch("/me/referral/apply", { method: "POST", body: JSON.stringify({ code }) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? t("error.generic"));
      setRef(json as Referral);
      setCode("");
      setMsg(t("growth.refApplied"));
    } catch (e) {
      setErr(e instanceof Error ? e.message : t("error.generic"));
    } finally {
      setBusy(false);
    }
  }

  const amount = formatInrAmount(ref?.rewardPaise ?? 0);
  const shareUrl =
    ref && typeof window !== "undefined"
      ? `https://wa.me/?text=${encodeURIComponent(
          t("growth.refShareText", { code: ref.code, amount, url: window.location.origin }),
        )}`
      : null;

  return (
    <section className="account-panel" aria-labelledby="account-referral-heading">
      <div className="account-panel-head">
        <h2 id="account-referral-heading">{t("growth.refTitle")}</h2>
        {ref ? <p className="account-panel-sub">{t("growth.refHelp", { amount })}</p> : null}
      </div>
      {err ? <p className="err">{err}</p> : null}
      {msg ? <p className="ok">{msg}</p> : null}
      {ref ? (
        <>
          <p>
            {t("growth.refCode")}: <strong className="growth-ref-code">{ref.code}</strong>
          </p>
          <p className="muted">{t("growth.refStats", { invited: ref.invited, rewarded: ref.rewarded })}</p>
          {shareUrl ? (
            <a className="btn sm secondary" href={shareUrl} target="_blank" rel="noopener noreferrer">
              {t("growth.refShare")}
            </a>
          ) : null}
          {!ref.joinedWithCode ? (
            <div style={{ marginTop: "0.85rem" }}>
              <label className="order-field">
                {t("growth.refHave")}
                <input
                  value={code}
                  maxLength={24}
                  autoCapitalize="characters"
                  onChange={(e) => setCode(e.target.value)}
                />
              </label>
              <button
                type="button"
                className="btn sm"
                disabled={busy || code.trim().length < 4}
                onClick={() => void applyCode()}
              >
                {t("growth.refApply")}
              </button>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

type Loyalty = { delivered: number; every: number; creditPaise: number; untilNext: number };

function LoyaltyPanel() {
  const { t } = useLocale();
  const [loyalty, setLoyalty] = useState<Loyalty | null>(null);

  useEffect(() => {
    authFetch("/me/loyalty")
      .then(async (r) => {
        if (!r.ok) return;
        const json = await r.json();
        if (typeof json.delivered === "number" && typeof json.untilNext === "number") {
          setLoyalty(json as Loyalty);
        }
      })
      .catch(() => undefined);
  }, []);

  if (!loyalty) return null;
  const amount = formatInrAmount(loyalty.creditPaise);
  return (
    <section className="account-panel" aria-labelledby="account-loyalty-heading">
      <div className="account-panel-head">
        <h2 id="account-loyalty-heading">{t("growth.loyaltyTitle")}</h2>
        <p className="account-panel-sub">{t("growth.loyaltyHelp", { every: loyalty.every, amount })}</p>
      </div>
      <p>
        {t("growth.loyaltyProgress", { delivered: loyalty.delivered, left: loyalty.untilNext, amount })}
      </p>
    </section>
  );
}

/** Account-page panels for P2 features; each renders only when its Admin flag is on. */
export function GrowthPanels() {
  const flags = useFeatureFlags();
  return (
    <>
      {flagOn(flags, "repeat_plans_enabled") ? <RepeatPlansPanel /> : null}
      {flagOn(flags, "loyalty_enabled") ? <LoyaltyPanel /> : null}
      {flagOn(flags, "referrals_enabled") ? <ReferralPanel /> : null}
    </>
  );
}
