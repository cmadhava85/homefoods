import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { createDb, type Db } from "@localmeals/db";
import {
  favoriteDish,
  favoriteDishNamesForKitchen,
  favoriteKitchen,
  favoriteKitchenIdsForCustomer,
  isKitchenFavorited,
  listFavorites,
  unfavoriteDish,
  unfavoriteKitchen,
} from "./customerFavorites.js";
import { listMyKitchens } from "./kitchenFollow.js";

const hasDb = Boolean(process.env.DATABASE_URL);

describe("customerFavorites", { skip: !hasDb }, () => {
  let db: Db;
  let slug = "csk-homemade-delights";
  let cookId = "";
  const mobile = "+919840111111";
  const mobileNoPlus = "919840111111";

  before(async () => {
    db = createDb(process.env.DATABASE_URL!);
    const cook = await db.query.cookProfiles.findFirst({
      where: (t, { eq: e }) => e(t.slugHandle, slug),
    });
    if (!cook) {
      const any = await db.query.cookProfiles.findFirst();
      if (!any) throw new Error("No cook profiles — run seed");
      slug = any.slugHandle;
      cookId = any.id;
    } else {
      cookId = cook.id;
    }
  });

  it("favorites and lists kitchen + dish", async () => {
    await unfavoriteKitchen(db, mobile, slug);
    await unfavoriteDish(db, mobile, slug, "Test Favorites Sambar");

    const k1 = await favoriteKitchen(db, mobile, slug);
    assert.equal(k1.alreadyFavorite, false);
    const k2 = await favoriteKitchen(db, mobileNoPlus, slug);
    assert.equal(k2.alreadyFavorite, true);

    const d1 = await favoriteDish(db, mobile, slug, {
      itemName: "Test Favorites Sambar",
      itemNameTa: "சாம்பார்",
    });
    assert.equal(d1.alreadyFavorite, false);
    const d2 = await favoriteDish(db, mobile, slug, { itemName: "Test Favorites Sambar" });
    assert.equal(d2.alreadyFavorite, true);

    const listed = await listFavorites(db, mobile);
    assert.ok(listed.kitchens.some((k) => k && k.slugHandle === slug));
    assert.ok(listed.dishes.some((d) => d && d.itemName === "Test Favorites Sambar"));

    const ids = await favoriteKitchenIdsForCustomer(db, mobile);
    assert.ok(ids.has(cookId));
    assert.equal(await isKitchenFavorited(db, mobile, cookId), true);
    const names = await favoriteDishNamesForKitchen(db, mobile, cookId);
    assert.ok(names.has("test favorites sambar"));

    const mine = await listMyKitchens(db, mobile);
    const hit = mine.find((k) => k.slugHandle === slug);
    assert.ok(hit);
    assert.equal(hit!.favorited, true);

    await unfavoriteDish(db, mobile, slug, "Test Favorites Sambar");
    await unfavoriteKitchen(db, mobile, slug);
    assert.equal(await isKitchenFavorited(db, mobile, cookId), false);
    const after = await listFavorites(db, mobile);
    assert.ok(!after.kitchens.some((k) => k && k.slugHandle === slug));
    assert.ok(!after.dishes.some((d) => d && d.itemName === "Test Favorites Sambar"));
  });

  it("rejects unknown kitchen and short dish names", async () => {
    await assert.rejects(() => favoriteKitchen(db, mobile, "missing-kitchen-zzz"), /not found/i);
    await assert.rejects(
      () => favoriteDish(db, mobile, slug, { itemName: "x" }),
      /Dish name required/i,
    );
    await assert.rejects(() => unfavoriteKitchen(db, mobile, "missing-kitchen-zzz"), /not found/i);
  });

  it("creates a customer row when favoriting from a new mobile", async () => {
    const fresh = `+9198${`${process.hrtime.bigint()}`.slice(-8)}`.slice(0, 15);
    const res = await favoriteKitchen(db, fresh, slug);
    assert.equal(res.alreadyFavorite, false);
    assert.equal(await isKitchenFavorited(db, fresh, cookId), true);
    await unfavoriteKitchen(db, fresh, slug);
  });
});
