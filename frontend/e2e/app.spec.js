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

    // Both sides render as buttons. How many are visible depends on the chart's
    // height, so assert there are plenty rather than an exact count.
    const rows = book.getByRole("button", { name: /limit order at/i });
    await expect.poll(() => rows.count(), { timeout: 15_000 }).toBeGreaterThanOrEqual(16);
    await expect(book.getByText(/Spread/)).toBeVisible();
    await expect(book.getByText(/Bids \d+%/)).toBeVisible();
    // Says where the book comes from, in the header.
    await expect(book.getByTitle(/Live order book from (Binance|Bybit)/)).toBeVisible();
  });

  test("clicking a level makes it a limit order at that price", async ({ page }) => {
    const book = page.locator("section", { hasText: "Order book" }).first();
    const rows = book.getByRole("button", { name: /limit order at/i });
    await expect.poll(() => rows.count(), { timeout: 15_000 }).toBeGreaterThanOrEqual(16);

    // Rows run asks (far to near) then bids (near to far), 14 a side, so index
    // 13 is the best ask: always on screen, right beside the spread.
    const priceText = (await rows.nth(13).locator("span").nth(1).innerText()).replace(/,/g, "");
    await rows.nth(13).click();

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
