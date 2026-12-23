import { expect, type Page, test } from "@playwright/test";

// Defects found by reading the code again: each test fails without its fix.

const check = (page: Page) => page.locator("notabot-check");

test.describe("the origin's private file system", () => {
  for (const [answer, expected] of [
    ["refused", { opfs: "error" }],
    ["never answered", null],
  ] as const)
    test(`${answer} is not read as open`, async ({ page }) => {
      await page.addInitScript((refused) => {
        StorageManager.prototype.getDirectory = () =>
          refused
            ? Promise.reject(new DOMException("Security error", "SecurityError"))
            : new Promise(() => {});
      }, answer === "refused");
      await page.goto("/notabot/");
      await expect(page.locator(".ledger-group")).toHaveCount(7);
      const privacy = await check(page).evaluate(
        (el) => (el as unknown as { signals: { privacy: unknown } }).signals.privacy,
      );
      expect(privacy).toEqual(expected);
    });
});
