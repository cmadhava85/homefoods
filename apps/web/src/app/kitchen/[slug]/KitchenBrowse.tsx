"use client";

import { uploadSrc } from "@/lib/uploadUrl";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { useAuth } from "@/components/AuthProvider";
import {
  CheckoutAddressPicker,
  type SavedAddress,
} from "@/components/CheckoutAddressPicker";
import { useLocale } from "@/components/LocaleProvider";
import { API_BASE } from "@/lib/api";
import { authFetch, loginPath } from "@/lib/auth";
import { FulfillmentChooser } from "@/components/FulfillmentChooser";
import { flagOn, useFeatureFlags, usePlatformFeePaise } from "@/lib/features";
import {
  needsCheckoutAddress,
  resolveEffectiveFulfillment,
  type FulfillmentMode,
} from "@/lib/fulfillment";
import { resolveSelfDeliveryPaise } from "@/lib/deliveryDistance";
import { isExternalPaymentUrl, payPageHref } from "@/lib/payments";
import { isSoloKitchenMode } from "@/lib/soloKitchen";
import { friendlyServiceDate } from "@/lib/serviceDate";
import { localizedDishName } from "@localmeals/i18n";
import { OrderForm, type CartAddPayload } from "./OrderForm";
import {
  ConfirmPayDialog,
  type ConfirmPayChoice,
  type ConfirmPaySummary,
} from "@/components/ConfirmPayDialog";

type MealType = "BREAKFAST" | "LUNCH" | "DINNER";

type MenuItem = {
  id: number;
  itemName: string;
  itemNameTa?: string | null;
  pricePaise: number;
  isVeg: boolean;
  portionNote?: string | null;
  allergens?: string[] | null;
  imageUrl?: string | null;
  serviceDate?: string | null;
  dayOfWeek?: number | null;
};

type DayPlan = {
  serviceDate: string;
  dayOfWeek: number;
  dayLabel: string;
  isToday: boolean;
  orderingOpen: boolean;
  lateOrderingOpen?: boolean;
  itemCount: number;
  menus: MenuItem[];
};

export type KitchenWeekPayload = {
  cook: {
    kitchenName: string;
    slugHandle: string;
    fssaiNumber: string | null;
    flatSelfDeliveryFee?: string | number;
    deliveryType?: string | null;
    lat?: string | number | null;
    lng?: string | number | null;
  };
  mealType?: MealType;
  mealLabel?: string;
  mealEnabled?: boolean;
  lunchCutoff?: string;
  cutoff?: string;
  deliveryWindow?: string;
  orderingOpen?: boolean;
  lateOrdersEnabled?: boolean;
  /** True when late-ask timing window is open (AND with lateOrdersEnabled). */
  lateOrderingOpen?: boolean;
  intakePaused?: boolean;
  nextServiceDate?: string | null;
  openStatusLabel?: string;
  fulfillmentOffers?: {
    cookDelivery?: boolean;
    pickup?: boolean;
    customerArrange?: boolean;
  };
  pickup?: { available: boolean; window: string; hint: string | null };
  plan: DayPlan[];
  weekDiscount?: { percent: number; minDays: number; label: string | null };
  reviews?: { average: number | null; count: number; public: boolean };
};

type WeekPayload = KitchenWeekPayload;

type PublicReview = {
  id: number;
  rating: number;
  comment: string | null;
  cookReply: string | null;
  createdAt: string;
  customerLabel: string;
};

type CartLine = CartAddPayload & { mealType: MealType; mealLabel: string };

const imgSrc = uploadSrc;

export function KitchenBrowse({
  slug,
  initialWeek = null,
}: {
  slug: string;
  /** SSR prefetch of lunch week plan — skips first client spinner when present. */
  initialWeek?: WeekPayload | null;
}) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user } = useAuth();
  const { t, locale } = useLocale();
  const flags = useFeatureFlags();
  const platformFeePaise = usePlatformFeePaise();
  const childPaysOn = flagOn(flags, "child_pays_enabled");
  const followOn = flagOn(flags, "kitchen_follow_enabled");
  const reviewsOn = flagOn(flags, "reviews_enabled");
  const distanceLimitsOn = flagOn(flags, "delivery_distance_limits_enabled");
  const selfDeliveryFeeOn = flagOn(flags, "self_delivery_fee_enabled");
  const cateringOn = flagOn(flags, "catering_enabled");

  const mealParam = (searchParams.get("meal") ?? "").trim().toUpperCase();
  const afterDate = searchParams.get("after");
  const againMode = searchParams.get("again") === "1" || Boolean(afterDate);

  const MEALS: { id: MealType; label: string }[] = [
    { id: "BREAKFAST", label: t("meal.breakfast") },
    { id: "LUNCH", label: t("meal.lunch") },
    { id: "DINNER", label: t("meal.dinner") },
  ];

  function formatDayTitle(day: DayPlan) {
    const [, m, d] = day.serviceDate.split("-");
    const when = day.isToday ? t("common.today") : day.dayLabel;
    return `${when} · ${Number(d)}/${Number(m)}`;
  }

  /** Prefer an open day with plates; otherwise first day that still has a menu. */
  function pickBestServiceDay(plan: DayPlan[]): string | null {
    return (
      plan.find((d) => d.orderingOpen && d.itemCount > 0)?.serviceDate ??
      plan.find((d) => d.itemCount > 0)?.serviceDate ??
      plan[0]?.serviceDate ??
      null
    );
  }

  function friendlyPlanDate(iso: string) {
    return friendlyServiceDate(iso, locale, {
      today: t("common.today"),
      tomorrow: t("common.tomorrow"),
    });
  }
  const [mealType, setMealType] = useState<MealType>(() =>
    mealParam === "BREAKFAST" || mealParam === "LUNCH" || mealParam === "DINNER"
      ? mealParam
      : "LUNCH",
  );
  const [availableMeals, setAvailableMeals] = useState<
    Array<{ mealType: MealType; mealLabel: string; openDayCount: number }>
  >([]);
  /** False until /meals returns — never flash Breakfast/Dinner while loading. */
  const [mealsLoaded, setMealsLoaded] = useState(false);
  const [data, setData] = useState<WeekPayload | null>(() =>
    initialWeek && mealType === "LUNCH" ? initialWeek : null,
  );
  const [err, setErr] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(() => {
    if (!initialWeek || mealType !== "LUNCH") return null;
    return (
      initialWeek.plan.find((d) => d.orderingOpen && d.itemCount > 0)?.serviceDate ??
      initialWeek.plan.find((d) => d.itemCount > 0)?.serviceDate ??
      initialWeek.plan[0]?.serviceDate ??
      null
    );
  });
  const [cart, setCart] = useState<CartLine[]>([]);
  /** Full dock covers the day strip — stay collapsed while browsing more days. */
  const [cartExpanded, setCartExpanded] = useState(false);
  const [checkoutErr, setCheckoutErr] = useState<string | null>(null);
  const [checkingOut, setCheckingOut] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  /** "Order this day only": one line confirmed + paid on its own (cart untouched). */
  const [instantLine, setInstantLine] = useState<CartAddPayload | null>(null);
  const [instantErr, setInstantErr] = useState<string | null>(null);
  const [reviews, setReviews] = useState<PublicReview[]>([]);
  const [payers, setPayers] = useState<string[]>([]);
  const [payerMobile, setPayerMobile] = useState<string>("");
  const [addresses, setAddresses] = useState<SavedAddress[]>([]);
  /** Empty until customer picks — required each checkout for delivery. */
  const [addressId, setAddressId] = useState("");
  const [following, setFollowing] = useState(false);
  const [cateringOpen, setCateringOpen] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);
  const [fulfillmentMode, setFulfillmentMode] = useState<FulfillmentMode>("DELIVERY");
  /** Days already covered by an active order for this kitchen + meal. */
  const [orderedDates, setOrderedDates] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (mealParam === "BREAKFAST" || mealParam === "LUNCH" || mealParam === "DINNER") {
      setMealType(mealParam);
    }
  }, [mealParam]);

  useEffect(() => {
    let cancelled = false;
    setMealsLoaded(false);
    fetch(`${API_BASE}/kitchens/${slug}/meals?days=7`)
      .then(async (res) => {
        const json = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          setAvailableMeals([]);
          setMealsLoaded(true);
          return;
        }
        const meals = (json.meals as Array<{
          mealType: MealType;
          mealLabel: string;
          openDayCount: number;
        }>) ?? [];
        // Only meals the kitchen actually offers with something to order this week.
        setAvailableMeals(meals);
        setMealsLoaded(true);
        if (meals.length && !meals.some((m) => m.mealType === mealType)) {
          setMealType(meals[0].mealType);
        } else if (!meals.length) {
          setMealType("LUNCH");
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAvailableMeals([]);
          setMealsLoaded(true);
        }
      });
    return () => {
      cancelled = true;
    };
    // Only re-probe when kitchen changes; mealType sync is intentional once.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- avoid loop when auto-selecting meal
  }, [slug]);

  useEffect(() => {
    // Already painted from SSR lunch prefetch — skip duplicate first fetch.
    if (initialWeek && mealType === "LUNCH" && data === initialWeek) {
      return;
    }
    let cancelled = false;
    setErr(null);
    setCartExpanded(false);
    fetch(`${API_BASE}/kitchens/${slug}/week?days=7&meal=${mealType}`)
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.error ?? "Could not load menu");
        if (!cancelled) {
          setData(json as WeekPayload);
          if (!againMode) {
            setSelected(pickBestServiceDay((json as WeekPayload).plan));
          }
        }
      })
      .catch((e) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : "Failed");
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional skip when SSR lunch data is already shown
  }, [slug, mealType, againMode]);

  /** From “Order another day”: land on the next free day, not the one already ordered. */
  useEffect(() => {
    if (!againMode || !data?.plan.length) return;
    const after = afterDate && /^\d{4}-\d{2}-\d{2}$/.test(afterDate) ? afterDate : "";
    const nextFree =
      data.plan.find(
        (d) =>
          d.itemCount > 0 &&
          !orderedDates.has(d.serviceDate) &&
          (!after || d.serviceDate > after),
      ) ??
      data.plan.find((d) => d.itemCount > 0 && !orderedDates.has(d.serviceDate)) ??
      data.plan.find((d) => d.itemCount > 0) ??
      data.plan[0];
    if (!nextFree) return;
    setSelected((cur) => {
      if (cur && !orderedDates.has(cur)) return cur;
      return nextFree.serviceDate;
    });
  }, [againMode, afterDate, data, orderedDates]);

  useEffect(() => {
    let cancelled = false;
    fetch(`${API_BASE}/kitchens/${slug}/reviews`)
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) return;
        if (!cancelled) setReviews((json.reviews as PublicReview[]) ?? []);
      })
      .catch(() => {
        /* public reviews optional */
      });
    return () => {
      cancelled = true;
    };
  }, [slug]);

  useEffect(() => {
    if (!user || user.role !== "CUSTOMER") {
      setPayers([]);
      setPayerMobile("");
      setAddresses([]);
      setAddressId("");
      setFollowing(false);
      return;
    }
    let cancelled = false;
    authFetch("/family/links")
      .then(async (r) => {
        const json = await r.json();
        if (!r.ok) return;
        const active = ((json.links as Array<{ role: string; status: string; payerMobile: string }>) ?? [])
          .filter((l) => l.role === "SENIOR" && l.status === "ACTIVE")
          .map((l) => l.payerMobile);
        if (!cancelled) {
          setPayers(active);
          setPayerMobile((prev) => (prev && active.includes(prev) ? prev : ""));
        }
      })
      .catch(() => undefined);
    authFetch("/me/addresses")
      .then(async (r) => {
        const json = await r.json();
        if (!r.ok || cancelled) return;
        setAddresses((json.addresses as SavedAddress[]) ?? []);
        setAddressId("");
      })
      .catch(() => undefined);
    authFetch("/me/kitchens")
      .then(async (r) => {
        const json = await r.json();
        if (!r.ok || cancelled) return;
        const hit = ((json.kitchens as Array<{ slugHandle: string; followed?: boolean }>) ?? []).find(
          (k) => k.slugHandle === slug && k.followed,
        );
        setFollowing(Boolean(hit));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [user, slug]);

  useEffect(() => {
    if (!user || user.role !== "CUSTOMER") {
      setOrderedDates(new Set());
      return;
    }
    let cancelled = false;
    authFetch("/me/orders")
      .then(async (r) => {
        const json = await r.json();
        if (!r.ok || cancelled) return;
        const rows = (json.orders as Array<{
          cookSlug?: string | null;
          mealType?: string;
          serviceDate: string;
          status: string;
        }>) ?? [];
        const inactive = new Set(["CANCELLED", "FAILED", "REFUNDED"]);
        const dates = new Set(
          rows
            .filter(
              (o) =>
                o.cookSlug === slug &&
                o.mealType === mealType &&
                !inactive.has(o.status),
            )
            .map((o) => o.serviceDate),
        );
        setOrderedDates(dates);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [user, slug, mealType]);

  useEffect(() => {
    if (!cateringOn) return;
    let cancelled = false;
    fetch(`${API_BASE}/kitchens/${slug}/catering`)
      .then((r) => {
        if (!cancelled) setCateringOpen(r.ok);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [cateringOn, slug]);

  async function toggleFollow() {
    if (!user || user.role !== "CUSTOMER") {
      router.push(loginPath("CUSTOMER", `/kitchen/${slug}`));
      return;
    }
    if (!following) {
      const ok = window.confirm(t("kitchen.followConsent"));
      if (!ok) return;
    }
    setFollowBusy(true);
    try {
      const path = following
        ? `/me/kitchens/${slug}/unfollow`
        : `/me/kitchens/${slug}/follow`;
      const res = await authFetch(path, {
        method: "POST",
        body: following ? "{}" : JSON.stringify({ consent: true }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not update follow");
      setFollowing(!following);
    } catch (e) {
      setCheckoutErr(e instanceof Error ? e.message : "Follow failed");
    } finally {
      setFollowBusy(false);
    }
  }

  const day = useMemo(
    () => data?.plan.find((d) => d.serviceDate === selected) ?? data?.plan[0] ?? null,
    [data, selected],
  );

  const offers = data?.fulfillmentOffers;
  const pickupOk = Boolean(data?.pickup?.available ?? offers?.pickup);
  const effectiveFulfillment = resolveEffectiveFulfillment(
    fulfillmentMode,
    offers,
    Boolean(data?.pickup?.available),
  );
  const selectedAddress = addresses.find((a) => String(a.id) === addressId) ?? null;
  const flatDeliveryPaise = selfDeliveryFeeOn
    ? Math.round(Number(data?.cook.flatSelfDeliveryFee ?? 25) * 100)
    : 0;
  const deliveryQuote = resolveSelfDeliveryPaise({
    distanceLimitsEnabled: distanceLimitsOn,
    fulfillmentMode: effectiveFulfillment,
    flatSelfDeliveryFeePaise: flatDeliveryPaise,
    cookLat: data?.cook.lat,
    cookLng: data?.cook.lng,
    addressLat: selectedAddress?.lat,
    addressLng: selectedAddress?.lng,
    addressPinCode: selectedAddress?.pinCode,
  });
  // Until an address is chosen, show flat fee estimate; after quote resolves FREE/PAID use that.
  const deliveryPaise =
    deliveryQuote.band === "FREE"
      ? 0
      : deliveryQuote.band === "PAID" || deliveryQuote.band === "FLAT"
        ? deliveryQuote.deliveryPaise
        : deliveryQuote.band === "ZERO_FULFILLMENT"
          ? 0
          : flatDeliveryPaise;
  const deliveryBlocked =
    effectiveFulfillment === "DELIVERY" &&
    distanceLimitsOn &&
    (deliveryQuote.band === "TOO_FAR" ||
      (Boolean(addressId) && deliveryQuote.band === "MISSING_COORDS"));
  const needsAddress = needsCheckoutAddress(effectiveFulfillment);

  const weekRule = data?.weekDiscount;
  const cartDayCount = useMemo(
    () => new Set(cart.map((c) => c.serviceDate)).size,
    [cart],
  );
  const weekDiscountOn = Boolean(
    weekRule && weekRule.percent > 0 && cartDayCount >= (weekRule.minDays ?? 3),
  );

  const cartTotalPaise = useMemo(() => {
    const pct = weekDiscountOn ? (weekRule?.percent ?? 0) : 0;
    const linesPaise = cart.reduce((s, line) => {
      const food = line.pricePaise * line.qty;
      const discount = pct > 0 ? Math.floor((food * pct) / 100) : 0;
      return s + food - discount + deliveryPaise;
    }, 0);
    // Platform fee once per week checkout (matches API createOrderBatch)
    const fee = cart.length > 0 ? platformFeePaise : 0;
    return linesPaise + fee;
  }, [cart, deliveryPaise, weekDiscountOn, weekRule?.percent, fulfillmentMode, platformFeePaise]);

  const cartDiscountPaise = useMemo(() => {
    if (!weekDiscountOn || !weekRule) return 0;
    return cart.reduce((s, line) => {
      const food = line.pricePaise * line.qty;
      return s + Math.floor((food * weekRule.percent) / 100);
    }, 0);
  }, [cart, weekDiscountOn, weekRule]);

  const cartFoodPaise = useMemo(
    () => cart.reduce((s, line) => s + line.pricePaise * line.qty, 0),
    [cart],
  );
  const cartDeliveryPaise = deliveryPaise * cart.length;
  const cartPlatformPaise = cart.length > 0 ? platformFeePaise : 0;

  function confirmAnotherOrderIfNeeded(serviceDate: string): boolean {
    if (!orderedDates.has(serviceDate)) return true;
    return window.confirm(t("kitchen.confirmAnotherOrder"));
  }

  function addToCart(line: CartAddPayload) {
    if (!confirmAnotherOrderIfNeeded(line.serviceDate)) return;
    setCheckoutErr(null);
    setCart((prev) => {
      // One plate per meal per day — breakfast + lunch + dinner same date is OK.
      const withoutSlot = prev.filter(
        (p) => !(p.serviceDate === line.serviceDate && p.mealType === mealType),
      );
      const mealRank: Record<MealType, number> = { BREAKFAST: 0, LUNCH: 1, DINNER: 2 };
      return [
        ...withoutSlot,
        {
          ...line,
          mealType,
          mealLabel: MEALS.find((m) => m.id === mealType)?.label ?? t("meal.lunch"),
        },
      ].sort((a, b) => {
        const byDate = a.serviceDate.localeCompare(b.serviceDate);
        if (byDate !== 0) return byDate;
        return mealRank[a.mealType] - mealRank[b.mealType];
      });
    });
    // Keep dock collapsed so the day strip stays tappable for more days.
    setCartExpanded(false);
  }

  function removeFromCart(serviceDate: string, lineMeal: MealType = mealType) {
    setCart((prev) =>
      prev.filter((p) => !(p.serviceDate === serviceDate && p.mealType === lineMeal)),
    );
  }

  function selectServiceDay(serviceDate: string) {
    setSelected(serviceDate);
    // Switching days is for adding plates — collapse checkout sheet if open.
    setCartExpanded(false);
  }

  // Empty cart → collapse; checkout errors only make sense in the expanded sheet.
  useEffect(() => {
    if (cart.length === 0) setCartExpanded(false);
  }, [cart.length]);

  useEffect(() => {
    if (checkoutErr) setCartExpanded(true);
  }, [checkoutErr]);

  useEffect(() => {
    if (addressId || !needsAddress) setCheckoutErr(null);
  }, [addressId, effectiveFulfillment]);

  async function checkout() {
    if (!user || user.role !== "CUSTOMER") {
      router.push(loginPath("CUSTOMER", `/kitchen/${slug}`));
      return;
    }
    if (!cart.length) return;
    if (needsAddress && !addressId) {
      setCheckoutErr(t("address.chooseFirst"));
      return;
    }
    if (deliveryBlocked) {
      setCheckoutErr(
        deliveryQuote.band === "TOO_FAR"
          ? t("cart.deliveryTooFar")
          : t("cart.deliveryDistanceUnavailable"),
      );
      return;
    }
    // Re-check cut-off so stale open days don’t reach pay after browsing.
    try {
      const res = await fetch(
        `${API_BASE}/kitchens/${slug}/week?days=7&meal=${mealType}`,
      );
      const json = (await res.json()) as WeekPayload;
      if (res.ok && Array.isArray(json.plan)) {
        setData(json);
        const closedDates = new Set(
          cart
            .filter((c) => {
              const d = json.plan.find((p) => p.serviceDate === c.serviceDate);
              return !d?.orderingOpen;
            })
            .map((c) => c.serviceDate),
        );
        if (closedDates.size > 0) {
          setCart((prev) => prev.filter((c) => !closedDates.has(c.serviceDate)));
          setCheckoutErr(t("cart.daysClosedRemove"));
          setCartExpanded(true);
          return;
        }
      }
    } catch {
      /* fall through with cached plan */
      const closedDates = new Set(
        cart
          .filter((c) => {
            const d = data?.plan.find((p) => p.serviceDate === c.serviceDate);
            return !d?.orderingOpen;
          })
          .map((c) => c.serviceDate),
      );
      if (closedDates.size > 0) {
        setCart((prev) => prev.filter((c) => !closedDates.has(c.serviceDate)));
        setCheckoutErr(t("cart.daysClosedRemove"));
        setCartExpanded(true);
        return;
      }
    }
    const overlaps = cart.some((c) => orderedDates.has(c.serviceDate));
    if (overlaps && !window.confirm(t("kitchen.confirmAnotherOrder"))) return;
    // Confirm-before-pay: breakdown, credit, payment method, cut-off note.
    setInstantLine(null);
    setConfirmOpen(true);
  }

  /** Same confirm-before-pay step as the week cart, so credit use is visible and optional. */
  function orderNow(line: CartAddPayload) {
    if (!user || user.role !== "CUSTOMER") {
      router.push(loginPath("CUSTOMER", `/kitchen/${slug}`));
      return;
    }
    setInstantErr(null);
    if (deliveryBlocked) {
      setInstantErr(
        deliveryQuote.band === "TOO_FAR"
          ? t("cart.deliveryTooFar")
          : t("cart.deliveryDistanceUnavailable"),
      );
      return;
    }
    setInstantLine(line);
    setConfirmOpen(true);
  }

  async function placeInstant(line: CartAddPayload, choice: ConfirmPayChoice) {
    if (!user) return;
    setCheckingOut(true);
    setInstantErr(null);
    try {
      const res = await authFetch("/orders", {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          customerMobile: user.mobile,
          cookSlug: slug,
          menuItemId: line.menuItemId,
          qty: line.qty,
          spice: line.spice,
          serviceDate: line.serviceDate,
          fulfillmentMode: effectiveFulfillment,
          payerMobile: payerMobile || null,
          addressId: needsAddress && addressId ? Number(addressId) : null,
          useCredit: choice.useCredit,
          paymentMethod: choice.paymentMethod,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Order failed");
      setConfirmOpen(false);
      setInstantLine(null);
      if (json.status === "PAID" || json.status === "PENDING_APPROVAL" || payerMobile) {
        router.push(`/order/confirmed/${json.publicId}`);
        return;
      }
      if (isExternalPaymentUrl(json.paymentUrl)) {
        window.location.href = json.paymentUrl as string;
        return;
      }
      router.push(payPageHref(json.publicId, json.gatewayTxnId));
    } catch (e) {
      setConfirmOpen(false);
      setInstantLine(null);
      setInstantErr(e instanceof Error ? e.message : "Order failed");
    } finally {
      setCheckingOut(false);
    }
  }

  async function placeCheckout(choice: ConfirmPayChoice) {
    if (!user) return;
    if (instantLine) {
      await placeInstant(instantLine, choice);
      return;
    }
    setCheckingOut(true);
    setCheckoutErr(null);
    try {
      const res = await authFetch("/orders/batch", {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: JSON.stringify({
          customerMobile: user.mobile,
          cookSlug: slug,
          payerMobile: payerMobile || null,
          fulfillmentMode: effectiveFulfillment,
          addressId: needsAddress ? Number(addressId) : null,
          useCredit: choice.useCredit,
          paymentMethod: choice.paymentMethod,
          lines: cart.map((c) => ({
            menuItemId: c.menuItemId,
            serviceDate: c.serviceDate,
            qty: c.qty,
            spice: c.spice,
          })),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Checkout failed");
      setConfirmOpen(false);
      setCart([]);
      setAddressId("");
      // Fully paid by LocalMeals credit — nothing to pay.
      if (json.status === "PAID") {
        router.push(`/order/confirmed/${json.checkoutId}`);
        return;
      }
      // Child Pays: senior waits — payer gets the pay link / WA
      if (payerMobile) {
        router.push(`/order/confirmed/${json.checkoutId}`);
        return;
      }
      if (isExternalPaymentUrl(json.paymentUrl)) {
        window.location.href = json.paymentUrl as string;
        return;
      }
      router.push(payPageHref(json.checkoutId, json.gatewayTxnId));
    } catch (e) {
      setConfirmOpen(false);
      setCheckoutErr(e instanceof Error ? e.message : "Checkout failed");
    } finally {
      setCheckingOut(false);
    }
  }

  const confirmSummary: ConfirmPaySummary = useMemo(() => {
    if (instantLine) {
      const food = instantLine.pricePaise * instantLine.qty;
      return {
        rows: [
          {
            key: `${instantLine.serviceDate}-${instantLine.menuItemId}`,
            label: `${instantLine.serviceDate} · ${instantLine.qty}× ${localizedDishName(locale, instantLine)}`,
            amountPaise: food,
          },
        ],
        lineBasesPaise: [food + deliveryPaise + platformFeePaise],
        foodPaise: food,
        discountPaise: 0,
        deliveryPaise,
        platformPaise: platformFeePaise,
        fulfillmentMode: effectiveFulfillment,
        cutoff: data?.cutoff ?? data?.lunchCutoff ?? null,
        childPays: Boolean(payerMobile),
      };
    }
    const pct = weekDiscountOn ? (weekRule?.percent ?? 0) : 0;
    const platform = cart.length > 0 ? platformFeePaise : 0;
    const sorted = [...cart].sort((a, b) => a.serviceDate.localeCompare(b.serviceDate));
    return {
      rows: sorted.map((c, i) => ({
        key: `${c.serviceDate}-${c.menuItemId}-${i}`,
        label: `${c.serviceDate} · ${c.qty}× ${localizedDishName(locale, c)}`,
        amountPaise: c.pricePaise * c.qty,
      })),
      lineBasesPaise: sorted.map((c, i) => {
        const food = c.pricePaise * c.qty;
        const discount = pct > 0 ? Math.floor((food * pct) / 100) : 0;
        return food - discount + deliveryPaise + (i === 0 ? platform : 0);
      }),
      foodPaise: cartFoodPaise,
      discountPaise: cartDiscountPaise,
      deliveryPaise: cartDeliveryPaise,
      platformPaise: platform,
      fulfillmentMode: effectiveFulfillment,
      cutoff: data?.cutoff ?? data?.lunchCutoff ?? null,
      childPays: Boolean(payerMobile),
    };
  }, [instantLine, locale, cart, weekDiscountOn, weekRule?.percent, deliveryPaise, cartFoodPaise, cartDiscountPaise, cartDeliveryPaise, effectiveFulfillment, data?.cutoff, data?.lunchCutoff, payerMobile, platformFeePaise]);

  if (err) return <p className="err">{err}</p>;
  if (!data || !day) return <p className="muted">Loading week’s menu…</p>;

  const cutoff = data.cutoff ?? data.lunchCutoff ?? "08:00";
  const mealName =
    MEALS.find((m) => m.id === mealType)?.label ?? data.mealLabel ?? t("meal.lunch");
  const inCartForDay = cart.find(
    (c) => c.serviceDate === day.serviceDate && c.mealType === mealType,
  );
  const nextOpenDay =
    data.plan.find((d) => d.orderingOpen && d.itemCount > 0) ??
    data.plan.find(
      (d) =>
        d.itemCount > 0 &&
        d.serviceDate !== day.serviceDate &&
        (!day.isToday || d.serviceDate > day.serviceDate),
    ) ??
    null;
  const nextOpenLabel = nextOpenDay
    ? friendlyPlanDate(nextOpenDay.serviceDate)
    : data.nextServiceDate
      ? friendlyPlanDate(data.nextServiceDate)
      : null;

  // Compose client-side so the date is human-friendly and localized (API label is English ISO).
  const statusText = data.intakePaused
    ? (data.openStatusLabel ?? t("kitchen.closed"))
    : data.orderingOpen
      ? t("kitchen.openStatus", { cutoff })
      : nextOpenLabel
        ? t("kitchen.closedNextBy", {
            date: nextOpenLabel,
            cutoff,
          })
        : (data.openStatusLabel ?? t("kitchen.closed"));

  return (
    <main
      className={`kitchen-page${cart.length ? " has-cart" : ""}${
        cart.length && cartExpanded ? " has-cart-expanded" : ""
      }`}
    >
      {confirmOpen ? (
        <ConfirmPayDialog
          summary={confirmSummary}
          busy={checkingOut}
          onCancel={() => {
            setConfirmOpen(false);
            setInstantLine(null);
          }}
          onConfirm={(choice) => void placeCheckout(choice)}
        />
      ) : null}
      <header className="kitchen-hero">
        <div className="kitchen-hero-top">
          <div className="kitchen-hero-titles">
            <p className="kitchen-kicker">{t("kitchen.kicker")}</p>
            <h1>{data.cook.kitchenName}</h1>
          </div>
          {followOn ? (
            <button
              type="button"
              className={`btn sm kitchen-follow${following ? " on" : ""}`}
              disabled={followBusy}
              onClick={() => void toggleFollow()}
            >
              {followBusy ? "…" : following ? t("common.following") : t("common.follow")}
            </button>
          ) : null}
        </div>

        <div className="kitchen-status-row">
          <span className={`chip kitchen-status-chip${data.orderingOpen ? " tone-go" : " tone-warn"}`}>
            {statusText}
          </span>
          {reviewsOn && data.reviews?.public && data.reviews.average != null ? (
            <span className="kitchen-rating">
              ★ {data.reviews.average.toFixed(1)} · {data.reviews.count}
            </span>
          ) : (
            <span className="kitchen-rating muted">{t("common.newKitchen")}</span>
          )}
        </div>

        <ul className="kitchen-facts meta-list" aria-label="Kitchen details">
          <li>
            <span className="kitchen-fact-inline-label">FSSAI</span>{" "}
            {data.cook.fssaiNumber ?? "—"}
          </li>
          <li>
            <span className="kitchen-fact-inline-label">{t("kitchen.orderBy")}</span> {cutoff}
          </li>
          <li>
            <span className="kitchen-fact-inline-label">{t("kitchen.window")}</span>{" "}
            {data.deliveryWindow ?? "12:00–13:00"}
          </li>
          <li>
            <span className="kitchen-fact-inline-label">{t("kitchen.feeFact")}</span>{" "}
            {t("kitchen.feeFactValue", {
              amount: (platformFeePaise / 100).toFixed(0),
            })}
          </li>
          {data.cook.deliveryType === "PARTNER" ? (
            <li>
              <span className="kitchen-fact-inline-label">{t("confirmed.partnerLogistics")}</span>{" "}
              {t("confirmed.deliveredByPartner")}
            </li>
          ) : null}
        </ul>
        <p className="kitchen-trust muted">
          {t("kitchen.trustLead")}
          {" · "}
          <Link href="/legal/delivery">{t("kitchen.trustDelivery")}</Link>
          {" · "}
          <Link href="/legal/terms">{t("kitchen.trustTerms")}</Link>
        </p>

        {!data.intakePaused &&
        !data.orderingOpen &&
        nextOpenDay &&
        day.serviceDate !== nextOpenDay.serviceDate ? (
          <div className="kitchen-next-open">
            <button
              type="button"
              className="btn mustard"
              onClick={() => selectServiceDay(nextOpenDay.serviceDate)}
            >
              {t("kitchen.orderNextCta", {
                date: friendlyPlanDate(nextOpenDay.serviceDate),
              })}
            </button>
            <p className="muted kitchen-next-open-hint">
              {t("kitchen.orderNextHint", {
                date: friendlyPlanDate(nextOpenDay.serviceDate),
                cutoff,
              })}
            </p>
          </div>
        ) : null}

        {cateringOn && cateringOpen ? (
          <p>
            <Link className="btn sm secondary" href={`/kitchen/${slug}/party`}>
              {t("cat.kitchenLink")}
            </Link>
          </p>
        ) : null}

        {data.cook.deliveryType === "PARTNER" ? (
          <p className="muted kitchen-partner-note" style={{ margin: "0.35rem 0 0" }}>
            {t("kitchen.partnerDeliveryNote")}
          </p>
        ) : null}

        {data.weekDiscount && data.weekDiscount.percent > 0 ? (
          <p className="ok kitchen-discount">
            {t("kitchen.weekDiscount", {
              pct: data.weekDiscount.percent,
              days: data.weekDiscount.minDays,
            })}
          </p>
        ) : null}

        {user?.role === "CUSTOMER" ? (
          <div className="kitchen-order-bar">
            {data?.intakePaused ? (
              <p className="err">{t("cart.kitchenPaused")}</p>
            ) : null}
            <FulfillmentChooser
              value={effectiveFulfillment}
              onChange={setFulfillmentMode}
              offers={offers}
              pickupAvailable={Boolean(data?.pickup?.available)}
            />
            {effectiveFulfillment === "PICKUP" && data?.pickup?.hint ? (
              <p className="muted kitchen-pickup-hint">{data.pickup.hint}</p>
            ) : null}
            {needsAddress ? (
              <CheckoutAddressPicker
                addresses={addresses}
                addressId={addressId}
                onChange={setAddressId}
                onCreated={(a) => setAddresses((prev) => [...prev, a])}
                required
                compact
              />
            ) : null}
            {childPaysOn && payers.length > 0 ? (
              <label className="kitchen-payer muted">
                {t("cart.whoPays")}
                <select
                  value={payerMobile}
                  onChange={(e) => setPayerMobile(e.target.value)}
                >
                  <option value="">{t("common.me")}</option>
                  {payers.map((p) => (
                    <option key={p} value={p}>
                      {t("cart.family", { mobile: p })}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
        ) : null}
      </header>

      <div className="kitchen-sticky-tools">
        {(() => {
          // Never fall back to Breakfast/Lunch/Dinner — that showed empty tabs for lunch-only kitchens.
          const mealKey = (id: MealType) =>
            id === "BREAKFAST"
              ? "meal.breakfast"
              : id === "DINNER"
                ? "meal.dinner"
                : "meal.lunch";
          const tabs = mealsLoaded
            ? availableMeals.length
              ? availableMeals.map((m) => ({
                  id: m.mealType,
                  label: t(mealKey(m.mealType)),
                  sub:
                    availableMeals.length > 1 && m.openDayCount
                      ? t("kitchen.daysCount", { n: m.openDayCount })
                      : null,
                }))
              : [{ id: "LUNCH" as MealType, label: t("meal.lunch"), sub: null }]
            : [{ id: "LUNCH" as MealType, label: t("meal.lunch"), sub: null }];
          // One meal only → no tab strip (lunch-only kitchens shouldn't look like a 3-slot product).
          if (tabs.length <= 1) return null;
          return (
            <div className="seg meal-seg" role="tablist" aria-label={t("kitchen.mealTabs")}>
              {tabs.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  role="tab"
                  aria-selected={mealType === m.id}
                  className={mealType === m.id ? "on" : ""}
                  onClick={() => setMealType(m.id)}
                >
                  <span className="meal-seg-label">{m.label}</span>
                  {m.sub ? <span className="meal-seg-sub">{m.sub}</span> : null}
                </button>
              ))}
            </div>
          );
        })()}
        {againMode ? (
          <p className="muted kitchen-reorder-hint" style={{ margin: "0.35rem 0 0.5rem" }}>
            {t("kitchen.reorderHint")}
          </p>
        ) : null}

        {data.mealEnabled !== false ? (
          <div className="day-strip" role="tablist" aria-label="Service days">
            {data.plan.map((d) => {
              const carted = cart.some(
                (c) => c.serviceDate === d.serviceDate && c.mealType === mealType,
              );
              const alreadyOrdered = orderedDates.has(d.serviceDate);
              return (
                <button
                  key={d.serviceDate}
                  type="button"
                  role="tab"
                  aria-selected={d.serviceDate === day.serviceDate}
                  className={[
                    "day-chip",
                    d.serviceDate === day.serviceDate ? "on" : "",
                    d.itemCount === 0 ? "empty" : "",
                    carted ? "carted" : "",
                    alreadyOrdered ? "ordered" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onClick={() => selectServiceDay(d.serviceDate)}
                >
                  <span className="day-chip-label">{d.isToday ? t("common.today") : d.dayLabel}</span>
                  <span className="day-chip-date">{d.serviceDate.slice(8)}</span>
                  <span className="day-chip-count">
                    {alreadyOrdered
                      ? t("kitchen.ordered")
                      : carted
                        ? t("kitchen.inCart")
                        : d.itemCount > 0
                          ? d.itemCount === 1
                            ? t("kitchen.plates", { n: d.itemCount })
                            : t("kitchen.plates_plural", { n: d.itemCount })
                          : "—"}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      {data.mealEnabled === false ? (
        <div className="kitchen-empty">
          <strong>{t("kitchen.mealOffTitle", { meal: mealName })}</strong>
          <p className="muted">{t("kitchen.mealOffBody", { meal: mealName })}</p>
          <button className="btn" type="button" onClick={() => setMealType("LUNCH")}>
            {t("kitchen.showLunch")}
          </button>
        </div>
      ) : (
        <>
          <section className="day-panel">
            {instantErr ? (
              <p className="err" role="alert">
                {instantErr}
              </p>
            ) : null}
            <div className="day-head">
              <h2>
                {mealName} · {formatDayTitle(day)}
              </h2>
              <span className={`chip${day.orderingOpen ? " tone-go" : " tone-warn"}`}>
                {day.orderingOpen
                  ? t("kitchen.orderingOpen")
                  : day.lateOrderingOpen && data.lateOrdersEnabled !== false
                    ? t("kitchen.pastCutoff")
                    : t("kitchen.orderingClosed")}
              </span>
            </div>

            {!day.orderingOpen && !data.intakePaused ? (
              <div className="cart-day-banner tone-warn">
                <span>
                  {day.lateOrderingOpen && data.lateOrdersEnabled !== false
                    ? t("kitchen.dayPastCutoff", { cutoff })
                    : t("kitchen.dayClosedBanner", { cutoff })}
                </span>
                {nextOpenDay && nextOpenDay.serviceDate !== day.serviceDate ? (
                  <button
                    type="button"
                    className="btn sm mustard"
                    onClick={() => selectServiceDay(nextOpenDay.serviceDate)}
                  >
                    {t("kitchen.orderNextCta", {
                      date: friendlyPlanDate(nextOpenDay.serviceDate),
                    })}
                  </button>
                ) : null}
              </div>
            ) : null}

            {orderedDates.has(day.serviceDate) ? (
              <div className="cart-day-banner tone-warn">
                <span>{t("kitchen.alreadyOrderedDay")}</span>
                <Link className="btn sm secondary" href="/orders">
                  {t("orders.title")}
                </Link>
              </div>
            ) : null}
            {inCartForDay ? (
              <div className="ok cart-day-banner">
                <span>
                  {t("kitchen.inWeekCart", {
                    qty: inCartForDay.qty,
                    item: localizedDishName(locale, inCartForDay),
                  })}
                </span>
                <button
                  type="button"
                  className="btn sm secondary"
                  onClick={() => removeFromCart(day.serviceDate, mealType)}
                >
                  {t("common.remove")}
                </button>
              </div>
            ) : null}

            {day.menus.length === 0 ? (
              <div className="kitchen-empty compact">
                <strong>{t("kitchen.noMealDay", { meal: mealName })}</strong>
                <p className="muted">{t("kitchen.noMealDayHint")}</p>
              </div>
            ) : (
              day.menus.map((m) => {
                const src = imgSrc(m.imageUrl);
                const dish = localizedDishName(locale, m);
                const source =
                  m.serviceDate == null
                    ? t("common.weekly")
                    : m.serviceDate === day.serviceDate
                      ? t("common.thisDate")
                      : null;
                return (
                  <article
                    key={`${day.serviceDate}-${m.id}`}
                    className="plate-card"
                    style={{ animationDelay: `${Math.min(day.menus.indexOf(m), 4) * 60}ms` }}
                  >
                    {src ? (
                      <div className="plate-media">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          className="plate-photo"
                          src={src}
                          alt={dish}
                          loading="lazy"
                          onLoad={(e) => {
                            // WA/test stubs are often 1×1 pink pixels — hide like a missing photo.
                            const img = e.currentTarget;
                            if (img.naturalWidth <= 2 || img.naturalHeight <= 2) {
                              const media = img.parentElement;
                              if (media) media.style.display = "none";
                            }
                          }}
                          onError={(e) => {
                            const media = e.currentTarget.parentElement;
                            if (media) media.style.display = "none";
                          }}
                        />
                      </div>
                    ) : (
                      <div className="plate-fallback" aria-hidden>
                        <span className="plate-fallback-mark">{t("common.plate")}</span>
                        <span className="plate-fallback-hint">{t("kitchen.photoSoon")}</span>
                      </div>
                    )}
                    <div className="plate-body">
                      <div className="plate-meta">
                        <div>
                          <strong className="plate-name">{dish}</strong>
                          <p className="muted plate-sub">
                            {m.isVeg ? t("common.veg") : t("common.nonVeg")}
                            {source ? ` · ${source}` : ""}
                            {m.allergens?.length
                              ? ` · ${t("kitchen.allergens")}: ${m.allergens.join(", ")}`
                              : ` · ${t("kitchen.allergensNone")}`}
                          </p>
                          {m.portionNote ? (
                            <p className="plate-portion">{m.portionNote}</p>
                          ) : (
                            <p className="plate-portion muted">{t("kitchen.portionDefault")}</p>
                          )}
                        </div>
                        <strong className="plate-price">₹{(m.pricePaise / 100).toFixed(0)}</strong>
                      </div>
                      <OrderForm
                        cookSlug={slug}
                        menuItemId={m.id}
                        itemName={m.itemName}
                        itemNameTa={m.itemNameTa}
                        serviceDate={day.serviceDate}
                        pricePaise={m.pricePaise}
                        orderingOpen={day.orderingOpen}
                        lateOrdersEnabled={
                          data.lateOrdersEnabled !== false && Boolean(day.lateOrderingOpen)
                        }
                        onAddToCart={day.orderingOpen ? addToCart : undefined}
                        onOrderNow={day.orderingOpen ? orderNow : undefined}
                        confirmBeforeOrder={
                          orderedDates.has(day.serviceDate)
                            ? () => window.confirm(t("kitchen.confirmAnotherOrder"))
                            : undefined
                        }
                        addressId={addressId}
                        needsAddress={needsAddress}
                        fulfillmentMode={effectiveFulfillment}
                        payerMobile={payerMobile || null}
                        nextOpenLabel={
                          !day.orderingOpen &&
                          !(data.lateOrdersEnabled !== false && day.lateOrderingOpen)
                            ? nextOpenLabel
                            : null
                        }
                        onGoNextOpen={
                          !day.orderingOpen &&
                          !(data.lateOrdersEnabled !== false && day.lateOrderingOpen) &&
                          nextOpenDay
                            ? () => selectServiceDay(nextOpenDay.serviceDate)
                            : null
                        }
                      />
                    </div>
                  </article>
                );
              })
            )}
          </section>
        </>
      )}

      {reviewsOn && data.reviews?.public && reviews.length > 0 ? (
        <section className="kitchen-reviews" aria-label={t("kitchen.reviews")}>
          <h2>{t("kitchen.reviews")}</h2>
          <p className="muted">
            {t("kitchen.reviewsAvg", {
              avg: data.reviews.average?.toFixed(1) ?? "—",
              count: data.reviews.count,
            })}
          </p>
          <ul className="review-list">
            {reviews.map((r) => (
              <li key={r.id} className="review-item">
                <div className="review-item-head">
                  <span className="review-stars" aria-label={`${r.rating} stars`}>
                    {"★".repeat(r.rating)}
                    {"☆".repeat(5 - r.rating)}
                  </span>
                  <span className="muted">{r.customerLabel}</span>
                </div>
                {r.comment ? <p className="review-comment">{r.comment}</p> : null}
                {r.cookReply ? (
                  <p className="review-cook-reply">
                    <strong>{t("kitchen.cookReply")}</strong> {r.cookReply}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {cart.length > 0 ? (
        <div
          className={`cart-dock${cartExpanded ? " is-expanded" : " is-collapsed"}`}
          role="dialog"
          aria-label={
            cartDayCount === 1
              ? t("cart.title", { n: cartDayCount })
              : t("cart.title_plural", { n: cartDayCount })
          }
          aria-expanded={cartExpanded}
        >
          {!cartExpanded ? (
            <div className="cart-dock-compact">
              <button
                type="button"
                className="cart-dock-compact-main"
                onClick={() => setCartExpanded(true)}
              >
                <span className="cart-dock-compact-copy">
                  <strong className="cart-dock-title">
                    {cartDayCount === 1
                      ? t("cart.title", { n: cartDayCount })
                      : t("cart.title_plural", { n: cartDayCount })}
                  </strong>
                  <span className="muted cart-dock-compact-hint">
                    {t("cart.compactTotalHint", {
                      food: (cartFoodPaise / 100).toFixed(0),
                      fee: (cartPlatformPaise / 100).toFixed(0),
                    })}
                  </span>
                </span>
                <strong className="cart-dock-total">₹{(cartTotalPaise / 100).toFixed(0)}</strong>
              </button>
              <div className="cart-dock-compact-actions">
                <button
                  type="button"
                  className="btn sm secondary"
                  onClick={() => setCartExpanded(true)}
                >
                  {t("cart.reviewPay")}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="cart-dock-sum">
                <div>
                  <strong className="cart-dock-title">
                    {cartDayCount === 1
                      ? t("cart.title", { n: cartDayCount })
                      : t("cart.title_plural", { n: cartDayCount })}
                  </strong>
                  <button
                    type="button"
                    className="cart-dock-collapse"
                    onClick={() => setCartExpanded(false)}
                  >
                    {t("cart.keepBrowsing")}
                  </button>
                </div>
                <div style={{ textAlign: "right" }}>
                  <strong className="cart-dock-total">₹{(cartTotalPaise / 100).toFixed(0)}</strong>
                  {cartDiscountPaise > 0 ? (
                    <>
                      <p className="ok" style={{ margin: "0.15rem 0 0", fontSize: "0.82rem" }}>
                        {t("cart.weekOff", { amount: (cartDiscountPaise / 100).toFixed(0) })}
                      </p>
                      <p className="muted" style={{ margin: "0.1rem 0 0", fontSize: "0.72rem" }}>
                        {t("cart.weekOffHelp")}
                      </p>
                    </>
                  ) : weekRule?.percent &&
                    cartDayCount > 0 &&
                    cartDayCount < weekRule.minDays ? (
                    <p className="muted" style={{ margin: "0.15rem 0 0", fontSize: "0.78rem" }}>
                      {weekRule.minDays - cartDayCount === 1
                        ? t("cart.addMore", {
                            n: weekRule.minDays - cartDayCount,
                            pct: weekRule.percent,
                          })
                        : t("cart.addMore_plural", {
                            n: weekRule.minDays - cartDayCount,
                            pct: weekRule.percent,
                          })}
                    </p>
                  ) : null}
                </div>
              </div>
              <ul className="cart-dock-lines" aria-label={t("cart.orderDetails")}>
                {[...cart].map((line) => {
                    const dayMeta = data.plan.find((d) => d.serviceDate === line.serviceDate);
                    const dayTitle = dayMeta
                      ? formatDayTitle(dayMeta)
                      : line.serviceDate.slice(5);
                    const lineFood = line.pricePaise * line.qty;
                    return (
                      <li
                        key={`${line.serviceDate}-${line.mealType}-${line.menuItemId}`}
                        className="cart-dock-line"
                      >
                        <div className="cart-dock-line-main">
                          <strong className="cart-dock-line-item">
                            {localizedDishName(locale, line)}
                          </strong>
                          <span className="muted cart-dock-line-meta">
                            {dayTitle} ·{" "}
                            {line.mealType === "BREAKFAST"
                              ? t("meal.breakfast")
                              : line.mealType === "DINNER"
                                ? t("meal.dinner")
                                : t("meal.lunch")}
                            {line.qty > 1 ? ` · ×${line.qty}` : ""}
                            {line.spice === "LESS" ? ` · ${t("cart.lessSpice")}` : ""}
                          </span>
                        </div>
                        <div className="cart-dock-line-side">
                          <span className="cart-dock-line-price">₹{(lineFood / 100).toFixed(0)}</span>
                          <button
                            type="button"
                            className="cart-dock-line-remove"
                            aria-label={`${t("cart.removeLine")} ${localizedDishName(locale, line)}`}
                            onClick={() => removeFromCart(line.serviceDate, line.mealType)}
                          >
                            {t("cart.removeLine")}
                          </button>
                        </div>
                      </li>
                    );
                  })}
              </ul>
              <FulfillmentChooser
                value={effectiveFulfillment}
                onChange={setFulfillmentMode}
                offers={offers}
                pickupAvailable={Boolean(data?.pickup?.available)}
                className="seg"
                style={{ marginTop: "0.55rem" }}
              />
              {effectiveFulfillment === "PICKUP" && data?.pickup?.hint ? (
                <p className="muted" style={{ margin: "0.4rem 0 0", fontSize: "0.82rem" }}>
                  {data.pickup.hint}
                </p>
              ) : null}
              {needsAddress ? (
                <div
                  className={`cart-dock-address${
                    checkoutErr && !addressId ? " needs-address" : ""
                  }`}
                >
                  <CheckoutAddressPicker
                    addresses={addresses}
                    addressId={addressId}
                    onChange={setAddressId}
                    onCreated={(a) => setAddresses((prev) => [...prev, a])}
                    required
                  />
                </div>
              ) : null}
              <ul className="meta-list cart-fee-break" style={{ margin: "0.45rem 0 0.15rem" }}>
                <li>
                  {cartDiscountPaise > 0
                    ? t("cart.foodOff", {
                        amount: (cartFoodPaise / 100).toFixed(0),
                        off: (cartDiscountPaise / 100).toFixed(0),
                      })
                    : t("cart.food", { amount: (cartFoodPaise / 100).toFixed(0) })}
                </li>
                <li>
                  {effectiveFulfillment === "PICKUP"
                    ? t("cart.pickupFee")
                    : effectiveFulfillment === "CUSTOMER_ARRANGE"
                      ? t("cart.customerArrangeFee")
                      : deliveryQuote.band === "FREE"
                        ? t("cart.deliveryFree")
                        : t("cart.deliveryFee", {
                            amount: (cartDeliveryPaise / 100).toFixed(0),
                          })}
                </li>
                {distanceLimitsOn && effectiveFulfillment === "DELIVERY" ? (
                  <li className="muted">{t("cart.deliveryDistanceHint")}</li>
                ) : null}
                {deliveryBlocked ? (
                  <li className="tone-warn">
                    {deliveryQuote.band === "TOO_FAR"
                      ? t("cart.deliveryTooFar")
                      : t("cart.deliveryDistanceUnavailable")}
                  </li>
                ) : null}
                {cartPlatformPaise > 0 ? (
                  <li>
                    {t("cart.platform", { amount: (cartPlatformPaise / 100).toFixed(0) })}
                  </li>
                ) : null}
              </ul>
              {childPaysOn && payers.length > 0 ? (
                <label className="cart-dock-payer muted">
                  {t("cart.whoPays")}
                  <select
                    value={payerMobile}
                    onChange={(e) => setPayerMobile(e.target.value)}
                    style={{ marginLeft: "0.35rem" }}
                  >
                    <option value="">{t("common.me")}</option>
                    {payers.map((p) => (
                      <option key={p} value={p}>
                        {t("cart.family", { mobile: p })}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {checkoutErr ? <p className="err">{checkoutErr}</p> : null}
              <div className="cart-dock-actions">
                <button
                  className="btn secondary"
                  type="button"
                  onClick={() => {
                    setCart([]);
                    setCartExpanded(false);
                  }}
                >
                  {t("common.clear")}
                </button>
                <button
                  className="btn mustard"
                  type="button"
                  disabled={checkingOut || deliveryBlocked}
                  onClick={() => void checkout()}
                >
                  {checkingOut
                    ? t("cart.checkingOut")
                    : payerMobile
                      ? t("cart.askFamily")
                      : t("cart.payWeek")}
                </button>
              </div>
            </>
          )}
        </div>
      ) : null}
    </main>
  );
}
