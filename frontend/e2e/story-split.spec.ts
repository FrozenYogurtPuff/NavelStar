import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 故事计划「故事线」那一块中间那条分隔线能拖（作者 10-12：「故事计划-故事线，中间区域的左侧显示各种故事线和右侧显示节点具体内容的分割线，
 * 也应该能左右移动；在整体较窄时自动变为了上下布局，上下也应该能移动」，`src/outline/StorySplit.tsx`）。真浏览器、真鼠标拖那条线，量大纲
 * （`<main>`）和详情（`data-plan-details`）的矩形：
 *
 * - 左右排（这一块 ≥ 700）：竖线拖详情的宽，两列加起来不变；刷新、换页回来还是；往两头拖到底停在大纲 352 / 详情 324，存的就是停住的那个；
 *   这一块挤窄了详情跟着夹、存的数不改，放宽回到拖过的宽；换过位置照样拖、同一份数。
 * - 上下排（窄过 700）：横线拖大纲那一块的高，上下加起来不变；刷新还是；往两头拖到底停在下限（工具条 + 两三行 / 详情抬头 + 标题框，不压在
 *   底部协作栏底下）。
 * - 双击复原缺省，方向键能挪（Shift 大步）。
 *
 * 截图 `.tmp/fe-story-split/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-story-split");
const KEY = "navelstar.appearance.v1";
/** 同 `src/variants/paneFit.ts` 的那几个具名常量（e2e 不 import 产品代码，数抄在这里，两边不一致这一套就红）。 */
const OUTLINE_MIN = 352;
const DETAILS_DEFAULT = 348;
const DETAILS_MIN = 324;
/** 样例书里对应正文最多的那个节点（5 处，每处带对应时间）：北衙旧案的第 2 个。 */
const BUSY_LINE = "北衙旧案";
const BUSY_NODE = "核心诡计 · 青绫辨伪";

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

const right = (b: Box) => b.x + b.width;
const bottom = (b: Box) => b.y + b.height;
const overlaps = (a: Box, b: Box) => a.x < right(b) && right(a) > b.x && a.y < bottom(b) && bottom(a) > b.y;
const inside = (inner: Box, outer: Box) => inner.x >= outer.x - 0.5 && right(inner) <= right(outer) + 0.5 && inner.y >= outer.y - 0.5 && bottom(inner) <= bottom(outer) + 0.5;

const pane = (page: Page) => page.locator('[data-pane-fit="故事线"]');
const outline = (page: Page) => pane(page).locator("[data-story-split] > main");
const details = (page: Page) => pane(page).locator("[data-plan-details]");
const widthLine = (page: Page) => page.getByRole("separator", { name: "调整节点详情宽度" });
const heightLine = (page: Page) => page.getByRole("separator", { name: "调整大纲与节点详情的分界" });

async function settle(page: Page) {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

async function stored(page: Page): Promise<{ storyDetailsWidth?: number | null; storyOutlineShare?: number | null }> {
  return page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "{}"), KEY);
}

/** 往外观设置里写几格再刷新（摆出「这一块多宽」、换没换位置）。 */
async function setStored(page: Page, patch: Record<string, unknown>) {
  await page.evaluate(
    ({ key, patch }) => {
      const held = JSON.parse(window.localStorage.getItem(key) ?? "{}");
      window.localStorage.setItem(key, JSON.stringify({ ...held, ...patch }));
    },
    { key: KEY, patch },
  );
  await page.reload();
}

async function go(page: Page, tab: "故事线" | "大纲") {
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: tab, exact: true }).click();
  if (tab === "故事线") await expect(pane(page)).toBeVisible();
  else await expect(page.locator('[data-pane-fit="大纲"]')).toBeVisible();
}

/** 点大纲里那个节点的标题，详情换成它。 */
async function pick(page: Page, line: string, number: string, title: string) {
  await pane(page).getByRole("tree", { name: "故事线大纲" }).getByRole("region", { name: line, exact: true }).getByRole("textbox", { name: `${number} 标题`, exact: true }).click();
  await expect(details(page).getByRole("textbox", { name: "节点标题" })).toHaveValue(title);
}

/** 两列（两块）此刻的矩形，取整。 */
async function sizes(page: Page) {
  const [p, o, d] = [await box(pane(page)), await box(outline(page)), await box(details(page))];
  return { pane: p, outline: o, details: d, outlineWidth: Math.round(o.width), detailsWidth: Math.round(d.width), outlineHeight: Math.round(o.height), detailsHeight: Math.round(d.height) };
}

/**
 * 线上那一点：竖线取上面四分之一（底部协作栏浮在这一块下半截上，别按到它），横线取左边四分之一。问那一点打到的是不是这条线——「抓得到」。
 */
async function grab(page: Page, line: Locator): Promise<{ x: number; y: number }> {
  const b = await box(line);
  const vertical = (await line.getAttribute("aria-orientation")) === "vertical";
  const x = vertical ? b.x + b.width / 2 : b.x + b.width / 4;
  const y = vertical ? b.y + b.height / 4 : b.y + b.height / 2;
  const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.getAttribute("data-story-split-handle") ?? null, { x, y });
  expect(hit, `线上那一点打不到线（${x}, ${y}）`).toBe(vertical ? "width" : "height");
  return { x, y };
}

/** 真鼠标按住线拖 `dx` / `dy`，分两段走。 */
async function drag(page: Page, line: Locator, dx: number, dy: number) {
  const { x, y } = await grab(page, line);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 });
  await page.mouse.move(x + dx, y + dy, { steps: 6 });
  await page.mouse.up();
  await page.mouse.move(5, 300);
  await settle(page);
}

/** 1440 × 900、没换位置：这一块 = 1440 − 左栏 232 − 协作栏 316 = 892，左右排。 */
const SIDE_PANE = 892;

test("左右排：拖竖线——详情变宽、大纲变窄，加起来不变；拖的时候不选字、换光标；刷新、换到大纲再回来还是拖过的宽", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  // 上下排那一个数先摆一个值：左右排拖完它原样（两个数各记各的）。
  await setStored(page, { storyOutlineShare: 0.3 });
  await go(page, "故事线");
  await expect(heightLine(page)).toBeHidden();
  await expect(widthLine(page)).toHaveAttribute("aria-orientation", "vertical");

  const before = await sizes(page);
  expect(Math.round(before.pane.width)).toBe(SIDE_PANE);
  expect(before.detailsWidth).toBe(DETAILS_DEFAULT);
  expect(before.outlineWidth + before.detailsWidth).toBe(SIDE_PANE);
  // 线正骑在两列的边上：热区正中就是大纲的右沿。
  expect(Math.abs(((await box(widthLine(page))).x + 4.5) - right(before.outline))).toBeLessThanOrEqual(1);

  // 拖到半路：线跟着鼠标，`<body>` 上不选字、光标是 col-resize；松手撤掉。
  const { x, y } = await grab(page, widthLine(page));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 30, y, { steps: 4 });
  await page.mouse.move(x - 60, y, { steps: 4 });
  const mid = await sizes(page);
  expect(mid.detailsWidth).toBe(DETAILS_DEFAULT + 60);
  expect(Math.abs(right(mid.outline) - (x - 60))).toBeLessThanOrEqual(2);
  expect(await page.evaluate(() => [document.body.style.userSelect, document.body.style.cursor])).toEqual(["none", "col-resize"]);
  await page.mouse.move(x - 100, y, { steps: 4 });
  await page.mouse.up();
  await page.mouse.move(5, 300);
  expect(await page.evaluate(() => [document.body.style.userSelect, document.body.style.cursor])).toEqual(["", ""]);

  const after = await sizes(page);
  expect(after.detailsWidth).toBe(DETAILS_DEFAULT + 100);
  expect(after.outlineWidth).toBe(before.outlineWidth - 100);
  expect(after.outlineWidth + after.detailsWidth).toBe(SIDE_PANE);
  expect(overlaps(after.outline, after.details)).toBe(false);
  expect((await stored(page)).storyDetailsWidth).toBe(DETAILS_DEFAULT + 100);
  expect((await stored(page)).storyOutlineShare).toBe(0.3);
  await pick(page, "主线", "2", "青绫私信");
  await page.mouse.move(5, 300);
  await page.screenshot({ path: resolve(SHOTS, "1-side-by-side-448.png"), animations: "disabled" });

  // 刷新：还是 448。
  await page.reload();
  await go(page, "故事线");
  expect((await sizes(page)).detailsWidth).toBe(DETAILS_DEFAULT + 100);
  // 换到大纲再回来：还是。
  await go(page, "大纲");
  await go(page, "故事线");
  const back = await sizes(page);
  expect(back.detailsWidth).toBe(DETAILS_DEFAULT + 100);
  expect(back.outlineWidth + back.detailsWidth).toBe(SIDE_PANE);
});

test("左右排：往两头拖到底——大纲停在 352、详情停在 324，存的就是停住的那个；两列不相交，对应正文那一行的按钮整颗在详情里、字没截、对应时间没折行", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await go(page, "故事线");
  await pick(page, BUSY_LINE, "2", BUSY_NODE);

  // 往左拖到底：大纲停在 352，详情 = 这一块 − 352。
  await drag(page, widthLine(page), -2000, 0);
  const wide = await sizes(page);
  expect(wide.outlineWidth).toBe(OUTLINE_MIN);
  expect(wide.detailsWidth).toBe(SIDE_PANE - OUTLINE_MIN);
  expect(overlaps(wide.outline, wide.details)).toBe(false);
  // 拖不到范围外面：存下的就是停住的那个宽（不是鼠标走到的那个）。
  expect((await stored(page)).storyDetailsWidth).toBe(SIDE_PANE - OUTLINE_MIN);
  // 停在边上再往外拖：不动，存的不变。
  await drag(page, widthLine(page), -200, 0);
  expect((await sizes(page)).outlineWidth).toBe(OUTLINE_MIN);
  expect((await stored(page)).storyDetailsWidth).toBe(SIDE_PANE - OUTLINE_MIN);

  // 往右拖到底：详情停在 324。
  await drag(page, widthLine(page), 2000, 0);
  const narrow = await sizes(page);
  expect(narrow.detailsWidth).toBe(DETAILS_MIN);
  expect(narrow.outlineWidth).toBe(SIDE_PANE - DETAILS_MIN);
  expect(overlaps(narrow.outline, narrow.details)).toBe(false);
  expect((await stored(page)).storyDetailsWidth).toBe(DETAILS_MIN);

  // 五处对应正文：每一枚悬停出 ×，跳转、对应时间、删除三颗按钮整颗在详情里；跳转、对应时间两颗的字没截（按小数量：拿 Range 量那一段字多宽，
  // 和按钮比——`scrollWidth` / `clientWidth` 是取整的，差半个像素的截看不出来）；对应时间那颗没折成两行（签定高 28，折了也撑不高签，量那颗自己）。
  const tags = details(page).locator("[data-text-ref]");
  expect(await tags.count()).toBe(5);
  for (let at = 0; at < 5; at += 1) {
    const tag = tags.nth(at);
    await tag.hover();
    const remove = tag.getByRole("button", { name: `删除第 ${at + 1} 处对应正文` });
    await expect.poll(() => remove.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");
    const area = await box(details(page));
    const jump = tag.getByRole("button", { name: `跳转到第 ${at + 1} 处对应正文` });
    const time = tag.getByRole("button", { name: `第 ${at + 1} 处对应时间` });
    for (const button of [jump, time, remove]) {
      expect(inside(await box(button), area), `${await button.getAttribute("aria-label")}：露出详情`).toBe(true);
    }
    for (const button of [jump, time]) {
      const fit = await button.evaluate((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const style = getComputedStyle(el);
        const room = el.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        return { text: range.getBoundingClientRect().width, room, height: el.getBoundingClientRect().height, line: parseFloat(style.lineHeight) || 0 };
      });
      expect(fit.text, `${await button.getAttribute("aria-label")}：字被截了（${JSON.stringify(fit)}）`).toBeLessThanOrEqual(fit.room + 0.01);
    }
    expect((await box(time)).height, `第 ${at + 1} 处对应时间折成了两行`).toBeLessThan(24);
  }
  await page.mouse.move(5, 300);
  await page.screenshot({ path: resolve(SHOTS, "2-side-by-side-floor-324.png"), animations: "disabled" });
});

test("左右排：拖宽以后把这一块挤窄（左栏拖宽、窗口变窄），详情跟着夹、存的数不改；放宽回到拖过的宽", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await go(page, "故事线");
  await drag(page, widthLine(page), -152, 0);
  expect((await sizes(page)).detailsWidth).toBe(500);
  expect((await stored(page)).storyDetailsWidth).toBe(500);

  // 左栏拖到 400：这一块 1440 − 400 − 316 = 724，还是左右排；详情夹到 724 − 352 = 372，大纲停在 352。存的照旧是 500。
  const rail = page.getByRole("separator", { name: "调整左侧栏宽度" });
  const railBox = await box(rail);
  const rx = railBox.x + railBox.width / 2;
  const ry = railBox.y + railBox.height / 4;
  await page.mouse.move(rx, ry);
  await page.mouse.down();
  await page.mouse.move(rx + 84, ry, { steps: 4 });
  await page.mouse.move(rx + 168, ry, { steps: 6 });
  await page.mouse.up();
  await page.mouse.move(5, 300);
  await settle(page);
  const squeezed = await sizes(page);
  expect(Math.round(squeezed.pane.width)).toBe(724);
  expect(squeezed.outlineWidth).toBe(OUTLINE_MIN);
  expect(squeezed.detailsWidth).toBe(724 - OUTLINE_MIN);
  expect(overlaps(squeezed.outline, squeezed.details)).toBe(false);
  expect((await stored(page)).storyDetailsWidth).toBe(500);

  // 左栏拖回 232：回到 500。
  const railBack = await box(rail);
  const bx = railBack.x + railBack.width / 2;
  await page.mouse.move(bx, ry);
  await page.mouse.down();
  await page.mouse.move(bx - 84, ry, { steps: 4 });
  await page.mouse.move(bx - 168, ry, { steps: 6 });
  await page.mouse.up();
  await page.mouse.move(5, 300);
  await settle(page);
  const restored = await sizes(page);
  expect(Math.round(restored.pane.width)).toBe(SIDE_PANE);
  expect(restored.detailsWidth).toBe(500);
  expect(restored.outlineWidth).toBe(SIDE_PANE - 500);

  // 窗口变窄到 1300：这一块 752，详情夹到 400；放回 1440，又是 500。
  await page.setViewportSize({ width: 1300, height: 900 });
  await settle(page);
  const narrower = await sizes(page);
  expect(Math.round(narrower.pane.width)).toBe(752);
  expect(narrower.detailsWidth).toBe(752 - OUTLINE_MIN);
  expect(narrower.outlineWidth).toBe(OUTLINE_MIN);
  await page.setViewportSize({ width: 1440, height: 900 });
  await settle(page);
  expect((await sizes(page)).detailsWidth).toBe(500);
  expect((await stored(page)).storyDetailsWidth).toBe(500);
});

/**
 * 上下排：1440 × 1100、协作栏让这一块只剩 600（< 700）。窗口高一点：没拖过时大纲最多 60%，900 高时底下那 40% 有一截压在底部协作栏（样例世界
 * 没配模型，白胶囊上多一张「对话暂时停用」，二百多高）底下，详情的抬头本来就露不全。
 */
async function stacked(page: Page, extra: Record<string, unknown> = {}) {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto(world.baseURL);
  await setStored(page, { rightWidth: 1440 - 232 - 600, ...extra });
  await go(page, "故事线");
  const now = await sizes(page);
  expect(Math.round(now.pane.width)).toBe(600);
  expect(now.details.y, "该上下排").toBeGreaterThanOrEqual(bottom(now.outline) - 1);
  await expect(widthLine(page)).toBeHidden();
  await expect(heightLine(page)).toHaveAttribute("aria-orientation", "horizontal");
  return now;
}

test("上下排：拖横线——上下两块高度跟着变、加起来不变；拖的时候光标是 row-resize；刷新后还是", async ({ page }) => {
  const before = await stacked(page, { storyDetailsWidth: 400 });
  const total = before.outlineHeight + before.detailsHeight;
  // 线正骑在大纲的下沿上。
  const line0 = await box(heightLine(page));
  expect(Math.abs(line0.y + line0.height / 2 - bottom(before.outline))).toBeLessThanOrEqual(1);

  const { x, y } = await grab(page, heightLine(page));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 60, { steps: 4 });
  expect(await page.evaluate(() => [document.body.style.userSelect, document.body.style.cursor])).toEqual(["none", "row-resize"]);
  await page.mouse.move(x, y - 120, { steps: 6 });
  await page.mouse.up();
  await page.mouse.move(5, 300);
  await settle(page);
  const up = await sizes(page);
  expect(up.outlineHeight).toBe(before.outlineHeight - 120);
  expect(up.detailsHeight).toBe(before.detailsHeight + 120);
  expect(up.outlineHeight + up.detailsHeight).toBe(total);
  const share = (await stored(page)).storyOutlineShare;
  expect(share).toBeCloseTo(up.outlineHeight / Math.round(up.pane.height), 3);
  // 左右排那一个原样（两个数各记各的）。
  expect((await stored(page)).storyDetailsWidth).toBe(400);

  // 再往下拖 50：跟着变。
  await drag(page, heightLine(page), 0, 50);
  const down = await sizes(page);
  expect(down.outlineHeight).toBe(up.outlineHeight + 50);
  expect(down.detailsHeight).toBe(up.detailsHeight - 50);
  await pick(page, BUSY_LINE, "2", BUSY_NODE);
  await page.mouse.move(5, 300);
  await page.screenshot({ path: resolve(SHOTS, "3-stacked-dragged.png"), animations: "disabled" });

  // 刷新：还是拖过的高。
  await page.reload();
  await go(page, "故事线");
  const reloaded = await sizes(page);
  expect(Math.abs(reloaded.outlineHeight - down.outlineHeight)).toBeLessThanOrEqual(1);
  expect(reloaded.outlineHeight + reloaded.detailsHeight).toBe(total);
});

test("上下排：往两头拖到底停在下限——大纲露出工具条和头一条线的抬头 + 第一个节点；详情露出抬头和标题框、不压在底部协作栏底下；再往外拖不动", async ({ page }) => {
  await stacked(page);
  // 往上拖到底。量之前树滚回顶上（选中节点时大纲会把那一行滚进视野，这里先不选）。
  await drag(page, heightLine(page), 0, -2000);
  await outline(page).getByRole("tree", { name: "故事线大纲" }).evaluate((el) => {
    el.scrollTop = 0;
  });
  await settle(page);
  const top = await sizes(page);
  const toolbar = await box(outline(page).locator(":scope > :first-child"));
  expect(inside(toolbar, top.outline), "工具条露不全").toBe(true);
  const tree = await box(outline(page).getByRole("tree", { name: "故事线大纲" }));
  const seen = { ...tree, height: Math.min(bottom(tree), bottom(top.outline) - 1) - tree.y };
  const firstSection = outline(page).getByRole("tree", { name: "故事线大纲" }).locator("section").first();
  expect(inside(await box(firstSection.locator(":scope > :first-child")), seen), "头一条线的抬头露不全").toBe(true);
  expect(inside(await box(firstSection.locator("[data-outline-row]").first()), seen), "第一个节点（标题 + 摘要）露不全").toBe(true);
  // 停住的地方就是下限：再矮一行（30）就露不全第一个节点了——下限不是随便一个更高的数。
  expect(bottom(top.outline) - bottom(await box(firstSection.locator("[data-outline-row]").first()))).toBeLessThan(30);
  const topShare = (await stored(page)).storyOutlineShare;
  expect(topShare).toBeCloseTo(top.outlineHeight / Math.round(top.pane.height), 3);
  await drag(page, heightLine(page), 0, -100);
  expect((await sizes(page)).outlineHeight).toBe(top.outlineHeight);
  expect((await stored(page)).storyOutlineShare).toBe(topShare);

  // 往下拖到底（选上对应正文最多的那个节点：详情里是抬头、标题框）。
  await pick(page, BUSY_LINE, "2", BUSY_NODE);
  await drag(page, heightLine(page), 0, 2000);
  const low = await sizes(page);
  const head = details(page).getByRole("button", { name: "删除", exact: true });
  const title = details(page).getByRole("textbox", { name: "节点标题" });
  const dock = await box(page.locator("[data-collab-dock]"));
  for (const [name, one] of [["抬头那颗删除", head], ["标题框", title]] as const) {
    const at = await box(one);
    expect(inside(at, low.details), `${name}露出详情`).toBe(true);
    // 底部协作栏横着压在这一块上：要露出的那几样都在它上沿上面。
    if (dock.x < right(low.pane) && right(dock) > low.pane.x) expect(bottom(at), `${name}压在底部协作栏底下`).toBeLessThanOrEqual(dock.y);
  }
  // 同样停在下限上：详情再矮 30 标题框就进协作栏底下了。
  expect(dock.y - bottom(await box(title))).toBeLessThan(30);
  const lowShare = (await stored(page)).storyOutlineShare;
  await drag(page, heightLine(page), 0, 100);
  expect((await sizes(page)).outlineHeight).toBe(low.outlineHeight);
  expect((await stored(page)).storyOutlineShare).toBe(lowShare);
  await page.mouse.move(5, 300);
  await page.screenshot({ path: resolve(SHOTS, "4-stacked-floor-bottom.png"), animations: "disabled" });
});

test("换过位置（故事线在右边那一格）：左右排拖一次照样生效，存的是同一个数——换回来详情就是那个宽", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await setStored(page, { panesSwapped: true });
  await go(page, "故事线");
  const before = await sizes(page);
  // 换过去、没拖过：右边那一格是窗口一半，720，左右排。
  expect(Math.round(before.pane.width)).toBe(720);
  expect(Math.round(right(before.pane))).toBe(1440);
  expect(before.detailsWidth).toBe(DETAILS_DEFAULT);

  // 720 宽时详情最宽 720 − 352 = 368：往左拖不了多少，往右拖 20 → 328。
  await drag(page, widthLine(page), 20, 0);
  const after = await sizes(page);
  expect(after.detailsWidth).toBe(DETAILS_DEFAULT - 20);
  expect(after.outlineWidth + after.detailsWidth).toBe(720);
  expect((await stored(page)).storyDetailsWidth).toBe(DETAILS_DEFAULT - 20);
  // 往左拖到底：停在大纲 352。
  await drag(page, widthLine(page), -200, 0);
  expect((await sizes(page)).outlineWidth).toBe(OUTLINE_MIN);
  expect((await stored(page)).storyDetailsWidth).toBe(720 - OUTLINE_MIN);
  await drag(page, widthLine(page), 40, 0);
  expect((await sizes(page)).detailsWidth).toBe(720 - OUTLINE_MIN - 40);
  await page.mouse.move(5, 300);
  await page.screenshot({ path: resolve(SHOTS, "5-swapped-328.png"), animations: "disabled" });

  // 换回来：详情还是 328。
  await setStored(page, { panesSwapped: false });
  await go(page, "故事线");
  expect((await sizes(page)).detailsWidth).toBe(720 - OUTLINE_MIN - 40);
});

test("双击复原缺省；方向键能挪（Shift 大步）——竖线、横线各一遍", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await go(page, "故事线");
  const line = widthLine(page);
  await line.focus();
  await page.keyboard.press("ArrowLeft");
  expect((await sizes(page)).detailsWidth).toBe(DETAILS_DEFAULT + 16);
  await page.keyboard.press("Shift+ArrowLeft");
  expect((await sizes(page)).detailsWidth).toBe(DETAILS_DEFAULT + 80);
  await page.keyboard.press("ArrowRight");
  expect((await sizes(page)).detailsWidth).toBe(DETAILS_DEFAULT + 64);
  expect((await stored(page)).storyDetailsWidth).toBe(DETAILS_DEFAULT + 64);
  const { x, y } = await grab(page, line);
  await page.mouse.dblclick(x, y);
  await settle(page);
  expect((await sizes(page)).detailsWidth).toBe(DETAILS_DEFAULT);
  expect((await stored(page)).storyDetailsWidth).toBeNull();

  const before = await stacked(page);
  const handle = heightLine(page);
  await handle.focus();
  await page.keyboard.press("ArrowUp");
  expect((await sizes(page)).outlineHeight).toBe(before.outlineHeight - 16);
  await page.keyboard.press("Shift+ArrowUp");
  expect((await sizes(page)).outlineHeight).toBe(before.outlineHeight - 80);
  await page.keyboard.press("ArrowDown");
  const keyed = await sizes(page);
  expect(keyed.outlineHeight).toBe(before.outlineHeight - 64);
  expect(keyed.outlineHeight + keyed.detailsHeight).toBe(before.outlineHeight + before.detailsHeight);
  expect((await stored(page)).storyOutlineShare).not.toBeNull();
  const at = await grab(page, handle);
  await page.mouse.dblclick(at.x, at.y);
  await settle(page);
  expect((await sizes(page)).outlineHeight).toBe(before.outlineHeight);
  expect((await stored(page)).storyOutlineShare).toBeNull();
});
