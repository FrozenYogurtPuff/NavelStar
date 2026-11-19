import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { openFloatList } from "./lib/floatList";
import { pinRail, railItem } from "./lib/nav";

/**
 * 浮窗那颗按钮在图标栏下面那一组里，**不能拖**（作者 11-14 批的左侧导航，单子 order-left-rail：「浮窗」进图标栏）——~~常驻按钮能拖（作者 09-29：
 * 「浮窗的action button也应该像协作的一样能随意拖动」），在真浏览器里拖一遍~~。现在在真浏览器里看：
 *
 * 悬停 → 列表在按钮**右边**、底边和按钮齐、往上长，贴着按钮（隔 8px 的缝），整个在窗口里 → 真鼠标按住往右上拖一大段，按钮不挪、拖完列表收着
 * （拖不算点）→ 点一下开、再点一下收 → 窗口变矮，~~按钮和列表照样整个在窗口里~~浮窗挪进了「更多」（作者 11-17：空间不够时左下那几颗挪进「更多」，
 * 单子 order-rail-overflow），从「更多」里那一行开列表，列表整个在窗口里、贴着「更多」。
 *
 * 前半段在 1280×**900** 量：~~1280×800~~ 那个高度放不下，浮窗已经在「更多」里了（`rail-overflow.spec.ts` 那张表：1280×800 挪历史、设置、浮窗）。
 *
 * jsdom 那一份（`src/variants/float-launcher-drag.test.tsx`）问得到它不走拖法（模块探针）、列表往右弹那个记号；~~翻边的规则~~（跟着拿掉了）。
 * 问不到**真排版下列表是不是贴着按钮、在不在窗口里**。截图放 `.tmp/cards-f3/`。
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
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await page.mouse.up();
}

const launcher = (page: Page) => page.getByRole("button", { name: "浮窗", exact: true });
const list = (page: Page) => page.locator("[data-float-list]");

function inside(inner: Box, viewport: { width: number; height: number }): boolean {
  return inner.x >= 0 && inner.y >= 0 && inner.x + inner.width <= viewport.width && inner.y + inner.height <= viewport.height;
}

test("浮窗按钮（图标栏里那一项）：悬停列表在按钮右边、底边齐、整个在窗口里；真鼠标拖它不挪；悬停着点一下收、再点开；窗口变矮挪进「更多」，从那里开的列表照样在窗口里", async ({ page }) => {
  // 「列表在按钮右边、底边齐」「窗口变矮挪进更多」说的是竖着在左那一条：11-19 起图标栏缺省在上，这一条钉在左边，判据不改（四个位置各往哪弹在 rail-position.spec.ts）。
  await pinRail(page, "left");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  const rail = await box(page.locator("[data-icon-rail]"));

  // —— 悬停：列表在按钮右边、底边齐（往上长），贴着按钮，整个在窗口里。——
  await openFloatList(page);
  const button = await box(launcher(page));
  expect(button.x >= rail.x - 0.5 && button.x + button.width <= rail.x + rail.width + 0.5, "按钮不在图标栏里").toBe(true);
  let shown = await box(list(page));
  expectBeside(shown, button, { width: 1280, height: 900 });
  await page.screenshot({ path: resolve(SHOTS, "5-launcher-in-rail.png"), clip: { x: 0, y: 500, width: 420, height: 400 } });

  // —— 真鼠标按住往右上拖一大段：按钮不挪，拖完列表收着。——
  await page.mouse.move(700, 300);
  await expect(list(page)).toBeHidden();
  await drag(page, center(button), { x: 1280 - 40, y: 40 });
  await page.mouse.move(700, 300);
  expect(await box(launcher(page))).toEqual(button);
  await expect(list(page)).toBeHidden();

  // —— 悬停着点一下收、再点一下开，位置同悬停（鼠标移上去就开了，点是开 / 收来回换——圆钮那时候起就是这样）。——
  await launcher(page).hover();
  await expect(list(page)).toBeVisible();
  await launcher(page).click();
  await expect(list(page)).toBeHidden();
  await launcher(page).click();
  await expect(list(page)).toBeVisible();
  shown = await box(list(page));
  expectBeside(shown, button, { width: 1280, height: 900 });
  await page.mouse.move(700, 300);
  await expect(list(page)).toBeHidden();

  // —— 窗口变矮：图标栏放不下，浮窗挪进「更多」（图标栏里没有那颗按钮了）；从「更多」里那一行开列表，整个在窗口里、贴着「更多」往右弹。——
  // ~~按钮照样整个在窗口里~~：作者 11-17 起矮了就挪进「更多」，不再留在图标栏里。
  await page.setViewportSize({ width: 900, height: 600 });
  const more = railItem(page, "更多");
  await expect(page.locator("[data-icon-rail] [data-float-launcher-button]")).toHaveCount(0);
  await expect.poll(async () => inside(await box(more), { width: 900, height: 600 })).toBe(true);
  await more.click();
  await page.locator("[data-rail-more-menu]").getByRole("button", { name: "浮窗", exact: true }).click();
  await expect(list(page)).toBeVisible();
  expectBeside(await box(list(page)), await box(more), { width: 900, height: 600 });
  await page.keyboard.press("Escape");
  await expect(list(page)).toHaveCount(0);
});

function expectBeside(shown: Box, button: Box, viewport: { width: number; height: number }) {
  expect(inside(shown, viewport), `列表不整个在窗口里：${JSON.stringify(shown)}`).toBe(true);
  expect(shown.x, "列表压着按钮").toBeGreaterThanOrEqual(button.x + button.width);
  expect(shown.x - (button.x + button.width), "列表离按钮太远").toBeLessThanOrEqual(16);
  expect(Math.abs(shown.y + shown.height - (button.y + button.height)), "列表底边和按钮不齐").toBeLessThanOrEqual(1);
}
