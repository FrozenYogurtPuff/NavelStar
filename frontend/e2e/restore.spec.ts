import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { readChapterTextFromDisk } from "./lib/db";
import { railItem } from "./lib/nav";

/**
 * 丙 #7：**打字 → 存一份 → 再打一段不一样的字 → 还原到那一份 → 正文回到第一段**，
 * 而且**那一轮该 flush 的过去之后，正文和库里都还是还原后的内容**。
 *
 * 这条链要防的是这样一件事：还原把包换成了旧的那一份，屏幕上却还有一批压在防抖里、
 * 属于旧世界的字；它们到点自己发出去，就是拿还原前的内容盖掉作者刚还原出来的包。
 * 作者看到的是「还原成功」，几百毫秒后磁盘上悄悄回到还原前——这是一种当场看不见的
 * 数据丢失，所以收尾那一句必须问磁盘，不能问屏幕。
 */

// ~~〔＋新建章〕给的默认名~~——那颗按钮 2026-09-12（129-FE）撤了；今天空包上的「建第一章」建出来的就叫这个
// （和「＋ 添加章」同一条 `createUnnamedChapterIn`；~~「新的一章」~~ 2026-10-05 起不再用）。建完左栏那一行是章名框，
// 这一条没在那儿起名、直接点了正文：点别处不改名，那一章就叫「未命名」。
const CHAPTER_TITLE = "未命名";

function saveStatus(page: Page) {
  return page.locator("[data-book-title-row]").getByText(/^(已保存|保存中|未保存)$/);
}

async function waitSaved(page: Page) {
  await expect(saveStatus(page)).toHaveText("保存中");
  await expect(saveStatus(page)).toHaveText("已保存");
}

async function openHistory(page: Page) {
  await railItem(page, "更多").click();
  await page.getByRole("button", { name: "历史版本…" }).click();
  return page.getByRole("dialog", { name: "历史版本" });
}

/**
 * 列表里叫这个名字的那一行。**认名字那一格、整句相等**：按无障碍名找是子串，H2b 起「当前」那一行的摘要
 * 「与「开工那一版」相同」里也有这个名字。
 */
function versionRow(history: Locator, label: string): Locator {
  return history.getByRole("option").filter({
    has: history.page().locator("[data-row-title]").getByText(label, { exact: true }),
  });
}

test("存一份、再改、还原回去，屏幕和库里都停在还原出来的那一段", async ({ page, world }) => {
  const label = "开工那一版";
  const first = "他推开门，海风把桌上的纸吹得翻了个身。";
  const second = "后来他把门关上了，风就停在窗外。";

  await page.goto("/");

  // 先有一章可写。空包上唯一的建章入口是结构树里那颗「建第一章」（~~〔＋新建章〕~~
  // 2026-09-12 撤了；卷上的〔＋〕要先有卷或「未分卷」那一行，空包上两样都没有）。
  await page.getByRole("button", { name: "建第一章" }).click();
  const manuscript = page.getByRole("textbox", { name: "章节正文" });
  await expect(manuscript).toBeVisible();

  // ① 打第一段。
  await manuscript.click();
  await manuscript.pressSequentially(first);
  await waitSaved(page);

  // ② 手动保存一份，起个名字（~~「存一份」~~——2026-09-30 面板重做：顶栏「手动保存」就地展开起名框，回车就存）。
  const history = await openHistory(page);
  await history.locator("header").getByRole("button", { name: "手动保存" }).click();
  const name = history.getByRole("textbox", { name: "版本名称" });
  await name.fill(label);
  await name.press("Enter");
  // 面板自己的回执——存这件事结没结束由它说，不由计时器说。
  await expect(history.getByRole("status")).toBeVisible();
  // 列表里真的多了作者起的那个名字的一行，选中着。回执是面板说的，这一行是列表说的。
  await expect(versionRow(history, label)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await history.getByRole("button", { name: "关闭历史版本" }).click();
  await expect(history).toBeHidden();

  // ③ 再打一段不一样的字。接在后面，于是「还原有没有真的换回去」有一个明确的答案：
  // 第二段在不在。
  await manuscript.click();
  await page.keyboard.press("End");
  await manuscript.pressSequentially(second);
  await waitSaved(page);
  await expect(manuscript).toContainText(second);

  // ④ 还原到刚才那一份。认的是作者给它起的名字所在的那一行，不是第几行；点它，详情里「还原到此版本」。
  const reopened = await openHistory(page);
  await versionRow(reopened, label).click();
  await reopened.getByRole("button", { name: "还原到此版本" }).click();
  const confirm = page.getByRole("dialog", { name: "还原确认" });
  await confirm.getByRole("button", { name: "还原" }).click();

  // 面板不关（作者 09-30）：那句话点名「还原前」那一份，它就在「当前」下面。看完关掉，回到正文。
  await expect(reopened.getByRole("status")).toContainText(
    `已还原到「${label}」。还原前的内容已保存为版本「还原前 · `,
  );
  await expect(reopened.getByRole("listbox").getByRole("option").nth(1)).toContainText("还原前");
  await reopened.getByRole("button", { name: "关闭历史版本" }).click();
  await expect(reopened).toBeHidden();

  // ⑤ 正文回到第一段。
  const restored = page.getByRole("textbox", { name: "章节正文" });
  await expect(restored).toContainText(first);
  await expect(restored).not.toContainText(second);

  /**
   * ⑥ **这一处，也只有这一处，是固定时长的等待。**
   *
   * 要等的是「一件本不该发生的事没有发生」——压在防抖里的旧内容有没有到点自己发
   * 出去。没有任何可观察状态会为「它没发生」变一次：顶栏在两种结局里都停在同一个
   * 词上。所以只能让那一轮真的过去，再回头看磁盘。
   *
   * 1500ms 是 `writeQueue.ts` 的 `WRITE_DELAY = 300` 的五倍，另外还留出一次真实
   * 网络往返；数字松一点只会让这条用例慢一点，紧了才会让它变成一条测不出东西的
   * 绿。
   */
  await page.waitForTimeout(1500);

  await expect(restored).toContainText(first);
  await expect(restored).not.toContainText(second);

  // —— 屏幕说完了。下面这一句是作品说的。——
  const onDisk = readChapterTextFromDisk(world.packagePath, CHAPTER_TITLE);
  expect(onDisk).toContain(first);
  expect(onDisk).not.toContain(second);
});
