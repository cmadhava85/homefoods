"use client";

import { uploadSrc } from "@/lib/uploadUrl";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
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
import { formatInrAmount } from "@/lib/money";
import { friendlyServiceDate } from "@/lib/serviceDate";
import { REVIEW_PUBLIC_MIN_COUNT, serviceDateISO } from "@localmeals/domain";
import { listKitchenCarts, loadKitchenCart, saveKitchenCart } from "@/lib/multiCart";
import { apiFetch, errorText, isNetworkError, isNetworkFailure, readJson } from "@/lib/http";
import { RepeatPlanPicker } from "./RepeatPlanPicker";
import { localizedDishName } from "@localmeals/i18n";
import { OrderForm, type CartAddPayload } from "./OrderForm";
import { parseRetryParams } from "@/lib/kitchenHref";
import {
  ConfirmPayDialog,
  type CheckoutQuote,
  type ConfirmPayChoice,
  type ConfirmPayResult,
  type ConfirmPaySummary,
  type QuoteChoice,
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
    pinCode?: string;
    fssaiNumber: string | null;
    fssaiVerifiedAt?: string | null;
    flatSelfDeliveryFee?: string | number;
    deliveryType?: string | null;
    lat?: string | number | null;
    leaveFrom?: string | null;
    leaveTo?: string | null;
    areaName?: string | null;
    servedAreas?: Array<{ name: string | null; pinCode: string }>;
    lng?: string | number | null;
    photoUrl?: string | null;
    bio?: string | null;
    cuisineTags?: string[];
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
  const plansOn = flagOn(flags, "repeat_plans_enabled");
  const multiCartOn = flagOn(flags, "multi_kitchen_cart_enabled");
  const favoritesOn = flagOn(flags, "favorites_enabled");
  const weekCartOn = flagOn(flags, "week_cart_enabled");
  const deliveryNoteOn = flagOn(flags, "delivery_note_enabled");
  const servedAreasOn = flagOn(flags, "cook_service_areas_enabled");
  const payAgainOn = flagOn(flags, "pay_again_enabled");
  const planParam = searchParams.get("plan");
  const checkoutParam = searchParams.get("checkout") === "1";

  const mealParam = (searchParams.get("meal") ?? "").trim().toUpperCase();
  const afterDate = searchParams.get("after");
  const againMode = searchParams.get("again") === "1" || Boolean(afterDate);
  const retryLine = parseRetryParams(searchParams.get("date"), searchParams.get("retry"));
  const retryKey = retryLine ? `${retryLine.serviceDate}|${retryLine.menuItemId}` : "";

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
  const retryDone = useRef("");
  const [retryNote, setRetryNote] = useState<{ ok: boolean; text: string } | null>(null);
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
  const [deliveryNote, setDeliveryNote] = useState("");
  const [following, setFollowing] = useState(false);
  const [cateringOpen, setCateringOpen] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);
  const [favorited, setFavorited] = useState(false);
  const [vegOnly, setVegOnly] = useState(false);
  /** Save / favourite failures: shown inline so the menu and cart stay on screen. */
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [planNotice, setPlanNotice] = useState<{ unavailable: string[] } | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [cartRestored, setCartRestored] = useState(false);
  const [otherCarts, setOtherCarts] = useState(0);
  const [favoriteBusy, setFavoriteBusy] = useState(false);
  const [favoriteDishes, setFavoriteDishes] = useState<Set<string>>(new Set());
  const [dishFavoriteBusy, setDishFavoriteBusy] = useState<string | null>(null);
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
    apiFetch(`/kitchens/${slug}/meals?days=7`)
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
    apiFetch(`/kitchens/${slug}/week?days=7&meal=${mealType}`)
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.error ?? t("error.generic"));
        // A success page that is not our payload (captive Wi-Fi, proxy) must not crash the menu.
        if (!Array.isArray(json.plan) || !json.cook) throw new Error(t("error.generic"));
        if (!cancelled) {
          setData(json as WeekPayload);
          if (!againMode) {
            setSelected(pickBestServiceDay((json as WeekPayload).plan));
          }
        }
      })
      .catch((e) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : t("error.generic"));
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
    apiFetch(`/kitchens/${slug}/reviews`)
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
        const list = (json.addresses as SavedAddress[]) ?? [];
        setAddresses(list);
        // Pre-select DEFAULT (or first) so week cart / checkout radios are checked.
        setAddressId((prev) => {
          if (prev && list.some((a) => String(a.id) === prev)) return prev;
          const def = list.find((a) => a.isDefault) ?? list[0];
          return def ? String(def.id) : "";
        });
      })
      .catch(() => undefined);
    authFetch("/me/kitchens")
      .then(async (r) => {
        const json = await r.json();
        if (!r.ok || cancelled) return;
        const hit = ((json.kitchens as Array<{
          slugHandle: string;
          followed?: boolean;
          favorited?: boolean;
        }>) ?? []).find((k) => k.slugHandle === slug);
        setFollowing(Boolean(hit?.followed));
        setFavorited(Boolean(hit?.favorited));
      })
      .catch(() => undefined);
    if (favoritesOn) {
      authFetch("/me/favorites")
        .then(async (r) => {
          const json = await r.json();
          if (!r.ok || cancelled) return;
          const dishes = (json.dishes as Array<{ cookSlug: string; itemName: string }>) ?? [];
          setFavoriteDishes(
            new Set(
              dishes.filter((d) => d.cookSlug === slug).map((d) => d.itemName.toLowerCase()),
            ),
          );
          const kitchens = (json.kitchens as Array<{ slugHandle: string }>) ?? [];
          if (kitchens.some((k) => k.slugHandle === slug)) setFavorited(true);
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [user, slug, favoritesOn]);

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
    apiFetch(`/kitchens/${slug}/catering`)
      .then((r) => {
        if (!cancelled) setCateringOpen(r.ok);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [cateringOn, slug]);

  async function toggleFavoriteKitchen() {
    if (!user || user.role !== "CUSTOMER") {
      router.push(loginPath("CUSTOMER", `/kitchen/${slug}`));
      return;
    }
    setFavoriteBusy(true);
    setActionErr(null);
    try {
      const path = favorited
        ? `/me/kitchens/${slug}/unfavorite`
        : `/me/kitchens/${slug}/favorite`;
      const res = await authFetch(path, { method: "POST", body: "{}" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? t("error.generic"));
      setFavorited(!favorited);
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : t("error.generic"));
    } finally {
      setFavoriteBusy(false);
    }
  }

  async function toggleFavoriteDish(itemName: string, itemNameTa?: string | null) {
    if (!user || user.role !== "CUSTOMER") {
      router.push(loginPath("CUSTOMER", `/kitchen/${slug}`));
      return;
    }
    const key = itemName.toLowerCase();
    const on = favoriteDishes.has(key);
    setDishFavoriteBusy(key);
    setActionErr(null);
    try {
      const path = on
        ? `/me/kitchens/${slug}/unfavorite-dish`
        : `/me/kitchens/${slug}/favorite-dish`;
      const res = await authFetch(path, {
        method: "POST",
        body: JSON.stringify(on ? { itemName } : { itemName, itemNameTa: itemNameTa ?? null }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? t("error.generic"));
      setFavoriteDishes((prev) => {
        const next = new Set(prev);
        if (on) next.delete(key);
        else next.add(key);
        return next;
      });
    } catch (e) {
      setActionErr(e instanceof Error ? e.message : t("error.generic"));
    } finally {
      setDishFavoriteBusy(null);
    }
  }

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
      if (!res.ok) throw new Error(json.error ?? t("error.generic"));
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
    ? Math.round(Number(data?.cook.flatSelfDeliveryFee ?? 0) * 100)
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
    addressServedByCook: Boolean(
      servedAreasOn &&
        selectedAddress?.pinCode &&
        data?.cook.servedAreas?.some((a) => a.pinCode === selectedAddress.pinCode),
    ),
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
      // Week cart off → keep a single service date (replace prior days).
      const base = weekCartOn
        ? prev
        : prev.filter((p) => p.serviceDate === line.serviceDate);
      // One plate per meal per day — breakfast + lunch + dinner same date is OK.
      const withoutSlot = base.filter(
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

  // "Pay again" from My orders: put the failed / expired order's dish back in the cart.
  useEffect(() => {
    if (!payAgainOn || !retryLine || !data || retryDone.current === retryKey) return;
    if ((data.mealType ?? "LUNCH") !== mealType) return;
    retryDone.current = retryKey;
    const day = data.plan.find((d) => d.serviceDate === retryLine.serviceDate);
    const item = day?.menus.find((m) => m.id === retryLine.menuItemId);
    if (!day || !item || !day.orderingOpen) {
      setRetryNote({ ok: false, text: t("kitchen.retryUnavailable") });
      return;
    }
    setSelected(day.serviceDate);
    addToCart({
      menuItemId: item.id,
      itemName: item.itemName,
      itemNameTa: item.itemNameTa ?? null,
      serviceDate: day.serviceDate,
      pricePaise: item.pricePaise,
      qty: retryLine.qty,
      spice: retryLine.spice,
    });
    setCartExpanded(true);
    setRetryNote({ ok: true, text: t("kitchen.retryReady") });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once per retry link when the right meal's week is loaded
  }, [retryKey, data, mealType, payAgainOn]);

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

  // After cart clear / reload gaps, keep a deliverable address selected.
  useEffect(() => {
    if (addressId || addresses.length === 0) return;
    const def = addresses.find((a) => a.isDefault) ?? addresses[0];
    if (def) setAddressId(String(def.id));
  }, [addresses, addressId]);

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

  /** One request body for both the quote and the order, so they price the same checkout. */
  function checkoutRequest(choice: QuoteChoice) {
    const pay = {
      customerMobile: user?.mobile ?? "",
      cookSlug: slug,
      payerMobile: payerMobile || null,
      fulfillmentMode: effectiveFulfillment,
      addressId: needsAddress && addressId ? Number(addressId) : null,
      useCredit: choice.useCredit,
      paymentMethod: choice.paymentMethod,
      ...(deliveryNoteOn && needsAddress && deliveryNote.trim() ? { deliveryNote: deliveryNote.trim() } : {}),
    };
    if (instantLine) {
      return {
        path: "/orders",
        body: {
          ...pay,
          menuItemId: instantLine.menuItemId,
          qty: instantLine.qty,
          spice: instantLine.spice,
          serviceDate: instantLine.serviceDate,
        },
      };
    }
    return {
      path: "/orders/batch",
      body: {
        ...pay,
        lines: cart.map((c) => ({
          menuItemId: c.menuItemId,
          serviceDate: c.serviceDate,
          qty: c.qty,
          spice: c.spice,
        })),
      },
    };
  }

  async function requestQuote(choice: QuoteChoice): Promise<CheckoutQuote> {
    const { path, body } = checkoutRequest(choice);
    let res: Response;
    try {
      res = await authFetch(`${path}/quote`, { method: "POST", body: JSON.stringify(body) });
    } catch (e) {
      throw new Error(isNetworkError(e) ? t("checkout.network") : t("confirm.quoteFailed"));
    }
    const json = await readJson(res);
    if (!res.ok) throw new Error(errorText(json, t("confirm.quoteFailed")));
    return json as unknown as CheckoutQuote;
  }

  /** Same request → same key, so a retry after a dropped connection replays instead of duplicating. */
  const idempotencyKeys = useRef(new Map<string, string>());
  useEffect(() => {
    if (confirmOpen) idempotencyKeys.current.clear();
  }, [confirmOpen]);
  function idempotencyKeyFor(request: unknown) {
    const fingerprint = JSON.stringify(request);
    let key = idempotencyKeys.current.get(fingerprint);
    if (!key) {
      key = crypto.randomUUID();
      idempotencyKeys.current.set(fingerprint, key);
    }
    return key;
  }

  /** Price change → re-quote in the dialog; dropped connection → retry the identical request. */
  async function placeCheckout(choice: ConfirmPayChoice): Promise<ConfirmPayResult> {
    if (!user) return;
    const instant = instantLine;
    const { path, body } = checkoutRequest(choice);
    setCheckingOut(true);
    setInstantErr(null);
    setCheckoutErr(null);
    const showErr = (message: string) => {
      setConfirmOpen(false);
      if (instant) {
        setInstantLine(null);
        setInstantErr(message);
      } else {
        setCheckoutErr(message);
      }
    };
    const payload = {
      ...body,
      expectedCreditPaise: choice.expectedCreditPaise,
      expectedChargePaise: choice.expectedChargePaise,
    };
    try {
      let res: Response;
      try {
        res = await authFetch(path, {
          method: "POST",
          headers: { "Idempotency-Key": idempotencyKeyFor({ path, payload }) },
          body: JSON.stringify(payload),
        });
      } catch (e) {
        if (isNetworkError(e)) return { retry: t("checkout.networkRetry") };
        throw e;
      }
      const json = await readJson(res);
      if (isNetworkFailure(json)) return { retry: t("checkout.networkRetry") };
      if (res.status === 409) return { requote: errorText(json, t("error.priceChanged")) };
      // Gateway timeouts can hide a created order: keep the dialog and retry the same request.
      if (res.status === 502 || res.status === 503 || res.status === 504) {
        return { retry: errorText(json, t("checkout.networkRetry")) };
      }
      if (!res.ok) {
        showErr(errorText(json, t("error.generic")));
        return;
      }
      const created = json as {
        status?: string;
        publicId?: string;
        checkoutId?: string;
        paymentUrl?: string | null;
        gatewayTxnId?: string | null;
      };
      const ref = instant ? created.publicId : created.checkoutId;
      if (!ref) {
        // A success status without an order id is not usable — let the customer check My orders.
        showErr(t("error.generic"));
        return;
      }
      setConfirmOpen(false);
      if (instant) {
        setInstantLine(null);
        if (created.status === "PAID" || created.status === "PENDING_APPROVAL" || payerMobile) {
          router.push(`/order/confirmed/${ref}`);
          return;
        }
      } else {
        setCart([]);
        setAddressId("");
        // Fully paid by HomeSamayal credit, or Child Pays (payer gets the link) — nothing to pay here.
        if (created.status === "PAID" || payerMobile) {
          router.push(`/order/confirmed/${ref}`);
          return;
        }
      }
      if (isExternalPaymentUrl(created.paymentUrl)) {
        window.location.href = created.paymentUrl as string;
        return;
      }
      router.push(payPageHref(ref, created.gatewayTxnId));
    } catch (e) {
      showErr(e instanceof Error ? e.message : t("error.generic"));
    } finally {
      setCheckingOut(false);
    }
  }

  // Repeat plan: pre-fill next week's cart for review. Nothing is ordered until the customer pays.
  useEffect(() => {
    if (!plansOn || !planParam || user?.role !== "CUSTOMER") return;
    let cancelled = false;
    authFetch(`/me/repeat-plans/${encodeURIComponent(planParam)}/cart`)
      .then(async (r) => {
        const json = await readJson(r);
        if (cancelled) return;
        if (!r.ok) {
          setPlanError(
            r.status === 404 ? t("growth.planLoadFailed") : errorText(json, t("growth.planLoadFailed")),
          );
          return;
        }
        const meal = json.mealType as MealType;
        const mealLabel = t(
          meal === "BREAKFAST" ? "meal.breakfast" : meal === "DINNER" ? "meal.dinner" : "meal.lunch",
        );
        setCart((json.lines as unknown as CartAddPayload[]).map((l) => ({ ...l, mealType: meal, mealLabel })));
        setPlanNotice({ unavailable: (json.unavailable as string[]) ?? [] });
        setCartExpanded(true);
      })
      .catch((e) => {
        if (!cancelled) setPlanError(isNetworkError(e) ? t("checkout.network") : t("growth.planLoadFailed"));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load once per plan link
  }, [plansOn, planParam, user?.role]);

  // Multi-kitchen cart: each kitchen's cart is kept in this browser and checked out separately.
  useEffect(() => {
    if (!multiCartOn || user?.role !== "CUSTOMER" || cartRestored) return;
    // Restore even with ?plan=: if the plan loads it replaces this, and if it fails the cart survives.
    const stored = loadKitchenCart(slug);
    if (stored) {
      setCart((prev) => (prev.length ? prev : (stored.lines as CartLine[])));
      if (checkoutParam) setCartExpanded(true);
    }
    setOtherCarts(listKitchenCarts().filter((c) => c.slug !== slug).length);
    setCartRestored(true);
  }, [multiCartOn, user?.role, cartRestored, planParam, slug, checkoutParam]);

  useEffect(() => {
    if (!multiCartOn || !cartRestored || !data) return;
    saveKitchenCart(slug, data.cook.kitchenName, cart);
  }, [multiCartOn, cartRestored, cart, slug, data]);

  const confirmSummary: ConfirmPaySummary = {
    fulfillmentMode: effectiveFulfillment,
    cutoff: data?.cutoff ?? data?.lunchCutoff ?? null,
    childPays: Boolean(payerMobile),
  };

  if (err) return <p className="err">{err}</p>;
  if (!data || !day) return <p className="muted">{t("kitchen.loadingMenu")}</p>;

  const cutoff = data.cutoff ?? data.lunchCutoff ?? "—";
  // Offer the filter only when the day has both kinds; every plate is marked veg or non-veg.
  const mixedDiet = day.menus.some((m) => m.isVeg) && day.menus.some((m) => !m.isVeg);
  const visibleMenus = mixedDiet && vegOnly ? day.menus.filter((m) => m.isVeg) : day.menus;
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
          requestQuote={requestQuote}
          onConfirm={placeCheckout}
        />
      ) : null}
      <header className="kitchen-hero">
        <div className="kitchen-hero-top">
          <div className="kitchen-hero-identity">
            {imgSrc(data.cook.photoUrl) ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                className="kitchen-portrait"
                src={imgSrc(data.cook.photoUrl) ?? undefined}
                alt=""
              />
            ) : (
              <span className="kitchen-portrait kitchen-portrait-fallback" aria-hidden>
                {data.cook.kitchenName
                  .trim()
                  .split(/\s+/)
                  .filter(Boolean)
                  .slice(0, 2)
                  .map((p) => p[0]?.toUpperCase() ?? "")
                  .join("") || "?"}
              </span>
            )}
            <div className="kitchen-hero-titles">
              <p className="kitchen-kicker">
                {isSoloKitchenMode() ? t("kitchen.kickerSolo") : t("kitchen.kicker")}
              </p>
              <h1>{data.cook.kitchenName}</h1>
              {data.cook.cuisineTags && data.cook.cuisineTags.length > 0 ? (
                <p className="kitchen-cuisine muted">{data.cook.cuisineTags.join(" · ")}</p>
              ) : null}
            </div>
          </div>
          <div className="kitchen-hero-actions">
            {/* Solo = own kitchen site — "Save kitchen" is a marketplace bookmark; keep Follow for WA. */}
            {favoritesOn && !isSoloKitchenMode() ? (
              <button
                type="button"
                className={`btn sm kitchen-favorite${favorited ? " on" : ""}`}
                disabled={favoriteBusy}
                onClick={() => void toggleFavoriteKitchen()}
              >
                {favoriteBusy ? "…" : favorited ? t("kitchen.saved") : t("kitchen.save")}
              </button>
            ) : null}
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
        </div>

        {data.cook.bio ? <p className="kitchen-bio">{data.cook.bio}</p> : null}

        {actionErr ? (
          <p className="err" role="alert">
            {actionErr}
          </p>
        ) : null}

        <div className="kitchen-status-row">
          <span className={`chip kitchen-status-chip${data.orderingOpen ? " tone-go" : " tone-warn"}`}>
            {statusText}
          </span>
          {reviewsOn ? (
            data.reviews?.public && data.reviews.average != null ? (
              <span className="kitchen-rating">
                {t("kitchen.ratingShort", {
                  avg: data.reviews.average.toFixed(1),
                  count: data.reviews.count,
                })}
              </span>
            ) : data.reviews && data.reviews.count > 0 ? (
              <span className="kitchen-rating muted">
                {t("kitchen.reviewsPending", {
                  count: data.reviews.count,
                  min: REVIEW_PUBLIC_MIN_COUNT,
                })}
              </span>
            ) : (
              <span className="kitchen-rating muted">{t("kitchen.noPublicReviews")}</span>
            )
          ) : null}
        </div>

        <div className="kitchen-order-essentials" aria-label={t("kitchen.detailsLabel")}>
          <p className="kitchen-essential">
            <span className="kitchen-fact-inline-label">{t("kitchen.orderBy")}</span> {cutoff}
          </p>
          <p className="kitchen-essential">
            <span className="kitchen-fact-inline-label">{t("kitchen.window")}</span>{" "}
            {data.deliveryWindow ?? "—"}
          </p>
        </div>
        <details className="kitchen-facts-more">
          <summary>{t("kitchen.detailsLabel")}</summary>
          <ul className="kitchen-facts meta-list">
            {data.cook.pinCode ? (
              <li>
                <span className="kitchen-fact-inline-label">{t("kitchen.serviceArea")}</span>{" "}
                {t("kitchen.serviceAreaValue", { pin: data.cook.pinCode })}
              </li>
            ) : null}
            <li>
              <span className="kitchen-fact-inline-label">
                {data.cook.fssaiVerifiedAt ? "FSSAI" : t("kitchen.fssaiUnverified")}
              </span>{" "}
              {data.cook.fssaiNumber ?? "—"}
              {data.cook.fssaiVerifiedAt ? ` · ${t("kitchen.fssaiVerified")}` : ""}
            </li>
            <li>
              <span className="kitchen-fact-inline-label">{t("kitchen.feeFact")}</span>{" "}
              {t("kitchen.feeFactValue", {
                amount: formatInrAmount(platformFeePaise),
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
        </details>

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

        {plansOn && user?.role === "CUSTOMER" ? (
          <RepeatPlanPicker slug={slug} mealType={mealType} mealLabel={mealName} />
        ) : null}
        {planError ? (
          <p className="err" role="alert">
            {planError}
          </p>
        ) : null}
        {planNotice ? (
          <p className="ok" role="status">
            {t("growth.planReviewBanner")}
            {planNotice.unavailable.length
              ? ` ${t("growth.planUnavailable", {
                  dates: planNotice.unavailable.map((d) => friendlyPlanDate(d)).join(", "),
                })}`
              : ""}
          </p>
        ) : null}
        {multiCartOn && !isSoloKitchenMode() && otherCarts > 0 ? (
          <p className="muted">
            {t("growth.cartOthers")} <Link href="/cart">{t("growth.cartSeeAll")}</Link>
          </p>
        ) : null}

        {servedAreasOn && data?.cook.servedAreas?.length ? (
          <p className="muted kitchen-served-areas">
            {t("kitchen.alsoDelivers", {
              areas: data.cook.servedAreas.map((a) => a.name ?? a.pinCode).join(", "),
            })}
          </p>
        ) : null}

        {data?.cook.leaveFrom && data.cook.leaveTo && data.cook.leaveTo >= serviceDateISO() ? (
          <p className="muted kitchen-leave-note" role="status">
            {t("kitchen.onLeave", { from: data.cook.leaveFrom, to: data.cook.leaveTo })}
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
              <>
              <CheckoutAddressPicker
                addresses={addresses}
                addressId={addressId}
                onChange={setAddressId}
                onCreated={(a) => setAddresses((prev) => [...prev, a])}
                required
                compact
              />
                {deliveryNoteOn ? (
                  <input
                    className="checkout-delivery-note"
                    value={deliveryNote}
                    maxLength={200}
                    placeholder={t("cart.deliveryNotePlaceholder")}
                    aria-label={t("cart.deliveryNote")}
                    onChange={(e) => setDeliveryNote(e.target.value)}
                  />
                ) : null}
              </>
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
        {retryNote ? (
          <p className={retryNote.ok ? "ok" : "err"} role="status" style={{ margin: "0.35rem 0 0.5rem" }}>
            {retryNote.text}
          </p>
        ) : null}
        {againMode ? (
          <p className="muted kitchen-reorder-hint" style={{ margin: "0.35rem 0 0.5rem" }}>
            {t("kitchen.reorderHint")}
          </p>
        ) : null}

        {data.mealEnabled !== false ? (
          <div className="day-strip" role="tablist" aria-label={t("kitchen.daysLabel")}>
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

            {mixedDiet ? (
              <label className="kitchen-veg-filter">
                <input
                  type="checkbox"
                  checked={vegOnly}
                  onChange={(e) => setVegOnly(e.target.checked)}
                />
                {t("kitchen.vegOnly")}
              </label>
            ) : null}

            {day.menus.length === 0 ? (
              <div className="kitchen-empty compact">
                <strong>{t("kitchen.noMealDay", { meal: mealName })}</strong>
                <p className="muted">{t("kitchen.noMealDayHint")}</p>
              </div>
            ) : (
              visibleMenus.map((m) => {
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
                    style={{ animationDelay: `${Math.min(visibleMenus.indexOf(m), 4) * 60}ms` }}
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
                          <div className="plate-name-row">
                            <strong className="plate-name">{dish}</strong>
                            {favoritesOn ? (
                              <button
                                type="button"
                                className={`btn sm secondary plate-favorite${
                                  favoriteDishes.has(m.itemName.toLowerCase()) ? " on" : ""
                                }`}
                                disabled={dishFavoriteBusy === m.itemName.toLowerCase()}
                                aria-label={
                                  favoriteDishes.has(m.itemName.toLowerCase())
                                    ? t("kitchen.unsaveDish")
                                    : t("kitchen.saveDish")
                                }
                                onClick={() => void toggleFavoriteDish(m.itemName, m.itemNameTa)}
                              >
                                {favoriteDishes.has(m.itemName.toLowerCase()) ? "★" : "☆"}
                              </button>
                            ) : null}
                          </div>
                          <p className="plate-when muted">
                            {t("kitchen.plateWhen", {
                              meal: mealName,
                              date: friendlyPlanDate(day.serviceDate),
                              cutoff,
                            })}
                          </p>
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
                        <strong className="plate-price">₹{formatInrAmount(m.pricePaise)}</strong>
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
                      food: formatInrAmount(cartFoodPaise),
                      fee: formatInrAmount(cartPlatformPaise),
                    })}
                  </span>
                </span>
                <strong className="cart-dock-total">₹{formatInrAmount(cartTotalPaise)}</strong>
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
                  <strong className="cart-dock-total">₹{formatInrAmount(cartTotalPaise)}</strong>
                  {cartDiscountPaise > 0 ? (
                    <>
                      <p className="ok" style={{ margin: "0.15rem 0 0", fontSize: "0.82rem" }}>
                        {t("cart.weekOff", { amount: formatInrAmount(cartDiscountPaise) })}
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
                          <span className="cart-dock-line-price">₹{formatInrAmount(lineFood)}</span>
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
                    {deliveryNoteOn ? (
                      <input
                        className="checkout-delivery-note"
                        value={deliveryNote}
                        maxLength={200}
                        placeholder={t("cart.deliveryNotePlaceholder")}
                        aria-label={t("cart.deliveryNote")}
                        onChange={(e) => setDeliveryNote(e.target.value)}
                      />
                    ) : null}
                </div>
              ) : null}
              <ul className="meta-list cart-fee-break" style={{ margin: "0.45rem 0 0.15rem" }}>
                <li>
                  {cartDiscountPaise > 0
                    ? t("cart.foodOff", {
                        amount: formatInrAmount(cartFoodPaise),
                        off: formatInrAmount(cartDiscountPaise),
                      })
                    : t("cart.food", { amount: formatInrAmount(cartFoodPaise) })}
                </li>
                <li>
                  {effectiveFulfillment === "PICKUP"
                    ? t("cart.pickupFee")
                    : effectiveFulfillment === "CUSTOMER_ARRANGE"
                      ? t("cart.customerArrangeFee")
                      : deliveryQuote.band === "FREE"
                        ? t("cart.deliveryFree")
                        : t("cart.deliveryFee", {
                            amount: formatInrAmount(cartDeliveryPaise),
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
                    {t("cart.platform", { amount: formatInrAmount(cartPlatformPaise) })}
                  </li>
                ) : null}
                {data.deliveryWindow ? (
                  <li className="muted">
                    {effectiveFulfillment === "PICKUP"
                      ? t("cart.pickupWindowHint", { window: data.deliveryWindow })
                      : t("cart.windowHint", { window: data.deliveryWindow })}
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
