import { z } from "zod";
import { REPEAT_PLAN_QTY_MAX } from "@localmeals/domain";
import { defineOperations } from "../openapi/registry.js";
import { Count, Id, IdParam, IsoDate, MealType, Paise, PinCode, Qty, Slug, Spice, Text } from "../openapi/shared.js";

const TAGS = ["Growth (P2, flag-gated)"];
const OFF = { 404: "Feature is turned off (Admin → Features)" } as const;

const Weekday = z.number().int().min(0).max(6).describe("0 = Sunday … 6 = Saturday");

export const RepeatPlanBody = z
  .object({
    cookSlug: Slug,
    mealType: MealType.optional(),
    daysOfWeek: z.array(Weekday).min(1).max(7),
    qty: z.number().int().min(1).max(REPEAT_PLAN_QTY_MAX).optional(),
    spice: Spice.optional(),
  })
  .describe("Create or replace the plan for this kitchen and meal");
export const RepeatPlanPauseBody = z
  .object({ pausedUntil: IsoDate.nullable().describe("Skip weeks before this date; null resumes") })
  .describe("Pause or resume a plan");
export const PlanIdParams = z.object({ id: IdParam });
export const WaitlistBody = z.object({ pinCode: PinCode }).describe("Area code to be told about");
const OptionalCoord = (min: number, max: number) =>
  z.preprocess((v) => (v === "" || v == null ? undefined : Number(v)), z.number().min(min).max(max).optional());
export const RecommendationsQuery = z.object({
  pin: z
    .preprocess((v) => (v === "" || v == null ? undefined : v), PinCode.optional())
    .describe("Area being browsed (default: my profile PIN)"),
  lat: OptionalCoord(-90, 90).describe("Search centre latitude (with lng: kitchens nearby)"),
  lng: OptionalCoord(-180, 180).describe("Search centre longitude"),
});
export const ReferralApplyBody = z
  .object({ code: z.string().min(4).max(24).describe("Invite code") })
  .describe("Invite code from a friend");

const RepeatPlan = z.object({
  id: Id,
  cookSlug: Slug.nullable(),
  kitchenName: Text(100).nullable(),
  mealType: MealType,
  daysOfWeek: z.array(Weekday).max(7),
  qty: Qty,
  spice: Spice,
  pausedUntil: IsoDate.nullable(),
  nextDates: z.array(IsoDate).max(7),
});
const RepeatPlans = z.object({ plans: z.array(RepeatPlan).max(50) });
const PlanCart = z.object({
  cookSlug: Slug,
  mealType: MealType,
  lines: z
    .array(
      z.object({
        menuItemId: Id,
        itemName: Text(100),
        itemNameTa: Text(100).nullable(),
        serviceDate: IsoDate,
        pricePaise: Paise,
        qty: Qty,
        spice: Spice,
      }),
    )
    .max(7),
  unavailable: z.array(IsoDate).max(7).describe("Planned days that are closed or have no menu yet"),
});
const Recommendations = z.object({
  kitchens: z
    .array(
      z.object({
        slugHandle: Slug,
        kitchenName: Text(100),
        cuisineTags: z.array(Text(40)).max(5),
        orderingOpen: z.boolean(),
        reason: z.enum(["cuisine", "rated", "nearby"]),
        sharedTags: z.array(Text(40)).max(2),
      }),
    )
    .max(8),
});
const ReferralSummary = z.object({
  code: Text(16),
  rewardPaise: Paise,
  invited: Count,
  rewarded: Count,
  joinedWithCode: z.boolean(),
});
const LoyaltySummary = z.object({
  delivered: Count,
  every: z.number().int().min(1).max(1_000_000),
  creditPaise: Paise,
  untilNext: z.number().int().min(1).max(1_000_000),
});

export const growthOperations = defineOperations([
  {
    method: "get",
    path: "/me/repeat-plans",
    operationId: "listRepeatPlans",
    summary: "My repeat plans with next week's dates (never charged automatically)",
    tags: TAGS,
    access: "customer",
    response: RepeatPlans,
    errors: OFF,
  },
  {
    method: "put",
    path: "/me/repeat-plans",
    operationId: "saveRepeatPlan",
    summary: "Create or replace a repeat plan for a kitchen and meal",
    tags: TAGS,
    access: "customer",
    body: RepeatPlanBody,
    response: RepeatPlans,
    errors: { ...OFF, 400: "Choose at least one day" },
  },
  {
    method: "post",
    path: "/me/repeat-plans/:id/pause",
    operationId: "pauseRepeatPlan",
    summary: "Pause a plan until a date, or resume it",
    tags: TAGS,
    access: "customer",
    params: PlanIdParams,
    body: RepeatPlanPauseBody,
    response: RepeatPlans,
    errors: OFF,
  },
  {
    method: "delete",
    path: "/me/repeat-plans/:id",
    operationId: "deleteRepeatPlan",
    summary: "Stop and delete a repeat plan",
    tags: TAGS,
    access: "customer",
    params: PlanIdParams,
    response: RepeatPlans,
    errors: OFF,
  },
  {
    method: "get",
    path: "/me/repeat-plans/:id/cart",
    operationId: "getRepeatPlanCart",
    summary: "Next week's pre-filled cart for review; nothing is reserved or charged",
    tags: TAGS,
    access: "customer",
    params: PlanIdParams,
    response: PlanCart,
    errors: OFF,
  },
  {
    method: "post",
    path: "/me/area-waitlist",
    operationId: "joinAreaWaitlist",
    summary: "Ask to be told when delivery starts in an area",
    tags: TAGS,
    access: "customer",
    body: WaitlistBody,
    response: z.object({ ok: z.literal(true), pinCode: PinCode }),
    errors: { ...OFF, 400: "Invalid area code" },
  },
  {
    method: "post",
    path: "/me/area-waitlist/leave",
    operationId: "leaveAreaWaitlist",
    summary: "Stop waiting for an area",
    tags: TAGS,
    access: "customer",
    body: WaitlistBody,
    response: z.object({ ok: z.literal(true), pinCode: PinCode }),
  },
  {
    method: "get",
    path: "/me/recommendations",
    operationId: "getRecommendations",
    summary: "Nearby kitchens I may like (not already saved or ordered from)",
    tags: TAGS,
    access: "customer",
    query: RecommendationsQuery,
    response: Recommendations,
    errors: OFF,
  },
  {
    method: "get",
    path: "/me/referral",
    operationId: "getReferral",
    summary: "My invite code and how many friends joined",
    tags: TAGS,
    access: "customer",
    response: ReferralSummary,
    errors: OFF,
  },
  {
    method: "post",
    path: "/me/referral/apply",
    operationId: "applyReferral",
    summary: "Use a friend's invite code before my first delivered order",
    tags: TAGS,
    access: "customer",
    body: ReferralApplyBody,
    response: ReferralSummary,
    errors: { ...OFF, 400: "Invalid or own code", 409: "Already used a code or not a new customer" },
  },
  {
    method: "get",
    path: "/me/loyalty",
    operationId: "getLoyalty",
    summary: "Delivered meals and how many until the next loyalty credit",
    tags: TAGS,
    access: "customer",
    response: LoyaltySummary,
    errors: OFF,
  },
  {
    method: "get",
    path: "/admin/area-waitlist",
    operationId: "adminAreaWaitlist",
    summary: "Waitlist demand by area vs live kitchens serving it (guides cook recruiting)",
    tags: TAGS,
    access: "admin",
    response: z.object({
      pins: z
        .array(
          z.object({
            pinCode: PinCode,
            customers: Count,
            kitchens: Count.describe("Live kitchens in or serving this PIN"),
            area: z.string().max(80).nullable(),
          }),
        )
        .max(200),
    }),
  },
]);

