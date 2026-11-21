import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { rail, railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/*
  图标栏悬停那张列表 + 点按钮本身（作者 11-21 起开着就切过去、没开才新开；作者 11-19「参考浮窗设计，上面会弹出一个tooltip显示所有开着的标签页：XXX [左]、XXX [右]，以及最下面的新建页面……每个item旁边也有 x」，
  11-20「移动上去就弹列表，点了直接在当前栏目新建标签页开新标签」，单子 order-rail-hover）。真浏览器、真后端、样书。

  - 正文开三个（左两份同一章 + 右一份别的章）→ 移到「正文」上：三行、写对 [左] [右]、最下面「新建页面」；× 一行关那个标签、列表还在、少一行；点一行切过去；「新建页面」在正在操作的
    那一组多一个正文标签。
  - 从按钮挪进列表不收；移开收；Esc 收；Tab 到按钮弹，↓ 进列表、Tab 接着到图标栏下一颗（列表跟过去）。
  - 一个都没开的那一种（时序图）：只有「新建页面」。
  - 图标栏四个位置：列表整个在窗口里、每一颗正中那一点最上面是它自己（不被标签栏 / 浮窗盖住，同 rail-position 量「更多」菜单、浮窗列表那一条）、列表里可点的两两不相交、
    往窗口里面弹（在上往下、在左往右、在下往上、在右往左）。
  - 点按钮本身：开着就切到最近用过的那一份、没开才新开（作者 11-21「补」；~~开着也在正在操作的那一组新开一个~~），悬停那张跟着收；回车、空格同样。
  截图在 `.tmp/rail-hover/`（交活时拷进 worker-out）。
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

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/rail-hover");
const KEY = "navelstar.appearance.v1";

type Side = "left" | "right";
type Position = "top" | "left" | "bottom" | "right";
const LABEL: Record<Position, string> = { top: "顶部", left: "左侧", bottom: "底部", right: "右侧" };
const group = (page: Page, side: Side): Locator => page.locator(`[data-tab-group="${side}"]`);
const names = (page: Page, side: Side) =>
  group(page, side)
    .locator('[role="tab"][data-tab-id]')
    .evaluateAll((all) => all.map((one) => one.getAttribute("aria-label") ?? ""));
const activeTab = (page: Page, side: Side): Locator => group(page, side).locator('[role="tab"][aria-selected="true"]');
const listColumn = (page: Page): Locator => page.locator("[data-list-column]");
const hoverList = (page: Page): Locator => page.locator("[data-rail-tabs]");
/** 列表里一行行写的（「名字 [左]」）。 */
const rows = (page: Page) =>
  hoverList(page)
    .locator("[data-open-copy]")
    .evaluateAll((all) => all.map((row) => `${row.querySelector("[data-open-copy-name]")?.textContent ?? ""} ${row.querySelector("[data-open-copy-tag]")?.textContent ?? ""}`));
/** 正文那一块里一处空地（那里悬停不弹东西）。 */
const REST = { x: 640, y: 600 };

async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** [+] 那个下拉里点一项（在那一组新开那一页）。 */
async function newTab(page: Page, side: Side, item: string): Promise<void> {
  await page.locator(`[data-tab-new="${side}"]`).click();
  await page.locator(`[data-tab-new-menu="${side}"]`).getByRole("menuitem", { name: item, exact: true }).click();
}

/** 正文开三个：左两份同一章（入司），右一份别的章（青绫纸）；右组原来那个协作照旧。 */
async function threeWriteTabs(page: Page): Promise<void> {
  await newTab(page, "left", "正文");
  await newTab(page, "right", "正文");
  await expect.poll(() => names(page, "right")).toEqual(["协作", "1 入司"]);
  // 右组那一份当前、列表栏跟着它：章树点青绫纸，右组新开一个；再关掉右组那一份入司。
  await listColumn(page).getByText("青绫纸", { exact: true }).click();
  await expect(activeTab(page, "right")).toHaveAccessibleName("3 青绫纸");
  await group(page, "right").getByRole("button", { name: "关闭「1 入司」", exact: true }).click();
  await expect.poll(() => names(page, "left")).toEqual(["1 入司", "1 入司"]);
  await expect.poll(() => names(page, "right")).toEqual(["协作", "3 青绫纸"]);
}

/** 只改存着的那一份里图标栏这一格（别的格照旧），刷新。 */
async function putRail(page: Page, position: Position): Promise<void> {
  await page.evaluate(
    ({ key, value }) => {
      const raw = window.localStorage.getItem(key);
      const stored = raw === null ? {} : (JSON.parse(raw) as Record<string, unknown>);
      window.localStorage.setItem(key, JSON.stringify({ ...stored, railPosition: value }));
    },
    { key: KEY, value: position },
  );
  await page.reload();
  await expect(rail(page)).toHaveAttribute("data-rail-position", position);
}

type Box = { name: string; left: number; top: number; right: number; bottom: number };
const overlaps = (a: Box, b: Box) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;

/**
 * 悬停那张列表：整个在窗口里；每一颗（行、×、「新建页面」）正中那一点最上面是它自己（没被标签栏、浮窗、别的东西盖住）；这几颗两两不相交；往窗口里面弹（贴着按钮那一边）。
 */
async function expectListPlaced(page: Page, button: Locator, position: Position, where: string): Promise<void> {
  await expect(hoverList(page)).toBeVisible();
  const view = page.viewportSize()!;
  const box = (await hoverList(page).locator("[data-rail-tabs-box]").boundingBox())!;
  expect(box.x >= -0.5 && box.y >= -0.5 && box.x + box.width <= view.width + 0.5 && box.y + box.height <= view.height + 0.5, `${where}：列表出了窗口 ${JSON.stringify(box)}`).toBe(true);
  const own = (await button.boundingBox())!;
  const side = {
    top: box.y >= own.y + own.height - 0.5,
    bottom: box.y + box.height <= own.y + 0.5,
    left: box.x >= own.x + own.width - 0.5,
    right: box.x + box.width <= own.x + 0.5,
  }[position];
  expect(side, `${where}：没往窗口里面弹（按钮 ${JSON.stringify(own)}，列表 ${JSON.stringify(box)}）`).toBe(true);
  const { covered, items } = await hoverList(page).evaluate((node) => {
    const buttons = [...node.querySelectorAll("button")].filter((one) => one.getBoundingClientRect().width > 0);
    return {
      covered: buttons
        .filter((one) => {
          const r = one.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return hit === null || !one.contains(hit);
        })
        .map((one) => one.getAttribute("aria-label") ?? (one.textContent ?? "").trim()),
      items: buttons.map((one) => {
        const r = one.getBoundingClientRect();
        return { name: one.getAttribute("aria-label") ?? (one.textContent ?? "").trim(), left: r.left, top: r.top, right: r.right, bottom: r.bottom };
      }),
    };
  });
  expect(covered, `${where}：列表里这几颗被盖住了`).toEqual([]);
  for (let i = 0; i < items.length; i += 1)
    for (let j = i + 1; j < items.length; j += 1) expect(overlaps(items[i], items[j]), `${where}：${items[i].name} 和 ${items[j].name} 相交`).toBe(false);
}

test("正文开三个（左两份同一章、右一份别的章）→ 移到「正文」上：三行写对 [左] [右]、最下面「新建页面」；× 一行关那个标签、列表还在；点一行切过去；「新建页面」在正在操作的那一组新开", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await threeWriteTabs(page);
  await railItem(page, "正文").hover();
  await expect(hoverList(page)).toBeVisible();
  await expect(hoverList(page)).toHaveAttribute("aria-label", "开着的「正文」");
  await expect.poll(() => rows(page)).toEqual(["1 入司 [左]", "1 入司 [左]", "3 青绫纸 [右]"]);
  await expect(hoverList(page).getByRole("button", { name: "新建页面", exact: true })).toBeVisible();
  await expectListPlaced(page, railItem(page, "正文"), "top", "图标栏在顶部");
  await shoot(page, "1-1440x900-顶部-正文开着三个.png");

  // ×：右组那个青绫纸关掉，列表不收、少一行（鼠标一直在列表上）。
  await hoverList(page).getByRole("button", { name: "关闭右边的「3 青绫纸」", exact: true }).click();
  await expect.poll(() => names(page, "right")).toEqual(["协作"]);
  await expect(hoverList(page)).toBeVisible();
  await expect.poll(() => rows(page)).toEqual(["1 入司 [左]", "1 入司 [左]"]);

  // 点一行：切到左组第二个（不挪），列表收起。
  const leftIds = await group(page, "left").locator('[role="tab"]').evaluateAll((all) => all.map((one) => one.getAttribute("data-tab-id")));
  await hoverList(page).getByRole("button", { name: "切到左边的「1 入司」", exact: true }).nth(1).click();
  await expect(hoverList(page)).toHaveCount(0);
  await expect(activeTab(page, "left")).toHaveAttribute("data-tab-id", leftIds[1]!);
  await expect.poll(() => names(page, "left")).toEqual(["1 入司", "1 入司"]);

  // 「新建页面」：正在操作的是左组（刚切过去的）——左组多一个正文（这一组正在看的那一章）。
  await page.mouse.move(REST.x, REST.y);
  await expect(hoverList(page)).toHaveCount(0);
  await railItem(page, "正文").hover();
  await hoverList(page).getByRole("button", { name: "新建页面", exact: true }).click();
  await expect(hoverList(page)).toHaveCount(0);
  await expect.poll(() => names(page, "left")).toEqual(["1 入司", "1 入司", "1 入司"]);
  await expect(activeTab(page, "left")).not.toHaveAttribute("data-tab-id", leftIds[1]!);
  await expect.poll(() => names(page, "right")).toEqual(["协作"]);
});

test("收起同浮窗：从按钮挪进列表的路上不收；移开收；Esc 收；Tab 到按钮弹、↓ 进列表、Tab 接着到图标栏下一颗", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  const write = railItem(page, "正文");
  await write.hover();
  await expect(hoverList(page)).toBeVisible();
  // 一步步挪进列表（「新建页面」那一行正中）：路上不收，停在里面也不收。
  const target = (await hoverList(page).getByRole("button", { name: "新建页面", exact: true }).boundingBox())!;
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 });
  await page.waitForTimeout(600);
  await expect(hoverList(page)).toBeVisible();
  // 移开：收（离开以后一小会儿）。
  await page.mouse.move(REST.x, REST.y, { steps: 4 });
  await expect(hoverList(page)).toHaveCount(0);

  // Esc 收。
  await write.hover();
  await expect(hoverList(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(hoverList(page)).toHaveCount(0);
  await page.mouse.move(REST.x, REST.y);

  // Tab 到按钮弹（故事线 → Tab → 大纲）；↓ 进列表头一行（一个都没开：就是「新建页面」）；Tab 接着到时间轴那一颗，列表换成它的。
  await railItem(page, "故事线").focus();
  await page.keyboard.press("Tab");
  await expect(railItem(page, "大纲")).toBeFocused();
  await expect(hoverList(page)).toHaveAttribute("data-rail-tabs", "volumes");
  await page.keyboard.press("ArrowDown");
  await expect(hoverList(page).getByRole("button", { name: "新建页面", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(railItem(page, "时间轴")).toBeFocused();
  await expect(hoverList(page)).toHaveAttribute("data-rail-tabs", "timeline");
  await page.keyboard.press("Escape");
  await expect(hoverList(page)).toHaveCount(0);
  await expect(railItem(page, "时间轴")).toBeFocused();
});

test("一个都没开的那一种（时序图）：只有「新建页面」；点它在正在操作的那一组开一个", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/");
  await railItem(page, "时序图").hover();
  await expect(hoverList(page)).toHaveAttribute("aria-label", "开着的「时序图」");
  await expect.poll(() => rows(page)).toEqual([]);
  await expect(hoverList(page).getByRole("button")).toHaveCount(1);
  await expect(hoverList(page).getByRole("button", { name: "新建页面", exact: true })).toBeVisible();
  await expectListPlaced(page, railItem(page, "时序图"), "top", "时序图");
  await shoot(page, "3-1440x900-顶部-时序图一个都没开.png");
  await hoverList(page).getByRole("button", { name: "新建页面", exact: true }).click();
  await expect.poll(() => names(page, "left")).toEqual(["1 入司", "时序图"]);
});

/**
 * 开一扇浮窗（悬停「浮窗」那一颗 →「新建窗口」），拖到左上角落在 `corner`（拖它那一条）：垫在列表会弹出来的那一块底下、只压住一角，不盖到图标栏上（盖住了那颗按钮就悬停不上）。
 * 每次刷新以后新开一扇：刷新前开的那一扇刷新后不画（`display: none`，探针量过），压不压着它量不出来。
 */
async function floatUnder(page: Page, corner: { x: number; y: number }): Promise<void> {
  const before = await page.locator("[data-float-window]:visible").count();
  await page.locator("[data-float-launcher-button]").hover();
  await page.locator("[data-float-list]").getByRole("button", { name: /新建窗口/ }).click();
  await expect(page.locator("[data-float-window]:visible")).toHaveCount(before + 1);
  const win = page.locator("[data-float-window]:visible").last();
  const frame = (await win.boundingBox())!;
  const strip = (await win.locator("[data-float-drag]").boundingBox())!;
  const from = { x: strip.x + strip.width / 2, y: strip.y + strip.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + corner.x - frame.x, from.y + corner.y - frame.y, { steps: 8 });
  await page.mouse.up();
}

/** 浮窗左上角摆在哪（`spot` 是列表那一块）：压住列表一角、往离图标栏远的那一边长（浮窗 288 × 180）。 */
function floatCorner(position: Position, spot: { x: number; y: number; width: number; height: number }): { x: number; y: number } {
  switch (position) {
    case "top":
    case "left":
      return { x: spot.x + 30, y: spot.y + 30 };
    case "bottom":
      return { x: spot.x + 30, y: spot.y - 150 };
    case "right":
      return { x: spot.x - 200, y: spot.y + 30 };
  }
}

test("图标栏四个位置：列表往窗口里面弹、整个在窗口里、不被标签栏 / 浮窗盖住、里面两两不相交（正文开着三个、列表底下垫着一扇浮窗；右头那一组的「设置」也量）", async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto("/");
  await threeWriteTabs(page);
  // 等标签那一份写进这台电脑（`TabsProvider` 400ms 后存）：换位置要刷新。
  await page.waitForTimeout(600);
  for (const position of ["top", "left", "bottom", "right"] as const) {
    const where = `图标栏在${LABEL[position]}`;
    await putRail(page, position);
    await page.mouse.move(REST.x, REST.y);
    // 先量「正文」那张弹在哪，拖一扇浮窗垫到它底下。
    await railItem(page, "正文").hover();
    const spot = (await hoverList(page).locator("[data-rail-tabs-box]").boundingBox())!;
    // 截图（单子第 7 条「图标栏在左同一张」）：垫浮窗之前截，同顶部那一张一样干净。
    if (position === "left") {
      await expect.poll(() => rows(page)).toEqual(["1 入司 [左]", "1 入司 [左]", "3 青绫纸 [右]"]);
      await shoot(page, "2-1440x900-左侧-正文开着三个.png");
    }
    await page.mouse.move(REST.x, REST.y);
    await expect(hoverList(page)).toHaveCount(0);
    await floatUnder(page, floatCorner(position, spot));
    const win = (await page.locator("[data-float-window]:visible").last().boundingBox())!;
    expect(overlaps({ name: "浮窗", left: win.x, top: win.y, right: win.x + win.width, bottom: win.y + win.height }, { name: "列表", left: spot.x, top: spot.y, right: spot.x + spot.width, bottom: spot.y + spot.height }), `${where}：浮窗没垫到列表底下`).toBe(true);
    await page.mouse.move(REST.x, REST.y);
    for (const label of ["正文", "设置"] as const) {
      const button = railItem(page, label);
      await button.hover();
      await expect(hoverList(page)).toHaveAttribute("data-rail-tabs-place", position);
      if (label === "正文") await expect.poll(() => rows(page)).toEqual(["1 入司 [左]", "1 入司 [左]", "3 青绫纸 [右]"]);
      await expectListPlaced(page, button, position, `${where}「${label}」`);
      await page.mouse.move(REST.x, REST.y);
      await expect(hoverList(page)).toHaveCount(0);
    }
  }
});

/*
  ~~点按钮本身：开着也在正在操作的那一组新开一个（开哪一章同标签栏 [+]）；整书视图点两下开两份~~（作者 11-20）——作者 11-21「点击按钮的逻辑改成：如果之前已打开的页面中有，
  就切换到对应页面最前；否则再新建页面吧」（单子 order-copies-active「补」）。
*/
test("点按钮本身：开着就切到最近用过的那一份（不新开），悬停那张跟着收；回车、空格同样；一个都没开才新开、再点切过去", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/");
  await listColumn(page).getByText("青绫纸", { exact: true }).click();
  await expect.poll(() => names(page, "left")).toEqual(["1 入司", "3 青绫纸"]);
  // 时间轴没开：点了新开（同 [+]）；再点切过去、不另开。
  await railItem(page, "时间轴").click();
  await expect.poll(() => names(page, "left")).toEqual(["1 入司", "3 青绫纸", "时间轴"]);
  await railItem(page, "时间轴").click();
  await expect.poll(() => names(page, "left")).toEqual(["1 入司", "3 青绫纸", "时间轴"]);
  // 正文开着两份：最近用过的是第 3 章那一份（刚在那里），点「正文」切过去，标签数不变；悬停那张跟着收。
  await railItem(page, "正文").hover();
  await expect(hoverList(page)).toBeVisible();
  await railItem(page, "正文").click();
  await expect(hoverList(page)).toHaveCount(0);
  await expect(activeTab(page, "left")).toHaveAccessibleName("3 青绫纸");
  await expect.poll(() => names(page, "left")).toEqual(["1 入司", "3 青绫纸", "时间轴"]);
  // 键盘：焦点在「时间轴」上回车 → 切到时间轴；焦点在「正文」上空格 → 切回第 3 章。都不另开。
  await railItem(page, "时间轴").focus();
  await page.keyboard.press("Enter");
  await expect(activeTab(page, "left")).toHaveAccessibleName("时间轴");
  await railItem(page, "正文").focus();
  await page.keyboard.press(" ");
  await expect(activeTab(page, "left")).toHaveAccessibleName("3 青绫纸");
  await expect.poll(() => names(page, "left")).toEqual(["1 入司", "3 青绫纸", "时间轴"]);
  await expect.poll(() => names(page, "right")).toEqual(["协作"]);
});
