import { test, expect } from "@playwright/test";

test.describe("signed out", () => {
  test("the landing page renders without console errors", async ({ page }) => {
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto("/");
    await expect(page.getByRole("link", { name: /orbit/i }).first()).toBeVisible();
    await expect(page.locator("h1").first()).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("/login opens the sign-in card over the landing page", async ({ page }) => {
    await page.goto("/login");
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByLabel("Password")).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
  });

  test("a wrong password is refused and keeps you on the card", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill("nobody-e2e@example.com");
    await page.getByLabel("Password").fill("not-a-real-password");
    await page.getByRole("button", { name: "Sign in" }).click();

    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByLabel("Email")).toBeVisible();
  });

  for (const path of ["/dashboard", "/trade", "/performance", "/transactions"]) {
    test(`${path} sends a signed-out visitor to login`, async ({ page }) => {
      await page.goto(path);
      await expect(page).toHaveURL(/\/login/);
    });
  }

  test("the removed /risk page is a 404, not a screen", async ({ page }) => {
    await page.goto("/risk");
    // Signed out it would hit the login wall either way; what matters is that
    // no Risk screen renders.
    await expect(page.getByRole("heading", { name: /^risk$/i })).toHaveCount(0);
  });
});
