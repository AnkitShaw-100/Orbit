import { test, expect } from "@playwright/test";

test.skip(
  !process.env.E2E_EMAIL || !process.env.E2E_PASSWORD,
  "Set E2E_EMAIL and E2E_PASSWORD to run the real-login test",
);

// The one test that goes through Supabase for real. Everything else signed-in
// runs on a seeded session so it never touches the production database.
test("a real account signs in and reaches the dashboard", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.E2E_EMAIL);
  await page.getByLabel("Password").fill(process.env.E2E_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();

  await expect(page).toHaveURL(/\/dashboard/);
  await page.goto("/trade?symbol=BTCUSDT");
  await expect(page.getByText("Order book").first()).toBeVisible();
});
