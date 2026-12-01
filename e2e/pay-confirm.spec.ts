import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import {
  CSK,
  completeMockPay,
  loginCustomer,
  placeDayOrder,
  saveCheckoutAddress,
  uniqueMobile,
} from "./helpers";

function addTestCredit(mobile: string, amountPaise: number, key: string) {
  execFileSync(
    "psql",
    [
      process.env.DATABASE_URL ?? "postgres://localmeals:localmeals@127.0.0.1:5432/localmeals",
      "-v",
      "ON_ERROR_STOP=1",
      "-v",
      `mobile=${mobile}`,
      "-v",
      `amount=${amountPaise}`,
      "-v",
      `key=${key}`,
    ],
    {
      input:
        "INSERT INTO customer_credits (customer_mobile, amount_paise, reason, idempotency_key) " +
        "VALUES (:'mobile', :'amount'::integer, 'E2E_TEST', :'key');",
      stdio: "pipe",
    },
  );
}

function countOrders(mobile: string): number {
  const out = execFileSync(
    "psql",
    [
      process.env.DATABASE_URL ?? "postgres://localmeals:localmeals@127.0.0.1:5432/localmeals",
      "-v",
      "ON_ERROR_STOP=1",
      "-v",
      `mobile=${mobile}`,
      "-tA",
    ],
    { input: "SELECT count(*) FROM orders WHERE customer_mobile = :'mobile';", stdio: "pipe" },
  );
  return Number(String(out).trim());
}

test.describe("mock pay → confirmed", () => {
  test("day order pays with mock UPI and lands on confirmed", async ({ page }) => {
    const mobile = uniqueMobile();
    await loginCustomer(page, mobile);
    await expect(page).toHaveURL(new RegExp(`/kitchen/${CSK}`), { timeout: 20_000 });
    await saveCheckoutAddress(page);
    await placeDayOrder(page);

    await expect(page.getByRole("heading", { name: "Pay", exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await completeMockPay(page);

    await expect(page.getByRole("heading", { name: "Order confirmed" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText(/From /i).first()).toBeVisible();
  });

  test("waits for the server price and can retry it before paying", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await loginCustomer(page, uniqueMobile());
    await saveCheckoutAddress(page);

    let releaseQuote!: () => void;
    const quoteGate = new Promise<void>((resolve) => {
      releaseQuote = resolve;
    });
    await page.route("**/orders/quote", async (route) => {
      await quoteGate;
      await route.fulfill({ status: 503, json: { error: "Price service unavailable" } });
    });

    const quoteRequest = page.waitForRequest("**/orders/quote");
    await page.getByRole("button", { name: /^Add:/ }).first().click();
    await page.getByRole("button", { name: "Order this day only" }).first().click();
    await quoteRequest;
    const dialog = page.getByRole("dialog", { name: "Check your order" });
    try {
      await expect(dialog.getByRole("button", { name: "Checking the latest price…" })).toBeDisabled();
    } finally {
      releaseQuote();
    }

    await expect(dialog.getByRole("alert")).toContainText("Price service unavailable");
    await expect(dialog.getByRole("button", { name: "Price unavailable" })).toBeDisabled();
    await page.unroute("**/orders/quote");
    const quoteResponse = page.waitForResponse("**/orders/quote");
    await dialog.getByRole("button", { name: "Try again" }).click();
    const quote = await (await quoteResponse).json();

    const orderRequest = page.waitForRequest(
      (request) => request.method() === "POST" && /\/orders$/.test(request.url()),
    );
    await dialog.getByRole("button", { name: /Confirm & pay/ }).click();
    expect((await orderRequest).postDataJSON()).toMatchObject({
      useCredit: false,
      expectedCreditPaise: 0,
      expectedChargePaise: quote.chargePaise,
    });
    await expect(page).toHaveURL(/\/pay\//, { timeout: 25_000 });
  });

  test("shows the server-quoted credit and charges exactly the confirmed amount", async ({ page }) => {
    const mobile = uniqueMobile();
    await loginCustomer(page, mobile);
    await saveCheckoutAddress(page);
    addTestCredit(mobile, 250, `e2e_initial_${mobile}`);

    await page.getByRole("button", { name: "Order this day only" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Check your order" });
    await expect(dialog.getByRole("checkbox", { name: "Use my credit (₹2.50 available)" })).toBeChecked();
    await expect(dialog.getByText("−₹2.50")).toBeVisible();
    const expectedTotal = await dialog.locator(".confirm-pay-total dd").innerText();
    addTestCredit(mobile, 250, `e2e_extra_${mobile}`);

    const orderRequest = page.waitForRequest(
      (request) => request.method() === "POST" && /\/orders$/.test(request.url()),
    );
    await dialog.getByRole("button", { name: /Confirm & pay/ }).click();
    expect((await orderRequest).postDataJSON()).toMatchObject({
      useCredit: true,
      expectedCreditPaise: 250,
    });
    await expect(page).toHaveURL(/\/pay\//, { timeout: 25_000 });
    await expect(page.locator(".pay-amount")).toHaveText(expectedTotal);
    await expect(page.getByText("−₹2.50")).toBeVisible();
    await completeMockPay(page);
    await expect(page.getByText("−₹2.50")).toBeVisible();
  });

  test("re-quotes in place when credit was spent after the review", async ({ page }) => {
    const mobile = uniqueMobile();
    await loginCustomer(page, mobile);
    await saveCheckoutAddress(page);
    addTestCredit(mobile, 250, `e2e_initial_${mobile}`);

    await page.getByRole("button", { name: "Order this day only" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Check your order" });
    await expect(dialog.getByRole("checkbox", { name: "Use my credit (₹2.50 available)" })).toBeChecked();
    addTestCredit(mobile, -100, `e2e_spent_${mobile}`);

    const response = page.waitForResponse(
      (res) => res.request().method() === "POST" && /\/orders$/.test(res.url()),
    );
    await dialog.getByRole("button", { name: /Confirm & pay/ }).click();
    expect((await response).status()).toBe(409);
    await expect(dialog.getByRole("alert").filter({ hasText: /credit.*changed/i })).toBeVisible();
    await expect(dialog.getByRole("checkbox", { name: "Use my credit (₹1.50 available)" })).toBeChecked();
    await expect(dialog.getByText("−₹1.50")).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/kitchen/${CSK}`));

    await dialog.getByRole("button", { name: /Confirm & pay/ }).click();
    await expect(page).toHaveURL(/\/pay\//, { timeout: 25_000 });
    await completeMockPay(page);
  });

  test("does not apply credit that appears after a zero-credit review", async ({ page }) => {
    const mobile = uniqueMobile();
    await loginCustomer(page, mobile);
    await saveCheckoutAddress(page);

    await page.getByRole("button", { name: "Order this day only" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Check your order" });
    const confirm = dialog.getByRole("button", { name: /Confirm & pay/ });
    await expect(confirm).toBeEnabled();
    await expect(dialog.getByRole("checkbox")).toHaveCount(0);
    addTestCredit(mobile, 250, `e2e_new_balance_${mobile}`);
    const orderRequest = page.waitForRequest(
      (request) => request.method() === "POST" && /\/orders$/.test(request.url()),
    );
    const orderResponse = page.waitForResponse(
      (response) => response.request().method() === "POST" && /\/orders$/.test(response.url()),
    );
    await confirm.click();
    expect((await orderRequest).postDataJSON()).toMatchObject({
      useCredit: false,
      expectedCreditPaise: 0,
    });
    await expect((await orderResponse).json()).resolves.toMatchObject({ creditAppliedPaise: 0 });
    await expect(page).toHaveURL(/\/pay\//, { timeout: 25_000 });
  });

  test("does not use credit when the customer opts out", async ({ page }) => {
    const mobile = uniqueMobile();
    await loginCustomer(page, mobile);
    await saveCheckoutAddress(page);
    addTestCredit(mobile, 250, `e2e_opt_out_${mobile}`);

    await page.getByRole("button", { name: "Order this day only" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Check your order" });
    const checkbox = dialog.getByRole("checkbox", { name: "Use my credit (₹2.50 available)" });
    await expect(checkbox).toBeChecked();
    const requote = page.waitForResponse("**/orders/quote");
    await checkbox.uncheck();
    await requote;
    await expect(dialog.getByText("−₹2.50")).toHaveCount(0);
    const orderRequest = page.waitForRequest(
      (request) => request.method() === "POST" && /\/orders$/.test(request.url()),
    );
    const orderResponse = page.waitForResponse(
      (response) => response.request().method() === "POST" && /\/orders$/.test(response.url()),
    );
    await dialog.getByRole("button", { name: /Confirm & pay/ }).click();
    expect((await orderRequest).postDataJSON()).toMatchObject({
      useCredit: false,
      expectedCreditPaise: 0,
    });
    await expect((await orderResponse).json()).resolves.toMatchObject({ creditAppliedPaise: 0 });
    await expect(page).toHaveURL(/\/pay\//, { timeout: 25_000 });
  });

  test("a dropped connection keeps the dialog, and the retry does not create a second order", async ({ page }) => {
    const mobile = uniqueMobile();
    await loginCustomer(page, mobile);
    await saveCheckoutAddress(page);

    const keys: string[] = [];
    let dropNext = true;
    await page.route("**/orders", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      keys.push(route.request().headers()["idempotency-key"] ?? "");
      if (dropNext) {
        dropNext = false;
        await route.fetch(); // the server creates the order…
        return route.abort("connectionreset"); // …but the browser never hears back
      }
      return route.continue();
    });

    await page.getByRole("button", { name: "Order this day only" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Check your order" });
    await dialog.getByRole("button", { name: /Confirm & pay/ }).click();
    await expect(dialog.getByRole("alert")).toContainText("won’t be charged twice");
    expect(countOrders(mobile)).toBe(1);

    await dialog.getByRole("button", { name: /Confirm & pay/ }).click();
    await expect(page).toHaveURL(/\/pay\//, { timeout: 25_000 });
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect(countOrders(mobile)).toBe(1);
  });

  test("a gateway error page shows a friendly message, not a parse error", async ({ page }) => {
    await loginCustomer(page, uniqueMobile());
    await saveCheckoutAddress(page);
    await page.route("**/orders/quote", (route) =>
      route.fulfill({ status: 502, contentType: "text/html", body: "<html><body>502 Bad Gateway</body></html>" }),
    );
    await page.getByRole("button", { name: "Order this day only" }).first().click();
    const alert = page.getByRole("dialog", { name: "Check your order" }).getByRole("alert");
    await expect(alert).toContainText("Couldn’t get the latest price");
    await expect(alert).not.toContainText("Unexpected token");
  });
});
