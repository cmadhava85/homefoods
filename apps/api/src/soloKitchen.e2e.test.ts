import "dotenv/config";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { closeDb, createDb } from "@localmeals/db";
import { buildApp } from "./app.js";
import { testMobile } from "./testHelpers.js";

const SLUG = "csk-homemade-delights";
const savedSolo = process.env.SOLO_KITCHEN_SLUG;
process.env.SOLO_KITCHEN_SLUG = SLUG;
process.env.MOCK_WHATSAPP = "true";

describe("solo kitchen launch: every customer reaches the one kitchen", () => {
  const db = createDb();
  const app = buildApp(db);

  before(async () => {
    await app.ready();
  });

  after(async () => {
    if (savedSolo === undefined) delete process.env.SOLO_KITCHEN_SLUG;
    else process.env.SOLO_KITCHEN_SLUG = savedSolo;
    await app.close();
    await closeDb(db);
  });

  const wa = async (from: string, text: string) => {
    const res = await app.inject({ method: "POST", url: "/webhooks/whatsapp", payload: { from, text, locale: "en" } });
    assert.equal(res.statusCode, 200, res.body);
    return res.json() as { intent?: string; replies?: Array<{ body?: string }> };
  };
  const text = (r: { replies?: Array<{ body?: string }> }) => (r.replies ?? []).map((x) => x.body ?? "").join("\n");

  it("kitchen search lists the solo kitchen for any PIN", async () => {
    const list = (await app.inject({ method: "GET", url: "/kitchens?pin=625001" })).json() as Array<{ slugHandle: string }>;
    assert.deepEqual(list.map((k) => k.slugHandle), [SLUG]);
  });

  it("WhatsApp: a new customer gets the menu without being asked for an area", async () => {
    const first = await wa(testMobile("94").replace("+", ""), "Menu");
    assert.notEqual(first.intent, "AREA_ASK", text(first));
    assert.match(text(first), /CSK Homemade Delights/);
  });

  it("WhatsApp: a customer whose PIN is elsewhere still gets the menu", async () => {
    const from = testMobile("95").replace("+", "");
    await wa(from, "Area 625001");
    const menu = await wa(from, "Menu");
    assert.match(text(menu), /CSK Homemade Delights/);
    assert.doesNotMatch(text(menu), /No kitchens|no live kitchens/i);
  });
});
