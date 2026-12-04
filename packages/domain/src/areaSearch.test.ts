import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  areaMatchRank,
  formatServiceAreas,
  parseServiceAreaInput,
  servesPin,
  buildLocalityRows,
  clampSearchRadiusKm,
  cleanPostOfficeName,
  isPlausibleIndiaLatLng,
  nearestWithin,
  normalizeAreaName,
  NEARBY_KITCHEN_RADIUS_KM,
  NEARBY_KITCHEN_RADIUS_MAX_KM,
} from "./areaSearch.js";

describe("area search helpers", () => {
  it("matches Tamil script and English spellings of the same area", () => {
    const same = (...names: string[]) =>
      assert.equal(new Set(names.map(normalizeAreaName)).size, 1, names.join(" / "));
    same("Nanmangalam", "  Nan Mangalam ", "நன்மங்கலம்");
    same("Velachery", "Velacheri", "வேளச்சேரி");
    same("Sholinganallur", "சோழிங்கநல்லூர்");
    same("Medavakkam", "மேடவாக்கம்");
    same("Kovilambakkam", "கோவிலம்பாக்கம்");
    same("Thiruvanmiyur", "Tiruvanmiyur", "திருவான்மியூர்");
    same("Chennai", "சென்னை");
    same("Madurai", "மதுரை");
    assert.notEqual(normalizeAreaName("Adyar"), normalizeAreaName("Madurai"));
    assert.match(normalizeAreaName("நன்மங்கலம் 2"), /^[a-z0-9]+$/);
  });

  it("cleans India Post office names", () => {
    assert.equal(cleanPostOfficeName("KOVILAMBAKKAM B.O"), "Kovilambakkam");
    assert.equal(cleanPostOfficeName("Sholinganallur S.O"), "Sholinganallur");
    assert.equal(cleanPostOfficeName("Adyar (Chennai) S.O"), "Adyar");
    assert.equal(cleanPostOfficeName("Chennai G.P.O."), "Chennai");
    assert.equal(cleanPostOfficeName("TAMBARAM EAST S.O"), "Tambaram East");
    assert.equal(cleanPostOfficeName("Medavakkam"), "Medavakkam");
  });

  it("ranks exact, prefix, substring", () => {
    assert.equal(areaMatchRank("velachery", "velachery"), 0);
    assert.equal(areaMatchRank("velachery", "vela"), 1);
    assert.equal(areaMatchRank("madipakkam", "pakkam"), 2);
    assert.equal(areaMatchRank("adyar", "zz"), null);
    assert.equal(areaMatchRank("adyar", ""), null);
  });

  it("rejects implausible coordinates", () => {
    assert.ok(isPlausibleIndiaLatLng({ lat: 12.93, lng: 80.17 }));
    assert.equal(isPlausibleIndiaLatLng({ lat: 0, lng: 0 }), false);
    assert.equal(isPlausibleIndiaLatLng({ lat: 80.17, lng: 12.93 }), false);
    assert.equal(isPlausibleIndiaLatLng(null), false);
  });

  it("picks the nearest candidate within range", () => {
    const pts = [
      { id: "a", lat: 12.9374, lng: 80.1774 },
      { id: "b", lat: 12.8981, lng: 80.2307 },
    ];
    assert.equal(nearestWithin({ lat: 12.938, lng: 80.178 }, pts, 10)?.id, "a");
    assert.equal(nearestWithin({ lat: 13.5, lng: 80.2 }, pts, 10), null);
  });

  it("clamps search radius", () => {
    assert.equal(clampSearchRadiusKm(undefined), NEARBY_KITCHEN_RADIUS_KM);
    assert.equal(clampSearchRadiusKm(-1), NEARBY_KITCHEN_RADIUS_KM);
    assert.equal(clampSearchRadiusKm(8), 8);
    assert.equal(clampSearchRadiusKm(500), NEARBY_KITCHEN_RADIUS_MAX_KM);
  });

  it("builds locality rows from India Post records", () => {
    const rows = buildLocalityRows([
      { officeName: "Kovilambakkam B.O", pinCode: "600129", district: "KANCHIPURAM", state: "TAMIL NADU", lat: "12.94", lng: "80.18" },
      { officeName: "Kovilambakkam S.O", pinCode: "600129", lat: "12.95", lng: "80.19" },
      // Missing coords → PIN centre
      { officeName: "Some Village B.O", pinCode: "600129", lat: "NA", lng: "NA" },
      // Outlier (swapped / far away) → PIN centre
      { officeName: "Wrong Coords B.O", pinCode: "600129", lat: "13.9", lng: "79.1" },
      // No coords anywhere for this PIN → null
      { officeName: "Lonely B.O", pinCode: "600999", lat: "", lng: "" },
      { officeName: "Bad Pin", pinCode: "12345" },
    ]);
    assert.deepEqual(
      rows.map((r) => [r.name, r.pinCode]),
      [
        ["Kovilambakkam", "600129"],
        ["Some Village", "600129"],
        ["Wrong Coords", "600129"],
        ["Lonely", "600999"],
      ],
    );
    assert.equal(rows[0]!.district, "Kanchipuram");
    assert.equal(rows[0]!.state, "Tamil Nadu");
    assert.equal(rows[0]!.lat, 12.94);
    const centre = rows[1]!;
    assert.ok(Math.abs(centre.lat! - 12.95) < 0.02 && Math.abs(centre.lng! - 80.19) < 0.02);
    assert.ok(Math.abs(rows[2]!.lat! - 12.95) < 0.02);
    assert.equal(rows[3]!.lat, null);
  });

  it("parses comma-separated served areas with optional PINs", () => {
    assert.deepEqual(
      parseServiceAreaInput("Nanmangalam 600129, Medavakkam ; 600100\n(Kovilambakkam - 600129), , medavakkam, x"),
      [
        { name: "Nanmangalam", pinCode: "600129" },
        { name: "Medavakkam", pinCode: null },
        { name: null, pinCode: "600100" },
        { name: "Kovilambakkam", pinCode: "600129" },
      ],
    );
    assert.deepEqual(parseServiceAreaInput("வேளச்சேரி"), [{ name: "வேளச்சேரி", pinCode: null }]);
    assert.deepEqual(parseServiceAreaInput(""), []);
    assert.deepEqual(parseServiceAreaInput("6001190"), [{ name: "6001190", pinCode: null }]);
  });

  it("formats served areas and matches PINs", () => {
    const areas = [{ name: "Nanmangalam", pinCode: "600129" }, { name: null, pinCode: "600100" }];
    assert.equal(formatServiceAreas(areas), "Nanmangalam (600129), 600100");
    assert.ok(servesPin(areas, "600100"));
    assert.equal(servesPin(areas, "600119"), false);
    assert.equal(servesPin(null, "600100"), false);
  });
});
