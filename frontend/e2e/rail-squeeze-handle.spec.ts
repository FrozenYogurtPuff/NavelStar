import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 左栏拖宽到中间那一块糊上之后，左栏那条拖动边照样拖得回来（fe 10-12 报告 `report-fe-world-rail.md`「要你定的」第 1 条，CONTROL 定了修：
 * 「糊的样子不变……只有左栏右沿那条拖动边在糊上时照样抓得到、拖得动、键盘也够得着」）。
 *
 * 没换位置时故事计划几页、世界观总览糊的是整个中间那一格、连左栏一起（`inert` + 模糊，`narrow-plan-views.spec.ts` 守着），原来那条边在
 * 左栏里面，跟着 `inert`：拖宽把中间挤糊了，拖它回来的那条边点不动、Tab 不进。现在那条边挂在糊外面那一层（`src/variants/LeftRail.tsx`
 * 「拖动边不在这一栏里面」）。真浏览器、真鼠标、真键盘，世界观、故事线各一遍：
 *
 * - 协作栏 760、左栏真鼠标拖到 420：中间那一块窄过它的最小可用宽度，糊上；糊的那一层里有左栏（规矩照旧）。
 * - 糊着点清单里的一行：照旧点不动（右边那一块不换）。
 * - 抓左栏那条边（看得见的那一截正中打到的就是它）往窄里拖：拖到半路截图；松手宽度变了、糊撤了。
 * - 键盘：糊着时从头按 Tab 停得到那条边上，← 一下窄 16，Shift+← 一下窄 64，窄到放得下糊自己撤掉，焦点还在边上。
 *
 * 截图 `.tmp/fe-world-rail-fix1/`。
 *
 * 作者 11-14 批的左侧导航（单子 order-left-rail）：各页的左栏住进**常驻的列表栏**（`LeftRail.tsx` 的 `ListColumn`），不在中间那一格里了——~~糊的
 * 那一层里有左栏、糊着点清单那一行照旧点不动~~：中间糊上时列表栏不糊，清单照常点得动（点了右边那一块跟着换，只是它还糊着）；拖动边就在列表栏右沿上，
 * 糊着照样抓得到、拖得回来（这一条要守的那件事没变）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-world-rail-fix1");
const KEY = "navelstar.appearance.v1";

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
  if (found === null) throw new Error("量不到这个元素");
  return found;
}

const rail = (page: Page) => page.locator("aside[data-float-rail]");
/** 按 DOM 认、不按读屏名：拖动边要是被放回糊里面（`inert`），读屏树里就没有它，按名字找只会等到超时，红得看不出为什么。 */
const handle = (page: Page) => page.locator('[data-resize-handle="left"]');

type Where = "世界观" | "故事线";

async function open(page: Page, where: Where) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await page.evaluate((key) => window.localStorage.setItem(key, JSON.stringify({ rightWidth: 760 })), KEY);
  await page.reload();
  if (where === "世界观") {
    await railItem(page, "设定卡").click();
    await expect(page.locator('[data-pane-fit="世界观"]')).toBeVisible();
  } else {
    await page.getByRole("button", { name: "故事线", exact: true }).click();
    await expect(page.locator('[data-pane-fit="故事线"]')).toBeVisible();
  }
}

async function storedLeft(page: Page): Promise<number | undefined> {
  return page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "{}").leftWidth, KEY);
}

/** 左栏多宽：量列表栏那一整栏（作者 11-14 起常驻，里面那个 `aside` 比它窄 1px——栏右边那条线）。 */
async function railWidth(page: Page): Promise<number> {
  return Math.round((await box(page.locator("[data-list-column]"))).width);
}

/** 拖动边看得见的那一截正中，并问那一点打到的是不是它（糊着的话打到的要还是它，不是糊的那一层、也不是它后面的东西）。 */
async function grabPoint(page: Page): Promise<{ x: number; y: number }> {
  const point = await handle(page).evaluate((node) => {
    const r = node.getBoundingClientRect();
    const x = r.left + r.width / 2;
    const y = Math.max(r.top, 0) / 2 + Math.min(r.bottom, window.innerHeight) / 2;
    const hit = document.elementFromPoint(x, y);
    return { x, y, height: r.height, hit: hit === node, got: hit === null ? null : `${hit.tagName}${hit.closest("[inert]") !== null ? "（在 inert 里）" : ""}` };
  });
  expect(point.height, "拖动边没高度").toBeGreaterThan(20);
  expect(point.hit, `拖动边正中打不到它：${JSON.stringify(point)}`).toBe(true);
  return { x: point.x, y: point.y };
}

/** 糊的那一层（`data-squeezed`）：有没有、`inert`、里面有没有这一页的左栏。 */
async function veil(page: Page) {
  return page.evaluate(() => {
    const layers = [...document.querySelectorAll<HTMLElement>("[data-squeezed]")];
    const holder = layers.find((one) => one.querySelector("aside[data-float-rail]") !== null) ?? null;
    return { count: layers.length, holdsRail: holder !== null, inert: holder?.hasAttribute("inert") ?? false };
  });
}

/** 这一页清单里的一行，和点了它右边那一块会变成什么样（用来问「点不动」）。按 DOM 认：糊着时那一行 `inert`，读屏树里没有它。 */
function listRow(page: Page, where: Where) {
  if (where === "世界观") {
    // 标题那一格 10-21 起是折行的 `textarea`（`OneLineTitle`）：按名字认，~~`input[aria-label=…]`~~。
    const title = page.locator('[data-world-main] [aria-label="设定标题"]');
    return { row: page.locator('[data-world-list] button[aria-label="程录事"]'), state: () => title.inputValue() };
  }
  const pane = page.locator('[data-pane-fit="故事线"]');
  return {
    row: rail(page).locator("button", { hasText: "北衙旧案" }).first(),
    state: async () => `主线 ${await pane.locator('section[aria-label="主线"]').count()}，北衙旧案 ${await pane.locator('section[aria-label="北衙旧案"]').count()}`,
  };
}

async function squeezeByDragging(page: Page, where: Where) {
  // ~~232~~：缺省 240（作者 11-14 批的左侧导航）。量的是列表栏那一整栏（`railWidth`）。
  expect(await railWidth(page)).toBe(240);
  expect((await veil(page)).count, `${where}：开头就糊着`).toBe(0);
  const { x, y } = await grabPoint(page);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 90, y, { steps: 4 });
  await page.mouse.move(x + 188, y, { steps: 6 });
  await page.mouse.up();
  await page.mouse.move(700, 5);
  expect(await storedLeft(page)).toBe(420);
  // 糊上了；~~糊的那一层连左栏一起~~——左栏在列表栏里，不在糊里面。
  await expect.poll(async () => (await veil(page)).count, { message: `${where}：拖到 420 没把中间糊上` }).toBeGreaterThan(0);
  expect((await veil(page)).holdsRail, `${where}：左栏被糊进去了`).toBe(false);
}

for (const where of ["世界观", "故事线"] as const) {
  test(`${where}（没换位置）：左栏拖到 420 把中间糊上 → 清单照旧点不动 → 抓左栏那条边往回拖，宽度变了、糊撤了`, async ({ page }) => {
    await open(page, where);
    await squeezeByDragging(page, where);

    // 糊着点清单里的一行：~~照旧点不动~~ 列表栏不糊、点得动，右边那一块跟着换（它还糊着）。按坐标点，同原来。
    const { row, state } = listRow(page, where);
    const before = await state();
    const at = await row.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.click(at.x, at.y);
    await page.mouse.move(700, 5);
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    await expect.poll(state, { message: `${where}：糊着点了清单那一行，右边没跟着换（列表栏不该糊）` }).not.toBe(before);

    // 抓左栏那条边往窄里拖：糊着也抓得到；拖到半路（还糊着）截一张。
    const { x, y } = await grabPoint(page);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 12, y, { steps: 3 });
    expect((await veil(page)).count, `${where}：拖到半路该还糊着（截图要的是糊着抓着边的那一下）`).toBeGreaterThan(0);
    await page.screenshot({ path: resolve(SHOTS, `1-${where}-squeezed-dragging-back.png`), animations: "disabled" });
    await page.mouse.move(x - 100, y, { steps: 4 });
    await page.mouse.move(x - 160, y, { steps: 6 });
    await page.mouse.up();
    await page.mouse.move(700, 5);

    expect(await storedLeft(page)).toBe(260);
    expect(await railWidth(page)).toBe(260);
    await expect.poll(async () => (await veil(page)).count, { message: `${where}：拖回 260 糊没撤` }).toBe(0);
    // 撤了以后清单照常点得动。
    await row.click();
    await expect.poll(state, { message: `${where}：糊撤了，清单那一行还是点不动` }).not.toBe(before);
    await page.screenshot({ path: resolve(SHOTS, `2-${where}-after-drag-back.png`), animations: "disabled" });
  });

  test(`${where}（没换位置）：糊着时从头按 Tab 停得到左栏那条边，← / Shift+← 拖窄，窄到放得下糊自己撤掉`, async ({ page }) => {
    await open(page, where);
    await squeezeByDragging(page, where);

    // 焦点挪开（拖的时候按下去，焦点落在那条边上了），从页面开头按 Tab。
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    let reached = false;
    // ~~60 下~~ 200 下：图标栏十来项、书名那一行、列表栏里整张清单（每行带 ↗ ×）都排在那条边前面（作者 11-14 批的左侧导航）。
    for (let step = 0; step < 200 && !reached; step += 1) {
      await page.keyboard.press("Tab");
      reached = await page.evaluate(() => document.activeElement?.getAttribute("data-resize-handle") === "left");
    }
    expect(reached, `${where}：糊着时按 Tab 停不到左栏那条边上`).toBe(true);

    await page.keyboard.press("ArrowLeft");
    expect(await storedLeft(page)).toBe(420 - 16);
    // ~~`holdsRail`~~：左栏在列表栏里、不在糊里面，问中间那一格还糊着没有。
    expect((await veil(page)).count, `${where}：窄 16 还该糊着`).toBeGreaterThan(0);
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Shift+ArrowLeft");
    expect(await storedLeft(page)).toBe(420 - 16 - 128);
    await expect.poll(async () => (await veil(page)).count, { message: `${where}：键盘拖到 276 糊没撤` }).toBe(0);
    expect(await page.evaluate(() => document.activeElement?.getAttribute("data-resize-handle") ?? null), "焦点不在那条边上了").toBe("left");
  });
}
