import assert from "node:assert/strict";
import { before, describe, it } from "node:test";
import { createDb, cookProfiles, type Db } from "@localmeals/db";
import { eq } from "drizzle-orm";
import { getCookIdentity, updateCookIdentity } from "./cookIdentity.js";

const hasDb = Boolean(process.env.DATABASE_URL);

describe("cookIdentity", { skip: !hasDb }, () => {
  let db: Db;
  let slug = "csk-homemade-delights";

  before(async () => {
    db = createDb(process.env.DATABASE_URL!);
    const cook = await db.query.cookProfiles.findFirst({
      where: (t, { eq: e }) => e(t.slugHandle, slug),
    });
    if (!cook) {
      const any = await db.query.cookProfiles.findFirst();
      if (!any) throw new Error("No cook profiles — run seed");
      slug = any.slugHandle;
    }
  });

  it("updates bio and cuisine tags (dedupe, trim, cap at 5)", async () => {
    const res = await updateCookIdentity(db, slug, {
      bio: "  Test kitchen story for identity unit test.  ",
      cuisineTags: [
        "South Indian",
        " Homestyle ",
        "south indian",
        "",
        "   ",
        "Millet",
        "Veg",
        "Tiffin",
        "Extra",
      ],
    });
    assert.equal(res.cook.bio, "Test kitchen story for identity unit test.");
    assert.deepEqual(res.cook.cuisineTags, ["South Indian", "Homestyle", "Millet", "Veg", "Tiffin"]);
    const got = await getCookIdentity(db, slug);
    assert.equal(got.bio, "Test kitchen story for identity unit test.");
    assert.deepEqual(got.cuisineTags, ["South Indian", "Homestyle", "Millet", "Veg", "Tiffin"]);
  });

  it("rejects unknown kitchen slug", async () => {
    await assert.rejects(() => getCookIdentity(db, "no-such-kitchen-zzz"), /not found/i);
    await assert.rejects(
      () => updateCookIdentity(db, "no-such-kitchen-zzz", { bio: "x" }),
      /not found/i,
    );
  });

  it("rejects non-cook upload paths", async () => {
    await assert.rejects(
      () => updateCookIdentity(db, slug, { photoUrl: "/uploads/menu-abc.jpg" }),
      /uploaded cook image/i,
    );
  });

  it("accepts cook upload path and https photo URLs", async () => {
    const pathRes = await updateCookIdentity(db, slug, {
      photoUrl: "/uploads/cook-test-portrait.jpg",
    });
    assert.equal(pathRes.cook.photoUrl, "/uploads/cook-test-portrait.jpg");

    const httpsRes = await updateCookIdentity(db, slug, {
      photoUrl: "https://cdn.example.com/cook.jpg",
    });
    assert.equal(httpsRes.cook.photoUrl, "https://cdn.example.com/cook.jpg");
  });

  it("no-ops when body has no identity fields", async () => {
    const before = await getCookIdentity(db, slug);
    const res = await updateCookIdentity(db, slug, {});
    assert.equal(res.cook.bio, before.cook.bio);
    assert.equal(res.cook.photoUrl, before.cook.photoUrl);
  });

  it("clears bio and photo when null / empty", async () => {
    await updateCookIdentity(db, slug, {
      bio: "temp",
      photoUrl: "/uploads/cook-temp.jpg",
      cuisineTags: undefined,
    });
    await updateCookIdentity(db, slug, { bio: null, photoUrl: null, cuisineTags: [] });
    const cook = await db.query.cookProfiles.findFirst({
      where: eq(cookProfiles.slugHandle, slug),
    });
    assert.equal(cook?.bio, null);
    assert.equal(cook?.photoUrl, null);
    assert.deepEqual(cook?.cuisineTags ?? [], []);
  });
});
