import { expect, type Page, test } from "@playwright/test";

// What a visitor does on the demo page and expects to find again: copies, keys, choices, a slider.

const check = (page: Page) => page.locator("notabot-check");
const state = (page: Page) =>
  check(page).evaluate((el) => (el as unknown as { state: string }).state);

/** Every request to another host, answered here: nothing of a test reaches a provider. */
async function outside(page: Page): Promise<string[]> {
  const hosts: string[] = [];
  const here = /^(localhost|127\.0\.0\.1)$/;
  await page.route(
    (url) => url.protocol === "https:" && !here.test(url.hostname),
    (route) => {
      hosts.push(new URL(route.request().url()).hostname);
      return route.fulfill({
        status: 200,
        headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" },
        json: { object: "list", data: [] },
      });
    },
  );
  return hosts;
}

/** Reaches the officer and waits for its form to be live (the provider list is in). */
async function officer(page: Page): Promise<void> {
  await page.locator("#officer").scrollIntoViewIfNeeded();
  await expect.poll(() => page.locator("#provider option").count()).toBeGreaterThan(1);
}

test("a copy button pressed twice says Copy again afterwards", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/notabot/");
  await expect(page.locator(".ledger-group")).toHaveCount(7);
  const button = page.locator('[data-copy="snippet-script"]');
  await button.click();
  await expect(button).toHaveText("Copied");
  await button.click();
  await page.waitForTimeout(1900);
  await expect(button).toHaveText("Copy", { timeout: 1000 });
});

test("a copy the browser refuses is said", async ({ page }) => {
  await page.goto("/notabot/");
  await expect(page.locator(".ledger-group")).toHaveCount(7);
  await page.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error("refused"));
  });
  await page.locator("#copy-json").click();
  await expect(page.locator("#copy-json")).toHaveText("Your browser refused the copy");
});

test("a key the visitor asks to remember is there after a reload, until the box is unticked", async ({
  page,
}) => {
  await outside(page);
  await page.goto("/notabot/");
  await officer(page);
  const key = ["not", "a", "real", "key"].join("-");
  await page.locator("#provider").selectOption("openai");
  await page.locator("#api-key").fill(key);
  await page.locator("#remember-key").check();
  // An edit after the tick must not untick it.
  await page.locator("#model").fill("some-model");
  await page.locator("#test-model").click();
  await expect(page.locator("#officer-status")).toHaveText("Connection works.");
  await expect(page.locator("#remember-key")).toBeChecked();
  // sessionStorage would survive a reload too: only the device's copy may count.
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await officer(page);
  await expect(page.locator("#remember-key")).toBeChecked();
  await expect(page.locator("#api-key")).toHaveValue(key);

  await page.locator("#remember-key").uncheck();
  await expect(page.locator("#officer-status")).toContainText("not kept on this device");
  // The page still has it, for the next question; an ordinary reload does not.
  await expect(page.locator("#api-key")).toHaveValue(key);
  await page.reload();
  await officer(page);
  await expect(page.locator("#api-key")).toBeEnabled();
  await expect(page.locator("#remember-key")).not.toBeChecked();
  await expect(page.locator("#api-key")).toHaveValue("");
  await expect(page.locator("#provider")).toHaveValue("openai");
  await expect(page.locator("#model")).toHaveValue("some-model");
});

test("a key the visitor never asked to remember is gone after a reload", async ({ page }) => {
  await outside(page);
  await page.goto("/notabot/");
  await officer(page);
  await page.locator("#provider").selectOption("openai");
  await page.locator("#api-key").fill(["not", "a", "real", "key"].join("-"));
  await page.locator("#test-model").click();
  await expect(page.locator("#officer-status")).toHaveText("Connection works.");
  await page.reload();
  await officer(page);
  await expect(page.locator("#api-key")).toBeEnabled();
  await expect(page.locator("#api-key")).toHaveValue("");
});

test("a browser that refuses to remove the remembered key is said", async ({ page }) => {
  await outside(page);
  await page.goto("/notabot/");
  await officer(page);
  await page.locator("#provider").selectOption("openai");
  await page.locator("#api-key").fill(["not", "a", "real", "key"].join("-"));
  await page.locator("#remember-key").check();
  await page.locator("#test-model").click();
  await expect(page.locator("#officer-status")).toHaveText("Connection works.");
  await page.evaluate(() => {
    const refuse = () => {
      throw new DOMException("refused", "InvalidStateError");
    };
    IDBObjectStore.prototype.delete = refuse;
    IDBObjectStore.prototype.clear = refuse;
  });
  await page.locator("#remember-key").uncheck();
  await expect(page.locator("#officer-status")).toContainText("may still be on this device");
  await expect(page.locator("#officer-status")).toHaveAttribute("data-kind", "bad");
});

test("a provider's key stays with that provider", async ({ page }) => {
  await outside(page);
  await page.goto("/notabot/");
  await officer(page);
  await page.locator("#provider").selectOption("openai");
  await page.locator("#api-key").fill("first-provider");
  await page.locator("#provider").selectOption("anthropic");
  await expect(page.locator("#api-key")).toHaveValue("");
  await page.locator("#provider").selectOption("openai");
  await expect(page.locator("#api-key")).toHaveValue("first-provider");
});

test("a question asked right after changing provider does not carry the other one's key", async ({
  page,
}) => {
  await outside(page);
  const sent: string[] = [];
  page.on("request", (r) => sent.push(`${r.url()} ${JSON.stringify(r.headers())}`));
  await page.goto("/notabot/");
  await check(page).locator("button.seal").click();
  await expect.poll(() => state(page), { timeout: 15_000 }).toBe("bot");
  await officer(page);
  await page.locator("#provider").selectOption("openai");
  await page.locator("#api-key").fill("first-provider");
  await page.locator("#provider").selectOption("anthropic");
  // Enter, with the focus still in the field the key was typed in.
  await page.locator("#api-key").press("Enter");
  await expect(page.locator("#officer-status")).toHaveText(
    "Choose a model and fill in its key or endpoint.",
  );
  expect(sent.filter((r) => r.includes("first-provider"))).toEqual([]);
});

test("on a slow connection, no key can be typed before its provider is shown", async ({ page }) => {
  await outside(page);
  await page.goto("/notabot/");
  await expect(page.locator(".ledger-group")).toHaveCount(7);
  await page.route("**/*.js", async (route) => {
    await new Promise((done) => setTimeout(done, 1500));
    await route.continue();
  });
  await page.locator("#officer").scrollIntoViewIfNeeded();
  await expect(page.locator("#api-key")).toBeDisabled();
  await expect(page.locator("#provider")).toContainText("Loading providers…");
  await expect(page.locator("#api-key")).toBeEnabled({ timeout: 15_000 });
  await expect(page.locator("#provider")).toHaveValue("openai");
});

test("reaching the officer contacts no other host", async ({ page }) => {
  const hosts = await outside(page);
  await page.goto("/notabot/");
  await officer(page);
  await page.waitForTimeout(500);
  expect(hosts).toEqual([]);
});

test("the way in and the endpoint are kept for the next visit, in the other language too", async ({
  page,
}) => {
  await page.goto("/notabot/");
  await officer(page);
  await page.locator('input[name="mode"][value="proxy"]').check();
  await page.locator("#endpoint").fill("https://proxy.example/v1");
  await page.locator("#proxy-model").fill("small-one");
  await page.locator("#proxy-model").blur();
  await page.goto("/notabot/fr/");
  await officer(page);
  await expect(page.locator('input[name="mode"][value="proxy"]')).toBeChecked();
  await expect(page.locator("#endpoint")).toHaveValue("https://proxy.example/v1");
  await expect(page.locator("#proxy-model")).toHaveValue("small-one");
  // An address with a secret in it is not written down.
  await page.locator("#endpoint").fill("https://proxy.example/v1?token=abc");
  await page.locator("#endpoint").blur();
  const written = await page.evaluate(() => localStorage.getItem("notabot-site-officer"));
  expect(written).not.toContain("abc");
});

test("a tap on the slider's handle is not a failed try", async ({ page }) => {
  await page.goto("/notabot/");
  // The words start the check as the box does.
  await check(page).locator(".label").click();
  await expect.poll(() => state(page), { timeout: 15_000 }).toBe("bot");
  await check(page).evaluate((el) => {
    el.setAttribute("challenges", "slide");
    (el as unknown as { challenge(): void }).challenge();
  });
  const handle = check(page).locator(".handle");
  for (let i = 0; i < 3; i++) await handle.click();
  expect(await state(page)).toBe("challenge");
  await expect(check(page).locator(".hint")).not.toContainText("try again");
});

test.describe("on a clock far from Greenwich", () => {
  test.use({ timezoneId: "Pacific/Kiritimati" });
  test("the passport is issued on the visitor's day and hour", async ({ page }) => {
    await page.goto("/notabot/");
    await expect(page.locator("#pp-issued")).not.toHaveText("…");
    const hour = await page.evaluate(() => {
      const d = new Date();
      const two = (n: number) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}`;
    });
    await expect(page.locator("#pp-issued")).toContainText(hour);
  });
});

test("a browser that cannot be read is told so, not left waiting", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "languages", {
      get() {
        throw new Error("blocked");
      },
    });
  });
  await page.goto("/notabot/");
  await expect(page.locator("#ledger")).toContainText("The check failed", { timeout: 8000 });
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: true });
  test("fields do not make the page zoom, and the links fit a thumb", async ({ page }) => {
    await page.goto("/notabot/");
    await expect(page.locator(".ledger-group")).toHaveCount(7);
    const sizes = await page
      .locator("#officer-form input:not([type=radio]):not([type=checkbox]), #provider")
      .evaluateAll((all) => all.map((e) => Number.parseFloat(getComputedStyle(e).fontSize)));
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(16);
    for (const link of await page.locator(".rail nav a").all())
      expect((await link.boundingBox())?.height).toBeGreaterThanOrEqual(40);
    // Not against innerWidth: on a phone it grows with a page that overflows.
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(360);
  });
});
