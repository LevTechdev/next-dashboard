import { test, expect } from "@playwright/test";
import { loginAs, FETCH_GATED } from "./helpers";

/**
 * Order invoice PDF + durable email action.
 *
 * Pins the contract the billing UI relies on: the invoice endpoint serves a
 * real PDF (content-type application/pdf, %PDF signature), and the email
 * action queues the same PDF through the durable outbox rather than trying to
 * send inline.
 */
test.describe("Invoice PDF and email delivery", () => {
  test("downloads the order invoice as application/pdf and queues an email", async ({ page }) => {
    test.slow();
    await loginAs(page);
    await page.goto("/en/orders");
    await page.waitForURL("**/en/orders**");

    const firstOrder = page.locator('a[href*="/orders/"]').first();
    await expect(firstOrder).toBeVisible(FETCH_GATED);
    const href = await firstOrder.getAttribute("href");
    const orderId = href?.match(/\/orders\/([^/?#]+)/)?.[1];
    expect(orderId, "orders list links to a real order detail page").toBeTruthy();

    const api = page.context().request;
    const pdf = await api.get(`/api/orders/${orderId}/invoice?currency=USD&format=pdf`, {
      timeout: 45_000,
    });
    expect(pdf.status()).toBe(200);
    expect(pdf.headers()["content-type"]).toContain("application/pdf");
    const bytes = await pdf.body();
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");

    await page.goto(`/en/orders/${orderId}`);
    const emailButton = page.getByRole("button", { name: /Email invoice/i });
    await expect(emailButton).toBeVisible(FETCH_GATED);
    await emailButton.click();
    await expect(page.getByText("Invoice queued for email")).toBeVisible(FETCH_GATED);
  });
});
