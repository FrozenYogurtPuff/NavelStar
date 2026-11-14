import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { modelProbeSettled } from "./lib/floatList";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 布局两处，真浏览器里量：
 *
 * 1. **浮窗那一项在图标栏左下角**（作者 11-14 批的左侧导航：「浮窗不再使用圆钮，而是改动到最左侧边栏，放到最左下角。最左下角有：浮窗、设置和更多」）：
 *    ~~浮窗那颗按钮没拖过时在窗口左下角、离左边离底各 24，左栏底下那一排、协作栏横着铺过来时让到它上面；拖到别处就待在拖到的地方~~（作者 10-11 /
 *    09-29）——圆钮没了，它是图标栏底下那一组的第一项（浮窗 / 设置 / 更多），每一页、协作栏收起、换过位置都在同一处；悬停出来的列表往右弹、
 *    在窗口里、不压着图标栏；不能拖（单子：「不再能拖」），点一下照旧开 / 收列表。
 * 2. **故事计划几页的左栏能拖宽、和创作页共用一个宽**（作者 10-12；11-14 起是常驻的列表栏，`ListColumn`）：真鼠标拖那条边，换页量列表栏的宽；
 *    刷新还在；换过位置照样；拖到 180 时各页不横向溢出、不和中间相交，时间轴夹在它的最窄 220。
 *
 * 截图 `.tmp/float-fab-corner/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/float-fab-corner");
/** 时间轴清单最窄画多宽（`src/variants/TimelineWorkbench.tsx` 的 `TIMELINE_RAIL_FLOOR`，e2e 不 import 产品代码，抄在这里）。~~300~~（作者 11-14 批的左侧导航）。 */
const TIMELINE_FLOOR = 220;
/** 七页共用的左栏缺省宽（`DEFAULT_APPEARANCE.leftWidth`，~~232~~ 作者 11-14 批的左侧导航改成 240）。 */
const LEFT_DEFAULT = 240;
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
  if (found === null) throw new Error("量不到这个元素（不在屏幕上？）");
  return found;
}

const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

const launcher = (page: Page) => page.getByRole("button", { name: "浮窗", exact: true });
const rail = (page: Page) => page.locator("aside[data-float-rail]");
const handle = (page: Page) => page.getByRole("separator", { name: "调整左侧栏宽度" });

type View = "创作" | "故事线" | "大纲" | "时间轴" | "时序图" | "世界观";
const PLAN_VIEWS = ["故事线", "大纲", "时间轴"] as const;

async function go(page: Page, view: View) {
  if (view === "创作") {
    await railItem(page, "正文").click();
    await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
    return;
  }
  if (view === "世界观") {
    await railItem(page, "设定卡").click();
    await expect(page.getByPlaceholder("搜索设定与参考资料")).toBeVisible();
    return;
  }
  await railItem(page, "故事线").click();
  await page.getByRole("button", { name: view, exact: true }).click();
  await expect(page.locator(`[data-pane-fit="${view}"]`)).toBeVisible();
}

/** 等一拍排版：按钮让不让是 layout effect 里量的，换页 / 改设置之后到下一帧才定。 */
async function settle(page: Page) {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

/*
  ~~`scrollRailsToEnd`、`railControls`、`sitsInCorner`（浮窗按钮没拖过时在窗口左下角、让到左栏底下那一排 / 协作栏上面、左栏滚到底时它底下没有
  控件）~~——作者 11-14 批的左侧导航把浮窗挪进了图标栏，量法换成下面的 `sitsInRail`。
*/

async function storedLeft(page: Page): Promise<number | undefined> {
  return page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "{}").leftWidth, KEY);
}

/** 左栏多宽：量列表栏那一整栏（`[data-list-column]`，作者 11-14 起常驻）——里面那个 `aside` 比它窄 1px（栏右边那条线）。 */
async function railWidth(page: Page): Promise<number> {
  return Math.round((await box(page.locator("[data-list-column]"))).width);
}

/** 真鼠标把左栏那条边拖到 `width` 宽（按住热区正中，横着挪 `width − 现在的宽`）。 */
async function dragRailTo(page: Page, width: number) {
  const now = await railWidth(page);
  const grip = await box(handle(page));
  const x = grip.x + grip.width / 2;
  const y = grip.y + grip.height / 3;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + (width - now) / 2, y, { steps: 4 });
  await page.mouse.move(x + (width - now), y, { steps: 6 });
  await page.mouse.up();
}

/** 左栏右边那一格：~~创作页是章树后面那一列，故事计划各视图是那一块~~——列表栏常驻以后，右边就是主区那一整列（`[data-main-column]`）。 */
function rightCell(page: Page, _view: View): Locator {
  return page.locator("[data-main-column]");
}

/** 这一页的左栏：不横向溢出（栏自己、里面会滚的那几层、页面），控件横向都在栏里、按钮上的字没被截，不和右边那一格相交。 */
async function railFits(page: Page, view: View, expected: number) {
  const where = `${view}（左栏 ${expected}）`;
  await settle(page);
  expect(await railWidth(page), `${where}：栏宽`).toBe(expected);
  const seen = await rail(page).evaluate((root) => {
    const rr = root.getBoundingClientRect();
    const describe = (one: Element) => `${one.tagName.toLowerCase()}「${(one.getAttribute("aria-label") ?? one.textContent ?? "").trim().slice(0, 14)}」`;
    const scrolls: string[] = [];
    const outside: string[] = [];
    const clipped: string[] = [];
    for (const one of [root, ...root.querySelectorAll<HTMLElement>("*")]) {
      if (one.closest("[data-resize-handle]") !== null) continue;
      const r = one.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (/(auto|scroll)/.test(getComputedStyle(one).overflowX) && one.scrollWidth > one.clientWidth + 1) scrolls.push(`${describe(one)} ${one.scrollWidth}>${one.clientWidth}`);
      if (/^(BUTTON|INPUT|SELECT|TEXTAREA|LABEL)$/.test(one.tagName) && (r.left < rr.left - 0.5 || r.right > rr.right + 0.5)) outside.push(describe(one));
      if (one.tagName === "BUTTON" && one.scrollWidth > one.clientWidth + 1) clipped.push(`${describe(one)} ${one.scrollWidth}>${one.clientWidth}`);
    }
    return { scrolls, outside, clipped, page: document.documentElement.scrollWidth > window.innerWidth };
  });
  expect(seen.scrolls, `${where}：横着滚了`).toEqual([]);
  expect(seen.outside, `${where}：控件露出栏外`).toEqual([]);
  expect(seen.clipped, `${where}：按钮上的字被截了`).toEqual([]);
  expect(seen.page, `${where}：整页横滚`).toBe(false);
  expect(overlaps(await box(rail(page)), await box(rightCell(page, view))), `${where}：和右边那一格相交`).toBe(false);
}

/** 浮窗那一项在图标栏底下那一组里：设置、更多都在它下面一格；悬停出来的列表往右弹、在窗口里、左边不压进图标栏。 */
async function sitsInRail(page: Page, where: string, at: Box | null): Promise<Box> {
  await settle(page);
  const button = await box(launcher(page));
  const nav = await box(page.locator("[data-icon-rail]"));
  expect(button.x >= nav.x && button.x + button.width <= nav.x + nav.width, `${where}：不在图标栏里`).toBe(true);
  const settings = await box(page.locator('[data-rail-item="settings"]'));
  const more = await box(page.locator('[data-rail-item="more"]'));
  expect(button.y + button.height, `${where}：浮窗该在设置上面`).toBeLessThanOrEqual(settings.y + 0.5);
  expect(settings.y + settings.height, `${where}：设置该在更多上面`).toBeLessThanOrEqual(more.y + 0.5);
  if (at !== null) expect({ x: Math.round(button.x), y: Math.round(button.y) }, `${where}：换了位置`).toEqual({ x: Math.round(at.x), y: Math.round(at.y) });
  await launcher(page).hover();
  const list = page.locator("[data-float-list]");
  await expect(list, `${where}：悬停没出列表`).toBeVisible();
  const shown = await box(list);
  const viewport = page.viewportSize()!;
  expect(shown.x, `${where}：列表压进了图标栏`).toBeGreaterThanOrEqual(nav.x + nav.width);
  expect(shown.y >= 0 && shown.y + shown.height <= viewport.height && shown.x + shown.width <= viewport.width, `${where}：列表出了窗口`).toBe(true);
  await page.mouse.move(viewport.width / 2, viewport.height / 2);
  await expect(list).toHaveCount(0, { timeout: 5_000 });
  return button;
}

test("浮窗那一项在图标栏左下角（浮窗 / 设置 / 更多）：每一页、协作栏收起、换过位置都在同一处；悬停出来的列表往右弹、在窗口里", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const VIEWS: View[] = ["创作", "故事线", "大纲", "时间轴", "时序图", "世界观"];
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await go(page, "创作");
  await modelProbeSettled(page);
  let first: Box | null = null;
  for (const view of VIEWS) {
    await go(page, view);
    first = await sitsInRail(page, `1440 ${view}`, first);
  }
  await page.screenshot({ path: resolve(SHOTS, "1-rail-float.png"), animations: "disabled" });

  // 协作栏收起：右下角那一颗（`CollabFab`，这一单不动）和图标栏里这一项不相干。
  await go(page, "创作");
  await page.getByRole("button", { name: "收起协作栏" }).click();
  await expect(page.getByRole("button", { name: "展开协作栏" })).toBeVisible();
  for (const view of VIEWS) {
    await go(page, view);
    await sitsInRail(page, `1440 收起 ${view}`, first);
  }
  await page.getByRole("button", { name: "展开协作栏" }).click();

  // 换过位置：图标栏不跟着换，这一项照旧在左下角。
  await page.evaluate((key) => window.localStorage.setItem(key, JSON.stringify({ panesSwapped: true })), KEY);
  await page.reload();
  await go(page, "创作");
  await modelProbeSettled(page);
  for (const view of VIEWS) {
    await go(page, view);
    await sitsInRail(page, `换过 ${view}`, first);
  }
});

/*
  ~~「浮窗按钮拖到别处：换页、换到要让开的那一页都待在拖到的地方」~~（作者 09-29「浮窗的action button也应该像协作的一样能随意拖动」）——作者 11-14
  批的左侧导航把它挪进了图标栏，单子：「圆钮原来会的（点开、悬停弹出全部浮窗的列表）都搬过来；不再能拖」。下面这一条反过来守：按住拖它不跟着走。
*/
test("浮窗那一项不能拖：按住往外拖，它待在图标栏里原处；悬停照旧出列表，点一下收、再点开", async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 760 });
  await page.goto(world.baseURL);
  await go(page, "创作");
  await modelProbeSettled(page);
  const from = await box(launcher(page));
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 200, from.y - 100, { steps: 4 });
  await page.mouse.move(600, 300, { steps: 8 });
  await page.mouse.up();
  await page.mouse.move(600, 380);
  const after = await box(launcher(page));
  expect({ x: Math.round(after.x), y: Math.round(after.y) }).toEqual({ x: Math.round(from.x), y: Math.round(from.y) });
  // ~~鼠标不在上面（不算悬停）：点一下开、再点一下收~~——真鼠标点之前先移上去，移上去就开了（悬停），点是开 / 收来回换（圆钮那时候起就是这样）。
  await expect(page.locator("[data-float-list]")).toHaveCount(0);
  await launcher(page).hover();
  await expect(page.locator("[data-float-list]")).toBeVisible();
  await launcher(page).click();
  await expect(page.locator("[data-float-list]")).toHaveCount(0);
  await launcher(page).click();
  await expect(page.locator("[data-float-list]")).toBeVisible();
});

test("故事计划几页的左栏和创作页共用一个宽：创作页拖到 300 → 各页 300；卷与章拖到 260 → 创作页 260，刷新还是；换过位置照样；拖到 180 各页放得下（时间轴夹在 220）", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await go(page, "创作");
  await modelProbeSettled(page);

  // —— 缺省：七页都是 240（~~章树、故事线、卷与章 232，时间轴夹到 300~~：作者 11-14 批的左侧导航，缺省 240、时间轴最窄 220，切页不跳宽）。——
  expect(await railWidth(page)).toBe(LEFT_DEFAULT);
  for (const view of PLAN_VIEWS) {
    await go(page, view);
    expect(await railWidth(page), view).toBe(LEFT_DEFAULT);
    await expect(handle(page), `${view}：左栏有拖动边`).toBeVisible();
  }

  // —— 创作页拖到 300：换到故事线、卷与章、时间轴都是 300。——
  await go(page, "创作");
  await dragRailTo(page, 300);
  expect(await railWidth(page)).toBe(300);
  expect(await storedLeft(page)).toBe(300);
  for (const view of PLAN_VIEWS) {
    await go(page, view);
    expect(await railWidth(page), view).toBe(300);
  }
  // 截图：四页同宽、按钮在左下角。
  for (const view of ["创作", ...PLAN_VIEWS] as const) {
    await go(page, view);
    await settle(page);
    await page.screenshot({ path: resolve(SHOTS, `2-shared-300-${view}.png`), animations: "disabled" });
  }

  // —— 在卷与章拖到 260：回创作页是 260；刷新之后还是 260。——
  await go(page, "大纲");
  await dragRailTo(page, 260);
  expect(await railWidth(page)).toBe(260);
  await go(page, "创作");
  expect(await railWidth(page)).toBe(260);
  await go(page, "故事线");
  expect(await railWidth(page)).toBe(260);
  await page.reload();
  await go(page, "创作");
  expect(await railWidth(page)).toBe(260);
  await go(page, "大纲");
  expect(await railWidth(page)).toBe(260);

  // —— 换过位置：在故事线拖一次（到 340），创作页、卷与章、时间轴都是 340。——
  await page.evaluate((key) => {
    const held = JSON.parse(window.localStorage.getItem(key) ?? "{}");
    window.localStorage.setItem(key, JSON.stringify({ ...held, panesSwapped: true }));
  }, KEY);
  await page.reload();
  await go(page, "故事线");
  expect(await railWidth(page)).toBe(260);
  await dragRailTo(page, 340);
  expect(await railWidth(page)).toBe(340);
  for (const view of ["创作", "大纲", "时间轴"] as const) {
    await go(page, view);
    expect(await railWidth(page), `换过 ${view}`).toBe(340);
  }

  // —— 拖到 180（在创作页往左拖过头，停在 180）：各页放得下、不和右边那一格相交；时间轴画 220（~~300~~）、存的还是 180。——
  for (const swapped of [true, false]) {
    if (!swapped) {
      await page.evaluate((key) => {
        const held = JSON.parse(window.localStorage.getItem(key) ?? "{}");
        window.localStorage.setItem(key, JSON.stringify({ ...held, panesSwapped: false }));
      }, KEY);
      await page.reload();
    }
    await go(page, "创作");
    await dragRailTo(page, 120);
    expect(await storedLeft(page), swapped ? "换过" : "没换").toBe(180);
    for (const view of ["创作", ...PLAN_VIEWS] as const) {
      await go(page, view);
      await railFits(page, view, view === "时间轴" ? TIMELINE_FLOOR : 180);
    }
    // 时间轴上往窄里拖：拖不动、存的不改。
    await dragRailTo(page, 200);
    expect(await railWidth(page)).toBe(TIMELINE_FLOOR);
    expect(await storedLeft(page)).toBe(180);
    await go(page, "故事线");
    expect(await railWidth(page)).toBe(180);
  }
  await go(page, "时间轴");
  await page.screenshot({ path: resolve(SHOTS, "2-timeline-floor-220.png"), animations: "disabled" });
});
