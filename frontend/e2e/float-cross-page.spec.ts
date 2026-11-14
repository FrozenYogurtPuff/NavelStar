import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { openFloatList } from "./lib/floatList";
import { railItem } from "./lib/nav";

/**
 * 浮窗跨页（作者 09-29：「action button 跨页面，在其他页面也应该显示按钮和浮窗，就像AI协作按钮一样」），真浏览器里走一遍：
 *
 * 创作页开一个窗口、开第 3 章 → 切到世界观页：窗口在原处、还是那张卡 → 世界观页再开一个窗口、开「沈砚」→ 故事计划页两个都在 →
 * 切回创作页两个都在、各是各的卡。每一页按钮没拖过时的默认位置在**窗口左下角**（离左边、离底各 24px，作者 10-11；~~这一页左栏右边
 * 24px~~），不压底部协作栏。回到书架：按钮和窗口都不在。左下角让不让、和左栏底下的控件叠不叠在 `float-fab-corner.spec.ts`。
 *
 * 截图放 `.tmp/cards-f3/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/cards-f3");

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
  await mkdir(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

type Box = { x: number; y: number; width: number; height: number };

async function box(locator: Locator): Promise<Box> {
  const found = await locator.boundingBox();
  if (found === null) throw new Error("量不到这个元素（不在屏幕上？）");
  return found;
}

const center = (b: Box) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + (to.x - from.x) / 4, from.y + (to.y - from.y) / 4, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

const launcher = (page: Page) => page.getByRole("button", { name: "浮窗", exact: true });
const allFrames = (page: Page) => page.locator("[data-float-window]");

async function newWindow(page: Page, at: { x: number; y: number }): Promise<Locator> {
  const before = await allFrames(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-float-window")));
  await (await openFloatList(page)).getByRole("button", { name: /新建窗口/ }).click();
  await expect(allFrames(page)).toHaveCount(before.length + 1);
  const after = await allFrames(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-float-window")));
  const win = page.locator(`[data-float-window="${after.find((one) => !before.includes(one))!}"]`);
  const blank = await box(win.locator("[data-float-drag]"));
  const origin = await box(win);
  await drag(page, center(blank), { x: center(blank).x + (at.x - origin.x), y: center(blank).y + (at.y - origin.y) });
  const corner = await box(win.locator('[data-float-resize="bottom-right"]'));
  await drag(page, center(corner), { x: at.x + 400, y: at.y + 420 });
  return win;
}

async function openFromDirectory(win: Locator, key: string) {
  if ((await win.locator("[data-float-sidebar]").count()) === 0) await win.getByRole("button", { name: "目录" }).click();
  const row = win.locator(`[data-float-sidebar] button[data-row-id="${key}"]`);
  if ((await row.count()) === 0) await win.locator(`[data-float-sidebar] [data-row-id="group:${key.split(":")[0]}"]`).click();
  await row.click();
  await expect(win.locator(`[data-float-body] [data-card="${key}"]`)).toBeVisible();
}

const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

/**
 * 按钮在图标栏下面那一组里（作者 11-14 批的左侧导航：「浮窗」是图标栏的一项、不能拖）——~~没拖过时窗口左下角，离左边、离底各 24px
 * （~~在这一页左栏右边 24px，不压左栏~~，作者 10-11 挪到左栏的左下角）~~。整个在图标栏里、不压列表栏和输入框，整个在窗口里。
 */
async function launcherSitsClear(page: Page) {
  const button = await box(launcher(page));
  const viewport = page.viewportSize()!;
  const rail = await box(page.locator("[data-icon-rail]"));
  expect(button.x >= rail.x - 0.5 && button.x + button.width <= rail.x + rail.width + 0.5, "浮窗按钮不在图标栏里（横着）").toBe(true);
  expect(button.y >= rail.y - 0.5 && button.y + button.height <= rail.y + rail.height + 0.5, "浮窗按钮不在图标栏里（竖着）").toBe(true);
  expect(overlaps(button, await box(page.locator("[data-list-column]")))).toBe(false);
  const composer = page.getByRole("textbox", { name: "对这一章说点什么" });
  if (await composer.isVisible()) expect(overlaps(button, await box(composer))).toBe(false);
  expect(button.x >= 0 && button.y >= 0 && button.x + button.width <= viewport.width && button.y + button.height <= viewport.height).toBe(true);
}

test("跨页：创作页开卡 → 世界观页窗口和卡都在（原处）→ 世界观页再开一张 → 故事计划、创作页两张都在；各页按钮在图标栏里；书架上没有", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await launcherSitsClear(page);

  // —— 创作页：开一个窗口，开第 3 章。——
  const first = await newWindow(page, { x: 520, y: 90 });
  await openFromDirectory(first, "chapter:c3");
  const firstAt = await box(first);

  // —— 世界观页：窗口在原处、还是那张卡；按钮在，窗口左下角（~~离清单那一栏 24px~~）。——
  await railItem(page, "设定卡").click();
  await expect(page.getByPlaceholder("搜索设定与参考资料")).toBeVisible();
  await expect(first).toBeVisible();
  expect(await box(first)).toEqual(firstAt);
  await expect(first.locator('[data-float-body] [data-card="chapter:c3"]')).toBeVisible();
  await launcherSitsClear(page);

  // —— 世界观页再开一张。——
  const second = await newWindow(page, { x: 960, y: 140 });
  await openFromDirectory(second, "concept:k1");
  await page.screenshot({ path: resolve(SHOTS, "6-world-page-two-windows.png") });

  // —— 故事计划页：两个都在；按钮在窗口左下角（~~离故事线那一栏 24px~~）。——
  await railItem(page, "故事线").click();
  await expect(allFrames(page)).toHaveCount(2);
  await expect(first.locator('[data-float-body] [data-card="chapter:c3"]')).toBeVisible();
  await expect(second.locator('[data-float-body] [data-card="concept:k1"]')).toBeVisible();
  await launcherSitsClear(page);
  await page.screenshot({ path: resolve(SHOTS, "7-plan-page-launcher.png") });

  // —— 回创作页：两个都在，各是各的卡。——
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await expect(allFrames(page)).toHaveCount(2);
  expect(await box(first)).toEqual(firstAt);
  await expect(first.locator('[data-float-body] [data-card="chapter:c3"]')).toBeVisible();
  await expect(second.locator('[data-float-body] [data-card="concept:k1"]')).toBeVisible();

  // —— 「在主界面打开 ↗」从浮窗跳到世界观页：窗口照样在。——
  await second.getByRole("button", { name: "在主界面打开" }).click();
  await expect(page.getByPlaceholder("搜索设定与参考资料")).toBeVisible();
  await expect(allFrames(page)).toHaveCount(2);
  await expect(second.locator('[data-float-body] [data-card="concept:k1"]')).toBeVisible();

  // —— 回到书架：按钮和窗口都不在。——
  await page.getByRole("button", { name: "回到书架" }).click();
  await expect(launcher(page)).toHaveCount(0);
  await expect(allFrames(page)).toHaveCount(0);
});
