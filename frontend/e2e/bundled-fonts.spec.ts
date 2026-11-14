import { expect, test, type Page } from "@playwright/test";
import { disposeAllWorlds, proposeTextRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 正文的「宋体 / 黑体」用的是软件自带的思源宋体 / 思源黑体（作者 2026-09-29：「用自带思源宋体和思源黑体」）。
 *
 * **问的是「屏幕上这几个字实际是哪一份字体画的」**，不是「样式里写了什么」：字体表写的名字和自带包注册的名字对不上时（09-13 到
 * 09-29 就是），计算样式照样写着那个名字，浏览器悄悄换成下一个，Mac 上是 Songti SC。答这个问题的是 DevTools 协议的
 * `CSS.getPlatformFontsForNode`：它报出画这个节点里的字用的是哪份字体、是不是网页自带的（`isCustomFont`）、画了几个字。
 *
 * ~~只看 `document.fonts.check('20px "Noto Serif SC Variable"')`~~：页面里根本没有这个名字的字体时它也回 true（09-29 实测，
 * 不带 `Variable` 的旧名字就是这样），答不出「用没用上」。这里照单子留着它，另外要求真有一份叫这个名字、已经加载的字体。
 *
 * 不拦网络（README 第 1 条）。
 */

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

test.use({ viewport: { width: 1440, height: 900 } });

const SERIF = "Noto Serif SC Variable";
const SANS = "Noto Sans SC Variable";
const EDITOR = '[role="textbox"][aria-label="章节正文"]';

type PlatformFont = { familyName: string; isCustomFont: boolean; glyphCount: number };

/** 画这个节点（它自己的那几段字）用的是哪几份字体。 */
async function platformFonts(page: Page, selector: string): Promise<PlatformFont[]> {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    const { root } = await cdp.send("DOM.getDocument", { depth: -1 });
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector });
    const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
    return fonts;
  } finally {
    await cdp.detach();
  }
}

/**
 * 这个节点的字**全是**自带的那一份画的：网页字体（不是系统字体），名字是那一族（可变字体报的是默认那一档的名字，如
 * 「Noto Serif SC ExtraLight」），一个字都没漏到别的字体上。
 */
async function expectDrawnWith(page: Page, selector: string, family: "Noto Serif SC" | "Noto Sans SC") {
  await expect
    .poll(async () => {
      const fonts = (await platformFonts(page, selector)).filter((one) => one.glyphCount > 0);
      return fonts.map((one) => `${one.isCustomFont ? "自带" : "系统"}:${one.familyName.startsWith(family) ? family : one.familyName}`);
    }, { timeout: 10_000 })
    .toEqual([`自带:${family}`]);
}

/** 计算样式里排第一的那个名字。 */
const firstFamily = (page: Page, selector: string) =>
  page.evaluate(
    (selector) => getComputedStyle(document.querySelector(selector)!).fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, ""),
    selector,
  );

/** 页面里真有一份叫这个名字的字体、而且至少一片已经加载——`fonts.check` 另问，它对不存在的名字也回 true。 */
const loadedFaces = (page: Page, family: string) =>
  page.evaluate((family) => [...document.fonts].filter((face) => face.family.replace(/["']/g, "") === family && face.status === "loaded").length, family);

async function openChapter(page: Page) {
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await page.getByRole("button", { name: /青绫纸/ }).first().click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("青绫纸");
  await page.evaluate(() => document.fonts.ready);
}

async function pickFont(page: Page, option: string) {
  await page.getByRole("button", { name: "排版设置" }).click();
  const panel = page.getByRole("group", { name: "排版" });
  await panel.getByRole("group", { name: "字体" }).getByRole("button", { name: option }).click();
  await page.keyboard.press("Escape");
  await page.evaluate(() => document.fonts.ready);
}

test("默认（宋体那一档）：正文和标题都是自带的思源宋体画的", async ({ page }) => {
  await openChapter(page);
  expect(await firstFamily(page, EDITOR)).toBe(SERIF);
  expect(await firstFamily(page, "h1")).toBe(SERIF);
  const opening = await page.locator(EDITOR).evaluate((node) => (node.textContent ?? "").slice(0, 12));
  expect(await page.evaluate(([family, text]) => document.fonts.check(`20px "${family}"`, text), [SERIF, opening])).toBe(true);
  expect(await loadedFaces(page, SERIF)).toBeGreaterThan(0);
  await expectDrawnWith(page, EDITOR, "Noto Serif SC");
  await expectDrawnWith(page, "h1", "Noto Serif SC");
});

test("换到黑体那一档：正文是自带的思源黑体画的", async ({ page }) => {
  await openChapter(page);
  await pickFont(page, "黑体");
  expect(await firstFamily(page, EDITOR)).toBe(SANS);
  expect(await loadedFaces(page, SANS)).toBeGreaterThan(0);
  await expectDrawnWith(page, EDITOR, "Noto Sans SC");
});

test("楷体、仿宋：照旧首选系统的楷体 / 仿宋，自带的思源宋体排在后面兜底", async ({ page }) => {
  await openChapter(page);
  for (const [option, first] of [["楷体", "Kaiti SC"], ["仿宋", "FangSong"]] as const) {
    await pickFont(page, option);
    expect(await firstFamily(page, EDITOR)).toBe(first);
    const stack = await page.locator(EDITOR).evaluate((node) => getComputedStyle(node).fontFamily);
    expect(stack).toContain(`"${SERIF}"`);
  }
});

test("live 预览的 diff：和正文一样，是自带的思源宋体画的", async ({ page }) => {
  await proposeTextRounds(world, {
    threadId: "e2e-bundled-fonts",
    chapterId: "c3",
    rounds: [[{ exact: "被潮气浸透一角", text: "被雨气浸透了半边" }]],
  });
  await openChapter(page);
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  // 进预览是卡头 ↗（作者 10-28；~~点标题那一颗~~）。
  await sidebar.locator("li[data-fold-block]", { has: page.locator("[data-card-title]", { hasText: /^第3章 青绫纸$/ }) }).first().getByRole("button", { name: "在正文里看这一处" }).click();
  const preview = page.getByLabel("正文预览");
  // diff 把新旧字穿插着画（「潮雨气浸透一角了半边」），断插进来的那一截。
  await expect(preview).toContainText("了半边");
  expect(await firstFamily(page, '[aria-label="正文预览"]')).toBe(SERIF);
  // 字在 `<article>` 下面那几个 `<span>` 里：问第一段没改过的那一截是谁画的。
  await expectDrawnWith(page, '[aria-label="正文预览"] > span:first-child', "Noto Serif SC");
});
