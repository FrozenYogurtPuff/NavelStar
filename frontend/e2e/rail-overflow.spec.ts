import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { modelProbeSettled } from "./lib/floatList";
import { clickRailPage, pinRail, rail, railItem, type RailPage } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/*
  图标栏放不下时，把左下那一组的次要按钮挪进「更多」（作者 11-17：「下面不是有个更多按钮么，空间不够用的时候，把一些次要的按钮移动到更多里，优先挤压左下侧调试、历史、设置、浮窗」，
  单子 order-rail-overflow）。真浏览器、真后端、样书。

  - 1440×860 / 1280×745 / 1280×650（~~1440×900 / 1280×800 / 1280×700~~：作者 11-20「侧栏」挪出了图标栏，单子 F 第 2 条，这一条矮了 51——那一颗 47 高 + 上面 4 的空；
    高度跟着往里挪，每一种差得和原来一样多、离挪多挪少那一道线留 5px 以上，判据不改），开发者模式开 / 关：挪了哪几项（先调试，再历史、设置、浮窗），「协作」和图标栏每一项整颗看得见；
    矮到连中间几组都放不下时中间那几组自己滚。
  - 一格一格变矮：挪进去的总是从头数的那几项、越矮挪得越多；再变高，同一个高度挪的和变矮时一样（挪回原位）。
  - 挪进去的那几项在「更多」最上面、一条分隔线隔开原来那几项；点了效果同图标栏里那一颗（开那一页 / 浮窗列表）；当前那一页在里面时「更多」上一个小点。
  - 第三期那两条照守：刚操作的是浮窗里的历史 → 「更多」上的小点、菜单里那一行是当前；浮窗最小化了，从「更多」里点历史 → 那个浮窗摆回眼前，组里不另开。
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

/*
  这一份守的是**竖着**那一条放不下时按高挪（作者 11-17）。11-19 起图标栏缺省在上（作者「以后就是最上边栏」），竖着那一种照旧能选（左 / 右）：整份钉在左边（`pinRail`），
  判据一个不改。横着时按宽挪的那一套在 `rail-position.spec.ts`。
*/
test.beforeEach(async ({ page }) => {
  await pinRail(page, "left");
});

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/rail-overflow");

/** 挪进「更多」的先后（`IconRail.tsx` 的 `RAIL_SQUEEZE_ORDER`）。 */
const ORDER = ["debug", "history", "settings", "float"] as const;
type Key = (typeof ORDER)[number];
/** 菜单里的顺序：照图标栏里从上到下（调试、历史、浮窗、设置）。 */
const MENU_ORDER: Key[] = ["debug", "history", "float", "settings"];
const LABEL: Record<Key, string> = { debug: "调试", history: "历史", settings: "设置", float: "浮窗" };
/** 原来「更多」里那几项（`left-rail.spec.ts`「原来「···」里每一项」那一条认的同一张）。 */
const ORIGINAL_MENU = [/导出 \/ 导入作品包…/, /导入 TXT \/ Word/, /导出整书/, /数据迁移…/];
const PAGES: RailPage[] = ["正文", "故事线", "大纲", "时间轴", "时序图", "设定卡", "参考资料"];

const more = (page: Page): Locator => railItem(page, "更多");
const menu = (page: Page): Locator => page.locator("[data-rail-more-menu]");
const dot = (page: Page): Locator => more(page).locator("[data-rail-more-current]");
const floats = (page: Page): Locator => page.locator("[data-float-window]");

async function setDeveloper(page: Page, on: boolean): Promise<void> {
  await page.evaluate((value) => window.localStorage.setItem("navelstar.developer.v1", JSON.stringify({ on: value })), on);
}

/** 等两帧：窗口改了大小以后，图标栏量完（ResizeObserver）、重画完。 */
async function settle(page: Page): Promise<void> {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

/** 现在挪进「更多」的是哪几项（照挪的先后）：图标栏里没有那一颗的（浮窗认它那颗按钮）。开发者模式关着时没有调试这一项。 */
async function movedNow(page: Page, developer: boolean): Promise<Key[]> {
  return (await page.evaluate((dev) => {
    const railNode = document.querySelector("[data-icon-rail]");
    if (railNode === null) return ["?"];
    const inRail = (key: string) =>
      key === "float" ? railNode.querySelector("[data-float-launcher-button]") !== null : railNode.querySelector(`[data-rail-item="${key}"]`) !== null;
    return ["debug", "history", "settings", "float"].filter((key) => (key !== "debug" || dev) && !inRail(key));
  }, developer)) as Key[];
}

/** 整颗看得见：在窗口里，而且没被中间那几组那一格（会滚的那一层）裁掉。 */
async function wholeVisible(item: Locator): Promise<boolean> {
  return item.evaluate((node) => {
    const box = node.getBoundingClientRect();
    if (box.height === 0 || box.top < -0.5 || box.bottom > window.innerHeight + 0.5) return false;
    const clip = node.closest("[data-rail-pages]");
    if (clip === null) return true;
    const frame = clip.getBoundingClientRect();
    return box.top >= frame.top - 0.5 && box.bottom <= frame.bottom + 0.5;
  });
}

/** 图标栏里现在有的每一颗（书架、七页、协作、左下那一组还在的、更多；~~侧栏~~ 11-20 挪出去了）。 */
const railButtons = (page: Page): Locator => rail(page).locator("[data-rail-item], [data-float-launcher-button]");

/** 「更多」菜单里每一颗的字（挪进来的在上、原来的在下）。 */
async function menuTexts(page: Page): Promise<string[]> {
  return menu(page).getByRole("button").evaluateAll((all) => all.map((one) => (one.textContent ?? "").trim()));
}

async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/*
  各高度一项不挪时差多少（e2e 探针量的，「侧栏」挪走以后）：关着 1440×860 差 −11、1280×745 差 104、1280×650 差 199；开着各多 49（调试那一颗）。每挪一项省 49。
  ~~1440×900 / 1280×800 / 1280×700~~（原来差 0 / 100 / 200，开着 49 / 149 / 249）。
*/
const CASES: { width: number; height: number; developer: boolean; moved: Key[]; scrolls?: true; shot?: string }[] = [
  { width: 1440, height: 860, developer: false, moved: [] },
  { width: 1440, height: 860, developer: true, moved: ["debug"], shot: "1-1440x860-开发者模式-调试在更多里.png" },
  { width: 1280, height: 745, developer: false, moved: ["history", "settings", "float"], shot: "2-1280x745-展开更多.png" },
  { width: 1280, height: 745, developer: true, moved: ["debug", "history", "settings", "float"] },
  { width: 1280, height: 650, developer: false, moved: ["history", "settings", "float"], scrolls: true },
  { width: 1280, height: 650, developer: true, moved: ["debug", "history", "settings", "float"], scrolls: true },
];

test("1440×860 / 1280×745 / 1280×650、开发者模式开 / 关：挪进「更多」的是从调试数起的那几项；「协作」和图标栏每一项整颗看得见（矮到放不下时中间那几组自己滚）；菜单里挪进来的在上、分隔线隔开原来那几项", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.goto("/");
  for (const one of CASES) {
    const where = `${one.width}×${one.height} 开发者模式${one.developer ? "开" : "关"}`;
    await setDeveloper(page, one.developer);
    await page.setViewportSize({ width: one.width, height: one.height });
    await page.reload();
    await expect(more(page)).toBeVisible();
    await settle(page);
    expect(await movedNow(page, one.developer), `${where}：挪进「更多」的`).toEqual(one.moved);
    // 「更多」自己永远在、整颗看得见；书架也是（~~侧栏~~：作者 11-20 挪到书名左边，单子 F 第 2 条，不在图标栏里了、不参与挪）。
    for (const key of ["more", "shelf"]) expect(await wholeVisible(rail(page).locator(`[data-rail-item="${key}"]`)), `${where}：${key} 不整颗在`).toBe(true);
    if (one.scrolls === undefined) {
      expect(await wholeVisible(railItem(page, "协作")), `${where}：「协作」被挤出去了`).toBe(true);
      const all = railButtons(page);
      for (let index = 0; index < (await all.count()); index += 1) {
        const item = all.nth(index);
        expect(await wholeVisible(item), `${where}：${await item.getAttribute("data-rail-item") ?? "浮窗"} 不整颗在`).toBe(true);
      }
    } else {
      // 左下只剩「更多」还不够：中间那几组照旧自己滚（541e679 那一套），每一项滚进来以后整颗看得见、点得到。
      expect(await rail(page).locator("[data-rail-pages]").evaluate((node) => node.scrollHeight > node.clientHeight), `${where}：中间那几组没在滚`).toBe(true);
      for (const label of [...PAGES, "协作" as const]) {
        const item = railItem(page, label);
        await item.evaluate((node) => node.scrollIntoView({ block: "nearest" }));
        expect(await wholeVisible(item), `${where}：${label}滚不进来`).toBe(true);
        await item.click({ trial: true, timeout: 5_000 });
      }
    }
    // 菜单：挪进来的那几项照图标栏里的顺序在最上面，下面原来那几项；中间一条分隔线（挪了才有）。
    await more(page).click();
    await expect(menu(page)).toBeVisible();
    const rows = MENU_ORDER.filter((key) => one.moved.includes(key)).map((key) => LABEL[key]);
    const texts = await menuTexts(page);
    expect(texts.slice(0, rows.length), `${where}：菜单最上面那几行`).toEqual(rows);
    expect(texts.length, `${where}：菜单里一共几行`).toBe(rows.length + ORIGINAL_MENU.length);
    ORIGINAL_MENU.forEach((name, index) => expect(texts[rows.length + index]).toMatch(name));
    expect(await menu(page).locator("[data-rail-more-moved]").count()).toBe(rows.length);
    if (rows.length > 0) {
      // 分隔线在挪进来的最后一行和原来第一行之间。
      const last = (await menu(page).locator("[data-rail-more-moved]").last().boundingBox())!;
      const first = (await menu(page).getByRole("button").nth(rows.length).boundingBox())!;
      expect(first.y - (last.y + last.height), `${where}：两截之间没有分隔线那一道空`).toBeGreaterThan(4);
    }
    expect(await wholeVisible(menu(page)), `${where}：菜单出了窗口`).toBe(true);
    if (one.shot !== undefined) {
      await page.mouse.move(one.width - 4, 4);
      await shoot(page, one.shot);
    }
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
  }
});

test("一格一格变矮：挪进去的总是从调试数起的那几项、越矮越多（调试 → 历史 → 设置 → 浮窗）；再变高，同一个高度挪的和变矮时一样，1440×1000 全回到图标栏、调试在历史上面", async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto("/");
  await setDeveloper(page, true);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.reload();
  await expect(more(page)).toBeVisible();
  await settle(page);
  expect(await movedNow(page, true)).toEqual([]);
  const heights = Array.from({ length: 31 }, (_, index) => 1000 - index * 10);
  const down = new Map<number, Key[]>();
  let last = 0;
  for (const height of heights) {
    await page.setViewportSize({ width: 1440, height });
    await settle(page);
    const now = await movedNow(page, true);
    expect(now, `${height}：不是从调试数起的`).toEqual(ORDER.slice(0, now.length));
    expect(now.length, `${height}：变矮了反而挪回去`).toBeGreaterThanOrEqual(last);
    last = now.length;
    down.set(height, now);
  }
  // 1000 → 700 一路上四种都出现过：一项、两项、三项、四项。
  expect(new Set([...down.values()].map((one) => one.length))).toEqual(new Set([0, 1, 2, 3, 4]));
  for (const height of [...heights].reverse()) {
    await page.setViewportSize({ width: 1440, height });
    await settle(page);
    expect(await movedNow(page, true), `${height}：变高时和变矮时挪的不一样`).toEqual(down.get(height));
  }
  // 挪回原位：调试在历史上面、挨着；历史 / 浮窗 / 设置 / 更多照原来的顺序。
  const order = await rail(page)
    .locator("[data-rail-bottom] [data-rail-item], [data-rail-bottom] [data-float-launcher-button]")
    .evaluateAll((all) => all.map((one) => one.getAttribute("data-rail-item") ?? "float"));
  expect(order).toEqual(["debug", "history", "float", "settings", "more"]);
  await more(page).click();
  expect(await menu(page).locator("[data-rail-more-moved]").count()).toBe(0);
});

test("挪进「更多」的那几项点得开：调试 / 历史 / 设置开那一页、当前那一页在里面时「更多」上一个小点、菜单里那一行是当前；浮窗那一行出浮窗列表（贴着「更多」往右弹），键盘按的焦点进列表、Esc 回到「更多」", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.goto("/");
  await setDeveloper(page, true);
  // ~~1280×800~~：「侧栏」挪走以后（单子 F）那里开着只挪调试、历史；四项都挪的高换到 745（同 CASES）。
  await page.setViewportSize({ width: 1280, height: 745 });
  await page.reload();
  await expect(more(page)).toBeVisible();
  await settle(page);
  expect(await movedNow(page, true)).toEqual(["debug", "history", "settings", "float"]);
  await expect(dot(page)).toHaveCount(0);

  for (const [label, page_, tab] of [
    ["调试", "[data-page='debug']", "调试"],
    ["历史", "[data-history-page]", "历史"],
    ["设置", "[data-settings-page]", "设置"],
  ] as const) {
    await clickRailPage(page, label);
    await expect(menu(page)).toHaveCount(0);
    await expect(page.locator(page_)).toBeVisible();
    await expect(page.getByRole("tab", { name: tab, exact: true, selected: true })).toBeVisible();
    await expect(dot(page), `开着${label}页，「更多」上没有小点`).toBeVisible();
    await more(page).click();
    await expect(menu(page).getByRole("button", { name: label, exact: true })).toHaveAttribute("aria-current", "page");
    await expect(menu(page).locator("[data-rail-more-moved][aria-current]")).toHaveCount(1);
    await page.keyboard.press("Escape");
    if (label === "调试") {
      // Esc 收菜单后焦点还给「更多」、带着键盘焦点那一圈：截图前挪开，只看小点。
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      await page.mouse.move(1270, 6);
      await shoot(page, "3-调试页开着时更多上的小点.png");
    }
  }
  // 换回图标栏里的一页：小点没了。
  await railItem(page, "正文").click();
  await expect(dot(page)).toHaveCount(0);

  // 浮窗那一行：出浮窗列表，贴着「更多」往右弹、在窗口里；新建窗口照用。
  await modelProbeSettled(page);
  await more(page).click();
  await menu(page).getByRole("button", { name: "浮窗", exact: true }).click();
  await expect(menu(page)).toHaveCount(0);
  const list = page.locator("[data-float-list]");
  await expect(list).toBeVisible();
  const [listBox, moreBox, railBox] = [(await list.boundingBox())!, (await more(page).boundingBox())!, (await rail(page).boundingBox())!];
  expect(listBox.x, "列表压进了图标栏").toBeGreaterThanOrEqual(railBox.x + railBox.width);
  expect(Math.abs(listBox.y + listBox.height - (moreBox.y + moreBox.height)), "列表底边没对齐「更多」").toBeLessThan(2);
  expect(listBox.y >= 0 && listBox.y + listBox.height <= 745).toBe(true);
  await list.getByRole("button", { name: "新建窗口" }).click();
  await expect(floats(page)).toHaveCount(1);
  await expect(list).toHaveCount(0);
  await expect(page.locator("[data-float-row]")).toHaveCount(0);

  // 键盘：菜单里那一行按回车 → 列表开、焦点在列表里；Esc → 列表收、焦点回到「更多」。
  await more(page).click();
  await menu(page).getByRole("button", { name: "浮窗", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(list).toBeVisible();
  expect(await list.evaluate((node) => node.contains(document.activeElement))).toBe(true);
  await expect(list.locator("[data-float-row]")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  await expect(more(page)).toBeFocused();
});

const bar = (page: Page, side: "left" | "right"): Locator => page.locator(`[data-tab-bar="${side}"]`);
const names = (page: Page, side: "left" | "right") =>
  bar(page, side).locator('[role="tab"][data-tab-id]').evaluateAll((all) => all.map((one) => one.getAttribute("aria-label") ?? ""));

async function center(locator: Locator): Promise<{ x: number; y: number }> {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** 按住标签拖到一组那一块正中松手（同 `tabs-drag.spec.ts`）：变浮窗。 */
async function dragToMiddle(page: Page, chip: Locator, side: "left" | "right"): Promise<void> {
  const start = await center(chip);
  const target = await center(page.locator(`[data-tab-group="${side}"]`));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 10, start.y + 2, { steps: 2 });
  await page.mouse.move(target.x, target.y, { steps: 10 });
  await page.mouse.up();
}

test("历史挪进了「更多」、又拖成了浮窗（第三期）：点在浮窗里 → 「更多」上的小点、菜单里历史是当前；点回组里小点没了；浮窗最小化后从「更多」里点历史 → 组里新开一个历史（作者 11-20 点了新开）、浮窗照旧最小化", async ({
  page,
}) => {
  test.setTimeout(150_000);
  // ~~1280×800~~：「侧栏」挪走以后（单子 F）那里关着只挪历史；历史、设置、浮窗都挪的高换到 745（同 CASES）。
  await page.setViewportSize({ width: 1280, height: 745 });
  await page.goto("/");
  await expect(more(page)).toBeVisible();
  await settle(page);
  expect(await movedNow(page, false)).toEqual(["history", "settings", "float"]);
  await clickRailPage(page, "历史");
  const chip = bar(page, "left").getByRole("tab", { name: "历史", exact: true });
  await expect(chip).toHaveAttribute("aria-selected", "true");
  await dragToMiddle(page, chip, "left");
  await expect(floats(page)).toHaveCount(1);
  const win = floats(page).first();
  await expect(win.locator('[data-float-page-kind="history"]')).toBeVisible();

  // 点在浮窗那一页里：刚操作的是它（第三期「图标栏亮刚操作的那一页，含浮窗」）——历史在「更多」里，就是「更多」上的小点、菜单里历史是当前。
  await win.locator("[data-history-page]").click({ position: { x: 20, y: 20 } });
  await expect(dot(page)).toBeVisible();
  await more(page).click();
  await expect(menu(page).getByRole("button", { name: "历史", exact: true })).toHaveAttribute("aria-current", "page");
  await page.keyboard.press("Escape");

  // 点回左组（标签栏上那一章；左组那一块中间被浮窗盖着）：亮的换成正文，小点没了。
  await bar(page, "left").locator('[role="tab"][data-tab-id]').first().click();
  await expect(railItem(page, "正文")).toHaveAttribute("aria-current", "page");
  await expect(dot(page)).toHaveCount(0);

  /*
    浮窗最小化，从「更多」里点历史：~~那个浮窗摆回眼前，组里不另开一个历史~~——作者 11-20「点了直接在当前栏目新建标签页开新标签」（单子 order-rail-hover 第 4 条；挪进「更多」里的
    那几行同，CONTROL 定）：正在操作的那一组（左组）新开一个历史、亮它；浮窗照旧最小化着。当前那一页（历史）在「更多」里：小点在。
  */
  await win.getByRole("button", { name: "最小化", exact: true }).click();
  await expect(win).toBeHidden();
  await clickRailPage(page, "历史");
  await expect(bar(page, "left").getByRole("tab", { name: "历史", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(win).toBeHidden();
  await expect(floats(page)).toHaveCount(1);
  await expect(dot(page)).toBeVisible();
});
