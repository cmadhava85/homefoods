import type { FastifyInstance } from "fastify";
import type { Db } from "@localmeals/db";
import type { AuthHelpers } from "../http/authContext.js";
import { sendCaughtError } from "../httpErrors.js";

import {
  approveLateOrder,
  cancelCheckout,
  acceptCancelRequest,
  cancelOrder,
  changeOrderDeliveryAddress,
  declineCancelRequest,
  listPendingCancelRequests,
  createOrder,
  createOrderBatch,
  quoteOrder,
  quoteOrderBatch,
  declineLateOrder,
  getCheckoutById,
  getKitchenAdvanceMealOptions,
  getKitchenMenu,
  getKitchenWeekPlan,
  getOrderByPublicId,
  isOrderCancellable,
  refundSummaryForOrder,
  isOrderCancelRequestable,
  listKitchens,
  listOrdersForCustomer,
  requestLateOrder,
  findCookById,
  pickupRevealForOrder,
  resolveCustomerPaymentUrl,
  resolvePaymentQrUrl,
} from "../services/orders.js";
import {
  followKitchen,
  listFollowedKitchens,
  listMyKitchens,
  unfollowKitchen,
} from "../services/kitchenFollow.js";
import {
  favoriteDish,
  favoriteKitchen,
  listFavorites,
  unfavoriteDish,
  unfavoriteKitchen,
} from "../services/customerFavorites.js";
import {
  createReviewForOrder,
  findReviewForOrder,
  listPublicKitchenReviews,
} from "../services/reviews.js";
import { createOrderConcern } from "../services/admin.js";
import { applyAsCook } from "../services/cookApply.js";
import { saveConcernImage } from "../uploads.js";
import { formatDeliveryWindowLabel, isOrderReviewable, clampSearchRadiusKm } from "@localmeals/domain";
import { nearestArea, searchAreas } from "../services/areas.js";
import { requireRole } from "../services/auth.js";
import {
  assertSafeConcernPhotoUrl,
  orderAudience,
  isPayerOnlyViewer,
  redactForFamilyPayer,
  redactOrderForAudience,
} from "../http/orderViews.js";
import { MealType } from "../openapi/shared.js";
import {
  AddressCreateBody,
  AddressPatchBody,
  AdsQuery,
  AreasQuery,
  CheckoutIdParams,
  ConcernBody,
  CookApplyBody,
  CreateOrderBatchBody,
  CreateOrderBody,
  DeclineReasonBody,
  FamilyLinkBody,
  FavoriteDishBody,
  FollowBody,
  IdParams,
  KitchenMealsQuery,
  KitchenMenuQuery,
  KitchensQuery,
  KitchenWeekQuery,
  CancelBody,
  ChangeOrderAddressBody,
  LateOrderBody,
  MyOrdersQuery,
  NearestAreaQuery,
  ProfilePatchBody,
  PublicIdParams,
  RefundBody,
  ReviewBody,
  SlugParams,
  UnfavoriteDishBody,
} from "./customerRoutes.contract.js";

export async function customerRoutes(
  app: FastifyInstance,
  opts: { db: Db,
  auth: AuthHelpers },
) {
  const { db, auth } = opts;
  const { currentUser, assertAuthed, assertKitchenStaff, assertOrderKitchenStaff, bindCustomerMobile } = auth;
app.get("/kitchens", async (req, reply) => {
  const q = KitchensQuery.safeParse(req.query ?? {});
  if (!q.success) {
    return reply.code(400).send({ error: q.error.issues[0]?.message ?? "Invalid search" });
  }
  const { pin, lat, lng, radiusKm, meal } = q.data;
  if ((lat == null) !== (lng == null)) {
    return reply.code(400).send({ error: "lat and lng go together" });
  }
  try {
    const { assertFeatureEnabled } = await import("../services/featureFlags.js");
    if (lat != null) {
      await assertFeatureEnabled(db, "location_search_enabled", "Near-me search isn't available yet — enter your 6-digit PIN");
    }
    if (meal && meal !== "LUNCH") {
      await assertFeatureEnabled(db, "discover_meal_switch_enabled", "Breakfast and dinner search isn't available yet");
    }
  } catch (e) {
    return sendCaughtError(reply, e);
  }
  const near =
    lat != null && lng != null ? { lat, lng, radiusKm: clampSearchRadiusKm(radiusKm) } : undefined;
  return listKitchens(db, pin, near, meal ?? "LUNCH");
});

app.get("/areas", async (req, reply) => {
  const q = AreasQuery.safeParse(req.query ?? {});
  if (!q.success) return reply.code(400).send({ error: "Type an area name or 6-digit PIN" });
  try {
    const { assertFeatureEnabled } = await import("../services/featureFlags.js");
    await assertFeatureEnabled(db, "area_name_search_enabled", "Area-name search isn't available yet — enter your 6-digit PIN");
    return { areas: await searchAreas(db, q.data.q) };
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.get("/areas/nearest", async (req, reply) => {
  const q = NearestAreaQuery.safeParse(req.query ?? {});
  if (!q.success) return reply.code(400).send({ error: "Valid lat and lng required" });
  try {
    const { assertFeatureEnabled } = await import("../services/featureFlags.js");
    await assertFeatureEnabled(db, "location_search_enabled", "Near-me search isn't available yet — enter your 6-digit PIN");
    return { area: await nearestArea(db, q.data) };
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

/** Pin ads / kitchen boosts — empty when ads_enabled is off. */
app.get("/ads", async (req, reply) => {
  const q = AdsQuery.safeParse(req.query ?? {});
  if (!q.success) {
    return reply.code(400).send({ error: "Area code must be 6 digits" });
  }
  try {
    const { listActiveAdsForPin } = await import("../services/ads.js");
    return await listActiveAdsForPin(db, q.data.pin);
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.get("/kitchens/:slug/menu", async (req, reply) => {
  const { slug } = SlugParams.parse(req.params);
  const q = KitchenMenuQuery.parse(req.query ?? {});
  const meal = MealType.safeParse((q.meal ?? "LUNCH").toUpperCase());
  const data = await getKitchenMenu(
    db,
    slug,
    q.date,
    meal.success ? meal.data : "LUNCH",
  );
  if (!data) return reply.code(404).send({ error: "Kitchen not found" });
  return data;
});

app.get("/kitchens/:slug/meals", async (req, reply) => {
  const { slug } = SlugParams.parse(req.params);
  const q = KitchenMealsQuery.parse(req.query ?? {});
  const data = await getKitchenAdvanceMealOptions(db, slug, {
    days: q.days ? Number(q.days) : 7,
  });
  if (!data) return reply.code(404).send({ error: "Kitchen not found" });
  return data;
});

app.get("/kitchens/:slug/week", async (req, reply) => {
  const { slug } = SlugParams.parse(req.params);
  const q = KitchenWeekQuery.parse(req.query ?? {});
  const meal = MealType.safeParse((q.meal ?? "LUNCH").toUpperCase());
  const data = await getKitchenWeekPlan(db, slug, {
    from: q.from,
    days: q.days ? Number(q.days) : undefined,
    mealType: meal.success ? meal.data : "LUNCH",
  });
  if (!data) return reply.code(404).send({ error: "Kitchen not found" });
  return data;
});

app.get("/me/profile", async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer" });
  }
  try {
    const { getCustomerProfile } = await import("../services/profile.js");
    return await getCustomerProfile(db, user.mobile);
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.patch("/me/profile", async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer" });
  }
  const body = ProfilePatchBody.parse(req.body);
  try {
    const { updateCustomerProfile } = await import("../services/profile.js");
    const profile = await updateCustomerProfile(db, { mobile: user.mobile, ...body });
    return profile;
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.get("/me/addresses", async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer" });
  }
  const { listAddressesForMobile } = await import("../services/addresses.js");
  return { addresses: await listAddressesForMobile(db, user.mobile) };
});

app.post("/me/addresses", async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer" });
  }
  const body = AddressCreateBody.parse(req.body);
  try {
    const { createAddress } = await import("../services/addresses.js");
    return await createAddress(db, { mobile: user.mobile, ...body });
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.delete("/me/addresses/:id", async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer" });
  }
  const { id } = IdParams.parse(req.params);
  try {
    const { assertFeatureEnabled } = await import("../services/featureFlags.js");
    await assertFeatureEnabled(db, "address_edit_enabled", "Removing saved addresses isn't available yet");
    const { deleteAddress } = await import("../services/addresses.js");
    return await deleteAddress(db, user.mobile, Number(id));
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.patch("/me/addresses/:id", async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer" });
  }
  const { id } = IdParams.parse(req.params);
  const body = AddressPatchBody.parse(req.body);
  try {
    const { assertFeatureEnabled } = await import("../services/featureFlags.js");
    await assertFeatureEnabled(db, "address_edit_enabled", "Editing saved addresses isn't available yet");
    const { updateAddress } = await import("../services/addresses.js");
    return await updateAddress(db, {
      mobile: user.mobile,
      addressId: Number(id),
      ...body,
    });
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.post(
  "/orders/quote",
  { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
  async (req, reply) => {
    const body = CreateOrderBody.parse(req.body);
    try {
      const customerMobile = bindCustomerMobile(req, body.customerMobile);
      return await quoteOrder(db, { ...body, customerMobile });
    } catch (e) {
      return sendCaughtError(reply, e);
    }
  },
);

app.post(
  "/orders/batch/quote",
  { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
  async (req, reply) => {
    const body = CreateOrderBatchBody.parse(req.body);
    try {
      const customerMobile = bindCustomerMobile(req, body.customerMobile);
      return await quoteOrderBatch(db, { ...body, customerMobile });
    } catch (e) {
      return sendCaughtError(reply, e);
    }
  },
);

app.post(
  "/orders",
  { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
  async (req, reply) => {
    const body = CreateOrderBody.parse(req.body);
    try {
      const customerMobile = bindCustomerMobile(req, body.customerMobile);
      const rawKey = req.headers["idempotency-key"];
      const clientIdempotencyKey =
        typeof rawKey === "string" ? rawKey : Array.isArray(rawKey) ? rawKey[0] : undefined;
      return await createOrder(db, { ...body, customerMobile, clientIdempotencyKey });
    } catch (e) {
      return sendCaughtError(reply, e);
    }
  },
);

/** Week cart: several service days, one payment. */
app.post(
  "/orders/batch",
  { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
  async (req, reply) => {
    const body = CreateOrderBatchBody.parse(req.body);
    try {
      const customerMobile = bindCustomerMobile(req, body.customerMobile);
      const rawKey = req.headers["idempotency-key"];
      const clientIdempotencyKey =
        typeof rawKey === "string" ? rawKey : Array.isArray(rawKey) ? rawKey[0] : undefined;
      return await createOrderBatch(db, { ...body, customerMobile, clientIdempotencyKey });
    } catch (e) {
      return sendCaughtError(reply, e);
    }
  },
);


app.get("/family/links", async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer" });
  }
  const { listFamilyLinksForMobile } = await import("../services/family.js");
  return { links: await listFamilyLinksForMobile(db, user.mobile) };
});

app.post("/family/links", async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer" });
  }
  const body = FamilyLinkBody.parse(req.body ?? {});
  try {
    const { requestFamilyLink } = await import("../services/family.js");
    const link = await requestFamilyLink(db, {
      seniorMobile: user.mobile,
      payerMobile: body.payerMobile,
    });
    return reply.code(201).send(link);
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.post("/family/links/:id/accept", async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer" });
  }
  const { id } = IdParams.parse(req.params);
  try {
    const { acceptFamilyLink } = await import("../services/family.js");
    return await acceptFamilyLink(db, { linkId: Number(id), payerMobile: user.mobile });
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.post("/family/links/:id/revoke", async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer" });
  }
  const { id } = IdParams.parse(req.params);
  try {
    const { revokeFamilyLink } = await import("../services/family.js");
    return await revokeFamilyLink(db, { linkId: Number(id), mobile: user.mobile });
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.get(
  "/checkouts/:checkoutId",
  { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
  async (req, reply) => {
  const { checkoutId } = CheckoutIdParams.parse(req.params);
  const checkout = await getCheckoutById(db, checkoutId);
  if (!checkout) return reply.code(404).send({ error: "Checkout not found" });
  const seed = checkout.orders[0];
  const session = currentUser(req);
  const audience = orderAudience(session, seed, checkout.cookSlug);
  const pendingPay =
    checkout.status === "AWAITING_PAYMENT" || checkout.status === "CONFIRMING_PAYMENT";
  const roleOnOrder =
    audience === "owner" && session
      ? checkout.payerMobile && session.mobile === checkout.payerMobile
        ? "PAYER"
        : "CUSTOMER"
      : null;
  const { partnerTrackingUrl } = await import("../services/partnerLogistics.js");
  const awaitingFamilyPay =
    pendingPay &&
    Boolean(checkout.payerMobile) &&
    roleOnOrder === "CUSTOMER" &&
    checkout.payerMobile !== checkout.customerMobile;
  return {
    checkoutId: checkout.checkoutId,
    status: checkout.status,
    gatewayTxnId: checkout.gatewayTxnId,
    paymentUrl: checkout.paymentUrl,
    totalPaise: checkout.totalPaise,
    kitchenName: checkout.kitchenName,
    cookSlug: checkout.cookSlug,
    cancellable: checkout.cancellable,
    cancelRequestable: checkout.cancelRequestable,
    roleOnOrder,
    awaitingFamilyPay,
    ...(audience === "public"
      ? {}
      : {
          customerMobile: checkout.customerMobile,
          payerMobile: checkout.payerMobile,
        }),
    orders: checkout.orders.map((o) => {
      const view = redactOrderForAudience(o as unknown as Record<string, unknown>, audience, {
        cancellable: o.cancellable,
        cancelRequestable: o.cancelRequestable,
        lineTotalPaise: o.lineTotalPaise,
        logisticsMode: o.logisticsMode ?? "SELF",
        partnerShipmentId: o.partnerShipmentId ?? null,
        partnerTrackingUrl:
          o.logisticsMode === "PARTNER"
            ? partnerTrackingUrl(o.partnerShipmentId, o.partnerTrackingUrl)
            : null,
      });
      return isPayerOnlyViewer(session, o) ? redactForFamilyPayer(view) : view;
    }),
  };
});


/** After cut-off: request lunch — cook must accept before pay. */
app.post("/orders/late-request", async (req, reply) => {
  const body = LateOrderBody.parse(req.body);
  try {
    const customerMobile = bindCustomerMobile(req, body.customerMobile);
    return await requestLateOrder(db, { ...body, customerMobile });
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.post("/orders/:publicId/late-approve", async (req, reply) => {
  const { publicId } = PublicIdParams.parse(req.params);
  try {
    await assertOrderKitchenStaff(req, publicId);
    return await approveLateOrder(db, publicId);
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.post("/orders/:publicId/late-decline", async (req, reply) => {
  const { publicId } = PublicIdParams.parse(req.params);
  const body = DeclineReasonBody.parse(req.body ?? {});
  try {
    await assertOrderKitchenStaff(req, publicId);
    return await declineLateOrder(db, publicId, body.reason);
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.post("/orders/:publicId/cancel-accept", async (req, reply) => {
  const { publicId } = PublicIdParams.parse(req.params);
  try {
    await assertOrderKitchenStaff(req, publicId);
    return await acceptCancelRequest(db, publicId);
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.post("/orders/:publicId/cancel-decline", async (req, reply) => {
  const { publicId } = PublicIdParams.parse(req.params);
  const body = DeclineReasonBody.parse(req.body ?? {});
  try {
    await assertOrderKitchenStaff(req, publicId);
    return await declineCancelRequest(db, publicId, body.reason);
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.get("/me/orders", async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer to view order history" });
  }
  const q = MyOrdersQuery.parse(req.query ?? {});
  const page = await listOrdersForCustomer(db, user.mobile, {
    limit: q.limit ?? 50,
    offset: q.offset ?? 0,
  });
  return { mobile: user.mobile, ...page };
});

app.get("/me/kitchens", async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer" });
  }
  const kitchens = await listMyKitchens(db, user.mobile);
  return { kitchens };
});

app.post("/me/kitchens/:slug/follow", async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer" });
  }
  const { slug } = SlugParams.parse(req.params);
  const body = FollowBody.parse(req.body ?? {});
  try {
    return await followKitchen(db, user.mobile, slug, {
      consent: body.consent === true,
      consentVia: "web_confirm",
    });
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.post("/me/kitchens/:slug/unfollow", async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer" });
  }
  const { slug } = SlugParams.parse(req.params);
  try {
    return await unfollowKitchen(db, user.mobile, slug);
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.get("/me/favorites", async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer" });
  }
  try {
    return await listFavorites(db, user.mobile);
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.post("/me/kitchens/:slug/favorite", async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer" });
  }
  const { slug } = SlugParams.parse(req.params);
  try {
    return await favoriteKitchen(db, user.mobile, slug);
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.post("/me/kitchens/:slug/unfavorite", async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer" });
  }
  const { slug } = SlugParams.parse(req.params);
  try {
    return await unfavoriteKitchen(db, user.mobile, slug);
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.post("/me/kitchens/:slug/favorite-dish", async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer" });
  }
  const { slug } = SlugParams.parse(req.params);
  const body = FavoriteDishBody.parse(req.body ?? {});
  try {
    return await favoriteDish(db, user.mobile, slug, body);
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.post("/me/kitchens/:slug/unfavorite-dish", async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer" });
  }
  const { slug } = SlugParams.parse(req.params);
  const body = UnfavoriteDishBody.parse(req.body ?? {});
  try {
    return await unfavoriteDish(db, user.mobile, slug, body.itemName);
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.get(
  "/orders/:publicId",
  { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } },
  async (req, reply) => {
  const { publicId } = PublicIdParams.parse(req.params);
  const order = await getOrderByPublicId(db, publicId);
  if (!order) return reply.code(404).send({ error: "Not found" });
  const cook = await findCookById(db, order.cookId);
  const audience = orderAudience(currentUser(req), order, cook?.slugHandle);
  const pendingPay =
    order.status === "AWAITING_PAYMENT" || order.status === "CONFIRMING_PAYMENT";
  const existingReview = await findReviewForOrder(db, order.id);
  let deliveryWindow: string | null = null;
  if (cook) {
    const { scheduleForCook } = await import("../services/orders.js");
    const schedule = await scheduleForCook(
      db,
      cook,
      (order.mealType as "BREAKFAST" | "LUNCH" | "DINNER") || "LUNCH",
    );
    deliveryWindow = formatDeliveryWindowLabel(schedule.deliveryWindow);
  }
  const { partnerTrackingUrl } = await import("../services/partnerLogistics.js");
  const session = currentUser(req);
  const roleOnOrder =
    audience === "owner" && session
      ? order.payerMobile && session.mobile === order.payerMobile
        ? "PAYER"
        : "CUSTOMER"
      : null;
  const extras: Record<string, unknown> = {
    kitchenName: cook?.kitchenName ?? null,
    cookSlug: cook?.slugHandle ?? null,
    canReorder: Boolean(cook?.slugHandle && order.menuItemId),
    cancellable: await isOrderCancellable(db, order, cook),
    cancelRequestable: await isOrderCancelRequestable(db, order, cook),
    deliveryWindow,
    fulfillmentMode: order.fulfillmentMode ?? "DELIVERY",
    logisticsMode: order.logisticsMode ?? "SELF",
    kitchenDeliveryType: cook?.deliveryType === "PARTNER" ? "PARTNER" : "SELF",
    cookContactMobile:
      audience === "owner" || audience === "staff" ? (cook?.mobileNumber ?? null) : null,
    partnerShipmentId: order.partnerShipmentId ?? null,
    partnerTrackingUrl:
      order.logisticsMode === "PARTNER"
        ? partnerTrackingUrl(order.partnerShipmentId, order.partnerTrackingUrl)
        : null,
    pickup: audience === "public" ? null : pickupRevealForOrder(order),
    roleOnOrder,
    /** Child Pays: senior should wait on confirmed, not be forced into UPI. */
    awaitingFamilyPay:
      pendingPay &&
      Boolean(order.payerMobile) &&
      roleOnOrder === "CUSTOMER" &&
      order.payerMobile !== order.customerMobile,
    canReview:
      audience !== "public" && isOrderReviewable(order.status) && !existingReview,
    hasReview: audience !== "public" && Boolean(existingReview),
    review:
      audience !== "public" && existingReview
        ? {
            id: existingReview.id,
            rating: existingReview.rating,
            comment: existingReview.comment,
            cookReply: existingReview.cookReply,
          }
        : null,
    paymentUrl: pendingPay
      ? await resolveCustomerPaymentUrl(db, {
          orderId: order.id,
          publicId: order.publicId,
          gatewayTxnId: order.gatewayTxnId,
          checkoutId: order.checkoutId,
        })
      : undefined,
    qrImageUrl: pendingPay ? await resolvePaymentQrUrl(db, order.gatewayTxnId) : null,
    refund: audience === "public" ? null : await refundSummaryForOrder(db, order.id),
  };
  const view = redactOrderForAudience(
    order as unknown as Record<string, unknown>,
    audience,
    extras,
  );
  return isPayerOnlyViewer(session, order) ? redactForFamilyPayer(view) : view;
});


app.post("/orders/:publicId/concern/photo", {
  config: { rateLimit: { max: 20, timeWindow: "15 minutes" } },
}, async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer" });
  }
  const { publicId } = PublicIdParams.parse(req.params);
  try {
    const { assertFeatureEnabled } = await import("../services/featureFlags.js");
    await assertFeatureEnabled(
      db,
      "order_concerns_enabled",
      "Order concerns are temporarily paused — contact support if you need help",
    );
    const order = await getOrderByPublicId(db, publicId);
    if (!order) throw new Error("Order not found");
    const { assertCustomerOwnsOrder } = await import("../http/orderOwnership.js");
    assertCustomerOwnsOrder(order, user.mobile);
    const file = await req.file();
    if (!file) return reply.code(400).send({ error: "photo file required" });
    const url = await saveConcernImage(file);
    return { url };
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.post("/orders/:publicId/concern", {
  config: { rateLimit: { max: 10, timeWindow: "15 minutes" } },
}, async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer to raise a concern" });
  }
  const { publicId } = PublicIdParams.parse(req.params);
  try {
    const body = ConcernBody.parse(req.body ?? {});
    return await createOrderConcern(db, {
      customerMobile: user.mobile,
      orderPublicId: publicId,
      category: body.category,
      summary: body.summary,
      photoUrl: assertSafeConcernPhotoUrl(body.photoUrl),
    });
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.post("/orders/:publicId/review", async (req, reply) => {
  const user = currentUser(req);
  if (!user || user.role !== "CUSTOMER") {
    return reply.code(401).send({ error: "Sign in as customer to leave a review" });
  }
  const { publicId } = PublicIdParams.parse(req.params);
  const body = ReviewBody.parse(req.body ?? {});
  try {
    const review = await createReviewForOrder(db, {
      publicId,
      customerMobile: user.mobile,
      rating: body.rating,
      comment: body.comment,
    });
    return reply.code(201).send(review);
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.get("/kitchens/:slug/reviews", async (req, reply) => {
  const { slug } = SlugParams.parse(req.params);
  const data = await listPublicKitchenReviews(db, slug);
  if (!data) return reply.code(404).send({ error: "Kitchen not found" });
  return data;
});

/** Read-only: what cancelling this day would refund (week-discount / fee adjustments included). */
app.get("/orders/:publicId/cancel-preview", async (req, reply) => {
  const { publicId } = PublicIdParams.parse(req.params);
  try {
    const user = requireRole(currentUser(req), ["CUSTOMER"]);
    const order = await getOrderByPublicId(db, publicId);
    if (!order) throw new Error("Order not found");
    const { assertCustomerOwnsOrder } = await import("../http/orderOwnership.js");
    assertCustomerOwnsOrder(order, user.mobile);
    const { previewLineCancel } = await import("../services/orders.js");
    return await previewLineCancel(db, order);
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.patch("/orders/:publicId/address", async (req, reply) => {
  const { publicId } = PublicIdParams.parse(req.params);
  try {
    const user = requireRole(currentUser(req), ["CUSTOMER"]);
    const body = ChangeOrderAddressBody.parse(req.body ?? {});
    const updated = await changeOrderDeliveryAddress(db, publicId, {
      customerMobile: user.mobile,
      addressId: body.addressId,
    });
    return {
      publicId: updated.publicId,
      deliveryTargetAddress: updated.deliveryTargetAddress,
      addressId: updated.addressId,
      status: updated.status,
    };
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.post("/orders/:publicId/cancel", async (req, reply) => {
  const { publicId } = PublicIdParams.parse(req.params);
  try {
    const user = requireRole(currentUser(req), ["CUSTOMER", "COOK", "ADMIN"]);
    const order = await getOrderByPublicId(db, publicId);
    if (!order) throw new Error("Order not found");
    if (user.role === "CUSTOMER") {
      const { assertCustomerOwnsOrder } = await import("../http/orderOwnership.js");
      assertCustomerOwnsOrder(order, user.mobile);
    } else if (user.role === "COOK") {
      const cook = await findCookById(db, order.cookId);
      if (!cook || cook.slugHandle !== user.cookSlug) throw new Error("Not your kitchen");
    }
    const { refundTo } = CancelBody.parse(req.body ?? {});
    return await cancelOrder(db, publicId, {
      refundTo,
      initiatedBy: user.role as "CUSTOMER" | "COOK" | "ADMIN",
    });
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

/** Admin: refund a day-line by public id (FULL = food after discount + delivery + platform on that line). */
app.post("/orders/:publicId/refund", async (req, reply) => {
  const { publicId } = PublicIdParams.parse(req.params);
  const body = RefundBody.parse(req.body ?? {});
  try {
    requireRole(currentUser(req), ["ADMIN"]);
    const { refundOrderByPublicId } = await import("../services/admin.js");
    return await refundOrderByPublicId(db, publicId, body);
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

app.post("/checkouts/:checkoutId/cancel", async (req, reply) => {
  const { checkoutId } = CheckoutIdParams.parse(req.params);
  try {
    const user = requireRole(currentUser(req), ["CUSTOMER", "COOK", "ADMIN"]);
    const checkout = await getCheckoutById(db, checkoutId);
    if (!checkout?.orders?.length) throw new Error("Checkout not found");
    const seed = checkout.orders[0];
    if (user.role === "CUSTOMER") {
      const { assertCustomerOwnsCheckout } = await import("../http/orderOwnership.js");
      assertCustomerOwnsCheckout(seed, user.mobile);
    } else if (user.role === "COOK") {
      if (checkout.cookSlug !== user.cookSlug) throw new Error("Not your kitchen");
    }
    const { refundTo } = CancelBody.parse(req.body ?? {});
    return await cancelCheckout(db, checkoutId, {
      refundTo,
      initiatedBy: user.role as "CUSTOMER" | "COOK" | "ADMIN",
    });
  } catch (e) {
    return sendCaughtError(reply, e);
  }
});

/** Browser / dashboard ping — Razorpay delivers events via POST only. */

app.post(
  "/cooks/apply",
  { config: { rateLimit: { max: 8, timeWindow: "15 minutes" } } },
  async (req, reply) => {
    try {
      const { isSoloKitchenMode } = await import("../soloKitchen.js");
      if (isSoloKitchenMode()) {
        return reply.code(403).send({
          error: "Cook enrollment is paused while LocalMeals runs a single-kitchen launch.",
        });
      }
      const body = CookApplyBody.parse(req.body ?? {});
      return await applyAsCook(db, body);
    } catch (e) {
      return sendCaughtError(reply, e);
    }
  },
);
}
