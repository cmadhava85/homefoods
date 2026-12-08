"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { authFetch } from "@/lib/auth";
import { friendlyServiceDate } from "@/lib/serviceDate";

type Meal = "BREAKFAST" | "LUNCH" | "DINNER";
type Scope = "DAY" | Meal;
type Day = {
  serviceDate: string;
  used: number;
  maxPlates: number;
  dayOverridden: boolean;
  meals: Array<{ mealType: Meal; used: number; maxPlates: number | null }>;
};

const MEAL_KEY = { BREAKFAST: "meal.breakfast", LUNCH: "meal.lunch", DINNER: "meal.dinner" } as const;

/** Plate limits for the coming days: change one day (festival, guests) or cap a single meal. */
export function CookCapacityCard({ slug }: { slug: string }) {
  const { t, locale } = useLocale();
  const [days, setDays] = useState<Day[]>([]);
  const [usual, setUsual] = useState<number | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const apply = useCallback((json: { defaultDailyCapacity: number; days: Day[] }) => {
    setUsual(json.defaultDailyCapacity);
    setDays(json.days.slice(0, 7));
    setDraft({});
  }, []);

  useEffect(() => {
    authFetch(`/cooks/${slug}/capacity?days=7`)
      .then(async (r) => (r.ok ? apply(await r.json()) : undefined))
      .catch(() => undefined);
  }, [slug, apply]);

  async function save(serviceDate: string, scope: Scope, raw: string) {
    const id = `${serviceDate}|${scope}`;
    const value = raw.trim();
    if (value !== "" && !/^\d{1,3}$/.test(value)) {
      setErr(t("cook.capacityInvalid"));
      return;
    }
    setBusy(id);
    setErr(null);
    try {
      const res = await authFetch(`/cooks/${slug}/capacity`, {
        method: "PUT",
        body: JSON.stringify({ serviceDate, scope, maxPlates: value === "" ? null : Number(value) }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? t("error.generic"));
      apply(json);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  function field(d: Day, scope: Scope, current: number | null, label: string) {
    const id = `${d.serviceDate}|${scope}`;
    const shown = draft[id] ?? (current == null ? "" : String(current));
    return (
      <input
        key={id}
        className="cook-capacity-input"
        value={shown}
        inputMode="numeric"
        maxLength={3}
        placeholder="—"
        aria-label={label}
        disabled={busy === id}
        onChange={(e) => setDraft((p) => ({ ...p, [id]: e.target.value }))}
        onBlur={() => {
          if (draft[id] !== undefined && draft[id] !== (current == null ? "" : String(current))) {
            void save(d.serviceDate, scope, draft[id]);
          }
        }}
      />
    );
  }

  if (!days.length) return null;
  return (
    <div className="card cook-settings-card">
      <div className="cook-setting-copy cook-identity-copy">
        <strong>{t("cook.capacityTitle")}</strong>
        <span className="muted">{t("cook.capacityHelp", { n: usual ?? 0 })}</span>
      </div>
      <div className="cook-capacity-table-wrap">
        <table className="cook-capacity-table">
          <thead>
            <tr>
              <th />
              <th>{t("cook.capacityDay")}</th>
              {(["BREAKFAST", "LUNCH", "DINNER"] as const).map((m) => (
                <th key={m}>{t(MEAL_KEY[m])}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {days.map((d) => {
              const dateLabel = friendlyServiceDate(d.serviceDate, locale, {
                today: t("common.today"),
                tomorrow: t("common.tomorrow"),
              });
              return (
                <tr key={d.serviceDate}>
                  <th scope="row">{dateLabel}</th>
                  <td>
                    {field(d, "DAY", d.dayOverridden ? d.maxPlates : null, `${dateLabel} ${t("cook.capacityDay")}`)}
                    <span className="muted"> {t("cook.capacityBooked", { used: d.used, max: d.maxPlates })}</span>
                  </td>
                  {d.meals.map((m) => (
                    <td key={m.mealType}>
                      {field(d, m.mealType, m.maxPlates, `${dateLabel} ${t(MEAL_KEY[m.mealType])}`)}
                      <span className="muted"> {m.used}</span>
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {err ? <p className="err">{err}</p> : null}
    </div>
  );
}
