/**
 * Multi-kitchen cart (flag `multi_kitchen_cart_enabled`): each kitchen keeps its own cart in this
 * browser, and each is checked out separately (own cut-off, payment, refunds and payout).
 */
import { ORDER_QTY_MAX, ORDER_QTY_MIN } from "@localmeals/domain";

export type StoredCartLine = {
  menuItemId: number;
  itemName: string;
  itemNameTa?: string | null;
  serviceDate: string;
  pricePaise: number;
  qty: number;
  spice: "NORMAL" | "LESS";
  mealType: "BREAKFAST" | "LUNCH" | "DINNER";
  mealLabel: string;
};

export type StoredCart = {
  slug: string;
  kitchenName: string;
  lines: StoredCartLine[];
  updatedAt: number;
};

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

const PREFIX = "lm_cart_v1:";
/** Carts older than this are dropped — menus, dates and prices will have moved on. */
const MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;

function browserStore(): Store | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

function safeRemove(store: Store, key: string) {
  try {
    store.removeItem(key);
  } catch {
    /* storage unavailable */
  }
}

function isLine(v: unknown): v is StoredCartLine {
  if (!v || typeof v !== "object") return false;
  const l = v as Record<string, unknown>;
  return (
    Number.isInteger(l.menuItemId) &&
    typeof l.itemName === "string" &&
    typeof l.serviceDate === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(l.serviceDate) &&
    Number.isInteger(l.pricePaise) &&
    Number.isInteger(l.qty) &&
    (l.qty as number) >= ORDER_QTY_MIN &&
    (l.qty as number) <= ORDER_QTY_MAX &&
    (l.spice === "NORMAL" || l.spice === "LESS") &&
    (l.mealType === "BREAKFAST" || l.mealType === "LUNCH" || l.mealType === "DINNER") &&
    typeof l.mealLabel === "string"
  );
}

export function loadKitchenCart(slug: string, store = browserStore(), now = Date.now()): StoredCart | null {
  if (!store) return null;
  try {
    const raw = store.getItem(PREFIX + slug);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredCart>;
    const lines = Array.isArray(parsed.lines) ? parsed.lines.filter(isLine) : [];
    if (!lines.length || typeof parsed.updatedAt !== "number" || now - parsed.updatedAt > MAX_AGE_MS) {
      safeRemove(store, PREFIX + slug);
      return null;
    }
    return { slug, kitchenName: String(parsed.kitchenName ?? slug), lines, updatedAt: parsed.updatedAt };
  } catch {
    safeRemove(store, PREFIX + slug);
    return null;
  }
}

export function saveKitchenCart(
  slug: string,
  kitchenName: string,
  lines: StoredCartLine[],
  store = browserStore(),
  now = Date.now(),
) {
  if (!store) return;
  const clean = lines.filter(isLine).map((l) => ({
    menuItemId: l.menuItemId,
    itemName: l.itemName,
    itemNameTa: l.itemNameTa ?? null,
    serviceDate: l.serviceDate,
    pricePaise: l.pricePaise,
    qty: l.qty,
    spice: l.spice,
    mealType: l.mealType,
    mealLabel: l.mealLabel,
  }));
  if (!clean.length) {
    safeRemove(store, PREFIX + slug);
    return;
  }
  try {
    store.setItem(PREFIX + slug, JSON.stringify({ kitchenName, lines: clean, updatedAt: now }));
  } catch {
    // Storage full or blocked (e.g. private browsing): the cart still works for this visit.
  }
}

export const cartLineKey = (l: Pick<StoredCartLine, "serviceDate" | "mealType" | "menuItemId">) =>
  `${l.serviceDate}|${l.mealType}|${l.menuItemId}`;

/** Change one dish's quantity (0 removes it; the last dish removes the kitchen's cart). */
export function setCartLineQty(
  slug: string,
  key: string,
  qty: number,
  store = browserStore(),
  now = Date.now(),
): StoredCart | null {
  const cart = loadKitchenCart(slug, store, now);
  if (!cart) return null;
  const next = Math.min(Math.max(Math.trunc(qty), 0), ORDER_QTY_MAX);
  const lines = cart.lines
    .map((l) => (cartLineKey(l) === key ? { ...l, qty: next } : l))
    .filter((l) => l.qty >= ORDER_QTY_MIN);
  saveKitchenCart(slug, cart.kitchenName, lines, store, now);
  return loadKitchenCart(slug, store, now);
}

export function clearKitchenCart(slug: string, store = browserStore()) {
  if (store) safeRemove(store, PREFIX + slug);
}

export function listKitchenCarts(store = browserStore(), now = Date.now()): StoredCart[] {
  if (!store) return [];
  const slugs: string[] = [];
  for (let i = 0; i < store.length; i += 1) {
    const key = store.key(i);
    if (key?.startsWith(PREFIX)) slugs.push(key.slice(PREFIX.length));
  }
  return slugs
    .map((slug) => loadKitchenCart(slug, store, now))
    .filter((c): c is StoredCart => c != null)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}
