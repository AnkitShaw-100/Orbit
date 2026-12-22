import { test as base, expect } from "@playwright/test";

/**
 * A signed-in browser without a real account.
 *
 * Supabase's client trusts a stored, unexpired session and only talks to the
 * network to refresh it, so seeding localStorage is enough to get past the
 * login wall. Orbit's private endpoints would then refuse the fake token, so
 * they are answered here with fixed data instead. Market data — prices, the
 * order book, candles — is NOT mocked: those are public and the point is to
 * see them render for real.
 *
 * That makes these tests deterministic and keeps them off the production
 * database. Tests that need a genuine Supabase login live in live.spec.js.
 */
const PROJECT_REF = "pspxrddaizfvkmlpxbrj";

const PORTFOLIO = {
  cash: "100000.00",
  positionsValue: "0.00",
  longValue: "0.00",
  totalValue: "100000.00",
  unrealizedPnl: "0.00",
  startingCash: "100000.00",
  totalReturnPct: "0.00",
  shortNotional: "0.00",
  shortCapacity: "100000.00",
  marginRatio: null,
  atRisk: false,
  holdings: [],
};

const ANALYTICS = {
  totalFills: 4,
  closedTrades: 2,
  wins: 1,
  losses: 1,
  winRate: "50.0",
  totalRealizedPnl: "250.00",
  grossProfit: "400.00",
  grossLoss: "150.00",
  avgWin: "400.00",
  avgLoss: "150.00",
  profitFactor: "2.67",
  bestTrade: { symbol: "BTCUSDT", pnl: "400.00", at: "2026-12-01T10:00:00Z" },
  worstTrade: { symbol: "ETHUSDT", pnl: "-150.00", at: "2026-12-02T10:00:00Z" },
  startingCash: "100000.00",
  curve: [
    { at: "2026-12-01T10:00:00Z", cumRealized: "400.00", balance: "100400.00" },
    { at: "2026-12-02T10:00:00Z", cumRealized: "250.00", balance: "100250.00" },
  ],
  bySymbol: [
    { symbol: "BTCUSDT", realizedPnl: "400.00", trades: 1, winRate: "100.0" },
    { symbol: "ETHUSDT", realizedPnl: "-150.00", trades: 1, winRate: "0.0" },
  ],
};

const json = (body) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });

export const test = base.extend({
  page: async ({ page }, use) => {
    const now = Math.floor(Date.now() / 1000);
    const user = {
      id: "00000000-0000-4000-8000-000000000001",
      aud: "authenticated",
      role: "authenticated",
      email: "e2e@example.com",
      app_metadata: {},
      user_metadata: { name: "E2E" },
      created_at: "2026-01-01T00:00:00Z",
    };
    const session = {
      access_token: "e2e-fake-token",
      refresh_token: "e2e-fake-refresh",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: now + 3600,
      user,
    };

    await page.addInitScript(
      ([key, value]) => {
        window.localStorage.setItem(key, value);
        // Start each test with the sidebar open — but only on the first load,
        // or a reload would wipe the very preference a test is checking.
        if (!window.sessionStorage.getItem("e2e:started")) {
          window.sessionStorage.setItem("e2e:started", "1");
          window.localStorage.setItem("orbit:sidebar", "open");
        }
      },
      [`sb-${PROJECT_REF}-auth-token`, JSON.stringify(session)],
    );

    await page.route("**/api/me", (route) =>
      route.fulfill(
        json({
          user: { id: user.id, name: "E2E", email: user.email, createdAt: user.created_at },
          wallet: { balance: "100000.00", startingCash: "100000.00" },
        }),
      ),
    );
    await page.route("**/api/wallet", (route) =>
      route.fulfill(json({ balance: "100000.00", startingCash: "100000.00" })),
    );
    await page.route("**/api/portfolio", (route) => route.fulfill(json(PORTFOLIO)));
    await page.route("**/api/analytics", (route) => route.fulfill(json(ANALYTICS)));
    await page.route("**/api/orders/working*", (route) => route.fulfill(json({ orders: [] })));
    await page.route(/\/api\/orders\?/, (route) => route.fulfill(json({ orders: [] })));
    await page.route(/\/api\/transactions/, (route) =>
      route.fulfill(json({ transactions: [], nextCursor: null })),
    );

    await use(page);
  },
});

export { expect };
