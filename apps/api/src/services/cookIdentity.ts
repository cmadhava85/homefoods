import { eq } from "drizzle-orm";
import { cookProfiles, type Db } from "@localmeals/db";
import { DomainError } from "@localmeals/domain";
import { publicCookDto } from "./orders.js";

const BIO_MAX = 400;
const TAG_MAX = 40;
const TAG_COUNT_MAX = 5;

function normalizeTags(raw: string[] | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of raw) {
    const clean = t.trim().replace(/\s+/g, " ").slice(0, TAG_MAX);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= TAG_COUNT_MAX) break;
  }
  return out;
}

export async function getCookIdentity(db: Db, slug: string) {
  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.slugHandle, slug),
  });
  if (!cook) throw new Error(`Kitchen "${slug}" not found`);
  return {
    cook: publicCookDto(cook),
    photoUrl: cook.photoUrl ?? null,
    bio: cook.bio ?? null,
    cuisineTags: cook.cuisineTags ?? [],
  };
}

export async function updateCookIdentity(
  db: Db,
  slug: string,
  body: { bio?: string | null; cuisineTags?: string[]; photoUrl?: string | null },
) {
  const { assertFeatureEnabled } = await import("./featureFlags.js");
  await assertFeatureEnabled(
    db,
    "cook_identity_enabled",
    "Kitchen identity edits are temporarily paused",
  );
  const cook = await db.query.cookProfiles.findFirst({
    where: (t, { eq: e }) => e(t.slugHandle, slug),
  });
  if (!cook) throw new Error(`Kitchen "${slug}" not found`);

  const patch: {
    bio?: string | null;
    cuisineTags?: string[];
    photoUrl?: string | null;
  } = {};

  if ("bio" in body) {
    const bio = body.bio == null ? null : String(body.bio).trim().slice(0, BIO_MAX);
    patch.bio = bio || null;
  }
  if ("cuisineTags" in body) {
    patch.cuisineTags = normalizeTags(body.cuisineTags);
  }
  if ("photoUrl" in body) {
    const url = body.photoUrl == null ? null : String(body.photoUrl).trim();
    if (url && !url.startsWith("/uploads/cook-") && !/^https?:\/\//.test(url)) {
      throw new DomainError("Cook photo must be an uploaded cook image", 400, "invalid_cook_photo");
    }
    patch.photoUrl = url || null;
  }

  if (!Object.keys(patch).length) {
    return { cook: publicCookDto(cook) };
  }

  const [updated] = await db
    .update(cookProfiles)
    .set(patch)
    .where(eq(cookProfiles.id, cook.id))
    .returning();
  return { cook: publicCookDto(updated ?? cook) };
}
