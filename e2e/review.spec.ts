import { readFile } from "node:fs/promises";
import { expect, type Page, test } from "@playwright/test";
import { realChrome } from "../tests/fixtures";

// Defects found by reading the code again: each test fails without its fix.

const check = (page: Page) => page.locator("notabot-check");
const state = (page: Page) =>
  check(page).evaluate((el) => (el as unknown as { state: string }).state);

/** Runs the demo's check on these readings, whatever this runner's browser is. */
async function checkWith(page: Page, signals: ReturnType<typeof realChrome>): Promise<void> {
  await page.goto("/");
  await expect(page.locator(".ledger-group")).toHaveCount(7);
  await check(page).evaluate((el, given) => {
    (el as unknown as { signals: unknown }).signals = given;
  }, signals);
  await check(page).locator("button.seal").click();
}

/** Points the officer at a model that always answers this. */
async function officerSays(page: Page, verdict: string, confidence: number): Promise<void> {
  await page.route("**/mock/v1/chat/completions", (route) =>
    route.fulfill({
      json: {
        id: "1",
        object: "chat.completion",
        created: 1,
        model: "mock",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: JSON.stringify({ reasons: [], verdict, confidence }),
            },
            finish_reason: "stop",
          },
        ],
      },
    }),
  );
  await page.locator("#officer").scrollIntoViewIfNeeded();
  await expect(page.locator("#provider")).toBeEnabled();
  await page.locator('input[name="mode"][value="proxy"]').check();
  await page.locator("#endpoint").fill("http://localhost:4318/mock/v1");
  await page.locator("#proxy-model").fill("mock");
}

async function report(page: Page) {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.locator("#download-report").click(),
  ]);
  return JSON.parse(await readFile(await download.path(), "utf8"));
}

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
      await page.goto("/");
      await expect(page.locator(".ledger-group")).toHaveCount(7);
      const privacy = await check(page).evaluate(
        (el) => (el as unknown as { signals: { privacy: unknown } }).signals.privacy,
      );
      expect(privacy).toEqual(expected);
    });
});

test("an extra step failed three times is refused everywhere, the report and the token included", async ({
  page,
}) => {
  await checkWith(page, realChrome());
  await expect.poll(() => state(page), { timeout: 20_000 }).toBe("human");
  await check(page).evaluate((el) => el.setAttribute("challenges", "slide"));
  await page.locator("#force-slider").click();
  // While the step is on, neither the stamp nor the report says "admitted".
  await expect(page.locator(".stamp-unsure")).toBeVisible();
  expect(await report(page)).toMatchObject({ verdict: "unsure" });
  await check(page).locator(".handle").focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press("Enter");
  await expect.poll(() => state(page)).toBe("bot");
  await expect(page.locator(".stamp-bot")).toBeVisible();
  const file = await report(page);
  expect(file.verdict).toBe("bot");
  await expect(page.locator("#report-total")).toContainText(`${Math.round(file.bot * 100)} %`);
  const token = await check(page).evaluate((el) => (el as unknown as { token: string }).token);
  const claims = JSON.parse(Buffer.from(token.slice("unsigned.".length), "base64url").toString());
  expect(claims).toMatchObject({ verdict: "bot", bot: file.bot });
});

test("asking the officer twice gives the same score as asking once", async ({ page }) => {
  // A graphics card that draws slowly: 30 %, admitted, and not decided by the rules alone.
  const slow = realChrome();
  if (slow.hardware.webgl) slow.hardware.webgl.renderMs = 70;
  await checkWith(page, slow);
  await expect.poll(() => state(page), { timeout: 20_000 }).toBe("human");
  await officerSays(page, "bot", 0.5);
  const status = page.locator("#officer-status");
  const scores: string[] = [];
  for (let i = 0; i < 3; i++) {
    await page.locator("#ask-model").click();
    await expect(page.locator("#ask-model")).toBeEnabled();
    await expect(status).toContainText("bot probability");
    scores.push(/bot probability (\d+) %/.exec((await status.textContent()) ?? "")?.[1] ?? "");
  }
  expect(new Set(scores).size).toBe(1);
  expect(String(Math.round((await report(page)).bot * 100))).toBe(scores[0]);
});

test("the officer is sent the prompt the page shows, even without a check", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".ledger-group")).toHaveCount(7);
  await officerSays(page, "human", 0.5);
  // What a visitor does in the form is behaviour too: moves, clicks and keys.
  await page.locator("#proxy-model").click();
  await page.keyboard.type("-small", { delay: 20 });
  await page.mouse.move(200, 200, { steps: 12 });
  const shown = await page.locator("#prompt").textContent();
  const asked = page.waitForRequest("**/mock/v1/chat/completions");
  await page.locator("#ask-model").click();
  const { messages } = (await asked).postDataJSON() as {
    messages: { role: string; content: string }[];
  };
  const [system, user] = messages;
  expect(shown).toBe(`system:\n${system?.content}\n\nuser:\n${user?.content}`);
});

test("two tabs: changing the model in one keeps the address changed in the other", async ({
  page,
  context,
}) => {
  const open = async (tab: Page) => {
    await tab.goto("/");
    await tab.locator("#officer").scrollIntoViewIfNeeded();
    await expect(tab.locator("#provider")).toBeEnabled();
  };
  const set = async (tab: Page, id: string, value: string) => {
    await tab.locator(id).fill(value);
    await tab.locator(id).blur();
  };
  await open(page);
  await page.locator('input[name="mode"][value="proxy"]').check();
  await set(page, "#endpoint", "https://old.example/v1");
  const other = await context.newPage();
  await open(other);
  await expect(other.locator("#endpoint")).toHaveValue("https://old.example/v1");
  await set(page, "#endpoint", "https://new.example/v1");
  await set(other, "#proxy-model", "small-one");
  await open(page);
  await expect(page.locator("#endpoint")).toHaveValue("https://new.example/v1");
  await expect(page.locator("#proxy-model")).toHaveValue("small-one");
});

test("offline when reaching the officer: said, and it loads once the connection is back", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await expect(page.locator(".ledger-group")).toHaveCount(7);
  await context.setOffline(true);
  await page.locator("#officer").scrollIntoViewIfNeeded();
  await expect(page.locator("#officer-status")).toContainText("This section could not load");
  // Pressing a button offline tries again and says so again; it does not reload the page.
  await page.locator("#ask-model").click();
  await expect(page.locator("#officer-status")).toContainText("This section could not load");
  await context.setOffline(false);
  await expect(page.locator("#provider")).toBeEnabled({ timeout: 15_000 });
  await expect.poll(() => page.locator("#provider option").count()).toBeGreaterThan(1);
  await expect(page.locator("#officer-status")).toHaveText("");
});

test("a provider list that did not load is said, and asked for again", async ({ page }) => {
  await page.route("**/models.json", (route) => route.abort());
  await page.goto("/");
  await page.locator("#officer").scrollIntoViewIfNeeded();
  const status = page.locator("#officer-status");
  await expect(status).toContainText("The list of providers could not load");
  await expect(page.locator("#provider")).toBeEnabled();
  await page.unroute("**/models.json");
  await page.locator("#provider").focus();
  await expect.poll(() => page.locator("#provider option").count()).toBeGreaterThan(1);
  await expect(status).toHaveText("");
});

test("a connection test without an answer is explained in the page's language", async ({
  page,
}) => {
  await page.goto("/fr/");
  await page.locator("#officer").scrollIntoViewIfNeeded();
  await expect(page.locator("#provider")).toBeEnabled();
  await page.locator('input[name="mode"][value="proxy"]').check();
  await page.locator("#endpoint").fill("http://localhost:4318/mock/v1");
  const status = page.locator("#officer-status");
  // A server that takes the request and never answers.
  await page.route("**/mock/v1/models", () => {});
  await page.locator("#test-model").click();
  await expect(status).toHaveText(/^Pas de réponse en 5 s/, { timeout: 10_000 });
  await page.unroute("**/mock/v1/models");
  await page.route("**/mock/v1/models", (route) => route.abort());
  await page.locator("#test-model").click();
  await expect(status).toHaveText(/^Aucune réponse lisible/);
});

test("a clock ahead of the server's does not make the widget check again every second", async ({
  page,
}) => {
  // Ten minutes ahead: every token looks expired as soon as it is received.
  const now = Math.floor(Date.now() / 1000) - 600;
  const claims = { v: 1, verdict: "human", bot: 0, iat: now, exp: now + 300, jti: "1" };
  const token = `${Buffer.from(JSON.stringify(claims)).toString("base64url")}.00`;
  let checks = 0;
  await page.route("**/worker/verify", (route) => {
    checks++;
    return route.fulfill({ json: { token, verdict: "human", bot: 0, exp: claims.exp } });
  });
  await page.goto("/worker.html");
  await check(page).locator("button.seal").click();
  await expect.poll(() => state(page), { timeout: 20_000 }).toBe("human");
  await page.waitForTimeout(3000);
  expect(checks).toBe(1);
});

test("a widget moved in the page while it checks ends its check", async ({ page }) => {
  await checkWith(page, realChrome());
  expect(await state(page)).toBe("checking");
  // What a dialog, a portal or a sortable list does with an element.
  await check(page).evaluate((el) => {
    const parent = el.parentElement as HTMLElement;
    el.remove();
    parent.append(el);
  });
  await expect.poll(() => state(page), { timeout: 10_000 }).toBe("human");
});

for (const [name, answer, code] of [
  ["that asks to slow down", { status: 429, json: { reason: "rate-limited" } }, "rate-limited"],
  ["that cannot be reached", null, "network"],
] as const)
  test(`a puzzle server ${name} is told apart in notabot:error`, async ({ page }) => {
    await page.route("**/worker/challenge", (route) =>
      answer ? route.fulfill(answer) : route.abort(),
    );
    await page.goto("/worker.html");
    const failed = check(page).evaluate(
      (el) =>
        new Promise((resolve) => {
          el.addEventListener("notabot:error", (e) => resolve((e as CustomEvent).detail.code));
        }),
    );
    await check(page).locator("button.seal").click();
    expect(await failed).toBe(code);
  });

test("an officer's answer about an earlier check does not stamp the one under way", async ({
  page,
}) => {
  const slow = realChrome();
  if (slow.hardware.webgl) slow.hardware.webgl.renderMs = 70;
  await checkWith(page, slow);
  await expect.poll(() => state(page), { timeout: 20_000 }).toBe("human");
  await officerSays(page, "human", 0.5);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/mock/v1/chat/completions", async (route) => {
    await held;
    await route.fallback().catch(() => {});
  });
  await page.locator("#ask-model").click();
  await expect(page.locator("#officer-status")).toContainText("Asking");
  await page.locator("#force-slider").click();
  await expect(page.locator(".stamp-unsure")).toBeVisible();
  release();
  await expect(page.locator("#ask-model")).toBeEnabled();
  await expect(page.locator(".stamp-unsure")).toBeVisible();
  expect(await report(page)).toMatchObject({ verdict: "unsure", answer: null });
});
