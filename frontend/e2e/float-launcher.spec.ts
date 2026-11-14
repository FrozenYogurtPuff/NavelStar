import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { openFloatList } from "./lib/floatList";
import { railItem } from "./lib/nav";

/**
 * 浮窗那颗常驻按钮能拖（作者 09-29：「浮窗的action button也应该像协作的一样能随意拖动」），在真浏览器里拖一遍：
 *
 * 默认那一处悬停 → 列表在按钮上面、左边齐 → 真鼠标把按钮拖到右上角 → 拖完列表是收着的（拖不算点）→ 点一下列表开，在按钮**下面**、
 * **右边齐**（往左长），整个在窗口里、贴着按钮 → 窗口缩小，按钮夹回窗口里。
 *
 * jsdom 那一份（`src/variants/float-launcher-drag.test.tsx`）问得到拖法是不是和协作那颗同一份、翻边的规则；问不到**真排版下列表是不是
 * 贴着按钮、在不在窗口里**。截图放 `.tmp/cards-f3/`。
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

test("浮窗按钮：真鼠标拖到右上角，拖不算点；点一下列表贴着按钮往下、往左弹，整个在窗口里；窗口缩小按钮夹回来", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();

  // —— 默认那一处（左下角）：悬停，列表在按钮上面、左边齐。——
  await openFloatList(page);
  let button = await box(launcher(page));
  let shown = await box(list(page));
  expect(shown.y + shown.height).toBeLessThanOrEqual(button.y);
  expect(Math.abs(shown.x - button.x)).toBeLessThanOrEqual(1);

  // —— 真拖到右上角：按钮跟着走，拖完列表收着。——
  await drag(page, center(button), { x: 1280 - 40, y: 40 });
  button = await box(launcher(page));
  expect(Math.round(button.x)).toBe(1280 - 40 - 22);
  expect(Math.round(button.y)).toBe(40 - 22);
  await expect(list(page)).toBeHidden();

  // —— 点一下：列表开，在按钮下面、右边齐（往左长），贴着按钮（中间只隔那道 8px 的缝），整个在窗口里。——
  await launcher(page).click();
  await expect(list(page)).toBeVisible();
  shown = await box(list(page));
  const viewport = { width: 1280, height: 800 };
  expect(inside(shown, viewport)).toBe(true);
  expect(shown.y).toBeGreaterThanOrEqual(button.y + button.height);
  expect(shown.y - (button.y + button.height)).toBeLessThanOrEqual(9);
  expect(Math.abs(shown.x + shown.width - (button.x + button.width))).toBeLessThanOrEqual(1);
  await page.screenshot({ path: resolve(SHOTS, "5-launcher-dragged-top-right.png"), clip: { x: 900, y: 0, width: 380, height: 360 } });

  // —— 再点一下收起；窗口缩小，按钮夹回窗口里。——
  await launcher(page).click();
  await expect(list(page)).toBeHidden();
  await page.setViewportSize({ width: 900, height: 600 });
  await expect.poll(async () => inside(await box(launcher(page)), { width: 900, height: 600 })).toBe(true);
  button = await box(launcher(page));
  expect(Math.round(button.x)).toBe(900 - 44);
});
