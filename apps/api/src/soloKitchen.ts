import { DomainError } from "@localmeals/domain";

/**
 * Temporary single-kitchen launch overlay (API side).
 * Set SOLO_KITCHEN_SLUG to filter GET /kitchens and reject POST /cooks/apply.
 * Platform fee is admin-editable (seeds ₹0 on first boot in solo). Cook commission is
 * forced to 0% while solo is on (own-kitchen site — no platform cut). Delivery fee only
 * when Admin flag `self_delivery_fee_enabled` is on (cook flat_self_delivery_fee, seed CSK ₹25).
 * Unset solo env to restore multi-cook.
 */
export function soloKitchenSlug(): string | null {
  // Prefer API env; fall back to NEXT_PUBLIC so local monorepo stays in sync.
  const raw = (
    process.env.SOLO_KITCHEN_SLUG ??
    process.env.NEXT_PUBLIC_SOLO_KITCHEN_SLUG ??
    ""
  )
    .trim()
    .toLowerCase();
  if (!raw || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(raw)) return null;
  return raw;
}

export function isSoloKitchenMode(): boolean {
  return soloKitchenSlug() != null;
}

/** Block customer access to any kitchen that is not the solo launch kitchen. */
export function assertSoloKitchenSlug(slug: string): void {
  const solo = soloKitchenSlug();
  if (!solo) return;
  if (slug.trim().toLowerCase() !== solo) {
    throw DomainError.notFound("Kitchen not found");
  }
}
