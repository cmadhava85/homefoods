"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { authFetch } from "@/lib/auth";
import { flagOn, useFeatureFlags } from "@/lib/features";
import { localizedDishName } from "@localmeals/i18n";

type FavKitchen = {
  kitchenName: string;
  slugHandle: string;
  cuisineTags?: string[];
};

type FavDish = {
  itemName: string;
  itemNameTa?: string | null;
  cookSlug: string;
  kitchenName: string;
};

export function FavoritesPanel() {
  const { t, locale } = useLocale();
  const flags = useFeatureFlags();
  const favoritesOn = flagOn(flags, "favorites_enabled");
  const [kitchens, setKitchens] = useState<FavKitchen[]>([]);
  const [dishes, setDishes] = useState<FavDish[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(() => {
    if (!favoritesOn) {
      setLoading(false);
      return;
    }
    setLoading(true);
    authFetch("/me/favorites")
      .then(async (r) => {
        const json = await r.json();
        if (!r.ok) throw new Error(json.error ?? "Could not load favorites");
        setKitchens((json.kitchens as FavKitchen[]) ?? []);
        setDishes((json.dishes as FavDish[]) ?? []);
        setErr(null);
      })
      .catch((e) => setErr(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [favoritesOn]);

  useEffect(() => {
    load();
  }, [load]);

  if (!favoritesOn) return null;

  return (
    <section className="account-panel" aria-labelledby="account-favorites-heading">
      <div className="account-panel-head">
        <h2 id="account-favorites-heading">{t("account.favorites")}</h2>
        <p className="account-panel-sub">{t("account.favoritesHelp")}</p>
      </div>
      {loading ? <p className="muted">{t("common.loading")}</p> : null}
      {err ? <p className="err">{err}</p> : null}
      {!loading && !err && kitchens.length === 0 && dishes.length === 0 ? (
        <p className="muted">{t("account.favoritesEmpty")}</p>
      ) : null}
      {kitchens.length > 0 ? (
        <div style={{ marginBottom: "0.85rem" }}>
          <h3 style={{ fontSize: "0.95rem", margin: "0 0 0.4rem" }}>{t("account.favoriteKitchens")}</h3>
          <ul className="account-addr-list">
            {kitchens.map((k) => (
              <li key={k.slugHandle}>
                <Link href={`/kitchen/${k.slugHandle}`}>
                  <strong>{k.kitchenName}</strong>
                  {k.cuisineTags?.length ? (
                    <span className="muted"> · {k.cuisineTags.slice(0, 3).join(", ")}</span>
                  ) : null}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {dishes.length > 0 ? (
        <div>
          <h3 style={{ fontSize: "0.95rem", margin: "0 0 0.4rem" }}>{t("account.favoriteDishes")}</h3>
          <ul className="account-addr-list">
            {dishes.map((d) => (
              <li key={`${d.cookSlug}-${d.itemName}`}>
                <Link href={`/kitchen/${d.cookSlug}`}>
                  <strong>{localizedDishName(locale, d)}</strong>
                  <span className="muted"> · {d.kitchenName}</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
