import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { modelProbeSettled } from "./lib/floatList";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 布局两处（作者 10-11 / 10-12），真浏览器里量：
 *
 * 1. **浮窗那颗按钮没拖过时在窗口左下角**（「浮窗那个action button，默认初始化位置在界面左下角吧，现在在正文区域左下角还是有点遮挡，应默认
 *    移动到左侧栏左下角」）：各页离窗口左边 24、离窗口底 24；左下角那一竖条里有左栏底下那一排常驻控件（时间轴清单贴着窗口左边时的
 *    「新建时间点 / 新建文件夹」）、或者协作栏横着铺过来（年表换过位置）时，底边让到它上面 24px。和协作栏、收起后那颗、左栏底下那一排
 *    两两不相交（量矩形，「不横滚」看不出叠没叠）；左栏滚到底时左栏里的控件都不在它底下。拖到别处就待在拖到的地方。
 * 2. **故事计划几页的左栏能拖宽、和创作页共用一个宽**（「故事计划的系列页面中，左侧栏不像创作页中的左侧栏那样能够调整宽度，也不能在
 *    不同页面切换时继承现在的宽度」）：真鼠标拖那条边，换页量 `aside` 的宽；刷新还在；换过位置照样；拖到 180 时各页不横向溢出、不和
 *    右边那一格相交，时间轴夹在它的最窄 300。
 *
 * 截图 `.tmp/float-fab-corner/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/float-fab-corner");
/** 时间轴清单最窄画多宽（`src/variants/TimelineWorkbench.tsx` 的 `TIMELINE_RAIL_FLOOR`，e2e 不 import 产品代码，抄在这里）。 */
const TIMELINE_FLOOR = 300;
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
const bottomOf = (b: Box) => b.y + b.height;

const launcher = (page: Page) => page.getByRole("button", { name: "浮窗", exact: true });
const rail = (page: Page) => page.locator("aside[data-float-rail]");
const handle = (page: Page) => page.getByRole("separator", { name: "调整左侧栏宽度" });

type View = "创作" | "故事线" | "大纲" | "时间轴" | "时序图" | "世界观";
const PLAN_VIEWS = ["故事线", "大纲", "时间轴"] as const;

async function go(page: Page, view: View) {
  if (view === "创作") {
    await page.getByRole("button", { name: "创作", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
    return;
  }
  if (view === "世界观") {
    await page.getByRole("button", { name: "世界观", exact: true }).click();
    await expect(page.getByPlaceholder("搜索设定与参考资料")).toBeVisible();
    return;
  }
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: view, exact: true }).click();
  await expect(page.locator(`[data-pane-fit="${view}"]`)).toBeVisible();
}

/** 等一拍排版：按钮让不让是 layout effect 里量的，换页 / 改设置之后到下一帧才定。 */
async function settle(page: Page) {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

/** 把左栏里每一个会滚的那一层滚到底（世界观清单是外面那一层在滚）。 */
async function scrollRailsToEnd(page: Page) {
  await page.evaluate(() => {
    const rails = [...document.querySelectorAll<HTMLElement>("aside[data-float-rail]")];
    for (const root of rails) {
      for (let at: HTMLElement | null = root; at !== null; at = at.parentElement) {
        if (/(auto|scroll)/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight) at.scrollTop = at.scrollHeight;
      }
      for (const one of root.querySelectorAll<HTMLElement>("*")) {
        if (/(auto|scroll)/.test(getComputedStyle(one).overflowY) && one.scrollHeight > one.clientHeight) one.scrollTop = one.scrollHeight;
      }
    }
  });
  await settle(page);
}

/** 左栏里看得见的每一个控件（按钮、输入框、勾选框），按钮自己那一层除外。 */
async function railControls(page: Page): Promise<{ name: string; box: Box }[]> {
  return page.evaluate(() => {
    const out: { name: string; box: { x: number; y: number; width: number; height: number } }[] = [];
    for (const root of document.querySelectorAll<HTMLElement>("aside[data-float-rail]")) {
      for (const one of root.querySelectorAll<HTMLElement>("button, input, textarea, select, [role=button], [contenteditable=true]")) {
        if (one.closest("[data-resize-handle]") !== null) continue;
        const r = one.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        // 被它那一层滚动区裁掉、看不见的不算。
        let visible = true;
        for (let at = one.parentElement; at !== null && at !== document.body; at = at.parentElement) {
          // `display: contents` 那几层不出盒子、矩形全是 0，不裁东西（~~照样当裁剪框~~：世界观换过位置时 `world-list-scroll` 是这样一层，
          // 清单里每一样都被当成「看不见」，这一条在那一页什么都没量）。
          const style = getComputedStyle(at);
          if (style.overflowY === "visible" || style.display === "contents") continue;
          const clip = at.getBoundingClientRect();
          if (r.bottom <= clip.top || r.top >= clip.bottom) visible = false;
        }
        if (!visible || r.bottom <= 0 || r.top >= innerHeight) continue;
        out.push({ name: `${one.tagName.toLowerCase()}「${(one.getAttribute("aria-label") ?? one.textContent ?? "").trim().slice(0, 16)}」`, box: { x: r.left, y: r.top, width: r.width, height: r.height } });
      }
    }
    return out;
  });
}

/**
 * 按钮没拖过时在哪、和谁叠不叠：
 *
 * - 左边离窗口 24；
 * - 底边：左下角那一竖条里有左栏底下那一排（`[data-float-rail-foot]`）横着挡着时在它上面 24px，否则离窗口底 24（`lifted` 说这一处该不该让）；
 * - 不和协作栏（输入框那一条）、收起后那颗、左栏底下那一排里的按钮相交；
 * - 左栏滚到底以后，左栏里看得见的控件一个都不在它底下（底边垫过 `RAIL_SCROLL_END`）。
 */
async function sitsInCorner(page: Page, where: string, lifted: "none" | "foot" | "dock") {
  await settle(page);
  const viewport = page.viewportSize()!;
  const button = await box(launcher(page));
  expect(Math.round(button.x), `${where}：离窗口左边`).toBe(24);
  if (lifted === "none") {
    expect(Math.round(viewport.height - bottomOf(button)), `${where}：离窗口底`).toBe(24);
  } else if (lifted === "foot") {
    const foot = await box(page.locator("[data-float-rail-foot]"));
    expect(foot.x, `${where}：那一排该在按钮那一竖条底下`).toBeLessThan(button.x + button.width);
    expect(Math.round(foot.y - bottomOf(button)), `${where}：让到左栏底下那一排上面`).toBe(24);
    for (const one of await page.locator("[data-float-rail-foot] button").all()) {
      expect(overlaps(button, await box(one)), `${where}：盖着左栏底下那一排的按钮`).toBe(false);
    }
  } else {
    const dock = await box(page.locator("[data-collab-dock]"));
    expect(dock.x, `${where}：协作栏该横着铺到按钮底下`).toBeLessThan(button.x + button.width);
    expect(Math.round(dock.y - bottomOf(button)), `${where}：让到协作栏上面`).toBe(24);
  }
  const composer = page.locator('[data-collab-slot="composer"]');
  if (await composer.isVisible()) {
    for (const one of await composer.locator("textarea, button, select, [role=combobox]").all()) {
      if (await one.isVisible()) expect(overlaps(button, await box(one)), `${where}：盖着协作栏`).toBe(false);
    }
  }
  const fab = page.getByRole("button", { name: "展开协作栏" });
  if (await fab.isVisible()) expect(overlaps(button, await box(fab)), `${where}：和协作栏收起后那颗叠着`).toBe(false);
  await scrollRailsToEnd(page);
  const hidden = (await railControls(page)).filter((one) => overlaps(button, one.box)).map((one) => one.name);
  expect(hidden, `${where}：左栏滚到底，这几样在按钮底下`).toEqual([]);
}

async function storedLeft(page: Page): Promise<number | undefined> {
  return page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "{}").leftWidth, KEY);
}

async function railWidth(page: Page): Promise<number> {
  return Math.round((await box(rail(page))).width);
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

/** 左栏右边那一格：创作页是章树后面那一列，故事计划各视图是那一块（`data-pane-fit`）。 */
function rightCell(page: Page, view: View): Locator {
  return view === "创作" ? page.locator("aside[data-float-rail] + *") : page.locator(`[data-pane-fit="${view}"]`);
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

test("浮窗按钮没拖过时在窗口左下角：各页离左边、离底各 24；时间轴清单贴着左边时让到它底下那一排上面；和协作栏、收起后那颗、左栏控件都不叠", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const VIEWS: View[] = ["创作", "故事线", "大纲", "时间轴", "时序图", "世界观"];

  // —— 1440 × 900：~~时间轴那一格居中（清单离左边 70 多），左下角哪一页都没有要让开的~~——右栏缺省 11-14 起 400（作者 11-14（单子 order-collab-layout-abcf · A）），1440 时中间
  // 那一格窄了 84，时间轴清单贴着左边了（同从前 1180 那一档）→ 让到它底下那一排上面；别的页左下角没有要让开的。——
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await go(page, "创作");
  await modelProbeSettled(page);
  for (const view of VIEWS) {
    await go(page, view);
    await sitsInCorner(page, `1440 ${view}`, view === "时间轴" ? "foot" : "none");
  }
  await go(page, "创作");
  await page.screenshot({ path: resolve(SHOTS, "1-write-corner.png"), animations: "disabled" });
  await go(page, "故事线");
  await page.screenshot({ path: resolve(SHOTS, "1-plan-corner.png"), animations: "disabled" });
  await go(page, "世界观");
  await page.screenshot({ path: resolve(SHOTS, "1-world-corner.png"), animations: "disabled" });

  // —— 协作栏收起：右下角那一颗、左下角这一颗，一左一右。——
  await go(page, "创作");
  await page.getByRole("button", { name: "收起协作栏" }).click();
  await expect(page.getByRole("button", { name: "展开协作栏" })).toBeVisible();
  for (const view of VIEWS) {
    await go(page, view);
    await sitsInCorner(page, `1440 收起 ${view}`, view === "时间轴" ? "foot" : "none");
  }
  await page.getByRole("button", { name: "展开协作栏" }).click();

  // —— 1180 × 760：时间轴那一格不居中了，清单贴着窗口左边，底下那一排正好在按钮底下 → 让到它上面。——
  await page.setViewportSize({ width: 1180, height: 760 });
  for (const view of VIEWS) {
    await go(page, view);
    await sitsInCorner(page, `1180 ${view}`, view === "时间轴" ? "foot" : "none");
  }
  await go(page, "时间轴");
  await page.screenshot({ path: resolve(SHOTS, "1-timeline-1180-lifted.png"), animations: "disabled" });

  // —— 换过位置：左栏留在最左边（时间轴清单也贴着左边了）；年表没有左栏，协作栏从窗口左边铺起 → 让到协作栏上面。——
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate((key) => window.localStorage.setItem(key, JSON.stringify({ panesSwapped: true })), KEY);
  await page.reload();
  await go(page, "创作");
  await modelProbeSettled(page);
  for (const view of VIEWS) {
    await go(page, view);
    await sitsInCorner(page, `换过 ${view}`, view === "时间轴" ? "foot" : view === "时序图" ? "dock" : "none");
  }
  await go(page, "时序图");
  await page.screenshot({ path: resolve(SHOTS, "1-chronology-swapped-lifted.png"), animations: "disabled" });
});

test("浮窗按钮拖到别处：换页、换到要让开的那一页都待在拖到的地方", async ({ page }) => {
  await page.setViewportSize({ width: 1180, height: 760 });
  await page.goto(world.baseURL);
  await go(page, "创作");
  await modelProbeSettled(page);
  const from = await box(launcher(page));
  await page.mouse.move(from.x + 22, from.y + 22);
  await page.mouse.down();
  await page.mouse.move(from.x + 200, from.y - 100, { steps: 4 });
  await page.mouse.move(600, 300, { steps: 8 });
  await page.mouse.up();
  const dragged = await box(launcher(page));
  expect({ x: Math.round(dragged.x), y: Math.round(dragged.y) }).toEqual({ x: 600 - 22, y: 300 - 22 });
  for (const view of ["故事线", "时间轴", "世界观", "创作"] as const) {
    await go(page, view);
    await settle(page);
    const now = await box(launcher(page));
    expect({ x: Math.round(now.x), y: Math.round(now.y) }, view).toEqual({ x: 600 - 22, y: 300 - 22 });
  }
});

test("故事计划几页的左栏和创作页共用一个宽：创作页拖到 300 → 各页 300；卷与章拖到 260 → 创作页 260，刷新还是；换过位置照样；拖到 180 各页放得下（时间轴夹在 300）", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await go(page, "创作");
  await modelProbeSettled(page);

  // —— 缺省：章树、故事线、卷与章 232，时间轴夹到 300。——
  expect(await railWidth(page)).toBe(232);
  for (const view of PLAN_VIEWS) {
    await go(page, view);
    expect(await railWidth(page), view).toBe(view === "时间轴" ? TIMELINE_FLOOR : 232);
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

  // —— 拖到 180（在创作页往左拖过头，停在 180）：各页放得下、不和右边那一格相交；时间轴画 300、存的还是 180。——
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
  await page.screenshot({ path: resolve(SHOTS, "2-timeline-floor-300.png"), animations: "disabled" });
});
