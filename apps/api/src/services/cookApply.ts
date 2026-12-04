import { eq } from "drizzle-orm";
import { cookProfiles, type Db } from "@localmeals/db";
import {
  AREA_NAME_MAX,
  DomainError,
  hasCookPayoutDetails,
  indianMobileDigits,
  isLikelyUpiVpa,
  isValidIndianMobile,
  parseBankNote,
  isValidFssaiNumber,
} from "@localmeals/domain";

function normalizeMobile(mobile: string) {
  const trimmed = mobile.trim().replace(/[\s-]/g, "");
  if (trimmed.startsWith("+")) return trimmed;
  if (trimmed.startsWith("91") && trimmed.length === 12) return `+${trimmed}`;
  if (/^\d{10}$/.test(trimmed)) return `+91${trimmed}`;
  return trimmed;
}

function slugify(name: string) {
  const base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return base || "kitchen";
}

function normalizeFssai(raw: string) {
  return raw.replace(/\s+/g, "").trim();
}

async function uniqueSlug(db: Db, kitchenName: string) {
  const base = slugify(kitchenName);
  const existing = await db.query.cookProfiles.findMany({
    where: (t, { like: l }) => l(t.slugHandle, `${base}%`),
    columns: { slugHandle: true },
  });
  const taken = new Set(existing.map((r) => r.slugHandle));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 100; i++) {
    const candidate = `${base}-${i}`.slice(0, 50);
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${Date.now().toString(36).slice(-4)}`.slice(0, 50);
}

export type CookApplyInput = {
  mobile: string;
  kitchenName: string;
  pinCode: string;
  fssaiNumber?: string | null;
  payoutUpiId?: string | null;
  payoutAccountNote?: string | null;
  pickupLandmark?: string | null;
  /** Neighbourhood customers know (e.g. Nanmangalam) — searchable once LIVE. */
  areaName?: string | null;
  /** Kitchen GPS (exact; only coarse values are ever shown publicly). */
  lat?: number | null;
  lng?: number | null;
  /** Comma-separated extra areas served, e.g. "Medavakkam, Nanmangalam 600129". */
  serviceAreas?: string | null;
  /** Must be true — cook acknowledges quality / refund / pause standards. */
  acceptedKitchenStandards: boolean;
};

/**
 * Public cook enrollment → DRAFT/DOCS_SUBMITTED profile.
 * Ops reviews FSSAI + payout in Admin before LIVE.
 */
export async function applyAsCook(db: Db, input: CookApplyInput) {
  const { assertFeatureEnabled } = await import("./featureFlags.js");
  await assertFeatureEnabled(
    db,
    "cook_apply_enabled",
    "Cook enrollment is temporarily closed — check back later",
  );
  if (!input.acceptedKitchenStandards) {
    throw DomainError.badRequest("Accept the kitchen standards to apply");
  }

  const mobile = normalizeMobile(input.mobile);
  if (!/^\+91\d{10}$/.test(mobile)) {
    throw new Error("Enter a valid Indian mobile (+91…)");
  }

  const kitchenName = input.kitchenName.trim();
  if (kitchenName.length < 3) throw new Error("Kitchen name is too short");
  if (kitchenName.length > 100) throw DomainError.badRequest("Kitchen name is too long");

  const pinCode = input.pinCode.trim();
  if (!/^\d{6}$/.test(pinCode)) throw DomainError.badRequest("Enter a 6-digit area code");

  const fssaiRaw = input.fssaiNumber?.trim() ? normalizeFssai(input.fssaiNumber) : "";
  if (fssaiRaw && !isValidFssaiNumber(fssaiRaw)) {
    throw DomainError.badRequest("FSSAI must be a 14-digit licence number (or leave blank for now)");
  }
  const fssaiNumber = fssaiRaw || null;

  const payoutUpiRaw = input.payoutUpiId?.trim() || "";
  const payoutUpiId = payoutUpiRaw ? payoutUpiRaw.toLowerCase() : null;
  const payoutAccountNote = input.payoutAccountNote?.trim() || null;
  const pickupLandmark = input.pickupLandmark?.trim() || null;
  const areaName = input.areaName?.replace(/\s+/g, " ").trim().slice(0, AREA_NAME_MAX) || null;
  const location = input.lat != null && input.lng != null ? { lat: input.lat, lng: input.lng } : null;
  const { assertCookLocation, resolveServiceAreas } = await import("./areas.js");
  if (location) await assertCookLocation(db, pinCode, location);
  if (input.serviceAreas?.trim()) {
    const { assertFeatureEnabled } = await import("./featureFlags.js");
    await assertFeatureEnabled(db, "cook_service_areas_enabled", "Listing other served areas isn't available yet");
  }
  const serviceAreas = input.serviceAreas?.trim()
    ? await resolveServiceAreas(db, input.serviceAreas, { pinCode, lat: location?.lat, lng: location?.lng })
    : [];

  if (!payoutUpiId && !payoutAccountNote) {
    throw DomainError.badRequest("Add a UPI ID or bank payout note so we can pay you");
  }
  if (payoutUpiId && !isLikelyUpiVpa(payoutUpiId)) {
    throw new Error("UPI ID should look like name@upi (or your bank handle)");
  }
  if (payoutAccountNote && !parseBankNote(payoutAccountNote)) {
    throw DomainError.badRequest("Bank details need the account holder name, account number and IFSC");
  }

  const existing = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.mobileNumber, mobile),
  });
  if (existing) {
    if (existing.onboardingStatus === "LIVE") {
      throw new Error("This mobile is already a LIVE kitchen — sign in as cook");
    }
    throw DomainError.conflict(
      `Application already on file (${existing.onboardingStatus}) for /${existing.slugHandle}. Ops will review soon.`,
    );
  }

  const slugHandle = await uniqueSlug(db, kitchenName);
  // FSSAI still required before LIVE; optional at apply → DRAFT until number is on file
  const onboardingStatus = fssaiNumber ? ("DOCS_SUBMITTED" as const) : ("DRAFT" as const);

  const [row] = await db
    .insert(cookProfiles)
    .values({
      mobileNumber: mobile,
      kitchenName,
      slugHandle,
      pinCode,
      fssaiNumber,
      payoutUpiId,
      payoutAccountNote,
      pickupLandmark,
      areaName,
      lat: location ? location.lat.toFixed(7) : null,
      lng: location ? location.lng.toFixed(7) : null,
      serviceAreas,
      onboardingStatus,
      isActive: false,
    })
    .returning();

  return {
    ok: true as const,
    id: row.id,
    slugHandle: row.slugHandle,
    kitchenName: row.kitchenName,
    onboardingStatus: row.onboardingStatus,
    message: fssaiNumber
      ? "Thanks — application received. Ops will verify FSSAI and payout, then WhatsApp you when the desk is LIVE."
      : "Thanks — application received. Ops still needs your FSSAI before LIVE; we’ll WhatsApp you when desk access is ready.",
  };
}

/** Admin: promote DOCS_SUBMITTED (or DRAFT with docs) → LIVE when gates pass. */
export async function adminApproveCookLive(
  db: Db,
  cookId: string,
  opts: { fssaiChecked?: boolean } = {},
) {
  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.id, cookId),
  });
  if (!cook) throw new Error("Cook not found");
  if (cook.onboardingStatus === "LIVE" && cook.isActive) {
    return cook;
  }
  if (cook.onboardingStatus === "REJECTED") {
    throw DomainError.conflict("Rejected application — use Reopen first, then approve");
  }
  if (!cook.fssaiNumber?.trim()) {
    throw DomainError.badRequest("FSSAI number required before LIVE");
  }
  if (
    !hasCookPayoutDetails({
      onboardingStatus: cook.onboardingStatus,
      fssaiNumber: cook.fssaiNumber,
      isActive: cook.isActive,
      payoutUpiId: cook.payoutUpiId,
      payoutAccountNote: cook.payoutAccountNote,
      payoutBeneficiaryRef: cook.payoutBeneficiaryRef,
    })
  ) {
    throw DomainError.badRequest("Add UPI, bank note, or Route account before LIVE");
  }
  // "FSSAI verified" is shown to customers, so it must reflect a check someone actually did.
  if (!cook.fssaiVerifiedAt && opts.fssaiChecked !== true) {
    throw new DomainError(
      "Confirm you checked this FSSAI registration before approving",
      400,
      "fssai_check_required",
    );
  }

  const [updated] = await db
    .update(cookProfiles)
    .set({
      onboardingStatus: "LIVE",
      isActive: true,
      fssaiVerifiedAt: cook.fssaiVerifiedAt ?? new Date(),
    })
    .where(eq(cookProfiles.id, cookId))
    .returning();

  try {
    const { upsertCookLocality } = await import("./areas.js");
    await upsertCookLocality(db, updated);
  } catch (err) {
    console.warn("[approve] area directory update failed", err);
  }

  // Platform-issued desk access: WhatsApp the cook mobile on the profile
  try {
    const { getWhatsAppProvider } = await import("@localmeals/adapters");
    const web = (process.env.WEB_ORIGIN ?? "http://localhost:3000").replace(/\/$/, "");
    await getWhatsAppProvider().send({
      to: updated.mobileNumber,
      body: [
        `✅ ${updated.kitchenName} is LIVE on LocalMeals.`,
        `Sign in with this WhatsApp number + OTP:`,
        `${web}/login?role=cook&next=/cook/${updated.slugHandle}`,
        `Desk: ${web}/cook/${updated.slugHandle}`,
        "",
        "Quality reminders: hygiene is yours; customer refunds/holds go through LocalMeals ops.",
      ].join("\n"),
      buttons: ["Status", "Menu"],
    });
  } catch (err) {
    console.warn("[approve] LIVE WhatsApp invite failed", err);
  }

  return updated;
}

export async function listCooksForAdmin(db: Db) {
  const rows = await db.query.cookProfiles.findMany({
    orderBy: (t, { desc }) => [desc(t.createdAt)],
  });
  // Pending applications first
  return [...rows].sort((a, b) => {
    const rank = (s: string) =>
      s === "DOCS_SUBMITTED" || s === "DRAFT" || s === "GATEWAY_KYC_PENDING" ? 0 : s === "LIVE" ? 2 : 1;
    return rank(a.onboardingStatus) - rank(b.onboardingStatus);
  });
}

export type CookStatusAction = "REJECT" | "SUSPEND" | "REINSTATE" | "REOPEN";

const STATUS_MESSAGES: Record<CookStatusAction, (kitchen: string, reason: string) => string> = {
  REJECT: (k, r) => `Your HomeSamayal application for ${k} was not approved.\nReason: ${r}\nReply Help if you'd like to discuss or re-apply.`,
  SUSPEND: (k, r) => `${k} is paused on HomeSamayal — customers can't order for now.\nReason: ${r}\nReply Help to talk to ops.`,
  REINSTATE: (k) => `✅ ${k} is live again on HomeSamayal. Customers can order from you.`,
  REOPEN: (k) => `Your HomeSamayal application for ${k} is open for review again. Ops will be in touch.`,
};

/**
 * Ops: reject an application, suspend / reinstate a LIVE kitchen, or reopen a rejected one.
 * Reason is required, recorded in the admin log, and sent to the cook on WhatsApp.
 */
export async function adminSetCookStatus(
  db: Db,
  cookId: string,
  input: { action: CookStatusAction; reason: string },
) {
  const reason = input.reason.trim();
  if (reason.length < 5) throw DomainError.badRequest("Add a short reason (shared with the cook)");
  const cook = await db.query.cookProfiles.findFirst({ where: (t, { eq: e }) => e(t.id, cookId) });
  if (!cook) throw DomainError.notFound("Cook not found");

  let patch: Partial<typeof cookProfiles.$inferInsert>;
  switch (input.action) {
    case "REJECT":
      if (cook.onboardingStatus === "LIVE") {
        throw DomainError.conflict("Kitchen is LIVE — suspend it instead of rejecting");
      }
      if (cook.onboardingStatus === "REJECTED") throw DomainError.conflict("Already rejected");
      patch = { onboardingStatus: "REJECTED", isActive: false };
      break;
    case "SUSPEND":
      if (cook.onboardingStatus !== "LIVE" || !cook.isActive) {
        throw DomainError.conflict("Only an active LIVE kitchen can be suspended");
      }
      patch = { isActive: false };
      break;
    case "REINSTATE":
      if (cook.onboardingStatus !== "LIVE" || cook.isActive) {
        throw DomainError.conflict("Only a suspended LIVE kitchen can be reinstated");
      }
      patch = { isActive: true };
      break;
    case "REOPEN":
      if (cook.onboardingStatus !== "REJECTED") throw DomainError.conflict("Only rejected applications can be reopened");
      patch = { onboardingStatus: cook.fssaiNumber ? "DOCS_SUBMITTED" : "DRAFT", isActive: false };
      break;
  }

  const [updated] = await db.update(cookProfiles).set(patch).where(eq(cookProfiles.id, cookId)).returning();
  const { logAdmin } = await import("./admin.js");
  await logAdmin(db, `COOK_${input.action}`, "cook", cookId, reason, {
    before: { onboardingStatus: cook.onboardingStatus, isActive: cook.isActive },
    after: { onboardingStatus: updated!.onboardingStatus, isActive: updated!.isActive },
  });
  try {
    const { getWhatsAppProvider } = await import("@localmeals/adapters");
    await getWhatsAppProvider().send({
      to: updated!.mobileNumber,
      body: STATUS_MESSAGES[input.action](updated!.kitchenName, reason),
      buttons: ["Help"],
    });
  } catch (err) {
    console.warn(`[cook-status] ${input.action} WhatsApp failed`, err);
  }
  return updated!;
}

/**
 * Ops correction of enrollment details. Served areas are re-resolved; LIVE kitchens'
 * area names become searchable. Every change is audited with before / after values.
 */
export async function adminUpdateCookProfile(
  db: Db,
  cookId: string,
  input: {
    kitchenName?: string;
    mobileNumber?: string;
    pinCode?: string;
    areaName?: string | null;
    serviceAreas?: string | null;
    clearLocation?: boolean;
    reason: string;
  },
) {
  const reason = input.reason.trim();
  if (reason.length < 5) throw DomainError.badRequest("Add a short reason for the change");
  const cook = await db.query.cookProfiles.findFirst({ where: (t, { eq: e }) => e(t.id, cookId) });
  if (!cook) throw DomainError.notFound("Cook not found");

  const patch: Partial<typeof cookProfiles.$inferInsert> = {};
  if (input.kitchenName !== undefined) {
    const name = input.kitchenName.trim();
    if (name.length < 3 || name.length > 100) throw DomainError.badRequest("Kitchen name must be 3–100 characters");
    patch.kitchenName = name;
  }
  if (input.mobileNumber !== undefined) {
    if (!isValidIndianMobile(input.mobileNumber)) throw DomainError.badRequest("Enter a valid 10-digit Indian mobile");
    const mobile = `+91${indianMobileDigits(input.mobileNumber)}`;
    if (mobile !== cook.mobileNumber) {
      const taken = await db.query.cookProfiles.findFirst({ where: (t, { eq: e }) => e(t.mobileNumber, mobile) });
      if (taken) throw DomainError.conflict("Another kitchen already uses that mobile");
      patch.mobileNumber = mobile;
    }
  }
  if (input.pinCode !== undefined) {
    const pin = input.pinCode.trim();
    if (!/^\d{6}$/.test(pin)) throw DomainError.badRequest("Enter a 6-digit PIN");
    patch.pinCode = pin;
  }
  if (input.clearLocation) {
    patch.lat = null;
    patch.lng = null;
  }
  if (input.areaName !== undefined) {
    patch.areaName = input.areaName?.replace(/\s+/g, " ").trim().slice(0, AREA_NAME_MAX) || null;
  }
  const pinCode = patch.pinCode ?? cook.pinCode;
  const lat = "lat" in patch ? patch.lat : cook.lat;
  const lng = "lng" in patch ? patch.lng : cook.lng;
  const { assertCookLocation, resolveServiceAreas, upsertCookLocality } = await import("./areas.js");
  if (patch.pinCode && lat && lng) {
    await assertCookLocation(db, pinCode, { lat: Number(lat), lng: Number(lng) }).catch(() => {
      throw DomainError.badRequest("Saved kitchen location is far from the new PIN — tick “clear location” and ask the cook to re-save it");
    });
  }
  if (input.serviceAreas !== undefined) {
    patch.serviceAreas = await resolveServiceAreas(db, input.serviceAreas ?? "", { pinCode, lat, lng });
  }
  if (Object.keys(patch).length === 0) throw DomainError.badRequest("Nothing to change");

  const [updated] = await db.update(cookProfiles).set(patch).where(eq(cookProfiles.id, cookId)).returning();
  const before = Object.fromEntries(Object.keys(patch).map((k) => [k, cook[k as keyof typeof cook]]));
  const { logAdmin } = await import("./admin.js");
  await logAdmin(db, "COOK_PROFILE_EDIT", "cook", cookId, reason, { before, after: patch });
  if (updated!.onboardingStatus === "LIVE") await upsertCookLocality(db, updated!);
  if (patch.mobileNumber) {
    // Old phone may be lost / sold: end its desk sessions and tell both numbers.
    const { revokeSessions } = await import("./auth.js");
    await revokeSessions(db, { mobile: cook.mobileNumber, role: "COOK" });
    try {
      const { getWhatsAppProvider } = await import("@localmeals/adapters");
      const wa = getWhatsAppProvider();
      const body = `HomeSamayal: ${updated!.kitchenName}'s kitchen number is now ${patch.mobileNumber}. Orders and desk sign-in use the new number. Reply Help if you didn't ask for this.`;
      await wa.send({ to: cook.mobileNumber, body, buttons: ["Help"] });
      await wa.send({ to: patch.mobileNumber, body, buttons: ["Help"] });
    } catch (err) {
      console.warn("[cook-mobile] WhatsApp failed", err);
    }
  }
  return updated!;
}
