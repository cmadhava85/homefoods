import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { suggestTamilDishName } from "./dishNames.js";

describe("suggestTamilDishName", () => {
  it("translates common dishes word by word, keeping counts and joins", () => {
    assert.equal(suggestTamilDishName("Sambar Rice"), "சாம்பார் சாதம்");
    assert.equal(suggestTamilDishName("Chapathi (3) + Dal"), "சப்பாத்தி (3) + பருப்பு");
    assert.equal(suggestTamilDishName("curd rice"), "தயிர் சாதம்");
  });

  it("returns null when any word is unknown or there are no words", () => {
    assert.equal(suggestTamilDishName("Paneer Butter Masala"), null);
    assert.equal(suggestTamilDishName("  "), null);
    assert.equal(suggestTamilDishName("(3)"), null);
  });
});
