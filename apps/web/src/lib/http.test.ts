import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch, errorText, isNetworkError, isNetworkFailure, readJson } from "./http";

describe("readJson", () => {
  it("returns the object for JSON bodies", async () => {
    expect(await readJson(new Response('{"error":"Sold out"}', { status: 409 }))).toEqual({ error: "Sold out" });
  });

  it("returns {} for HTML error pages, empty bodies and non-object JSON", async () => {
    expect(await readJson(new Response("<html>502 Bad Gateway</html>", { status: 502 }))).toEqual({});
    expect(await readJson(new Response("", { status: 504 }))).toEqual({});
    expect(await readJson(new Response("[1,2]"))).toEqual({});
  });
});

describe("errorText / isNetworkError", () => {
  it("prefers the server message and falls back otherwise", () => {
    expect(errorText({ error: "Kitchen closed" }, "fallback")).toBe("Kitchen closed");
    expect(errorText({ error: "  " }, "fallback")).toBe("fallback");
    expect(errorText({}, "fallback")).toBe("fallback");
    expect(errorText({ error: "Something went wrong", unreadable: true }, "Couldn’t get the price")).toBe(
      "Couldn’t get the price",
    );
  });

  it("treats fetch's TypeError as a network failure", () => {
    expect(isNetworkError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isNetworkError(new Error("Sold out"))).toBe(false);
  });
});

describe("apiFetch", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("turns a lost connection into a 503 with a translated message", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    const res = await apiFetch("/orders");
    expect(res.status).toBe(503);
    const json = await readJson(res);
    expect(isNetworkFailure(json)).toBe(true);
    expect(typeof json.error).toBe("string");
  });

  it("reads an HTML error page as a generic error instead of throwing", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("<html>502</html>", { status: 502 })));
    const json = await (await apiFetch("/orders")).json();
    expect(typeof json.error).toBe("string");
    expect(json.error).not.toContain("Unexpected token");
  });

  it("reads an empty success body as {} and still rejects aborts", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 200 })));
    expect(await (await apiFetch("/x")).json()).toEqual({});
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new DOMException("aborted", "AbortError")));
    await expect(apiFetch("/x")).rejects.toThrow();
  });
});
