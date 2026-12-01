"use client";

import { useEffect, useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { weekdayShort, type RepeatPlan } from "@/components/GrowthPanels";
import { authFetch } from "@/lib/auth";

/** "Plan my week" on a kitchen page (flag `repeat_plans_enabled`). Saving never charges anything. */
export function RepeatPlanPicker({
  slug,
  mealType,
  mealLabel,
}: {
  slug: string;
  mealType: "BREAKFAST" | "LUNCH" | "DINNER";
  mealLabel: string;
}) {
  const { t, locale } = useLocale();
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    authFetch("/me/repeat-plans")
      .then(async (r) => {
        if (!r.ok) return;
        const plans = ((await r.json()).plans as RepeatPlan[]) ?? [];
        const mine = plans.find((p) => p.cookSlug === slug && p.mealType === mealType);
        if (!cancelled && mine) setDays(mine.daysOfWeek);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, slug, mealType]);

  async function save() {
    setBusy(true);
    setErr(null);
    setMsg(null);
    try {
      const res = await authFetch("/me/repeat-plans", {
        method: "PUT",
        body: JSON.stringify({ cookSlug: slug, mealType, daysOfWeek: days }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? t("error.generic"));
      setMsg(t("growth.planSaved"));
    } catch (e) {
      setErr(e instanceof Error ? e.message : t("error.generic"));
    } finally {
      setBusy(false);
    }
  }

  // Monday-first, the way most people plan a work week.
  const order = [1, 2, 3, 4, 5, 6, 0];
  return (
    <details className="repeat-plan-picker" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t("growth.planMyWeek")}</summary>
      <fieldset>
        <legend className="muted">{t("growth.planPickDays", { meal: mealLabel.toLowerCase() })}</legend>
        <div className="repeat-plan-days">
          {order.map((d) => (
            <label key={d}>
              <input
                type="checkbox"
                checked={days.includes(d)}
                onChange={(e) =>
                  setDays((prev) => (e.target.checked ? [...prev, d] : prev.filter((x) => x !== d)))
                }
              />
              {weekdayShort(d, locale)}
            </label>
          ))}
        </div>
      </fieldset>
      <button type="button" className="btn sm" disabled={busy || days.length === 0} onClick={() => void save()}>
        {busy ? "…" : t("growth.planSave")}
      </button>
      {msg ? <p className="ok">{msg}</p> : null}
      {err ? <p className="err">{err}</p> : null}
    </details>
  );
}
