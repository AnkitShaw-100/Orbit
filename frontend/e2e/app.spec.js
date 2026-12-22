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

// Base UI's tooltip popup carries no `tooltip` role, so find it by its slot.
const tip = (page, text) => page.locator('[data-slot="tooltip-content"]', { hasText: text });

test.describe("defaults and hints", () => {
  test("the sidebar starts collapsed until the user opens it", async ({ page }) => {
    // Registered after the fixture's script, so this clears the saved choice.
    await page.addInitScript(() => {
      if (!window.sessionStorage.getItem("e2e:fresh")) {
        window.sessionStorage.setItem("e2e:fresh", "1");
        window.localStorage.removeItem("orbit:sidebar");
      }
    });
    await page.goto("/dashboard");

    const aside = page.getByRole("complementary");
    await expect.poll(async () => (await aside.boundingBox()).width).toBeLessThan(100);

    await page.getByRole("button", { name: "Expand sidebar" }).click();
    await expect.poll(async () => (await aside.boundingBox()).width).toBeGreaterThan(200);
  });

  test("a collapsed sidebar names its icons on hover", async ({ page }) => {
    await page.addInitScript(() => {
      if (!window.sessionStorage.getItem("e2e:fresh")) {
        window.sessionStorage.setItem("e2e:fresh", "1");
        window.localStorage.removeItem("orbit:sidebar");
      }
    });
    await page.goto("/dashboard");
    await page.getByRole("link", { name: "Trade" }).hover();
    await expect(tip(page, "Trade")).toBeVisible();
  });

  test("the chart's tools and the book toggle show a label on hover", async ({ page }) => {
    await page.goto("/trade?symbol=BTCUSDT");

    await page.getByRole("button", { name: "Trend line" }).hover();
    await expect(tip(page, "Trend line")).toBeVisible();

    await page.getByRole("button", { name: "Hide order book" }).first().hover();
    await expect(tip(page, "Hide order book")).toBeVisible();

    await page.getByRole("button", { name: "Clear all drawings" }).hover();
    await expect(tip(page, "Clear all")).toBeVisible();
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

  test("the order book collapses, gives its width to the chart, and stays collapsed", async ({ page }) => {
    const book = page.locator("section", { hasText: "Order book" }).first();
    const chart = page.locator("section", { hasText: "BTC" }).first();
    await expect(book.getByText(/Spread/)).toBeVisible({ timeout: 15_000 });

    const before = (await chart.boundingBox()).width;
    await page.getByRole("button", { name: "Hide order book" }).first().click();

    await expect(page.getByRole("button", { name: /limit order at/i })).toHaveCount(0);
    await expect.poll(async () => (await chart.boundingBox()).width).toBeGreaterThan(before + 150);

    // The ticket is still on the page, beside the chart.
    await expect(page.getByText("Place order")).toBeVisible();

    await page.reload();
    await expect(page.getByRole("button", { name: "Show order book" })).toBeVisible();
    await expect(page.getByRole("button", { name: /limit order at/i })).toHaveCount(0);

    // And it comes back.
    await page.getByRole("button", { name: "Show order book" }).click();
    await expect(page.getByText(/Spread/)).toBeVisible({ timeout: 15_000 });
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
