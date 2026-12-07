import { DomainError } from "@localmeals/domain";
import { and, eq } from "drizzle-orm";
import {
  cookProfiles,
  customerFavoriteDishes,
  customerFavoriteKitchens,
  users,
  type Db,
} from "@localmeals/db";
import { publicCookDto } from "./orders.js";

function normalizeMobile(mobile: string) {
  return mobile.startsWith("+") ? mobile : `+${mobile.replace(/^\+/, "")}`;
}

async function ensureCustomer(db: Db, mobile: string, pinCode: string) {
  const customerMobile = normalizeMobile(mobile);
  const existing = await db.query.users.findFirst({
    where: (t, { eq: e }) => e(t.mobileNumber, customerMobile),
  });
  if (existing) return existing;
  const [created] = await db
    .insert(users)
    .values({
      mobileNumber: customerMobile,
      fullName: "WhatsApp customer",
      primaryAddress: "Address on file / TBD",
      pinCode,
    })
    .returning();
  return created;
}

async function requireCook(db: Db, slug: string) {
  const { assertSoloKitchenSlug } = await import("../soloKitchen.js");
  assertSoloKitchenSlug(slug);
  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.slugHandle, slug),
  });
  if (!cook) throw new Error(`Kitchen "${slug}" not found`);
  return cook;
}

async function assertFavoritesOn(db: Db) {
  const { assertFeatureEnabled } = await import("./featureFlags.js");
  await assertFeatureEnabled(db, "favorites_enabled", "Favorites are temporarily paused");
}

export async function favoriteKitchen(db: Db, customerMobile: string, cookSlug: string) {
  await assertFavoritesOn(db);
  const cook = await requireCook(db, cookSlug);
  const user = await ensureCustomer(db, customerMobile, cook.pinCode);
  const existing = await db.query.customerFavoriteKitchens.findFirst({
    where: (t, { eq: e, and: a }) =>
      a(e(t.cookId, cook.id), e(t.customerMobile, user.mobileNumber)),
  });
  if (existing) {
    return { alreadyFavorite: true, cook: { kitchenName: cook.kitchenName, slugHandle: cook.slugHandle } };
  }
  await db.insert(customerFavoriteKitchens).values({
    cookId: cook.id,
    customerMobile: user.mobileNumber,
  });
  return { alreadyFavorite: false, cook: { kitchenName: cook.kitchenName, slugHandle: cook.slugHandle } };
}

export async function unfavoriteKitchen(db: Db, customerMobile: string, cookSlug: string) {
  await assertFavoritesOn(db);
  const cook = await requireCook(db, cookSlug);
  const mobile = normalizeMobile(customerMobile);
  await db
    .delete(customerFavoriteKitchens)
    .where(
      and(
        eq(customerFavoriteKitchens.cookId, cook.id),
        eq(customerFavoriteKitchens.customerMobile, mobile),
      ),
    );
  return { cook: { kitchenName: cook.kitchenName, slugHandle: cook.slugHandle } };
}

export async function favoriteDish(
  db: Db,
  customerMobile: string,
  cookSlug: string,
  item: { itemName: string; itemNameTa?: string | null },
) {
  await assertFavoritesOn(db);
  const cook = await requireCook(db, cookSlug);
  const user = await ensureCustomer(db, customerMobile, cook.pinCode);
  const itemName = item.itemName.trim().slice(0, 100);
  if (itemName.length < 2) throw DomainError.badRequest("Dish name required");
  const itemNameTa = item.itemNameTa?.trim().slice(0, 100) || null;
  const existing = await db.query.customerFavoriteDishes.findFirst({
    where: (t, { eq: e, and: a }) =>
      a(
        e(t.cookId, cook.id),
        e(t.customerMobile, user.mobileNumber),
        e(t.itemName, itemName),
      ),
  });
  if (existing) {
    return {
      alreadyFavorite: true,
      dish: { itemName, itemNameTa, cookSlug: cook.slugHandle, kitchenName: cook.kitchenName },
    };
  }
  await db.insert(customerFavoriteDishes).values({
    cookId: cook.id,
    customerMobile: user.mobileNumber,
    itemName,
    itemNameTa,
  });
  return {
    alreadyFavorite: false,
    dish: { itemName, itemNameTa, cookSlug: cook.slugHandle, kitchenName: cook.kitchenName },
  };
}

export async function unfavoriteDish(
  db: Db,
  customerMobile: string,
  cookSlug: string,
  itemNameRaw: string,
) {
  await assertFavoritesOn(db);
  const cook = await requireCook(db, cookSlug);
  const mobile = normalizeMobile(customerMobile);
  const itemName = itemNameRaw.trim().slice(0, 100);
  await db
    .delete(customerFavoriteDishes)
    .where(
      and(
        eq(customerFavoriteDishes.cookId, cook.id),
        eq(customerFavoriteDishes.customerMobile, mobile),
        eq(customerFavoriteDishes.itemName, itemName),
      ),
    );
  return {
    dish: { itemName, cookSlug: cook.slugHandle, kitchenName: cook.kitchenName },
  };
}

export async function listFavorites(db: Db, customerMobile: string) {
  await assertFavoritesOn(db);
  const mobile = normalizeMobile(customerMobile);
  const [kitchenRows, dishRows] = await Promise.all([
    db.query.customerFavoriteKitchens.findMany({
      where: (t, { eq: e }) => e(t.customerMobile, mobile),
      orderBy: (t, { desc }) => [desc(t.createdAt)],
    }),
    db.query.customerFavoriteDishes.findMany({
      where: (t, { eq: e }) => e(t.customerMobile, mobile),
      orderBy: (t, { desc }) => [desc(t.createdAt)],
    }),
  ]);
  const cooks = await db.query.cookProfiles.findMany();
  const byId = new Map(cooks.map((c) => [c.id, c]));

  const kitchens = kitchenRows
    .map((r) => {
      const c = byId.get(r.cookId);
      if (!c || c.onboardingStatus !== "LIVE" || !c.isActive) return null;
      return {
        ...publicCookDto(c),
        favoritedAt: r.createdAt.toISOString(),
      };
    })
    .filter(Boolean);

  const dishes = dishRows
    .map((r) => {
      const c = byId.get(r.cookId);
      if (!c || c.onboardingStatus !== "LIVE" || !c.isActive) return null;
      return {
        itemName: r.itemName,
        itemNameTa: r.itemNameTa,
        cookSlug: c.slugHandle,
        kitchenName: c.kitchenName,
        photoUrl: c.photoUrl ?? null,
        favoritedAt: r.createdAt.toISOString(),
      };
    })
    .filter(Boolean);

  return { kitchens, dishes };
}

export async function favoriteKitchenIdsForCustomer(db: Db, customerMobile: string) {
  const mobile = normalizeMobile(customerMobile);
  const rows = await db.query.customerFavoriteKitchens.findMany({
    where: (t, { eq: e }) => e(t.customerMobile, mobile),
  });
  return new Set(rows.map((r) => r.cookId));
}

export async function favoriteDishNamesForKitchen(
  db: Db,
  customerMobile: string,
  cookId: string,
) {
  const mobile = normalizeMobile(customerMobile);
  const rows = await db.query.customerFavoriteDishes.findMany({
    where: (t, { eq: e, and: a }) => a(e(t.customerMobile, mobile), e(t.cookId, cookId)),
  });
  return new Set(rows.map((r) => r.itemName.toLowerCase()));
}

export async function isKitchenFavorited(db: Db, customerMobile: string, cookId: string) {
  const mobile = normalizeMobile(customerMobile);
  const row = await db.query.customerFavoriteKitchens.findFirst({
    where: (t, { eq: e, and: a }) => a(e(t.customerMobile, mobile), e(t.cookId, cookId)),
  });
  return Boolean(row);
}
