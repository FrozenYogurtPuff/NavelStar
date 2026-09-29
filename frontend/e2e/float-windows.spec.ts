import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { FLOAT_TAB_STRIP_HEIGHT, floatLayoutKey } from "../src/floatLayout";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 正文界面的浮窗外壳（作者 2026-09-29），在真浏览器里从头走一遍：新建两个窗口 → 开标签 → 挪标签顺序 → 拖一个标签拆出去 →
 * 拖位置 → 改大小 → 调透明度 → 最小化 → 从列表点回来 → 刷新 → 从列表点开还在原处。
 *
 * jsdom 那一份（`src/variants/float-windows.test.tsx`）问得到「界面按哪几个数画」，问不到**真排版下指针落在哪、谁接住了**：标签页
 * 挪顺序要量标签页的真宽度，拆标签要真的把指针拖出那一条，悬停出列表要真的有鼠标进出。这些只有这里量得到。
 *
 * **只听不拦**（README 第 1 条）：`page.on("request")` 记下这一路上发往 `/api` 的每一个请求——浮窗的布局只落在 localStorage，一个都不该有。
 */

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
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

/** 真鼠标：按下、分几步挪过去、松手。 */
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + (to.x - from.x) / 4, from.y + (to.y - from.y) / 4, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

const launcher = (page: Page) => page.getByRole("button", { name: "浮窗", exact: true });
const list = (page: Page) => page.locator("[data-float-list]");
const row = (page: Page, windowId: string) => page.locator(`[data-float-row="${windowId}"]`);
const frame = (page: Page, windowId: string) => page.locator(`[data-float-window="${windowId}"]`);
const allFrames = (page: Page) => page.locator("[data-float-window]");

/** 把鼠标挪开（让列表收起），再悬停到按钮上。 */
async function openList(page: Page) {
  await page.mouse.move(720, 120);
  await expect(list(page)).toBeHidden();
  await launcher(page).hover();
  await expect(list(page)).toBeVisible();
}

async function createWindow(page: Page): Promise<string> {
  const before = await allFrames(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-float-window")));
  await openList(page);
  await list(page).getByRole("button", { name: /新建窗口/ }).click();
  await expect(allFrames(page)).toHaveCount(before.length + 1);
  const after = await allFrames(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-float-window")));
  const created = after.find((id) => !before.includes(id));
  if (created == null) throw new Error("没有多出一个窗口");
  return created;
}

async function tabIds(page: Page, windowId: string): Promise<string[]> {
  return frame(page, windowId)
    .locator("[data-float-tab]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-float-tab") ?? ""));
}

async function zOf(page: Page, windowId: string): Promise<number> {
  return frame(page, windowId).evaluate((node) => Number((node as HTMLElement).style.zIndex));
}

/** 标签条那一层实际显示出来的不透明度：从它往上把每一层计算出来的 opacity 乘起来。 */
async function shellOpacity(page: Page, windowId: string): Promise<number> {
  return frame(page, windowId)
    .locator("[data-float-tabstrip]")
    .evaluate((node) => {
      let product = 1;
      for (let at: Element | null = node; at !== null; at = at.parentElement) product *= Number(getComputedStyle(at).opacity);
      return product;
    });
}

test("浮窗外壳：两个窗口、开标签、拆标签、拖、缩放、透明度、最小化、从列表点回来、刷新后还在原处", async ({ page }) => {
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();

  // 应用自己开页时会发几条（读设置、探模型那一次 `POST /agent/chat`），有的会晚到。等它们落定再开始记：
  // 这里问的是「浮窗这一路发没发请求」，不是「应用开着时安不安静」（那一问在 `no-outbound.spec.ts`）。
  await page.waitForLoadState("networkidle");
  const api: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/")) api.push(`${request.method()} ${request.url()}`);
  });

  // —— 常驻按钮，默认一个窗口都没有；悬停出列表，只有「新建窗口」。——
  await expect(launcher(page)).toBeVisible();
  await expect(allFrames(page)).toHaveCount(0);
  await openList(page);
  await expect(page.locator("[data-float-row]")).toHaveCount(0);
  await expect(list(page).getByRole("button")).toHaveText(["+新建窗口"]);

  // —— 新建两个：默认 1/5 × 1/5，不完全重叠，后建的在上面。——
  const a = await createWindow(page);
  const b = await createWindow(page);
  const viewport = page.viewportSize()!;
  const aBox = await box(frame(page, a));
  expect(Math.round(aBox.width)).toBe(Math.round(viewport.width / 5));
  expect(Math.round(aBox.height)).toBe(Math.round(viewport.height / 5));
  const bBox = await box(frame(page, b));
  expect([bBox.x, bBox.y]).not.toEqual([aBox.x, aBox.y]);
  expect(await zOf(page, b)).toBeGreaterThan(await zOf(page, a));

  // B 挪开：按住它标签条右边那截空白拖。
  const bBlank = await box(frame(page, b).locator("[data-float-drag]"));
  await drag(page, center(bBlank), { x: center(bBlank).x + 320, y: center(bBlank).y + 240 });
  const bMoved = await box(frame(page, b));
  expect(Math.round(bMoved.x - bBox.x)).toBe(320);
  expect(Math.round(bMoved.y - bBox.y)).toBe(240);
  // 点一下 A 的正文空白处：A 到最上面；按在正文空白处拖不动。
  const aBody = await box(frame(page, a).locator("[data-float-body]"));
  await drag(page, center(aBody), { x: center(aBody).x + 80, y: center(aBody).y + 60 });
  expect(await box(frame(page, a))).toEqual(aBox);
  expect(await zOf(page, a)).toBeGreaterThan(await zOf(page, b));

  // —— 开标签：A 上「+」一下，两个；列表里那一行跟着变成 (2)。——
  await frame(page, a).getByRole("button", { name: "新标签页", exact: true }).click();
  const [t1, t2] = await tabIds(page, a);
  expect([t1, t2].every(Boolean)).toBe(true);
  await openList(page);
  await expect(row(page, a).locator("[data-float-row-count]")).toHaveText("(2)");

  // —— 在标签条里左右拖 = 挪顺序：把第二个（当前那个）拖到第一个左边。——
  const firstTab = await box(frame(page, a).locator(`[data-float-tab="${t1}"]`));
  const secondTab = await box(frame(page, a).locator(`[data-float-tab="${t2}"]`));
  await drag(page, { x: secondTab.x + 12, y: center(secondTab).y }, { x: firstTab.x + 4, y: center(secondTab).y });
  expect(await tabIds(page, a)).toEqual([t2, t1]);
  await expect(allFrames(page)).toHaveCount(2);

  // 再开一个：三个。一排放得下（别的那几个变窄、藏起小叉），不用滚。
  await frame(page, a).getByRole("button", { name: "新标签页", exact: true }).click();
  const t3 = (await tabIds(page, a))[2];
  await openList(page);
  await expect(row(page, a).locator("[data-float-row-count]")).toHaveText("(3)");
  const strip = await box(frame(page, a).getByRole("tablist"));
  for (const id of [t2, t1, t3]) {
    const tab = await box(frame(page, a).locator(`[data-float-tab="${id}"]`));
    expect(tab.x).toBeGreaterThanOrEqual(strip.x - 0.5);
    expect(tab.x + tab.width).toBeLessThanOrEqual(strip.x + strip.width + 0.5);
  }

  // —— 拖一个标签出标签条：多一个窗口、里面就是它、大小同 A；A 少一个。——
  const detaching = await box(frame(page, a).locator(`[data-float-tab="${t1}"]`));
  const drop = { x: center(detaching).x + 60, y: center(detaching).y + 260 };
  await page.mouse.move(detaching.x + 12, center(detaching).y);
  await page.mouse.down();
  await page.mouse.move(drop.x, drop.y, { steps: 12 });
  // 拖的路上有一个虚线框说「松手新窗口在这里」。
  await expect(page.locator("[data-float-ghost]")).toBeVisible();
  await page.mouse.up();
  await expect(page.locator("[data-float-ghost]")).toHaveCount(0);
  await expect(allFrames(page)).toHaveCount(3);
  expect(await tabIds(page, a)).toEqual([t2, t3]);
  const c = (await allFrames(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-float-window") ?? ""))).find(
    (id) => id !== a && id !== b,
  )!;
  expect(await tabIds(page, c)).toEqual([t1]);
  const cBox = await box(frame(page, c));
  expect([Math.round(cBox.width), Math.round(cBox.height)]).toEqual([Math.round(aBox.width), Math.round(aBox.height)]);
  // 标签页摆回指针底下：新窗口的标签条竖着对准松手那一处。
  expect(Math.abs(cBox.y + FLOAT_TAB_STRIP_HEIGHT / 2 - drop.y)).toBeLessThanOrEqual(2);
  expect(await zOf(page, c)).toBeGreaterThan(await zOf(page, a));

  // —— 只剩一个标签页时拖它 = 拖整个窗口：C 挪了，窗口数不变。——
  const cTab = await box(frame(page, c).locator(`[data-float-tab="${t1}"]`));
  await drag(page, center(cTab), { x: center(cTab).x + 150, y: center(cTab).y - 90 });
  await expect(allFrames(page)).toHaveCount(3);
  const cMoved = await box(frame(page, c));
  expect([Math.round(cMoved.x - cBox.x), Math.round(cMoved.y - cBox.y)]).toEqual([150, -90]);

  // —— 拖 A 的位置、拖 A 的右下角改大小。——
  const aBlank = await box(frame(page, a).locator("[data-float-drag]"));
  await drag(page, center(aBlank), { x: center(aBlank).x - 260, y: center(aBlank).y - 170 });
  const aMoved = await box(frame(page, a));
  expect([Math.round(aMoved.x - aBox.x), Math.round(aMoved.y - aBox.y)]).toEqual([-260, -170]);
  const corner = await box(frame(page, a).locator('[data-float-resize="bottom-right"]'));
  await drag(page, center(corner), { x: center(corner).x + 140, y: center(corner).y + 90 });
  const aResized = await box(frame(page, a));
  expect([Math.round(aResized.width - aMoved.width), Math.round(aResized.height - aMoved.height)]).toEqual([140, 90]);
  expect([aResized.x, aResized.y]).toEqual([aMoved.x, aMoved.y]);

  // —— 透明度：键盘调。Home 到最左 = 10%；再往右五格 = 35%。~~整个窗口那一层变淡~~——作者 09-29 起拆两层：标签条这些外壳按滑条，
  //    卡片区的字衰减一半（`float-opacity.spec.ts` 逐块量）。这里量标签条那一层实际显示出来的不透明度。——
  const slider = frame(page, a).getByRole("slider", { name: "透明度" });
  await expect(slider).toHaveAttribute("aria-valuetext", "透明度 100%");
  await slider.focus();
  await page.keyboard.press("Home");
  await expect(slider).toHaveAttribute("aria-valuetext", "透明度 10%");
  expect(await shellOpacity(page, a)).toBeCloseTo(0.1, 6);
  for (let step = 0; step < 5; step += 1) await page.keyboard.press("ArrowRight");
  await expect(slider).toHaveAttribute("aria-valuetext", "透明度 35%");
  expect(await shellOpacity(page, a)).toBeCloseTo(0.35, 6);

  // —— 最小化 A → 列表那一行换成「放大」；点这一行 → A 回来、在原处、到最上面。——
  const aBefore = await box(frame(page, a));
  await frame(page, a).getByRole("button", { name: "最小化", exact: true }).click();
  await expect(frame(page, a)).toBeHidden();
  await openList(page);
  await expect(row(page, a).getByRole("button", { name: "放大", exact: true })).toBeVisible();
  await expect(row(page, a).getByRole("button", { name: "最小化", exact: true })).toHaveCount(0);
  await row(page, a).locator("[data-float-row-main]").click();
  await expect(frame(page, a)).toBeVisible();
  expect(await box(frame(page, a))).toEqual(aBefore);
  expect(await zOf(page, a)).toBeGreaterThan(Math.max(await zOf(page, b), await zOf(page, c)));

  // 这一路上没有一个请求打到后端：布局只在 localStorage。
  await page.waitForTimeout(300);
  expect(api).toEqual([]);
  // 布局按书分开记：这本书（包名）自己那一格。
  const layoutKey = floatLayoutKey(path.basename(world.packagePath));
  expect(await page.evaluate((key) => window.localStorage.getItem(key) !== null, layoutKey)).toBe(true);

  // —— 刷新：三个都在列表里、都是最小化，正文上一个窗口都没冒出来。——
  const remembered = {
    a: await box(frame(page, a)),
    b: await box(frame(page, b)),
    c: await box(frame(page, c)),
  };
  await page.reload();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await expect(allFrames(page)).toHaveCount(3);
  for (const id of [a, b, c]) await expect(frame(page, id)).toBeHidden();
  await openList(page);
  for (const id of [a, b, c]) {
    await expect(row(page, id)).toHaveAttribute("data-minimized", "");
    await expect(row(page, id).getByRole("button", { name: "放大", exact: true })).toBeVisible();
  }
  await expect(row(page, a).locator("[data-float-row-count]")).toHaveText("(2)");

  // 从列表点开：还在原来的位置、原来的大小、原来的透明度、原来的标签页。
  await row(page, a).locator("[data-float-row-main]").click();
  await expect(frame(page, a)).toBeVisible();
  expect(await box(frame(page, a))).toEqual(remembered.a);
  expect(await shellOpacity(page, a)).toBeCloseTo(0.35, 6);
  expect(await tabIds(page, a)).toEqual([t2, t3]);
  await openList(page);
  await row(page, c).getByRole("button", { name: "放大", exact: true }).click();
  await expect(frame(page, c)).toBeVisible();
  expect(await box(frame(page, c))).toEqual(remembered.c);
  await expect(frame(page, b)).toBeHidden();
});
