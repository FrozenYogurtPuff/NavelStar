import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { readChapterTextFromDisk } from "./lib/db";
import { openBookHistory, railItem } from "./lib/nav";
import { startDecideWorld, type World } from "./lib/world";

/*
 * AI 删掉的那一章被整本重读放回来以后，在它上面打的字要存得进去（BASECHECK 附带发现 2，CONTROL 11-25：跑实了就这一单修）。
 *
 * 今天会怎样：AI 那一路删了「南市」，页面接书时把它记进「刚被后端删掉」（`removedRemotelyRef`，10.2：指着它的保存不再发、在路上那一笔回 404 照成功）。
 * 历史页整本还原把它放回来走的是整本重读（`reloadWork`），那一份表不跟着改：在「南市」上打字，正文那一笔被当成「刚被删掉的章」，一笔不发、照成功收场，
 * 顶栏说「已保存」，书里一个字没有。卡上「撤回」那一路走接书（`landRemote`），会把放回来的拿掉，所以这一条走历史页还原。
 */

const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startDecideWorld();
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

const DOOMED = "南市";
const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const tree = (page: Page): Locator => page.getByRole("complementary").first();
const cards = (page: Page): Locator => sidebar(page).locator(`article[data-round-index="0"]`).locator("[data-proposed-item-id] li[data-fold-block]");
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });

async function say(page: Page, words: string, answer: string | RegExp) {
  await composer(page).fill(words);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(sidebar(page).getByText(answer).first()).toBeVisible({ timeout: 45_000 });
}

async function typeAtEnd(page: Page, words: string) {
  await editor(page).click();
  await editor(page).evaluate((root) => {
    const range = document.createRange();
    range.selectNodeContents(root);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await page.keyboard.insertText(words);
}

test("AI 删了「南市」→ 历史页整本还原把它放回来 → 在「南市」里打字：照常存进书里（不被当成「刚被删掉的章」悄悄跳过）", async ({ page, world }) => {
  test.setTimeout(180_000);
  page.on("dialog", (dialog) => void dialog.dismiss());
  const original = readChapterTextFromDisk(world.packagePath, DOOMED);
  await page.goto("/");
  await railItem(page, "正文").click();
  await tree(page).getByText("对质", { exact: true }).click();
  await expect(composer(page)).toBeVisible();
  await say(page, `把「${DOOMED}」这一章删掉`, "提好了。");
  await expect(cards(page).first().getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await say(page, "可以，就这个", new RegExp(`已采纳：删掉了章节「[^」]*${DOOMED}」`));
  await expect(tree(page).getByText(DOOMED, { exact: true })).toHaveCount(0, { timeout: 15_000 });

  // 历史页：还原到采纳之前打的那一份「应用变更前」（整本重读）。
  const history = await openBookHistory(page);
  await history.getByRole("listbox").getByRole("option").filter({ hasText: "应用变更前" }).first().click();
  await history.getByRole("button", { name: "还原到此版本" }).click();
  await page.getByRole("dialog", { name: "还原确认" }).getByRole("button", { name: "还原" }).click();
  await expect(history.getByRole("status")).toContainText("已还原到");
  await railItem(page, "正文").click();
  await expect(tree(page).getByText(DOOMED, { exact: true })).toHaveCount(1, { timeout: 15_000 });

  // 在放回来的那一章上打字：要进书里。
  await tree(page).getByText(DOOMED, { exact: true }).click();
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
  await typeAtEnd(page, "放回来以后接着写的一句。");
  await expect
    .poll(() => readChapterTextFromDisk(world.packagePath, DOOMED), { timeout: 15_000 })
    .toBe(`${original}放回来以后接着写的一句。`);
});
