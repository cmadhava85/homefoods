import { expect, test } from "@playwright/test";
import { customerPaidDayOrder } from "./helpers";

const API = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:4000";

test.describe("change address before cut-off", () => {
  test("confirmed screen updates drop and shows WhatsApp kitchen link", async ({ page }) => {
    const { line1, publicId } = await customerPaidDayOrder(page);
    expect(publicId).toBeTruthy();

    await expect(page.getByRole("heading", { name: "Order confirmed" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByText(line1).first()).toBeVisible();

    const officeLine = `PW Office ${Date.now().toString().slice(-6)}`;
    const created = await page.request.post(`${API}/me/addresses`, {
      data: { label: "OFFICE", line1: officeLine, pinCode: "600119" },
    });
    expect(created.ok(), await created.text()).toBeTruthy();

    await page.getByRole("button", { name: "Change address" }).click();
    await expect(page.getByText("Deliver to a different saved address")).toBeVisible({
      timeout: 10_000,
    });

    const select = page.locator(".change-address-panel select");
    await expect(select).toBeVisible();
    const officeValue = await select.locator("option").evaluateAll((opts, needle) => {
      const hit = opts.find((o) => (o.textContent ?? "").includes(needle));
      return hit ? (hit as HTMLOptionElement).value : "";
    }, officeLine);
    expect(officeValue, `office address option for ${officeLine}`).toBeTruthy();
    await select.selectOption(officeValue);

    const patchOk = page.waitForResponse(
      (r) =>
        r.request().method() === "PATCH" &&
        /\/orders\/[^/]+\/address/.test(r.url()) &&
        r.status() === 200,
      { timeout: 20_000 },
    );
    await Promise.all([
      patchOk,
      page.getByRole("button", { name: "Update address" }).click(),
    ]);

    await expect(page.getByText(/Delivery address updated/i)).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.getByText(officeLine).first()).toBeVisible();
    await expect(
      page.getByRole("link", { name: /Message kitchen on WhatsApp/i }),
    ).toBeVisible();
  });
});
