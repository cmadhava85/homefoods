import "dotenv/config";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildApp } from "./app.js";
import { closeDb, createDb } from "@localmeals/db";
import { loginCook, loginCustomer, testMobile } from "./testHelpers.js";

process.env.MOCK_PAYMENTS = "true";
process.env.MOCK_WHATSAPP = "true";
process.env.MOCK_AUTH = "true";

describe("cook identity + customer favorites HTTP", () => {
  const db = createDb();
  const app = buildApp(db);
  const slug = "csk-homemade-delights";
  let cookHeaders: { authorization: string };
  let customerHeaders: { authorization: string };

  before(async () => {
    await app.ready();
    cookHeaders = (await loginCook(app, slug)).headers;
    customerHeaders = (await loginCustomer(app, testMobile("84"))).headers;
  });

  after(async () => {
    await app.close();
    await closeDb(db);
  });

  it("cook can get and patch identity", async () => {
    const get = await app.inject({
      method: "GET",
      url: `/cooks/${slug}/identity`,
      headers: cookHeaders,
    });
    assert.equal(get.statusCode, 200, get.body);
    assert.ok(Array.isArray(get.json().cuisineTags));

    const patch = await app.inject({
      method: "PATCH",
      url: `/cooks/${slug}/identity`,
      headers: cookHeaders,
      payload: {
        bio: "HTTP identity story",
        cuisineTags: ["South Indian", "Homestyle"],
      },
    });
    assert.equal(patch.statusCode, 200, patch.body);
    assert.equal(patch.json().cook.bio, "HTTP identity story");
    assert.deepEqual(patch.json().cook.cuisineTags, ["South Indian", "Homestyle"]);

    const publicMenu = await app.inject({
      method: "GET",
      url: `/kitchens/${slug}/week`,
    });
    assert.equal(publicMenu.statusCode, 200, publicMenu.body);
    assert.equal(publicMenu.json().cook.bio, "HTTP identity story");
  });

  it("rejects a cook photo that is not an uploaded image as a client error", async () => {
    const res = await app.inject({
      method: "PATCH",
      url: `/cooks/${slug}/identity`,
      headers: cookHeaders,
      payload: { photoUrl: "/etc/passwd" },
    });
    assert.equal(res.statusCode, 400, res.body);
  });

  it("another cook cannot edit this kitchen's identity", async () => {
    const other = (await loginCook(app, "amma-priya")).headers;
    const res = await app.inject({
      method: "PATCH",
      url: `/cooks/${slug}/identity`,
      headers: other,
      payload: { bio: "Not my kitchen" },
    });
    assert.ok(res.statusCode === 401 || res.statusCode === 403, res.body);
  });

  it("customer can favorite kitchen and dish", async () => {
    await app.inject({
      method: "POST",
      url: `/me/kitchens/${slug}/unfavorite`,
      headers: customerHeaders,
      payload: {},
    });
    await app.inject({
      method: "POST",
      url: `/me/kitchens/${slug}/unfavorite-dish`,
      headers: customerHeaders,
      payload: { itemName: "HTTP Fav Dish" },
    });

    const fav = await app.inject({
      method: "POST",
      url: `/me/kitchens/${slug}/favorite`,
      headers: customerHeaders,
      payload: {},
    });
    assert.equal(fav.statusCode, 200, fav.body);
    assert.equal(fav.json().alreadyFavorite, false);

    const dish = await app.inject({
      method: "POST",
      url: `/me/kitchens/${slug}/favorite-dish`,
      headers: customerHeaders,
      payload: { itemName: "HTTP Fav Dish", itemNameTa: "உணவு" },
    });
    assert.equal(dish.statusCode, 200, dish.body);

    const list = await app.inject({
      method: "GET",
      url: "/me/favorites",
      headers: customerHeaders,
    });
    assert.equal(list.statusCode, 200, list.body);
    assert.ok(list.json().kitchens.some((k: { slugHandle: string }) => k.slugHandle === slug));
    assert.ok(list.json().dishes.some((d: { itemName: string }) => d.itemName === "HTTP Fav Dish"));

    const mine = await app.inject({
      method: "GET",
      url: "/me/kitchens",
      headers: customerHeaders,
    });
    assert.equal(mine.statusCode, 200, mine.body);
    const hit = mine.json().kitchens.find((k: { slugHandle: string }) => k.slugHandle === slug);
    assert.ok(hit);
    assert.equal(hit.favorited, true);

    const unfav = await app.inject({
      method: "POST",
      url: `/me/kitchens/${slug}/unfavorite`,
      headers: customerHeaders,
      payload: {},
    });
    assert.equal(unfav.statusCode, 200, unfav.body);
  });

  it("rejects unauthenticated favorites", async () => {
    const res = await app.inject({ method: "GET", url: "/me/favorites" });
    assert.equal(res.statusCode, 401);
  });
});
