import { test, expect } from "./support";

test.describe("sidebar", () => {
  test("lists the live sections and none of the removed ones", async ({ page }) => {
    await page.goto("/dashboard");
    const nav = page.getByRole("complementary");

    for (const name of ["Dashboard", "Markets", "Trade", "Performance", "Transactions"]) {
      await expect(nav.getByRole("link", { name })).toBeVisible();
    }
    await expect(nav.getByRole("link", { name: "Risk" })).toHaveCount(0);
  });

  test("collapses to icons and remembers it across a reload", async ({ page }) => {
    await page.goto("/dashboard");
    const aside = page.getByRole("complementary");

    const open = (await aside.boundingBox()).width;
    await page.getByRole("button", { name: /collapse|expand|sidebar/i }).first().click();
    await expect.poll(async () => (await aside.boundingBox()).width).toBeLessThan(open - 100);

    await page.reload();
    await expect.poll(async () => (await aside.boundingBox()).width).toBeLessThan(open - 100);
  });
});

test.describe("trade page", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/trade?symbol=BTCUSDT");
  });

  test("shows the order book with both sides and a spread", async ({ page }) => {
    const book = page.locator("section", { hasText: "Order book" }).first();
    await expect(book).toBeVisible();

    // 10 ask rows + 10 bid rows, each a button.
    await expect(book.getByRole("button", { name: /limit order at/i })).toHaveCount(20, {
      timeout: 15_000,
    });
    await expect(book.getByText(/Spread/)).toBeVisible();
    await expect(book.getByText(/Bids \d+%/)).toBeVisible();
  });

  test("the Depth tab draws the cumulative chart", async ({ page }) => {
    const book = page.locator("section", { hasText: "Order book" }).first();
    await expect(book.getByText(/Spread/)).toBeVisible({ timeout: 15_000 });

    await book.getByRole("radio", { name: "Depth" }).click();
    await expect(book.getByRole("img", { name: "Cumulative market depth" })).toBeVisible();
  });

  test("clicking a level makes it a limit order at that price", async ({ page }) => {
    const book = page.locator("section", { hasText: "Order book" }).first();
    const rows = book.getByRole("button", { name: /limit order at/i });
    await expect(rows).toHaveCount(20, { timeout: 15_000 });

    const priceText = (await rows.nth(5).locator("span").nth(1).innerText()).replace(/,/g, "");
    await rows.nth(5).click();

    await expect(page.getByLabel(/limit price/i)).toHaveValue(priceText);
  });

  test("the ticket no longer carries the order-description box", async ({ page }) => {
    await expect(page.getByText("Market order — fills immediately")).toHaveCount(0);
    await expect(page.getByText(/Short proceeds aren't credited/)).toHaveCount(0);
  });
});

test.describe("performance page", () => {
  test("renders analytics and has no journal", async ({ page }) => {
    await page.goto("/performance");
    await expect(page.getByRole("heading", { name: "Performance" })).toBeVisible();
    await expect(page.getByText("Realized P&L").first()).toBeVisible();
    await expect(page.getByText("Trading journal")).toHaveCount(0);
  });
});
