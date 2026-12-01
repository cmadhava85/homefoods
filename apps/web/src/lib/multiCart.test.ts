import { describe, expect, it } from "vitest";
import { clearKitchenCart, listKitchenCarts, loadKitchenCart, saveKitchenCart } from "./multiCart";

function memoryStore() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  };
}

const line = {
  menuItemId: 1,
  itemName: "Sambar Rice",
  serviceDate: "2026-12-02",
  pricePaise: 8000,
  qty: 1,
  spice: "NORMAL" as const,
  mealType: "LUNCH" as const,
  mealLabel: "Lunch",
};

describe("multi-kitchen cart storage", () => {
  it("keeps a separate cart per kitchen, newest first", () => {
    const store = memoryStore();
    saveKitchenCart("a", "Kitchen A", [line], store, 1_000);
    saveKitchenCart("b", "Kitchen B", [{ ...line, qty: 2 }], store, 2_000);
    expect(listKitchenCarts(store, 3_000).map((c) => [c.slug, c.lines[0].qty])).toEqual([
      ["b", 2],
      ["a", 1],
    ]);
    clearKitchenCart("b", store);
    expect(listKitchenCarts(store, 3_000).map((c) => c.slug)).toEqual(["a"]);
  });

  it("never throws when browser storage is full or blocked", () => {
    const blocked = {
      ...memoryStore(),
      setItem: () => {
        throw new DOMException("QuotaExceededError");
      },
      removeItem: () => {
        throw new DOMException("SecurityError");
      },
    };
    expect(() => saveKitchenCart("a", "Kitchen A", [line], blocked)).not.toThrow();
    expect(() => clearKitchenCart("a", blocked)).not.toThrow();
  });

  it("drops empty, stale or malformed carts", () => {
    const store = memoryStore();
    saveKitchenCart("a", "Kitchen A", [], store, 1_000);
    expect(store.length).toBe(0);
    saveKitchenCart("a", "Kitchen A", [line], store, 0);
    expect(loadKitchenCart("a", store, 4 * 24 * 60 * 60 * 1000)).toBeNull();
    store.setItem("lm_cart_v1:x", "{not json");
    expect(loadKitchenCart("x", store)).toBeNull();
    store.setItem("lm_cart_v1:y", JSON.stringify({ kitchenName: "Y", updatedAt: 1, lines: [{ itemName: 1 }] }));
    expect(loadKitchenCart("y", store, 2)).toBeNull();
  });
});
