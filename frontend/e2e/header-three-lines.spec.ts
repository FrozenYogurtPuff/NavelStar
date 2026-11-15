import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { putCollabOn, railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 正文抬头右边三行（作者 11-15，单子 order-chapter-header-three-lines）：故事线节点 / 时间点 / 本章总览，每一行一颗能 Tab 到的按钮、不带边框、靠右，
 * 末尾三颗箭头在同一条竖线上；「● 自动保存」那一行删了。真后端、样书，不读 ./data。截图另由探针拍（`worker-out/collab-fe/header3/shots/`）。
 *
 * - 第 1 章：三行都在、都没有边框、三颗箭头右边 x 相同；Tab 依次停在三行；Enter 打开、Esc 关；点外面关；第三行打开本章总览。
 * - 第 6 章（只有一个节点 n8；单子写的「第 2 章」样书里有三个）：点那一行出下拉、不直接跳。
 * - 时间点改过（本轮）：「本轮」小签和「重置为默认时点」在那一行（重置在前面），三颗箭头照旧在同一条竖线上。
 * - 整个正文页找不到「自动保存」这几个字，换过位置（两组对换、正文到右组；~~`panesSwapped`~~，见 `lib/nav.ts` 的 `putCollabOn`）也一样。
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

const nodesLine = (page: Page): Locator => page.locator("[data-chapter-plan-more]");
const timeLine = (page: Page): Locator => page.getByRole("button", { name: /^当前故事时间：/ });
const overviewLine = (page: Page): Locator => page.locator("[data-chapter-overview-open]");
const nodesList = (page: Page): Locator => page.getByRole("dialog", { name: "这一章对应的故事线节点" });
const timeDialog = (page: Page): Locator => page.getByRole("dialog", { name: "选择当前故事时间" });

async function openChapter(page: Page, title: string) {
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText(title, { exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(title);
}

/** 一行末尾那颗箭头的右边 x。 */
const chevronRight = async (line: Locator) => {
  const box = await line.locator("svg").last().boundingBox();
  if (box === null) throw new Error("量不到箭头");
  return box.x + box.width;
};

const borderWidth = (line: Locator) => line.evaluate((element) => getComputedStyle(element).borderTopWidth);

test("第 1 章：三行都在、都不带边框、三颗箭头在同一条竖线上；Tab 依次停在三行，Enter 打开、Esc / 点外面关；第三行打开本章总览", async ({ page }) => {
  await page.goto("/");
  await openChapter(page, "入司");
  const lines = [nodesLine(page), timeLine(page), overviewLine(page)];
  for (const line of lines) {
    await expect(line).toBeVisible();
    expect(await borderWidth(line)).toBe("0px");
  }
  const rights = await Promise.all(lines.map(chevronRight));
  expect(Math.max(...rights) - Math.min(...rights), `三颗箭头右边 x：${rights.join(" / ")}`).toBeLessThanOrEqual(0.5);
  // 从上到下：节点、时间点、本章总览。
  const tops = await Promise.all(lines.map(async (line) => (await line.boundingBox())!.y));
  expect([...tops].sort((a, b) => a - b)).toEqual(tops);

  // Tab 依次停在三行。
  await nodesLine(page).focus();
  await page.keyboard.press("Tab");
  await expect(timeLine(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(overviewLine(page)).toBeFocused();

  // 第一行：Enter 打开、Esc 关。
  await nodesLine(page).focus();
  await page.keyboard.press("Enter");
  await expect(nodesList(page)).toBeVisible();
  await expect(nodesList(page).getByRole("button")).toHaveCount(2);
  await page.keyboard.press("Escape");
  await expect(nodesList(page)).toHaveCount(0);
  // 第二行：Enter 打开、点外面关。
  await timeLine(page).focus();
  await page.keyboard.press("Enter");
  await expect(timeDialog(page)).toBeVisible();
  await page.mouse.click(700, 600);
  await expect(timeDialog(page)).toHaveCount(0);
  // 第三行：Enter 打开本章总览，Esc 回去。
  await overviewLine(page).focus();
  await page.keyboard.press("Enter");
  const overview = page.getByRole("region", { name: "本章总览" });
  await expect(overview).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(overview).toHaveCount(0);
});

test("第 6 章只有一个节点：点那一行先出下拉、不直接跳；列里点它才去故事计划", async ({ page }) => {
  await page.goto("/");
  await openChapter(page, "对质");
  await expect(nodesLine(page)).toHaveAccessibleName("这一章对应的故事线节点：北衙旧案 · 2 核心诡计 · 青绫辨伪");
  await nodesLine(page).click();
  await expect(nodesList(page)).toBeVisible();
  await expect(railItem(page, "正文")).toHaveAttribute("aria-current", "page");
  await nodesList(page).getByRole("button").click();
  await expect(railItem(page, "故事线")).toHaveAttribute("aria-current", "page");
});

test("时间点改过（本轮）：「本轮」和「重置为默认时点」在那一行（重置在前面），三颗箭头照旧在同一条竖线上", async ({ page }) => {
  await page.goto("/");
  await openChapter(page, "入司");
  await timeLine(page).click();
  await timeDialog(page).getByRole("button", { name: /改用别的时间点/ }).click();
  await page.getByRole("dialog", { name: "本轮改用哪个时间点" }).getByRole("button", { name: "选择 名册被点", exact: true }).click();
  await expect(timeLine(page)).toContainText("本轮");
  const reset = page.getByRole("button", { name: "重置为默认时点", exact: true });
  await expect(reset).toBeVisible();
  const [resetBox, timeBox] = [await reset.boundingBox(), await timeLine(page).boundingBox()];
  if (resetBox === null || timeBox === null) throw new Error("量不到");
  expect(resetBox.x + resetBox.width).toBeLessThanOrEqual(timeBox.x + 0.5);
  const rights = await Promise.all([nodesLine(page), timeLine(page), overviewLine(page)].map(chevronRight));
  expect(Math.max(...rights) - Math.min(...rights), `三颗箭头右边 x：${rights.join(" / ")}`).toBeLessThanOrEqual(0.5);
  await reset.click();
  await expect(timeLine(page)).not.toContainText("本轮");
});

test("整个正文页找不到「自动保存」；换过位置也一样，三行照旧在", async ({ page }) => {
  await page.goto("/");
  await openChapter(page, "入司");
  await expect(timeLine(page)).toBeVisible();
  await expect(page.getByText("自动保存")).toHaveCount(0);
  // 换过位置：正文那一页跟着它那一组到右组（~~存 panesSwapped 再刷新~~：读回来的是标签记录、不换位置，`putCollabOn` 头上）。
  await putCollabOn(page, "left");
  await expect(page.locator('[data-tab-group="right"]').getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await expect(nodesLine(page)).toBeVisible();
  await expect(timeLine(page)).toBeVisible();
  await expect(overviewLine(page)).toBeVisible();
  await expect(page.getByText("自动保存")).toHaveCount(0);
});
