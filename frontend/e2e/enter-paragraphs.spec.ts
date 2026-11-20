import { expect, test as base, type Page } from "@playwright/test";
import { readChapterTextFromDisk } from "./lib/db";
import { startSampleWorld, type World } from "./lib/world";
import { pickOpenCopy, railItem } from "./lib/nav";

/**
 * 正文里按回车分段，存进书里的字（CONTROL 10-20：Firefox 里在正文中间按一次回车，书里多出两个空行——它把那一段前后两截各包进一个 `<div>`，
 * 按 `innerText` 取字在块和块之间又多算换行。修法在 `PlainTextManuscript` 的 `enterSplitsIntoBlocks`：只在 Firefox 里截住回车，自己插那一截）。
 *
 * 这一份跑在 Chromium 上，守的是 **Chromium 一个字不变**：回车、Shift+回车、撤销、组字上屏，存的字就是正好多（少）那一个字；回车还是浏览器自己
 * 分的段（它包的那个 `<div>` 在）——修法要是把 Chromium 的回车也截了，那个 `<div>` 就没了，这一条红在那一句上。Firefox 那一边在真 Firefox 109 / 158
 * 里点（报告里），jsdom 那边是 `src/firefox-enter.test.tsx`（CONTROL 从真 Firefox 抓下来的两份夹具）。
 */
const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
    try {
      await use(world);
    } finally {
      await world.dispose();
    }
  },
  baseURL: async ({ world }, use) => {
    await use(world.baseURL);
  },
});
test.use({ viewport: { width: 1440, height: 900 } });

const P1 = "甲段一二三四五。";
const P2 = "乙段六七八九十。";
const P3 = "丙段子丑寅卯。";

const editor = (page: Page) => page.getByRole("textbox", { name: "章节正文" });
const saveStatus = (page: Page) => page.locator("[data-book-title-row]").getByText(/^(已保存|保存中|未保存)$/);
/** mac 上撤销是 ⌘Z，别处 Ctrl+Z。 */
const UNDO = process.platform === "darwin" ? "Meta+z" : "Control+z";

async function openChapter(page: Page, title: string) {
  await page.getByRole("complementary").first().getByText(title, { exact: true }).first().click();
  // 换走再换回来：那一章开着（作者 11-19 多开，单子 order-1119-layout-text D 第 2 条：点到已经开着的弹小列表，点头一行切过去，`pickOpenCopy`）。
  await pickOpenCopy(page);
  await expect(editor(page)).toBeVisible();
}

/** 按在含 `needle` 的那个字的左半边：光标落在它前面。 */
async function clickBefore(page: Page, needle: string) {
  const box = await editor(page).evaluate((root, needle) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(needle);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      const rect = [...range.getClientRects()].find((one) => one.width > 0)!;
      return { x: rect.left, y: rect.top, h: rect.height };
    }
    throw new Error(`正文里没有「${needle}」`);
  }, needle);
  await page.mouse.click(box.x + 2, box.y + box.h / 2);
}

/** 书里这一章存下的字，等它变成 `want`。 */
async function savedIs(page: Page, world: World, want: string) {
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, "南市"), { timeout: 15_000 }).toBe(want);
  await expect(saveStatus(page)).toHaveText("已保存");
}

test("Chromium 里回车、Shift+回车、撤销、组字上屏：存的字正好多（少）那一个字，回车还是浏览器自己分的段", async ({ page, world }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await railItem(page, "正文").click();

  // 空章「南市」里敲三段（真按回车），换走再换回来：单个换行分段、重铺过的样子（同作者打开一本已有的书）。
  await openChapter(page, "南市");
  await editor(page).click();
  await editor(page).pressSequentially(P1);
  await page.keyboard.press("Enter");
  await editor(page).pressSequentially(P2);
  await page.keyboard.press("Enter");
  await editor(page).pressSequentially(P3);
  await savedIs(page, world, `${P1}\n${P2}\n${P3}`);
  await openChapter(page, "火班");
  await openChapter(page, "南市");
  await expect(editor(page)).toContainText(P3);
  expect(await editor(page).evaluate((root) => root.querySelectorAll("div").length)).toBe(0);

  // 在第二段「乙段六 | 七」按回车：正好多一个换行；分段是浏览器自己分的（它包的那个 `<div>` 在）。
  await clickBefore(page, "七");
  await page.keyboard.press("Enter");
  expect(await editor(page).evaluate((root) => root.querySelectorAll("div").length)).toBeGreaterThan(0);
  const split = `${P1}\n乙段六\n七八九十。\n${P3}`;
  await savedIs(page, world, split);

  // 撤销：回到按回车之前。
  await page.keyboard.press(UNDO);
  await savedIs(page, world, `${P1}\n${P2}\n${P3}`);

  // Shift+回车（在第三段「丙段子 | 丑」）：也是正好多一个换行。
  await clickBefore(page, "丑");
  await page.keyboard.press("Shift+Enter");
  await savedIs(page, world, `${P1}\n${P2}\n丙段子\n丑寅卯。`);

  // 组字上屏（输入法）：上屏的字进来，不分段。
  await clickBefore(page, "九");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition", { text: "あ", selectionStart: 1, selectionEnd: 1 });
  await cdp.send("Input.insertText", { text: "あ" });
  await savedIs(page, world, `${P1}\n乙段六七八あ九十。\n丙段子\n丑寅卯。`);
});
