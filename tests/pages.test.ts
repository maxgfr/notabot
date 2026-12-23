import { expect, test } from "bun:test";
import { LANGS, render } from "../scripts/pages";

test("each page names its own address and its translations in full", async () => {
  const template = await Bun.file(new URL("../site/index.html", import.meta.url)).text();
  for (const lang of LANGS) {
    const dict = await Bun.file(new URL(`../site/i18n/${lang}.json`, import.meta.url)).json();
    const html = await render(template, lang, dict, lang === "en" ? 0 : 1);
    const own = `https://maxgfr.github.io/notabot/${lang === "en" ? "" : `${lang}/`}`;
    expect(html).toContain(`<link rel="canonical" href="${own}" />`);
    expect(html).toContain('hreflang="en" href="https://maxgfr.github.io/notabot/"');
    expect(html).toContain('hreflang="fr" href="https://maxgfr.github.io/notabot/fr/"');
  }
});

test("both languages have the same strings", async () => {
  const keys = async (lang: string) => {
    const file = new URL(`../site/i18n/${lang}.json`, import.meta.url);
    return Object.keys(await Bun.file(file).json()).sort();
  };
  expect(await keys("fr")).toEqual(await keys("en"));
});
