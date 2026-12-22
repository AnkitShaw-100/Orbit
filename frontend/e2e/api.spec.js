import { test, expect } from "@playwright/test";

const API = process.env.E2E_API_URL ?? "http://localhost:8080";

// The order book endpoint is public, so it can be tested without an account.
test.describe("GET /api/markets/:symbol/depth", () => {
  test("returns a sorted, uncrossed book", async ({ request }) => {
    const response = await request.get(`${API}/api/markets/BTCUSDT/depth?limit=10`);
    expect(response.ok()).toBeTruthy();

    const book = await response.json();
    expect(book.symbol).toBe("BTCUSDT");
    expect(["Binance", "Bybit"]).toContain(book.source);
    expect(book.bids).toHaveLength(10);
    expect(book.asks).toHaveLength(10);

    // Best bid first, descending; best ask first, ascending.
    const bidPrices = book.bids.map((level) => level.price);
    const askPrices = book.asks.map((level) => level.price);
    expect(bidPrices).toEqual([...bidPrices].sort((a, b) => b - a));
    expect(askPrices).toEqual([...askPrices].sort((a, b) => a - b));

    // A crossed book would have matched. The best bid must sit below the best ask.
    expect(bidPrices[0]).toBeLessThan(askPrices[0]);

    for (const level of [...book.bids, ...book.asks]) {
      expect(level.price).toBeGreaterThan(0);
      expect(level.quantity).toBeGreaterThan(0);
    }
  });

  test("defaults to a full ladder without a limit", async ({ request }) => {
    const book = await (await request.get(`${API}/api/markets/ETHUSDT/depth`)).json();
    expect(book.bids.length).toBeGreaterThanOrEqual(10);
  });

  test("lower-case symbols are accepted", async ({ request }) => {
    const response = await request.get(`${API}/api/markets/btcusdt/depth?limit=5`);
    expect(response.ok()).toBeTruthy();
    expect((await response.json()).symbol).toBe("BTCUSDT");
  });

  test("rejects a market Orbit does not list", async ({ request }) => {
    const response = await request.get(`${API}/api/markets/NOTACOINUSDT/depth`);
    expect(response.status()).toBe(400);
  });

  for (const limit of [4, 21, "abc"]) {
    test(`rejects limit=${limit}`, async ({ request }) => {
      const response = await request.get(`${API}/api/markets/BTCUSDT/depth?limit=${limit}`);
      expect(response.status()).toBe(400);
    });
  }

  test("repeat requests are served from the shared cache", async ({ request }) => {
    await request.get(`${API}/api/markets/SOLUSDT/depth`); // warm
    const started = Date.now();
    const [a, b, c] = await Promise.all([
      request.get(`${API}/api/markets/SOLUSDT/depth`),
      request.get(`${API}/api/markets/SOLUSDT/depth`),
      request.get(`${API}/api/markets/SOLUSDT/depth`),
    ]);
    // All three agree, because they are the same cached snapshot.
    const [bookA, bookB, bookC] = await Promise.all([a.json(), b.json(), c.json()]);
    expect(bookB).toEqual(bookA);
    expect(bookC).toEqual(bookA);
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

test.describe("signed-in endpoints stay protected", () => {
  for (const path of ["/api/portfolio", "/api/analytics", "/api/wallet"]) {
    test(`${path} refuses an anonymous caller`, async ({ request }) => {
      const response = await request.get(`${API}${path}`);
      expect(response.status()).toBe(401);
    });
  }

  test("the removed /risk and /journal endpoints are gone", async ({ request }) => {
    for (const path of ["/api/risk", "/api/journal"]) {
      const response = await request.get(`${API}${path}`);
      expect(response.status()).toBe(404);
    }
  });
});
