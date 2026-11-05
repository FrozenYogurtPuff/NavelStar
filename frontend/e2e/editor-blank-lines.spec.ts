import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { readChapterTextFromDisk } from "./lib/db";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 屏幕上空几行，书里就存几行（单子 order-fe-editor-r 第一条；exp 11-04 审 main 355586f 的 R1）。
 *
 * Chromium 回车造出来的空行是 `<div><br></div>`。~~存字取 `innerText`~~：它在那里数三个换行（块前 1 + `<br>` 1 + 块后 1），屏幕上只空一行——章末回车两次
 * 再打「新的一段」存成 `\n\n\n新的一段`，粘贴 `甲\n\n乙` 存成 `甲\n\n\n乙`，刷新 / 换章以后屏幕上空两行。现在存的字照屏幕的样子数（`src/editorOffsets.ts`
 * 抬头），浏览器回车包的 `<div>` 上那道段距也只在重铺以后那里也有段距的地方给（`PlainTextManuscript` 的 `markBlockGaps`），刷新前后那一段在同一个位置。
 *
 * 每一条：真按键 / 真 ⌘V → 断存下的字 → 量那一段离编辑区顶多远 → 换章再换回来（重铺，同刷新）→ 再量，一样。真浏览器、产品原样的后端，不拦网络
 * （README 第 1 条）。段中一次回车、Shift+回车在 `enter-paragraphs.spec.ts`（一字不改）。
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
// 高一点：样例书第 3 章整章摆得下。
test.use({ viewport: { width: 1440, height: 1300 }, permissions: ["clipboard-read", "clipboard-write"] });

/** 样例书第 3 章「青绫纸」原文（`backend/seed/sample_work.json`）的最后一段。 */
const LAST = "可火光已经亮了。";
const PASTE = process.platform === "darwin" ? "Meta+v" : "Control+v";

const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const saveStatus = (page: Page): Locator => page.getByRole("banner").getByText(/^(已保存|保存中|未保存)$/);

async function openChapter(page: Page, title: string) {
  await page.getByRole("complementary").first().getByText(title, { exact: true }).first().click();
  await expect(editor(page)).toBeVisible();
}

async function openWriting(page: Page, title: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await openChapter(page, title);
}

/** 光标放到这一章末尾、焦点进正文（同 `editor-outside-caret.spec.ts`）。 */
async function caretAtEnd(page: Page) {
  await editor(page).evaluate((root) => {
    (root as HTMLElement).focus();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let last: Text | null = null;
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) last = node as Text;
    if (last === null) getSelection()!.collapse(root, 0);
    else getSelection()!.collapse(last, last.data.length);
  });
}

async function savedIs(page: Page, world: World, title: string, want: string) {
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, title), { timeout: 15_000 }).toBe(want);
  await expect(saveStatus(page)).toHaveText("已保存");
}

/** 正文里 `needle` 第一个字的顶边离编辑区顶多少像素（那一段的位置）。 */
const topOf = (page: Page, needle: string) =>
  editor(page).evaluate((root, needle) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(needle);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      const rect = [...range.getClientRects()].find((one) => one.width > 0)!;
      return Math.round(rect.top - root.getBoundingClientRect().top);
    }
    throw new Error(`正文里没有「${needle}」`);
  }, needle);

/** 换到别的章再换回来：整章按存下的字重铺（同刷新、同作者换章回来）。 */
async function reopen(page: Page, title: string) {
  await openChapter(page, "入司");
  await openChapter(page, title);
}

test("章末回车两次再写「新的一段」：存的是 \\n\\n新的一段（屏幕上空一行），刷新前后那一段在同一个位置", async ({ page, world }) => {
  test.setTimeout(90_000);
  await openWriting(page, "青绫纸");
  const original = readChapterTextFromDisk(world.packagePath, "青绫纸");
  expect(original.endsWith(LAST)).toBe(true);
  await caretAtEnd(page);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("新的一段");
  // 空行是浏览器自己造的那一种（`<div><br></div>`），不是重铺过的平的样子。
  expect(await editor(page).evaluate((root) => root.querySelectorAll("div > br:only-child").length)).toBe(1);
  await savedIs(page, world, "青绫纸", `${original}\n\n新的一段`);
  const typed = await topOf(page, "新的一段");
  await reopen(page, "青绫纸");
  await expect(editor(page)).toContainText("新的一段");
  expect(await topOf(page, "新的一段")).toBe(typed);
});

test("粘贴「甲\\n\\n乙」（⌘V）：存的就是「甲\\n\\n乙」，刷新前后「乙」在同一个位置", async ({ page, world }) => {
  test.setTimeout(90_000);
  await openWriting(page, "南市");
  await editor(page).click();
  await page.evaluate(() => navigator.clipboard.writeText("甲\n\n乙"));
  await page.keyboard.press(PASTE);
  await savedIs(page, world, "南市", "甲\n\n乙");
  const pasted = await topOf(page, "乙");
  await reopen(page, "南市");
  await expect(editor(page)).toContainText("乙");
  expect(await topOf(page, "乙")).toBe(pasted);
});

test("屏幕上连着空两行（章末回车三次）：存两行空行，刷新前后那一段在同一个位置", async ({ page, world }) => {
  test.setTimeout(90_000);
  await openWriting(page, "青绫纸");
  const original = readChapterTextFromDisk(world.packagePath, "青绫纸");
  await caretAtEnd(page);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("新的一段");
  expect(await editor(page).evaluate((root) => root.querySelectorAll("div > br:only-child").length)).toBe(2);
  await savedIs(page, world, "青绫纸", `${original}\n\n\n新的一段`);
  const typed = await topOf(page, "新的一段");
  await reopen(page, "青绫纸");
  await expect(editor(page)).toContainText("新的一段");
  expect(await topOf(page, "新的一段")).toBe(typed);
});
