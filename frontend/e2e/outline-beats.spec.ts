import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { pickOpenCopy, railItem } from "./lib/nav";

/**
 * 故事计划 →「大纲」里列出当前章的节拍（作者 10-06：「大纲界面现在应该也要在界面中列举显示当前章的节拍」）。
 *
 * 样例书第 3 章「青绫纸」三拍（雨停、未拆的信、南市火光）。创作页开这一章 → 去「大纲」：左边章树里这一章底下、右边这一章的章卡里
 * 按正文次序列着这三拍，旁边写着「正在写」，别的章一拍都不列 → 章纲单编抬头底下「本章节拍」那一行 → 点第二拍 → 回到创作页，选中的
 * 是第二拍（进了它的节拍模式），正文滚到它那儿。
 *
 * 不拦网络（README 第 1 条）。截图 `.tmp/outline-beats/`（章树、章卡、单编；章卡那张先把它滚到协作栏上面）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/outline-beats");

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

test.use({ viewport: { width: 1440, height: 900 } });

const CHAPTER = "青绫纸";
const BEATS = ["雨停", "未拆的信", "南市火光"];

async function openOutlineFromChapter(page: Page) {
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await page.getByRole("complementary").first().getByText(CHAPTER, { exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(CHAPTER);
  await page.getByRole("button", { name: "大纲", exact: true }).click();
}

/** 某一处列着的节拍名，照屏幕上的先后（每一行的字：号 + 名字 [+ 字数]，取名字那一格）。 */
async function beatNames(page: Page, where: "rail" | "card" | "strip"): Promise<string[]> {
  return page.locator(`[data-outline-beats="${where}"] [data-outline-beat]`).evaluateAll((rows) =>
    rows.map((row) => row.querySelector(".truncate")?.textContent ?? ""),
  );
}

test("创作页开着「青绫纸」：大纲里章树、章卡、单编列着它的三拍；点第二拍回到创作页，选中的是第二拍、正文滚到它", async ({ page }) => {
  await openOutlineFromChapter(page);

  const rail = page.getByRole("complementary", { name: "卷与章" });
  await expect(rail.getByText("正在写")).toBeVisible();
  expect(await beatNames(page, "rail")).toEqual(BEATS);
  expect(await beatNames(page, "card")).toEqual(BEATS);
  // 只列当前章：整页就这两份列表，别的章底下一拍都没有。
  await expect(page.locator('[data-outline-beats="rail"]')).toHaveCount(1);
  await expect(page.locator('[data-outline-beats="card"]')).toHaveCount(1);

  // 截图：章树；章卡（先把它滚到协作栏上面，别被盖住）。
  await page.mouse.move(4, 4);
  await rail.screenshot({ path: resolve(SHOTS, "1-rail.png"), animations: "disabled" });
  await page.evaluate(() => {
    const list = document.querySelector<HTMLElement>('[data-testid="volumes-list-scroll"]')!;
    const card = document.querySelector<HTMLElement>('[data-outline-beats="card"]')!.closest<HTMLElement>("[data-outline-row]")!;
    list.scrollTop += card.getBoundingClientRect().top - list.getBoundingClientRect().top - 24;
  });
  const card = page.locator('[data-outline-beats="card"]').locator("xpath=ancestor::*[@data-outline-row][1]");
  const dockTop = await page.evaluate(() => document.querySelector<HTMLElement>("[data-collab-dock]")?.getBoundingClientRect().top ?? Infinity);
  const cardBox = (await card.boundingBox())!;
  expect(cardBox.y + cardBox.height).toBeLessThan(dockTop); // 整张卡在协作栏上面
  await card.screenshot({ path: resolve(SHOTS, "2-card.png"), animations: "disabled" });

  // 单编：抬头底下「本章节拍」那一行。
  await page.getByRole("button", { name: "展开第3章全屏编辑" }).click();
  await expect(page.getByText("本章节拍")).toBeVisible();
  expect(await beatNames(page, "strip")).toEqual(BEATS);
  await page.mouse.move(4, 4);
  await page.screenshot({ path: resolve(SHOTS, "3-single-edit.png"), animations: "disabled" });
  await page.getByRole("button", { name: "退出第3章全屏编辑" }).click();

  // 点章树里的第二拍。
  await rail.locator('[data-outline-beats="rail"]').getByRole("button", { name: /未拆的信$/ }).click();
  // 创作页那个第 3 章的标签开着（作者 11-19 多开，单子 order-1119-layout-text D 第 2 条：点到已经开着的弹小列表，点头一行切过去，`pickOpenCopy`）：挑它，选第二拍、滚到它照旧。
  await pickOpenCopy(page);

  // 回到创作页、还是这一章、选中的是第二拍：进了「未拆的信」的节拍模式（起止把手是它的）。
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(CHAPTER);
  await expect(page.getByRole("slider", { name: "调整节拍「未拆的信」结束段落" })).toBeVisible();
  await expect(page.getByRole("button", { name: "完成节拍范围调整" })).toContainText("未拆的信");
  // 正文滚到它：这一拍的起点把手在正文看得见的那一截里。
  const inView = await page.evaluate(() => {
    const editor = document.querySelector<HTMLElement>('[role="textbox"][aria-label="章节正文"]')!;
    const scroll = editor.closest<HTMLElement>(".overflow-y-auto")!.getBoundingClientRect();
    const grip = document.querySelector<HTMLElement>('[aria-label="调整节拍「未拆的信」起始段落"]')!.getBoundingClientRect();
    return grip.top >= scroll.top && grip.bottom <= scroll.bottom;
  });
  expect(inView).toBe(true);
  await page.mouse.move(4, 4);
  await page.screenshot({ path: resolve(SHOTS, "4-picked-second.png"), animations: "disabled" });
});
