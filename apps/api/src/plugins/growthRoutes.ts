import type { FastifyInstance } from "fastify";
import type { Db } from "@localmeals/db";
import type { AuthHelpers } from "../http/authContext.js";
import { sendCaughtError } from "../httpErrors.js";
import {
  PlanIdParams,
  ReferralApplyBody,
  RepeatPlanBody,
  RepeatPlanPauseBody,
  RecommendationsQuery,
  WaitlistBody,
} from "./growthRoutes.contract.js";
import {
  applyReferralCode,
  areaWaitlistSummary,
  deleteRepeatPlan,
  getLoyaltySummary,
  getReferralSummary,
  joinAreaWaitlist,
  leaveAreaWaitlist,
  listRepeatPlans,
  pauseRepeatPlan,
  recommendKitchens,
  repeatPlanCart,
  saveRepeatPlan,
} from "../services/growth.js";

/** P2 growth features. Each service call checks its own Admin → Features flag. */
export async function growthRoutes(app: FastifyInstance, opts: { db: Db; auth: AuthHelpers }) {
  const { db, auth } = opts;
  const { assertAuthed, bindCustomerMobile } = auth;
  const limited = { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } };

  app.get("/me/repeat-plans", async (req, reply) => {
    try {
      return await listRepeatPlans(db, bindCustomerMobile(req));
    } catch (e) {
      return sendCaughtError(reply, e);
    }
  });

  app.put("/me/repeat-plans", limited, async (req, reply) => {
    try {
      const mobile = bindCustomerMobile(req);
      return await saveRepeatPlan(db, mobile, RepeatPlanBody.parse(req.body ?? {}));
    } catch (e) {
      return sendCaughtError(reply, e);
    }
  });

  app.post("/me/repeat-plans/:id/pause", limited, async (req, reply) => {
    try {
      const mobile = bindCustomerMobile(req);
      const { id } = PlanIdParams.parse(req.params);
      const { pausedUntil } = RepeatPlanPauseBody.parse(req.body ?? {});
      return await pauseRepeatPlan(db, mobile, Number(id), pausedUntil);
    } catch (e) {
      return sendCaughtError(reply, e);
    }
  });

  app.delete("/me/repeat-plans/:id", limited, async (req, reply) => {
    try {
      const mobile = bindCustomerMobile(req);
      const { id } = PlanIdParams.parse(req.params);
      return await deleteRepeatPlan(db, mobile, Number(id));
    } catch (e) {
      return sendCaughtError(reply, e);
    }
  });

  app.get("/me/repeat-plans/:id/cart", async (req, reply) => {
    try {
      const mobile = bindCustomerMobile(req);
      const { id } = PlanIdParams.parse(req.params);
      return await repeatPlanCart(db, mobile, Number(id));
    } catch (e) {
      return sendCaughtError(reply, e);
    }
  });

  app.post("/me/area-waitlist", limited, async (req, reply) => {
    try {
      const mobile = bindCustomerMobile(req);
      return await joinAreaWaitlist(db, mobile, WaitlistBody.parse(req.body ?? {}).pinCode);
    } catch (e) {
      return sendCaughtError(reply, e);
    }
  });

  app.post("/me/area-waitlist/leave", limited, async (req, reply) => {
    try {
      const mobile = bindCustomerMobile(req);
      return await leaveAreaWaitlist(db, mobile, WaitlistBody.parse(req.body ?? {}).pinCode);
    } catch (e) {
      return sendCaughtError(reply, e);
    }
  });

  app.get("/me/recommendations", async (req, reply) => {
    try {
      const mobile = bindCustomerMobile(req);
      const { pin, lat, lng } = RecommendationsQuery.parse(req.query ?? {});
      const { getFeatureFlags } = await import("../services/featureFlags.js");
      const locationOn = (await getFeatureFlags(db)).location_search_enabled === true;
      const near = locationOn && lat != null && lng != null ? { lat, lng } : undefined;
      return await recommendKitchens(db, mobile, 4, { pinCode: pin, near });
    } catch (e) {
      return sendCaughtError(reply, e);
    }
  });

  app.get("/me/referral", async (req, reply) => {
    try {
      return await getReferralSummary(db, bindCustomerMobile(req));
    } catch (e) {
      return sendCaughtError(reply, e);
    }
  });

  app.post(
    "/me/referral/apply",
    { config: { rateLimit: { max: 10, timeWindow: "15 minutes" } } },
    async (req, reply) => {
      try {
        const mobile = bindCustomerMobile(req);
        return await applyReferralCode(db, mobile, ReferralApplyBody.parse(req.body ?? {}).code);
      } catch (e) {
        return sendCaughtError(reply, e);
      }
    },
  );

  app.get("/me/loyalty", async (req, reply) => {
    try {
      return await getLoyaltySummary(db, bindCustomerMobile(req));
    } catch (e) {
      return sendCaughtError(reply, e);
    }
  });

  app.get("/admin/area-waitlist", async (req, reply) => {
    try {
      assertAuthed(req, ["ADMIN"]);
      return await areaWaitlistSummary(db);
    } catch (e) {
      return sendCaughtError(reply, e);
    }
  });
}
