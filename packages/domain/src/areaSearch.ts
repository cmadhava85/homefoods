import { haversineKm, type LatLng } from "./deliveryDistance.js";

/** Default radius for "kitchens near me" (matches the max cook-delivery band). */
export const NEARBY_KITCHEN_RADIUS_KM = 5;
export const NEARBY_KITCHEN_RADIUS_MAX_KM = 25;
/** Device location farther than this from every known area is "unknown area". */
export const NEAREST_AREA_MAX_KM = 10;
/** Cook-entered kitchen location must be this close to a known centre of their PIN. */
export const COOK_LOCATION_PIN_DRIFT_KM = 15;
export const AREA_NAME_MAX = 80;

const TAMIL_VOWELS: Record<string, string> = {
  "அ": "a", "ஆ": "a", "இ": "i", "ஈ": "i", "உ": "u", "ஊ": "u",
  "எ": "e", "ஏ": "e", "ஐ": "ai", "ஒ": "o", "ஓ": "o", "ஔ": "au",
};
const TAMIL_CONSONANTS: Record<string, string> = {
  "க": "k", "ங": "n", "ச": "s", "ஞ": "n", "ட": "t", "ண": "n", "த": "t", "ந": "n",
  "ப": "p", "ம": "m", "ய": "y", "ர": "r", "ல": "l", "வ": "v", "ழ": "l", "ள": "l",
  "ற": "r", "ன": "n", "ஜ": "s", "ஷ": "s", "ஸ": "s", "ஹ": "h",
};
const TAMIL_VOWEL_SIGNS: Record<string, string> = {
  "ா": "a", "ி": "i", "ீ": "i", "ு": "u", "ூ": "u", "ெ": "e", "ே": "e",
  "ை": "ai", "ொ": "o", "ோ": "o", "ௌ": "au", "ௗ": "", "்": "",
};

/** Tamil script → rough Latin spelling ("நன்மங்கலம்" → "nanmankalam"). Other text passes through. */
export function tamilToLatin(raw: string): string {
  let out = "";
  const chars = [...raw];
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    const cons = TAMIL_CONSONANTS[ch];
    if (cons !== undefined) {
      const sign = TAMIL_VOWEL_SIGNS[chars[i + 1] ?? ""];
      out += cons + (sign ?? "a");
      if (sign !== undefined) i++;
      continue;
    }
    out += TAMIL_VOWELS[ch] ?? TAMIL_VOWEL_SIGNS[ch] ?? ch;
  }
  return out;
}

/**
 * Sound-alike search key so Tamil script and English spellings meet:
 * "Nanmangalam" = "நன்மங்கலம்", "Velachery" = "Velacheri" = "வேளச்சேரி",
 * "Sholinganallur" = "சோழிங்கநல்லூர்". Output is [a-z0-9] only.
 */
export function normalizeAreaName(raw: string): string {
  return tamilToLatin(raw.normalize("NFC"))
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]/g, "")
    .replace(/ee/g, "i")
    .replace(/oo/g, "u")
    .replace(/h/g, "")
    .replace(/[cj]/g, "s")
    .replace(/z/g, "l")
    .replace(/[gq]/g, "k")
    .replace(/d/g, "t")
    .replace(/[bf]/g, "p")
    .replace(/w/g, "v")
    .replace(/x/g, "ks")
    .replace(/y(?![aeiou])/g, "i")
    .replace(/(.)\1+/g, "$1");
}

/**
 * India Post office name → customer-facing area name.
 * "KOVILAMBAKKAM B.O" → "Kovilambakkam", "Adyar (Chennai) S.O" → "Adyar".
 */
export function cleanPostOfficeName(raw: string): string {
  let name = raw
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\s*\b(?:[BSH]\.?\s?O|G\.?\s?P\.?\s?O|MDG|NSH|NDH)\.?$/i, "")
    .replace(/\s*\([^)]*\)\s*$/, "")
    .trim();
  if (name === name.toUpperCase()) {
    name = name.toLowerCase().replace(/(^|[\s\-./])([a-z])/g, (_, p: string, c: string) => p + c.toUpperCase());
  }
  return name.slice(0, AREA_NAME_MAX);
}

/** Rough India bounding box — rejects swapped / zeroed / garbage coordinates. */
export function isPlausibleIndiaLatLng(p: LatLng | null | undefined): p is LatLng {
  return !!p && p.lat >= 6 && p.lat <= 37.6 && p.lng >= 68 && p.lng <= 97.5;
}

/** Rank for area-name search: 0 exact, 1 prefix, 2 substring, null no match. */
export function areaMatchRank(nameKey: string, queryKey: string): 0 | 1 | 2 | null {
  if (!queryKey) return null;
  if (nameKey === queryKey) return 0;
  if (nameKey.startsWith(queryKey)) return 1;
  if (nameKey.includes(queryKey)) return 2;
  return null;
}

/** Closest candidate within `maxKm`, or null. */
export function nearestWithin<T extends LatLng>(
  point: LatLng,
  candidates: readonly T[],
  maxKm: number,
): (T & { distanceKm: number }) | null {
  let best: (T & { distanceKm: number }) | null = null;
  for (const c of candidates) {
    const distanceKm = haversineKm(point, c);
    if (distanceKm <= maxKm && (!best || distanceKm < best.distanceKm)) {
      best = { ...c, distanceKm };
    }
  }
  return best;
}

/** Clamp a client-supplied search radius. */
export function clampSearchRadiusKm(raw: number | null | undefined): number {
  if (raw == null || !Number.isFinite(raw) || raw <= 0) return NEARBY_KITCHEN_RADIUS_KM;
  return Math.min(raw, NEARBY_KITCHEN_RADIUS_MAX_KM);
}

export type PostOfficeRecord = {
  officeName: string;
  pinCode: string;
  district?: string | null;
  state?: string | null;
  lat?: string | number | null;
  lng?: string | number | null;
};

export type LocalityRow = {
  name: string;
  nameKey: string;
  pinCode: string;
  district: string | null;
  state: string | null;
  lat: number | null;
  lng: number | null;
};

/** Office coordinates farther than this from their PIN's median are treated as bad data. */
const PIN_OUTLIER_KM = 30;

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

function titleCase(raw: string | null | undefined): string | null {
  const s = raw?.replace(/\s+/g, " ").trim();
  if (!s || s.toUpperCase() === "NA") return null;
  return s === s.toUpperCase()
    ? s.toLowerCase().replace(/(^|[\s\-./])([a-z])/g, (_, p: string, c: string) => p + c.toUpperCase())
    : s;
}

/**
 * India Post directory rows → deduplicated locality rows.
 * Missing / implausible / outlier office coordinates fall back to the PIN's median centre.
 */
export function buildLocalityRows(records: readonly PostOfficeRecord[]): LocalityRow[] {
  const parsed = records.flatMap((r) => {
    const pinCode = String(r.pinCode ?? "").trim();
    const name = cleanPostOfficeName(String(r.officeName ?? ""));
    const nameKey = normalizeAreaName(name);
    if (!/^[1-9]\d{5}$/.test(pinCode) || nameKey.length < 2) return [];
    const lat = Number(r.lat);
    const lng = Number(r.lng);
    const coords = { lat, lng };
    return [{
      name,
      nameKey,
      pinCode,
      district: titleCase(r.district),
      state: titleCase(r.state),
      coords: Number.isFinite(lat) && Number.isFinite(lng) && isPlausibleIndiaLatLng(coords) ? coords : null,
    }];
  });

  const byPin = new Map<string, LatLng[]>();
  for (const p of parsed) {
    if (!p.coords) continue;
    const list = byPin.get(p.pinCode) ?? [];
    list.push(p.coords);
    byPin.set(p.pinCode, list);
  }
  const centres = new Map<string, LatLng>();
  for (const [pin, pts] of byPin) {
    centres.set(pin, { lat: median(pts.map((p) => p.lat)), lng: median(pts.map((p) => p.lng)) });
  }

  const out = new Map<string, LocalityRow>();
  for (const p of parsed) {
    const centre = centres.get(p.pinCode) ?? null;
    let c = p.coords;
    if (!c || (centre && haversineKm(c, centre) > PIN_OUTLIER_KM)) c = centre;
    const key = `${p.nameKey}|${p.pinCode}`;
    if (out.has(key)) continue;
    out.set(key, {
      name: p.name,
      nameKey: p.nameKey,
      pinCode: p.pinCode,
      district: p.district,
      state: p.state,
      lat: c ? Number(c.lat.toFixed(7)) : null,
      lng: c ? Number(c.lng.toFixed(7)) : null,
    });
  }
  return [...out.values()];
}

/** Max extra areas a cook can list as served. */
export const SERVICE_AREAS_MAX = 15;
/** Served areas must be within this distance of the kitchen (keeps listings local). */
export const SERVICE_AREA_MAX_KM = 15;
export const SERVICE_AREAS_INPUT_MAX = 600;

export type ServiceAreaEntry = { name: string | null; pinCode: string | null };
export type ServiceArea = { name: string | null; pinCode: string };

/**
 * "Nanmangalam 600129, Medavakkam, 600100" → [{Nanmangalam,600129},{Medavakkam,null},{null,600100}].
 * Separators: comma, semicolon, newline. Duplicates and blanks are dropped.
 */
export function parseServiceAreaInput(raw: string): ServiceAreaEntry[] {
  const out: ServiceAreaEntry[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(/[,;\n]+/)) {
    const pin = part.match(/(?<!\d)\d{6}(?!\d)/)?.[0] ?? null;
    const name =
      part
        .replace(/(?<!\d)\d{6}(?!\d)/, " ")
        .replace(/[()\-–—:]+/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, AREA_NAME_MAX) || null;
    if (!pin && (!name || name.replace(/[^\p{L}\p{M}\p{N}]/gu, "").length < 2)) continue;
    const key = `${name ? normalizeAreaName(name) : ""}|${pin ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name, pinCode: pin });
  }
  return out;
}

/** Back to the editable text form: "Nanmangalam (600129), Medavakkam (600100)". */
export function formatServiceAreas(areas: readonly ServiceArea[]): string {
  return areas.map((a) => (a.name ? `${a.name} (${a.pinCode})` : a.pinCode)).join(", ");
}

/** Does this kitchen list `pinCode` among its served areas? */
export function servesPin(serviceAreas: readonly ServiceArea[] | null | undefined, pinCode: string): boolean {
  return !!serviceAreas?.some((a) => a.pinCode === pinCode);
}
