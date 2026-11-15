import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 世界观左栏（作者 10-07，order-be-category-drag-handle）：
 *
 * 1. 「分类」那一段：~~悬停出来的 ▲▼~~ 换成每一行左边的六点手柄，按住拖（真鼠标）、聚焦按 ↑ / ↓（真键盘）调先后，只在同一组里挪；
 * 2. 「卡片」那一段：排法和「仅显示此刻」一行，排法左边对齐上面「分类 / 卡片」那一组、勾选框右边对齐它；
 * 3. 卡片那一行悬停时右边 ↗ 和 × 并排、上下居中，不叠。
 *
 * 真后端、真浏览器，不拦网络；挪先后每一步都问书（`GET /api/card-categories`）。量的是真布局（`boundingBox`、算出来的样式）。
 * 截图在仓库根的 `.tmp/category-drag/`（冻结过渡、挪开鼠标再拍）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/category-drag");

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
test.describe.configure({ mode: "parallel" });

type Category = { id: string; kind: "concept" | "relation"; name: string; template: string; position: number };

async function categoriesOf(page: Page, world: World): Promise<Category[]> {
  const response = await page.request.get(`${world.baseURL}/api/card-categories`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { cardCategories: Category[] }).cardCategories;
}

/** 书里这一类分类的名字，按作者排的先后。 */
async function names(page: Page, world: World, kind: Category["kind"]): Promise<string[]> {
  return (await categoriesOf(page, world))
    .filter((one) => one.kind === kind)
    .sort((a, b) => a.position - b.position)
    .map((one) => one.name);
}

/** 书里往清单的 `PUT /card-categories/order` 发过几次（挂在页面的请求上数，不拦）。 */
function countOrderWrites(page: Page): () => number {
  let sent = 0;
  page.on("request", (request) => {
    if (request.method() === "PUT" && request.url().endsWith("/card-categories/order")) sent += 1;
  });
  return () => sent;
}

/**
 * 共用的左栏宽缺省多宽（`src/appearance.ts` 的 `DEFAULT_APPEARANCE.leftWidth`）。~~世界观清单最窄画 224（`WORLD_RAIL_FLOOR`）~~：10-12 返修关系
 * 那一行放不下就折行，那个夹拿掉了，世界观跟别的页一样画到 180。
 */
const DEFAULT_RAIL = 240; // ~~232~~：作者 11-14 批的左侧导航，左栏缺省 240

/**
 * 把共用的左栏宽设成 `width`（`null` = 不设，缺省 ~~232~~ 240），刷新、回到世界观页，等那一栏真画成这个宽（比最窄窄时画最窄）。
 *
 * ~~把世界观左栏那一格**人为**压到 `width` px。产品里这一栏定宽 340（`VariantA.tsx` 的 `grid-cols-[340px_…]` / `w-[340px]`），拖不窄——
 * 外观设置的 `leftWidth` 只管创作页的章树。单子要「栏拖窄放不下一行时……不重叠、不横滚」，这里直接给那一栏的 `aside` 写一个宽，看这一行窄下来
 * 是不是照样折得好；不是作者走得到的路。~~——作者 10-12：「故事计划几页的左栏能拖宽，并且和创作页共用同一个宽度：世界观的页面也这样改下啊」。
 * 世界观清单现在读程序设置里那个共用的宽、拖得动，这里走作者走得到的那条路：设存着的宽（拖的那一下在 `world-rail.spec.ts` 里真鼠标拖）。
 * ~~180 画成 224~~（返修后不夹）。
 */
async function setRail(page: Page, width: number | null) {
  if (width !== null) {
    await page.evaluate((px) => {
      const held = JSON.parse(window.localStorage.getItem("navelstar.appearance.v1") ?? "{}");
      window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ ...held, leftWidth: px }));
    }, width);
    await page.reload();
    await railItem(page, "设定卡").click();
    await expect(page.locator("[data-world-main]")).toBeVisible();
  }
  const painted = width ?? DEFAULT_RAIL;
  // 量列表栏那一整栏（作者 11-14 批的左侧导航，常驻）：里面那个 `aside` 比它窄 1px（栏右边那条线）。
  await expect.poll(() => page.locator("[data-list-column]").evaluate((element) => Math.round(element.getBoundingClientRect().width))).toBe(painted);
}

/** 用例标题里那一截：这一条量的是多宽的栏。 */
const railLabel = (width: number | null) => (width === null ? `左栏缺省 ${DEFAULT_RAIL}` : `左栏 ${width}`);

async function openWorld(page: Page) {
  await page.goto("/");
  await railItem(page, "设定卡").click();
  await expect(page.locator("[data-world-main]")).toBeVisible();
}

const segment = (page: Page, name: "分类" | "卡片") => page.getByRole("tab", { name, exact: true });
const categoryRow = (page: Page, kind: "概念" | "关系", name: string) =>
  page.getByRole("button", { name: `${kind}分类 ${name}`, exact: true });
const grip = (page: Page, name: string) => page.getByRole("button", { name: `拖动调整「${name}」的位置`, exact: true });
const shownOrder = (page: Page, kind: "概念" | "关系") =>
  page
    .getByRole("region", { name: `${kind}分类` })
    .locator("[data-category-row]")
    .evaluateAll((rows) => rows.map((row) => (row.getAttribute("aria-label") ?? "").replace(/^\S+分类 /, "")));
const opacityOf = (target: Locator) => target.evaluate((element) => getComputedStyle(element).opacity);

type Box = { x: number; y: number; width: number; height: number };
async function boxOf(target: Locator, what: string): Promise<Box> {
  const box = await target.boundingBox();
  if (box === null) throw new Error(`量不到 ${what}`);
  return box;
}
const centerY = (box: Box) => box.y + box.height / 2;
/** 两块有没有重叠（贴边不算）。 */
const overlaps = (a: Box, b: Box) => a.x < b.x + b.width - 0.5 && b.x < a.x + a.width - 0.5 && a.y < b.y + b.height - 0.5 && b.y < a.y + a.height - 0.5;

async function shoot(page: Page, target: Locator, name: string, pad = 12) {
  await mkdir(SHOTS, { recursive: true });
  const box = await boxOf(target, name);
  await page.screenshot({
    path: resolve(SHOTS, name),
    animations: "disabled",
    clip: { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + pad * 2, height: box.height + pad * 2 },
  });
}

/** 真鼠标：按住 `name` 那一行的手柄，挪到 `toY`（先过起步那几像素再走），`before` 在松手之前跑。 */
async function dragGrip(page: Page, name: string, toY: number, before?: () => Promise<void>) {
  await categoryRow(page, "概念", name).hover();
  const box = await boxOf(grip(page, name), `${name} 的手柄`);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 6, { steps: 2 });
  await page.mouse.move(x + 20, toY, { steps: 10 });
  await before?.();
  await page.mouse.up();
}

test("按住六点手柄拖：书里的先后跟着变、刷新还在；只在同一组里挪；拖完不打开那个分类；拖走再拖回手柄上松手（Chrome 会派 click）不发、不打开", async ({
  page,
  world,
}) => {
  // 关系那一组也有两个分类：拖进它们中间，看会不会跨组。
  for (const name of ["师门", "宿敌"]) {
    const made = await page.request.post(`${world.baseURL}/api/card-categories`, { data: { kind: "relation", name } });
    expect(made.ok()).toBe(true);
  }
  const writes = countOrderWrites(page);
  await openWorld(page);
  await segment(page, "分类").click();
  // 先打开「势力」：拖完中间这一块还该是它。
  await categoryRow(page, "概念", "势力").click();
  const faction = (await categoriesOf(page, world)).find((one) => one.name === "势力")!;
  const editor = page.locator(`[data-category-editor="${faction.id}"]`);
  await expect(editor).toBeVisible();

  // 「地点」拖到「人物」上面：拖着的时候那一行压淡、有一条插入线（截一张），松手发一次。
  const top = await boxOf(categoryRow(page, "概念", "人物"), "人物那一行");
  await dragGrip(page, "地点", top.y + 4, async () => {
    const line = page.locator('[data-category-group="concept"] [data-drop-line]');
    await expect(line).toBeVisible();
    await expect(page.locator("[data-dragging]")).toHaveAttribute("data-category-item", (await categoriesOf(page, world)).find((one) => one.name === "地点")!.id);
    const lineBox = await boxOf(line, "插入线");
    expect(Math.abs(lineBox.y + lineBox.height / 2 - top.y)).toBeLessThanOrEqual(3);
    await shoot(page, page.getByRole("region", { name: "概念分类" }), "2-dragging-drop-line.png");
  });
  await expect.poll(() => names(page, world, "concept")).toEqual(["地点", "人物", "势力", "物件"]);
  expect(writes()).toBe(1);
  await expect(page.locator("[data-drop-line]")).toHaveCount(0);
  await expect(editor).toBeVisible();

  // 拖进关系那一组：落在概念这一组的尾（「未分类」之上），关系那一组不动。
  const relationRow = await boxOf(categoryRow(page, "关系", "宿敌"), "宿敌那一行");
  await dragGrip(page, "人物", centerY(relationRow));
  await expect.poll(() => names(page, world, "concept")).toEqual(["地点", "势力", "物件", "人物"]);
  expect(await names(page, world, "relation")).toEqual(["师门", "宿敌"]);
  expect(writes()).toBe(2);
  await expect(editor).toBeVisible();

  // 拖走、再拖回按下的那颗手柄上松手：Chrome 这一下会派 click 给手柄——不发、不打开。
  await categoryRow(page, "概念", "物件").hover();
  const own = await boxOf(grip(page, "物件"), "物件的手柄");
  const ownX = own.x + own.width / 2;
  const ownY = own.y + own.height / 2;
  await page.mouse.move(ownX, ownY);
  await page.mouse.down();
  await page.mouse.move(ownX, ownY - 60, { steps: 6 });
  await page.mouse.move(ownX, ownY, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(writes()).toBe(2);
  await expect(editor).toBeVisible();

  // 刷新：先后还在（读的是书）。
  await page.reload();
  await railItem(page, "设定卡").click();
  await segment(page, "分类").click();
  await expect.poll(() => shownOrder(page, "概念")).toEqual(["地点", "势力", "物件", "人物"]);
  await expect.poll(() => shownOrder(page, "关系")).toEqual(["师门", "宿敌"]);
});

test("手柄平时不实、位置留着；指到这一行才实（截一张）；Esc 取消一笔不发；键盘 Tab 到手柄、↑ ↓ 挪一格", async ({ page, world }) => {
  const writes = countOrderWrites(page);
  await openWorld(page);
  await segment(page, "分类").click();
  const row = categoryRow(page, "概念", "势力");
  const handle = grip(page, "势力");
  await expect(row).toBeVisible();
  const before = await boxOf(row, "势力那一行");
  await page.mouse.move(2, 2);
  await expect.poll(() => opacityOf(handle)).toBe("0");
  // 位置留着：手柄在行的左边那一格里、和行里的圆点不相交；悬停前后行里的字不挪。
  const dotBefore = await boxOf(row.locator("span").first(), "圆点");
  await row.hover();
  await expect.poll(() => opacityOf(handle)).toBe("1");
  expect(await handle.evaluate((element) => getComputedStyle(element).cursor)).toBe("grab");
  const handleBox = await boxOf(handle, "手柄");
  expect(overlaps(handleBox, dotBefore)).toBe(false);
  expect(handleBox.x + handleBox.width).toBeLessThanOrEqual(dotBefore.x);
  expect(Math.abs(centerY(handleBox) - centerY(before))).toBeLessThanOrEqual(1);
  expect((await boxOf(row.locator("span").first(), "圆点")).x).toBe(dotBefore.x);
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({
    path: resolve(SHOTS, "1-hover-handle.png"),
    animations: "disabled",
    clip: { x: before.x - 12, y: before.y - 60, width: before.width + 24, height: before.height + 120 },
  });

  // Esc：拖到一半按 Esc，插入线没了，松手一笔不发。
  const rowY = await boxOf(categoryRow(page, "概念", "地点"), "地点那一行");
  const x = handleBox.x + handleBox.width / 2;
  await page.mouse.move(x, centerY(handleBox));
  await page.mouse.down();
  await page.mouse.move(x, centerY(rowY) + 10, { steps: 8 });
  await expect(page.locator("[data-drop-line]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-drop-line]")).toHaveCount(0);
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(writes()).toBe(0);
  expect(await names(page, world, "concept")).toEqual(["人物", "势力", "物件", "地点"]);

  // 键盘：从「分类」那一格 Tab 下去，先到「人物」那一行、再到它的手柄——这时手柄是实的（键盘焦点在这一行）。
  await page.mouse.move(2, 2);
  await segment(page, "分类").focus();
  let reached = false;
  for (let step = 0; step < 12 && !reached; step += 1) {
    await page.keyboard.press("Tab");
    reached = await grip(page, "人物").evaluate((element) => element === document.activeElement);
  }
  expect(reached).toBe(true);
  await expect.poll(() => opacityOf(grip(page, "人物"))).toBe("1");
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => names(page, world, "concept")).toEqual(["势力", "人物", "物件", "地点"]);
  await expect(grip(page, "人物")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect.poll(() => names(page, world, "concept")).toEqual(["人物", "势力", "物件", "地点"]);
  // 到头了：再 ↑ 不动、不发。
  await page.keyboard.press("ArrowUp");
  await page.waitForTimeout(300);
  expect(writes()).toBe(2);
});

/** 「卡片」那一段排法那一行：分段控件、排法第一颗、勾选框、这一行里每一个能点的东西。 */
async function sortRow(page: Page) {
  const tabs = await boxOf(page.getByRole("tablist", { name: "设定" }), "分段控件");
  const group = page.getByRole("group", { name: "排法" });
  const sorts = group.getByRole("button");
  const segments = await boxOf(group, "排法那一条分段");
  const label = await boxOf(page.locator("[data-now-only]"), "仅显示此刻");
  const buttons = await Promise.all((await sorts.all()).map((one, at) => boxOf(one, `排法第 ${at + 1} 颗`)));
  const clipped = await sorts.evaluateAll((all) => all.filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.textContent));
  const list = page.locator("[data-world-list]");
  const scroll = await list.evaluate((element) => ({ scroll: element.scrollWidth, client: element.clientWidth }));
  return { tabs, segments, label, buttons, clickable: [...buttons, label], clipped, scroll };
}

/*
  ~~排法和「仅显示此刻」一行：排法左边对齐分段控件左边、勾选框右边对齐它右边，放不下时勾选框折到下一行照样靠右~~（作者 10-07）——作者 11-14 批的
  左侧导航（单子：「按标题 / 按分类 / 按登场时间做成分段选择器……「仅显示此刻」……照旧，换成同一套样子」）：排法是一条分段、和「分类 / 卡片」那一条
  同宽左右齐，「仅显示此刻」在它下面一行、右边对齐。四种宽各量一遍：三段字不截、不相交、都在那一条里，清单不横滚。
*/
for (const [width, shot] of [
  [340, "3-sort-row-340.png"],
  [null, "3-sort-row-default.png"],
  [260, "4-sort-row-260.png"],
  [180, "5-sort-row-180.png"],
] as const) {
  test(`卡片那一段：排法一条分段和「分类 / 卡片」同宽左右齐，「仅显示此刻」在下一行靠右；字不截、不重叠、不横滚（${railLabel(width)}）`, async ({ page }) => {
    await openWorld(page);
    await setRail(page, width);
    await segment(page, "卡片").click();
    await expect(page.locator("[data-now-only]")).toBeVisible();
    const row = await sortRow(page);
    expect(Math.abs(row.segments.x - row.tabs.x), "排法那一条左边没和「分类 / 卡片」齐").toBeLessThanOrEqual(1);
    expect(Math.abs(row.segments.x + row.segments.width - (row.tabs.x + row.tabs.width)), "排法那一条右边没和「分类 / 卡片」齐").toBeLessThanOrEqual(1);
    expect(Math.abs(row.label.x + row.label.width - (row.tabs.x + row.tabs.width)), "勾选框右边没对齐").toBeLessThanOrEqual(1);
    expect(row.label.y, "勾选框该在排法下面一行").toBeGreaterThanOrEqual(row.segments.y + row.segments.height - 1);
    expect(row.clipped, "排法的字被截了").toEqual([]);
    for (let a = 0; a < row.clickable.length; a += 1) {
      for (let b = a + 1; b < row.clickable.length; b += 1) expect(overlaps(row.clickable[a], row.clickable[b]), `第 ${a + 1}、${b + 1} 个相交`).toBe(false);
    }
    for (const one of row.buttons) {
      expect(one.x, "排法那一颗伸出那一条").toBeGreaterThanOrEqual(row.segments.x - 0.5);
      expect(one.x + one.width, "排法那一颗伸出那一条").toBeLessThanOrEqual(row.segments.x + row.segments.width + 0.5);
    }
    expect(row.scroll.scroll).toBeLessThanOrEqual(row.scroll.client);
    await page.mouse.move(2, 2);
    const union = {
      x: row.tabs.x,
      y: row.tabs.y,
      width: row.tabs.width,
      height: Math.max(...row.clickable.map((one) => one.y + one.height)) - row.tabs.y,
    };
    await mkdir(SHOTS, { recursive: true });
    await page.screenshot({
      path: resolve(SHOTS, shot),
      animations: "disabled",
      clip: { x: union.x - 12, y: union.y - 12, width: union.width + 24, height: union.height + 24 },
    });
  });
}

for (const width of [340, null, 180] as const) {
  test(`卡片那一行悬停：×、锁、↗ 并排（从左到右）、上下居中，和行里的字两两不相交（概念、关系行各一，${railLabel(width)}）`, async ({ page }) => {
    await openWorld(page);
    await setRail(page, width);
    await segment(page, "卡片").click();
    for (const id of ["k4", "rel1"]) {
      const row = page.locator(`[data-world-list] [data-setting-row="${id}"]`);
      await row.hover();
      const holder = row.locator("xpath=..");
      const arrow = holder.locator("[data-row-actions] > *").last() /* ↗ 是最后一颗（作者 11-15「× 🔒 ↗」） */;
      const remove = holder.getByRole("button", { name: /^删除 / });
      await expect.poll(() => opacityOf(remove)).toBe("1");
      await expect.poll(() => opacityOf(arrow)).toBe("1");
      const rowBox = await boxOf(row, `${id} 那一行`);
      // 340 时两行都是单行：这一行没被撑成两行（~~定宽 340 时~~、~~44 高（`min-h-[44px]`）~~：作者 11-14 批的左侧导航，行照骨架 30 来高）。缺省时
      // 概念那一行（k4「北衙」）照旧一行。~~关系那一行（rel1「沈砚 —怀疑→ 程录事」）缺省 232 时放不下、折成两行~~——行照骨架换了皮（字小一号、
      // 箭头那一格窄了），240 时一行放得下；放不下就折行、名字照全名摆（10-12 返修）照旧，180 时都可能折，不断行数。行变高了 ↗ × 照样上下居中、不叠。
      if (width === 340 || (width === null && id === "k4")) expect(rowBox.height, `${id} 该一行`).toBeLessThanOrEqual(46);
      const text = await boxOf(row.locator(":scope > span").nth(1), `${id} 的字`);
      const arrowBox = await boxOf(arrow, "↗");
      const removeBox = await boxOf(remove, "×");
      expect(overlaps(arrowBox, removeBox), "↗ 和 × 相交").toBe(false);
      expect(overlaps(text, arrowBox), "字和 ↗ 相交").toBe(false);
      expect(overlaps(text, removeBox), "字和 × 相交").toBe(false);
      // ~~↗ 在 × 左边~~——作者 11-15「统一成× 🔒↗ 吧」：从左到右 ×、锁、↗，锁夹在中间、和字、×、↗ 都不相交。
      const lockBox = await boxOf(holder.locator("[data-row-actions] [data-lock-target]"), "锁");
      expect(removeBox.x + removeBox.width).toBeLessThanOrEqual(lockBox.x + 0.5);
      expect(lockBox.x + lockBox.width).toBeLessThanOrEqual(arrowBox.x + 0.5);
      expect(overlaps(text, lockBox), "字和锁相交").toBe(false);
      expect(Math.abs(centerY(arrowBox) - centerY(removeBox))).toBeLessThanOrEqual(1);
      expect(Math.abs(centerY(removeBox) - centerY(rowBox))).toBeLessThanOrEqual(1);
      if (id === "k4" && width === null) {
        await mkdir(SHOTS, { recursive: true });
        await page.screenshot({
          path: resolve(SHOTS, "6-card-row-hover.png"),
          animations: "disabled",
          clip: { x: rowBox.x - 12, y: rowBox.y - 12, width: rowBox.width + 24, height: rowBox.height + 24 },
        });
      }
    }
  });
}
