"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/components/AuthProvider";
import { useLocale } from "@/components/LocaleProvider";
import { authFetch, loginPath } from "@/lib/auth";
import { needsCheckoutAddress, type FulfillmentMode } from "@/lib/fulfillment";
import { isExternalPaymentUrl, payPageHref } from "@/lib/payments";
import { isSoloKitchenMode, kitchensBrowseHref } from "@/lib/soloKitchen";
import { ORDER_QTY_MAX, ORDER_QTY_MIN } from "@localmeals/domain";
import { localizedDishName } from "@localmeals/i18n";

export type CartAddPayload = {
  menuItemId: number;
  itemName: string;
  itemNameTa?: string | null;
  serviceDate: string;
  pricePaise: number;
  qty: number;
  spice: "NORMAL" | "LESS";
};

export function OrderForm({
  cookSlug,
  menuItemId,
  itemName,
  itemNameTa,
  serviceDate,
  pricePaise,
  orderingOpen = true,
  lateOrdersEnabled = true,
  onAddToCart,
  onOrderNow,
  confirmBeforeOrder,
  addressId,
  needsAddress = true,
  fulfillmentMode = "DELIVERY",
  payerMobile = null,
  nextOpenLabel = null,
  onGoNextOpen = null,
}: {
  cookSlug: string;
  menuItemId: number;
  itemName: string;
  itemNameTa?: string | null;
  serviceDate: string;
  pricePaise?: number;
  orderingOpen?: boolean;
  /** Cook opted into post–cut-off late asks. */
  lateOrdersEnabled?: boolean;
  /** When set and ordering is open, primary action adds to week cart instead of paying now. */
  onAddToCart?: (line: CartAddPayload) => void;
  /** When set and ordering is open, "Order this day only" hands off to the page's confirm-before-pay. */
  onOrderNow?: (line: CartAddPayload) => void;
  /** Soft gate when customer already has an order that day. */
  confirmBeforeOrder?: () => boolean;
  /** Selected saved address — required for delivery / late. */
  addressId?: string;
  needsAddress?: boolean;
  fulfillmentMode?: FulfillmentMode;
  payerMobile?: string | null;
  /** Human label for the next open day (e.g. Tomorrow). */
  nextOpenLabel?: string | null;
  onGoNextOpen?: (() => void) | null;
}) {
  const router = useRouter();
  const { user, ready } = useAuth();
  const { t, locale } = useLocale();
  const dish = localizedDishName(locale, { itemName, itemNameTa });
  const [qty, setQty] = useState(1);
  const [spice, setSpice] = useState<"NORMAL" | "LESS">("NORMAL");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // Mobile only: controls stay collapsed behind one "Add" button (CSS ignores this on desktop).
  const [open, setOpen] = useState(false);
  const toggled = useRef(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);

  // Keep keyboard/screen-reader focus on a visible control when the card opens or closes.
  useEffect(() => {
    if (!toggled.current) return;
    toggled.current = false;
    if (open) bodyRef.current?.querySelector<HTMLButtonElement>(".order-ctas button")?.focus();
    else expandRef.current?.focus();
  }, [open]);
  const useCart = Boolean(onAddToCart) && orderingOpen;
  const lateClosed = !orderingOpen && !lateOrdersEnabled;
  const canOrder = orderingOpen || lateOrdersEnabled;

  async function submitInstant() {
    if (!user || user.role !== "CUSTOMER") {
      router.push(loginPath("CUSTOMER", `/kitchen/${cookSlug}`));
      return;
    }
    if (lateClosed) {
      setError(t("order.lateClosed"));
      return;
    }
    if (needsAddress && !addressId) {
      setError(t("address.chooseFirst"));
      return;
    }
    if (confirmBeforeOrder && !confirmBeforeOrder()) return;
    if (orderingOpen && onOrderNow && pricePaise != null) {
      setError(null);
      onOrderNow({ menuItemId, itemName, itemNameTa, serviceDate, pricePaise, qty, spice });
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const path = orderingOpen ? "/orders" : "/orders/late-request";
      const res = await authFetch(path, {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          customerMobile: user.mobile,
          cookSlug,
          menuItemId,
          qty,
          spice,
          serviceDate,
          fulfillmentMode,
          payerMobile: payerMobile || null,
          addressId:
            needsCheckoutAddress(fulfillmentMode) && addressId ? Number(addressId) : null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? t("error.generic"));

      if (!orderingOpen || data.status === "PENDING_APPROVAL") {
        router.push(`/order/confirmed/${data.publicId}`);
        return;
      }
      if (isExternalPaymentUrl(data.paymentUrl)) {
        window.location.href = data.paymentUrl as string;
        return;
      }
      router.push(payPageHref(data.publicId, data.gatewayTxnId));
    } catch (e) {
      setError(e instanceof Error ? e.message : t("error.generic"));
    } finally {
      setLoading(false);
    }
  }

  function addToCart() {
    if (!user || user.role !== "CUSTOMER") {
      router.push(loginPath("CUSTOMER", `/kitchen/${cookSlug}`));
      return;
    }
    if (!onAddToCart || pricePaise == null) return;
    setError(null);
    onAddToCart({
      menuItemId,
      itemName,
      itemNameTa,
      serviceDate,
      pricePaise,
      qty,
      spice,
    });
    toggled.current = true;
    setOpen(false);
  }

  if (ready && (!user || user.role !== "CUSTOMER")) {
    return (
      <Link
        className="btn secondary order-signin"
        href={loginPath("CUSTOMER", `/kitchen/${cookSlug}`)}
        aria-label={`${t("order.signInCta")}: ${dish}`}
      >
        {t("order.signInCta")}
      </Link>
    );
  }

  if (lateClosed) {
    return (
      <div className="order-actions order-actions-closed">
        <p className="muted order-note">{t("order.lateClosed")}</p>
        {nextOpenLabel && onGoNextOpen ? (
          <button type="button" className="btn mustard" onClick={onGoNextOpen}>
            {t("kitchen.orderNextCta", { date: nextOpenLabel })}
          </button>
        ) : (
          <Link className="btn secondary" href={kitchensBrowseHref()}>
            {isSoloKitchenMode() ? t("kitchen.backToMenu") : t("kitchen.browseOther")}
          </Link>
        )}
      </div>
    );
  }

  return (
    <div className={`order-actions${open ? " is-open" : ""}`}>
      {canOrder ? (
        <button
          type="button"
          ref={expandRef}
          className="btn mustard order-expand"
          aria-expanded={open}
          aria-controls={`order-body-${menuItemId}-${serviceDate}`}
          aria-label={`${orderingOpen ? t("order.add") : t("order.late")}: ${dish}`}
          onClick={() => {
            toggled.current = true;
            setOpen(true);
          }}
        >
          {orderingOpen ? t("order.add") : t("order.late")}
        </button>
      ) : null}
      <div className="order-body" ref={bodyRef} id={`order-body-${menuItemId}-${serviceDate}`}>
        <div className="order-controls">
          <div className="order-field">
            <span>{t("order.qty")}</span>
            <div className="qty-stepper" role="group" aria-label={t("order.qty")}>
              <button
                type="button"
                className="qty-stepper-btn"
                aria-label="−"
                disabled={qty <= 1}
                onClick={() => setQty((q) => Math.max(ORDER_QTY_MIN, q - 1))}
              >
                −
              </button>
              <span className="qty-stepper-value" aria-live="polite">
                {qty}
              </span>
              <button
                type="button"
                className="qty-stepper-btn"
                aria-label="+"
                onClick={() => setQty((q) => Math.min(ORDER_QTY_MAX, q + 1))}
              >
                +
              </button>
            </div>
          </div>
          <label className="order-field order-field-grow">
            <span>{t("order.spice")}</span>
            <select value={spice} onChange={(e) => setSpice(e.target.value as "NORMAL" | "LESS")}>
              <option value="NORMAL">{t("order.spiceNormal")}</option>
              <option value="LESS">{t("order.spiceLess")}</option>
            </select>
          </label>
        </div>
        <p className="muted order-spice-help">{t("order.spiceHelp")}</p>
        <div className="order-ctas">
          {useCart ? (
            <button className="btn mustard order-cta-primary" type="button" disabled={!ready} onClick={addToCart}>
              {t("order.addWeek")}
            </button>
          ) : null}
          {canOrder ? (
            <button
              className={useCart ? "btn secondary order-cta-secondary" : "btn order-cta-primary"}
              type="button"
              disabled={loading || !ready}
              onClick={submitInstant}
            >
              {loading
                ? orderingOpen
                  ? t("order.creating")
                  : t("order.requesting")
                : orderingOpen
                  ? useCart
                    ? t("order.thisDayOnly")
                    : t("order.forDate", { date: serviceDate })
                  : t("order.late")}
            </button>
          ) : null}
        </div>
      </div>
      {!orderingOpen ? <p className="muted order-note">{t("order.lateNote")}</p> : null}
      {error ? <p className="err">{error}</p> : null}
    </div>
  );
}
