"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useLocale } from "@/components/LocaleProvider";
import { flagOn, useFeatureFlags } from "@/lib/features";
import { formatInrAmount } from "@/lib/money";
import { cartLineKey, clearKitchenCart, listKitchenCarts, setCartLineQty, type StoredCart } from "@/lib/multiCart";
import { ORDER_QTY_MAX } from "@localmeals/domain";
import { friendlyServiceDate } from "@/lib/serviceDate";
import { localizedDishName } from "@localmeals/i18n";
import { kitchensBrowseHref } from "@/lib/soloKitchen";

/** Multi-kitchen cart (flag `multi_kitchen_cart_enabled`): each kitchen checks out on its own. */
export default function CartPage() {
  const { t, locale } = useLocale();
  const flags = useFeatureFlags();
  const on = flagOn(flags, "multi_kitchen_cart_enabled");
  const [carts, setCarts] = useState<StoredCart[] | null>(null);

  useEffect(() => {
    setCarts(listKitchenCarts());
  }, []);

  if (!on) {
    return (
      <main className="content-stage">
        <h1>{t("growth.cartTitle")}</h1>
        <p className="muted">
          <Link href={kitchensBrowseHref()}>{t("nav.discover")}</Link>
        </p>
      </main>
    );
  }

  const fmt = (iso: string) =>
    friendlyServiceDate(iso, locale, { today: t("common.today"), tomorrow: t("common.tomorrow") });

  return (
    <main className="content-stage">
      <h1>{t("growth.cartTitle")}</h1>
      <p className="muted">{t("growth.cartHelp")}</p>
      {carts?.length === 0 ? (
        <p className="muted">
          {t("growth.cartEmpty")} <Link href={kitchensBrowseHref()}>{t("nav.discover")}</Link>
        </p>
      ) : null}
      {(carts ?? []).map((cart) => {
        const food = cart.lines.reduce((s, l) => s + l.pricePaise * l.qty, 0);
        return (
          <section key={cart.slug} className="card growth-cart">
            <h2>{cart.kitchenName}</h2>
            <ul className="growth-cart-lines">
              {cart.lines.map((l) => {
                const key = cartLineKey(l);
                const name = localizedDishName(locale, l);
                const setQty = (qty: number) => {
                  setCartLineQty(cart.slug, key, qty);
                  setCarts(listKitchenCarts());
                };
                return (
                  <li key={key}>
                    <span>
                      {fmt(l.serviceDate)} · {l.mealLabel} · {name}
                    </span>
                    <span className="growth-cart-line-edit">
                      <button
                        type="button"
                        className="btn sm secondary"
                        aria-label={`${t("growth.cartLess")} ${name}`}
                        onClick={() => setQty(l.qty - 1)}
                      >
                        −
                      </button>
                      <span aria-live="polite">{l.qty}</span>
                      <button
                        type="button"
                        className="btn sm secondary"
                        aria-label={`${t("growth.cartMore")} ${name}`}
                        disabled={l.qty >= ORDER_QTY_MAX}
                        onClick={() => setQty(l.qty + 1)}
                      >
                        +
                      </button>
                      <span>₹{formatInrAmount(l.pricePaise * l.qty)}</span>
                      <button
                        type="button"
                        className="cart-dock-line-remove"
                        aria-label={`${t("cart.removeLine")} ${name}`}
                        onClick={() => setQty(0)}
                      >
                        ×
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
            <p className="muted">{t("growth.cartFood", { amount: formatInrAmount(food) })}</p>
            <div className="growth-plan-actions">
              <Link className="btn sm" href={`/kitchen/${cart.slug}?checkout=1`}>
                {t("growth.cartReview")}
              </Link>
              <button
                type="button"
                className="btn sm secondary"
                onClick={() => {
                  clearKitchenCart(cart.slug);
                  setCarts(listKitchenCarts());
                }}
              >
                {t("growth.cartRemove")}
              </button>
            </div>
          </section>
        );
      })}
    </main>
  );
}
