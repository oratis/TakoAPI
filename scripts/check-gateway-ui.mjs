// Browser regression for the design comparisons and an optional local production
// build. Uses an ephemeral Chrome profile. No credentials, model calls or seeds.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import puppeteer from "puppeteer-core";

const base = process.env.TAKO_BASE ? new URL(process.env.TAKO_BASE) : null;
if (base) {
  assert(
    ["http:", "https:"].includes(base.protocol) &&
      ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname) &&
      base.href === base.origin + "/",
    "TAKO_BASE must be the origin of a local preview"
  );
}

const browser = await puppeteer.launch({
  headless: true,
  ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" }),
});
try {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.name));
  page.setDefaultTimeout(12000);
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (["file:", "data:", "blob:"].includes(url.protocol)) return void req.continue();
    if (url.origin !== base?.origin) return void req.abort();
    if (req.method() !== "GET" || url.pathname.startsWith("/v1/") || url.pathname === "/api/playground/run") {
      errors.push("Unexpected operation " + req.method() + " " + url.pathname);
      return void req.abort();
    }
    void req.continue();
  });
  await page.goto(new URL("../docs/ai-gateway/review.html#6-app", import.meta.url).href);
  assert.equal(await page.$eval("#built", (btn) => btn.getAttribute("aria-pressed")), "true");
  assert.match(await page.$eval("#right img", (img) => img.src), /-inference\.webp$/);
  let comparisons = 0;
  for (const width of [1440, 1024, 768, 390, 320]) {
    await page.setViewport({ width, height: width < 500 ? 844 : 1010 });
    for (const built of [true, false]) {
      const count = await page.evaluate(async (built) => {
        document.querySelector(built ? "#built" : "#prototype").click();
        const tabs = [...document.querySelectorAll("nav button")];
        for (const [index, tab] of tabs.entries()) {
          tab.click();
          const hash = "#" + (index + 1) + (built ? "-app" : "");
          if (location.hash !== hash) throw Error("Invalid review link " + hash);
          const current = document.querySelector("#current");
          if (current.offsetWidth) {
            current.click();
            await document.querySelector("#left img").decode();
            document.querySelector("#beat").click();
          }
          await Promise.all([...document.images].map((img) => img.decode()));
          const right = document.querySelector("#right > a");
          if (
            !right.href.includes(built ? "/implementation/" : "/previews/") ||
            right.clientHeight < 150 ||
            document.documentElement.scrollWidth > innerWidth
          ) {
            throw Error("Check " + hash + " at " + innerWidth);
          }
        }
        return tabs.length;
      }, built);
      assert.equal(count, 18);
      comparisons += count;
    }
  }
  console.log("Verified %d design comparisons", comparisons);

  if (base) {
    await page.evaluateOnNewDocument(() => localStorage.setItem("tako.analytics-consent", "denied"));
    const visit = async (path) => {
      const response = await page.goto(new URL(path, base).href);
      assert.equal(response?.status(), 200, path);
      assert.equal(new URL(page.url()).pathname, path);
      await page.waitForSelector("main h1");
      await page.evaluate(() => document.fonts.ready);
    };
    const languages = readdirSync(new URL("../messages/", import.meta.url)).filter((f) => f.endsWith(".json"));
    let checked = 0;
    for (const file of languages) {
      const prefix = file === "en.json" ? "" : "/" + file.slice(0, -5);
      for (const part of ["", "/catalog", "/pricing", "/docs", "/community", "/scenarios", "/skills"]) {
        const path = prefix + part || "/";
        await visit(path);
        for (const width of [320, 390, 768, 1440]) {
          await page.setViewport({ width, height: 900 });
          const actual = await page.evaluate(() => document.documentElement.scrollWidth);
          assert.equal(actual, width, "Horizontal overflow on " + path + " at " + width);
          checked++;
        }
      }
    }
    console.log("Verified %d public views", checked);
    await visit("/zh/community");
    // A resolved anonymous session tells us the interactive header mounted.
    await page.waitForSelector(".site-login");
    await page.keyboard.down("Control");
    await page.keyboard.press("k");
    await page.keyboard.up("Control");
    await page.waitForSelector("dialog[open] input");
    await page.keyboard.type("MCP");
    await page.waitForSelector('dialog a[href*="/docs#mcp"]');
    await page.keyboard.press("ArrowDown");
    assert.equal(await page.evaluate(() => document.activeElement.tagName), "A");
    await page.keyboard.press("Escape");
    await page.waitForSelector("dialog[open]", { hidden: true });
    console.log("Verified keyboard search");

    const form = "#community-search";
    await page.setJavaScriptEnabled(false);
    await page.goto(new URL("/zh/community", base).href);
    await page.select(form + " select", "projects");
    await page.type(form + " input", "workflow");
    await Promise.all([page.waitForNavigation(), page.click(form + " button")]);
    const destination = new URL(page.url());
    assert.equal(destination.pathname, "/zh/agents");
    assert.equal(destination.searchParams.get("q"), "workflow");
    assert.equal(destination.searchParams.get("kind"), "PROJECT");
    console.log("Verified native GET navigation");
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
