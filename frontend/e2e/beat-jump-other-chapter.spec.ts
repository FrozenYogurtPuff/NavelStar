import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { goTo, railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 跳到另一章的某一拍（单子 UIPOLISH「补」，CONTROL 12-23）：`openWritingAt` 带 `beatId` 那一路，是不是也像全书搜索那样（FINDWRITE 第 2 节）被眼前这个标签先吃掉那一号、
 * 新开的标签落在章首。
 *
 * 那一路的入口都在故事计划那几页上：时序图点一拍、大纲点一拍（只列正开着的那一章的拍）、节点详情点一处对应正文。这里照能走到「另一章」的那一条走：时序图「全书章序」
 * 展开第 3 章、点最后一拍。两种摆法各走一遍：同一组里（正文标签开着、时序图是另一个标签），左右两组（正文在左、时序图在右）。
 *
 * 第 3 章写长：一百五十段，最后一拍从第 140 段起——落在章首的话那一拍在一屏以下，判据量的是那一拍头一段在不在窗口里。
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

const PARAS = Array.from({ length: 150 }, (_, index) => `第${index + 1}段，南市的火光映在巡夜司的窗纸上，沈砚把信折好。`);
const MARK = "第140段，";
const TEXT = PARAS.join("\n");
const offsetOf = (paragraph: number) => PARAS.slice(0, paragraph).reduce((sum, line) => sum + line.length + 1, 0);

async function seed(world: World) {
  const ranges = [
    { beatId: "b4", range: { start: 0, end: offsetOf(5) } },
    { beatId: "b5", range: { start: offsetOf(5), end: offsetOf(139) } },
    { beatId: "b6", range: { start: offsetOf(139), end: TEXT.length } },
  ];
  const put = await fetch(`${world.backendBase}/chapters/c3/text`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: TEXT, beatRanges: ranges }),
  });
  expect(put.ok, `PUT /chapters/c3/text → ${put.status} ${await put.clone().text()}`).toBe(true);
}

/** 开着第 3 章的那一份正文（左右两组时两边可能都是正文页）：认抬头写着「青绫纸」的那一组。 */
const editor = (page: Page): Locator =>
  page.locator("[data-tab-group]").filter({ has: page.getByRole("heading", { name: "青绫纸" }) }).getByRole("textbox", { name: "章节正文" });

/** 那一段此刻在不在窗口里。 */
const onScreen = (page: Page, word: string) =>
  editor(page).evaluate((root, word) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(word);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + word.length);
      const rect = range.getBoundingClientRect();
      return rect.height > 0 && rect.top >= 0 && rect.bottom <= window.innerHeight;
    }
    return false;
  }, word);

async function clickLastBeatOfChapter3(chart: Locator) {
  await chart.getByRole("button", { name: "全书章序" }).click();
  await chart.getByRole("button", { name: "展开 第3章 青绫纸" }).click();
  await chart.getByRole("button", { name: "南市火光", exact: true }).click();
}

test("同一组：正文停在第 1 章，换到时序图点第 3 章最后一拍 → 第 3 章、滚到那一拍", async ({ page, world }) => {
  await seed(world);
  await page.goto("/");
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await goTo(page, "时序图");
  await clickLastBeatOfChapter3(page.locator("body"));
  await expect(page.getByRole("heading", { name: "青绫纸" })).toBeVisible();
  await expect.poll(() => onScreen(page, MARK), { message: "落在章首：最后一拍那一段不在窗口里" }).toBe(true);
});

test("左右两组：正文在左（第 1 章），时序图在右点第 3 章最后一拍 → 第 3 章、滚到那一拍", async ({ page, world }) => {
  await seed(world);
  await page.goto("/");
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await page.locator('[data-tab-new="right"]').click();
  await page.locator('[data-tab-new-menu="right"]').getByRole("menuitem", { name: "时序图", exact: true }).click();
  const right = page.locator('[data-tab-group="right"]');
  await clickLastBeatOfChapter3(right);
  await expect(page.getByRole("heading", { name: "青绫纸" })).toBeVisible();
  await expect.poll(() => onScreen(page, MARK), { message: "落在章首：最后一拍那一段不在窗口里" }).toBe(true);
});
