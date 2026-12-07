import { and, between, eq, inArray, isNotNull, like, sql } from "drizzle-orm";
import { cookProfiles, localities, type Db } from "@localmeals/db";
import {
  areaMatchRank,
  AREA_NAME_MAX,
  COOK_LOCATION_PIN_DRIFT_KM,
  DomainError,
  haversineKm,
  isPlausibleIndiaLatLng,
  nearestWithin,
  NEAREST_AREA_MAX_KM,
  normalizeAreaName,
  parseCoord,
  parseServiceAreaInput,
  SERVICE_AREA_MAX_KM,
  SERVICE_AREAS_MAX,
  type LatLng,
  type ServiceArea,
} from "@localmeals/domain";

export type AreaResult = {
  name: string;
  pinCode: string;
  district: string | null;
  lat: number | null;
  lng: number | null;
};

const SEARCH_SCAN_LIMIT = 300;

function toCoords(lat: unknown, lng: unknown): LatLng | null {
  const la = parseCoord(lat as string | null);
  const ln = parseCoord(lng as string | null);
  return la == null || ln == null ? null : { lat: la, lng: ln };
}

/** Average centre per PIN from localities that have coordinates. */
export async function pinCentres(db: Db, pins: readonly string[]): Promise<Map<string, LatLng>> {
  const out = new Map<string, LatLng>();
  if (pins.length === 0) return out;
  const rows = await db
    .select({
      pinCode: localities.pinCode,
      lat: sql<string>`avg(${localities.lat})`,
      lng: sql<string>`avg(${localities.lng})`,
    })
    .from(localities)
    .where(and(inArray(localities.pinCode, [...new Set(pins)]), isNotNull(localities.lat), isNotNull(localities.lng)))
    .groupBy(localities.pinCode);
  for (const r of rows) {
    const c = toCoords(r.lat, r.lng);
    if (c) out.set(r.pinCode, c);
  }
  return out;
}

/**
 * Area-name (or 6-digit PIN) search over the locality directory.
 * Exact → prefix → substring; areas without their own coordinates get their PIN's centre.
 */
export async function searchAreas(db: Db, rawQuery: string, limit = 8): Promise<AreaResult[]> {
  const raw = rawQuery.trim();
  const isPin = /^\d{6}$/.test(raw);
  const key = normalizeAreaName(raw).slice(0, AREA_NAME_MAX);
  if (!isPin && key.length < 2) return [];

  const rows = await db
    .select({
      name: localities.name,
      nameKey: localities.nameKey,
      pinCode: localities.pinCode,
      district: localities.district,
      lat: localities.lat,
      lng: localities.lng,
    })
    .from(localities)
    // key is [a-z0-9] only, so no LIKE wildcards can leak in.
    // Very short keys (sound-alike folding can shrink input to 2 letters) only match name starts.
    .where(isPin ? eq(localities.pinCode, raw) : like(localities.nameKey, key.length < 3 ? `${key}%` : `%${key}%`))
    .limit(SEARCH_SCAN_LIMIT);

  const ranked = rows
    .map((r) => ({ r, rank: isPin ? 0 : areaMatchRank(r.nameKey, key) }))
    .filter((x): x is { r: (typeof rows)[number]; rank: 0 | 1 | 2 } => x.rank != null)
    .sort((a, b) => a.rank - b.rank || a.r.name.localeCompare(b.r.name) || a.r.pinCode.localeCompare(b.r.pinCode))
    .slice(0, Math.max(1, Math.min(limit, 20)));

  const missing = ranked.filter((x) => !toCoords(x.r.lat, x.r.lng)).map((x) => x.r.pinCode);
  const centres = await pinCentres(db, missing);
  return ranked.map(({ r }) => {
    const c = toCoords(r.lat, r.lng) ?? centres.get(r.pinCode) ?? null;
    return { name: r.name, pinCode: r.pinCode, district: r.district, lat: c?.lat ?? null, lng: c?.lng ?? null };
  });
}

/** Nearest known area to a device location (within NEAREST_AREA_MAX_KM), else null. */
export async function nearestArea(
  db: Db,
  point: LatLng,
): Promise<(Omit<AreaResult, "lat" | "lng"> & { distanceKm: number }) | null> {
  const dLat = NEAREST_AREA_MAX_KM / 111;
  const dLng = NEAREST_AREA_MAX_KM / (111 * Math.max(0.2, Math.cos((point.lat * Math.PI) / 180)));
  const rows = await db
    .select({
      name: localities.name,
      pinCode: localities.pinCode,
      district: localities.district,
      lat: localities.lat,
      lng: localities.lng,
    })
    .from(localities)
    .where(
      and(
        between(localities.lat, String(point.lat - dLat), String(point.lat + dLat)),
        between(localities.lng, String(point.lng - dLng), String(point.lng + dLng)),
      ),
    )
    .limit(2000);
  const candidates = rows.flatMap((r) => {
    const c = toCoords(r.lat, r.lng);
    return c ? [{ name: r.name, pinCode: r.pinCode, district: r.district, ...c }] : [];
  });
  const best = nearestWithin(point, candidates, NEAREST_AREA_MAX_KM);
  if (!best) return null;
  return {
    name: best.name,
    pinCode: best.pinCode,
    district: best.district,
    distanceKm: Math.round(best.distanceKm * 10) / 10,
  };
}

/**
 * Validate a cook-supplied kitchen location: plausible India coords and, when the
 * directory knows the PIN, within COOK_LOCATION_PIN_DRIFT_KM of it.
 */
export async function assertCookLocation(db: Db, pinCode: string, point: LatLng): Promise<void> {
  if (!isPlausibleIndiaLatLng(point)) {
    throw DomainError.badRequest("Kitchen location looks wrong — try “use my location” again at the kitchen");
  }
  const centre = (await pinCentres(db, [pinCode])).get(pinCode);
  if (centre && haversineKm(centre, point) > COOK_LOCATION_PIN_DRIFT_KM) {
    throw DomainError.badRequest(`Kitchen location is far from PIN ${pinCode} — check the PIN or retake location`);
  }
}

/** Add a name → PIN to the public directory (no-op when it already exists). */
async function addCookLocality(
  db: Db,
  name: string,
  pinCode: string,
  at: LatLng | null,
  source: "COOK" | "ADMIN" = "COOK",
): Promise<boolean> {
  const clean = name.replace(/\s+/g, " ").trim().slice(0, AREA_NAME_MAX);
  const nameKey = normalizeAreaName(clean);
  if (nameKey.length < 2 || !/^\d{6}$/.test(pinCode)) return false;
  const rows = await db
    .insert(localities)
    .values({
      name: clean,
      nameKey,
      pinCode,
      // Area centre is public via /areas — never store a cook's exact home point.
      lat: at ? at.lat.toFixed(2) : null,
      lng: at ? at.lng.toFixed(2) : null,
      source,
    })
    .onConflictDoNothing()
    .returning({ id: localities.id });
  return rows.length > 0;
}

/** Ops: add a neighbourhood name India Post doesn't list (placed at its PIN centre). */
export async function addAdminLocality(db: Db, input: { name: string; pinCode: string }) {
  const centre = (await pinCentres(db, [input.pinCode])).get(input.pinCode);
  if (!centre) throw DomainError.badRequest(`PIN ${input.pinCode} is not in the area directory`);
  const name = input.name.replace(/\s+/g, " ").trim();
  const added = await addCookLocality(db, name, input.pinCode, centre, "ADMIN");
  if (added) {
    const { logAdmin } = await import("./admin.js");
    await logAdmin(db, "AREA_ADDED", "locality", input.pinCode, undefined, { name });
  }
  return { name, pinCode: input.pinCode, added };
}

/**
 * Make a LIVE cook's area names searchable: the kitchen's own area (at the kitchen's
 * coarse location) and every named served area (at its PIN centre).
 */
export async function upsertCookLocality(
  db: Db,
  cook: {
    areaName?: string | null;
    pinCode: string;
    lat?: string | null;
    lng?: string | null;
    serviceAreas?: readonly ServiceArea[] | null;
  },
): Promise<void> {
  const home = toCoords(cook.lat, cook.lng);
  if (cook.areaName && home) await addCookLocality(db, cook.areaName, cook.pinCode, home);
  const named = (cook.serviceAreas ?? []).filter((a) => a.name);
  if (named.length === 0) return;
  const centres = await pinCentres(db, named.map((a) => a.pinCode));
  for (const a of named) await addCookLocality(db, a.name!, a.pinCode, centres.get(a.pinCode) ?? null);
}

/**
 * Turn the cook's comma-separated "areas you serve" into validated {name, pinCode} pairs.
 * Name only → looked up in the directory (nearest match to the kitchen). Name + PIN → kept
 * as typed (new neighbourhood names allowed). Each area must be within SERVICE_AREA_MAX_KM.
 */
export async function resolveServiceAreas(
  db: Db,
  raw: string,
  kitchen: { pinCode: string; lat?: string | number | null; lng?: string | number | null },
): Promise<ServiceArea[]> {
  const entries = parseServiceAreaInput(raw);
  if (entries.length > SERVICE_AREAS_MAX) {
    throw DomainError.badRequest(`List up to ${SERVICE_AREAS_MAX} areas you serve`);
  }
  const home =
    toCoords(kitchen.lat, kitchen.lng) ?? (await pinCentres(db, [kitchen.pinCode])).get(kitchen.pinCode) ?? null;

  const lookups = entries.filter((e) => e.name && !e.pinCode).map((e) => normalizeAreaName(e.name!));
  const known = lookups.length
    ? await db
        .select({ nameKey: localities.nameKey, name: localities.name, pinCode: localities.pinCode, lat: localities.lat, lng: localities.lng })
        .from(localities)
        .where(inArray(localities.nameKey, lookups))
    : [];
  const centres = await pinCentres(db, [...entries.map((e) => e.pinCode), ...known.map((k) => k.pinCode)].filter((p): p is string => !!p));

  const out: ServiceArea[] = [];
  const needPin: string[] = [];
  const tooFar: string[] = [];
  for (const e of entries) {
    let area: ServiceArea | null = null;
    let at: LatLng | null = null;
    if (e.pinCode) {
      if (!/^[1-9]\d{5}$/.test(e.pinCode)) {
        throw DomainError.badRequest(`“${e.pinCode}” is not a valid PIN`);
      }
      area = { name: e.name, pinCode: e.pinCode };
      at = centres.get(e.pinCode) ?? null;
    } else {
      const key = normalizeAreaName(e.name!);
      const options = known
        .filter((k) => k.nameKey === key)
        .map((k) => ({ ...k, at: toCoords(k.lat, k.lng) ?? centres.get(k.pinCode) ?? null }));
      if (options.length === 0) {
        needPin.push(e.name!);
        continue;
      }
      const pick =
        home && options.some((o) => o.at)
          ? [...options].filter((o) => o.at).sort((a, b) => haversineKm(home, a.at!) - haversineKm(home, b.at!))[0]!
          : options[0]!;
      area = { name: pick.name, pinCode: pick.pinCode };
      at = pick.at;
    }
    // Refuse PINs/areas we cannot place — skipping the distance check would let cooks list remote PINs.
    if (!at) {
      throw DomainError.badRequest(
        `PIN ${area.pinCode} isn’t in the area directory yet — ask HomeSamayal to add it, or pick a nearby listed area`,
      );
    }
    if (!home) {
      throw DomainError.badRequest(
        "Set your kitchen location (or a known kitchen PIN) before listing other served areas",
      );
    }
    if (haversineKm(home, at) > SERVICE_AREA_MAX_KM) {
      tooFar.push(area.name ?? area.pinCode);
      continue;
    }
    if (!out.some((o) => o.pinCode === area!.pinCode && normalizeAreaName(o.name ?? "") === normalizeAreaName(area!.name ?? ""))) {
      out.push(area);
    }
  }
  if (needPin.length) {
    throw DomainError.badRequest(
      `Add the PIN for: ${needPin.join(", ")} (for example “${needPin[0]} 600129”)`,
    );
  }
  if (tooFar.length) {
    throw DomainError.badRequest(
      `Served areas must be within ${SERVICE_AREA_MAX_KM} km of your kitchen: ${tooFar.join(", ")}`,
    );
  }
  return out;
}

async function cookBySlug(db: Db, slug: string) {
  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.slugHandle, slug),
  });
  if (!cook) throw DomainError.notFound("Kitchen not found");
  return cook;
}

function locationView(cook: {
  pinCode: string;
  areaName: string | null;
  lat: string | null;
  lng: string | null;
  serviceAreas: readonly ServiceArea[] | null;
}) {
  return {
    pinCode: cook.pinCode,
    areaName: cook.areaName ?? null,
    hasLocation: !!toCoords(cook.lat, cook.lng),
    serviceAreas: [...(cook.serviceAreas ?? [])],
  };
}

export async function getCookLocation(db: Db, slug: string) {
  return locationView(await cookBySlug(db, slug));
}

/**
 * Cook desk: kitchen GPS, area name and served areas (any subset).
 * LIVE kitchens' area names become searchable immediately.
 */
export async function updateCookLocation(
  db: Db,
  slug: string,
  input: { lat?: number | null; lng?: number | null; areaName?: string | null; serviceAreas?: string | null },
) {
  const cook = await cookBySlug(db, slug);
  if (input.serviceAreas?.trim()) {
    const { assertFeatureEnabled } = await import("./featureFlags.js");
    await assertFeatureEnabled(db, "cook_service_areas_enabled", "Listing other served areas isn't available yet");
  }
  const point = input.lat != null && input.lng != null ? { lat: input.lat, lng: input.lng } : null;
  if (point) await assertCookLocation(db, cook.pinCode, point);
  const lat = point ? point.lat.toFixed(7) : cook.lat;
  const lng = point ? point.lng.toFixed(7) : cook.lng;
  const areaName =
    input.areaName === undefined
      ? cook.areaName
      : input.areaName?.replace(/\s+/g, " ").trim().slice(0, AREA_NAME_MAX) || null;
  const serviceAreas =
    input.serviceAreas === undefined
      ? cook.serviceAreas
      : await resolveServiceAreas(db, input.serviceAreas ?? "", { pinCode: cook.pinCode, lat, lng });
  const [updated] = await db
    .update(cookProfiles)
    .set({ lat, lng, areaName, serviceAreas })
    .where(eq(cookProfiles.id, cook.id))
    .returning();
  if (updated!.onboardingStatus === "LIVE") await upsertCookLocality(db, updated!);
  return locationView(updated!);
}
