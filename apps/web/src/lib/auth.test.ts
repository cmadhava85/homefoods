import { describe, expect, it, vi } from "vitest";
import { loginPath } from "./auth";

describe("loginPath", () => {
  it("keeps plain login links backward compatible", () => {
    expect(loginPath("CUSTOMER")).toBe("/login?role=customer");
  });

  it("enables account switching with a switch flag", () => {
    expect(loginPath("CUSTOMER", "/orders", true)).toBe("/login?role=customer&next=%2Forders&switch=1");
  });
});

describe("session storage when the browser blocks it", () => {
  it("never throws and keeps the app usable", async () => {
    const { clearSession, getStoredUser, getToken, setSession } = await import("./auth");
    const blocked = {};
    Object.defineProperty(blocked, "localStorage", {
      get() {
        throw new DOMException("The operation is insecure.", "SecurityError");
      },
    });
    vi.stubGlobal("window", blocked);
    try {
      expect(getToken()).toBeNull();
      expect(getStoredUser()).toBeNull();
      expect(() => setSession(null, { mobile: "+919800000000", role: "CUSTOMER", fullName: "A" })).not.toThrow();
      expect(() => clearSession()).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("fetchMe", () => {
  it("signs out only when the API rejects the session, not on a lost connection", async () => {
    const { fetchMe } = await import("./auth");
    const store = new Map<string, string>([["lm_user", JSON.stringify({ mobile: "+919800000000", role: "CUSTOMER", fullName: "A" })]]);
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    });
    try {
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
      expect((await fetchMe())?.mobile).toBe("+919800000000");
      expect(store.has("lm_user")).toBe(true);

      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('{"error":"Not signed in"}', { status: 401 })));
      expect(await fetchMe()).toBeNull();
      expect(store.has("lm_user")).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
