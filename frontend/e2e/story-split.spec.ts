import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { railItem, sameRoomAsLeftRail } from "./lib/nav";

/**
 * 故事计划「故事线」那一块中间那条分隔线能拖（作者 10-12：「故事计划-故事线，中间区域的左侧显示各种故事线和右侧显示节点具体内容的分割线，
 * 也应该能左右移动；在整体较窄时自动变为了上下布局，上下也应该能移动」，`src/outline/StorySplit.tsx`）。真浏览器、真鼠标拖那条线，量大纲
 * （`<main>`）和详情（`data-plan-details`）的矩形：
 *
 * - 左右排（这一块 ≥ 700）：竖线拖详情的宽，两列加起来不变；刷新、换页回来还是；往两头拖到底停在大纲 352 / 详情 260，存的就是停住的那个；
 *   这一块挤窄了详情跟着夹、存的数不改，放宽回到拖过的宽；换过位置照样拖、同一份数。
 * - 详情最窄 260 那一档（作者 10-13 交 CONTROL 定：放宽）：对应正文小签里的对应时间一行没截、跳转按钮至少露出两个字；缺省 348 时一处对应时间长到
 *   放不下，先截跳转、再截对应时间，一行不折、不伸出签，截了的鼠标停上去看得到全文。
 * - 上下排（窄过 700）：横线拖大纲那一块的高，上下加起来不变；刷新还是；往两头拖到底停在下限（工具条 + 两三行 / 详情抬头 + 标题框，不压在
 *   底部协作栏底下）。
 * - 双击复原缺省，方向键能挪（Shift 大步）。
 * - 大纲那棵树不伸出 `<main>`（作者 10-13：「这里UI显示有点交错」）：上下排没拖过 / 拖到最矮、协作栏高，树的下沿 ≤ `<main>` 的下沿，详情抬头
 *   那一点打到的是详情；左右排对照两列滚到底最后一项在协作栏上方，窗口矮时这一块不被撑出能滚的余量。
 *
 * 截图 `.tmp/fe-story-split/`；详情最窄那两张在 `.tmp/be-story-details-floor/`；树不伸出 `<main>` 那几张在 `.tmp/fe-story-split-overlap/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-story-split");
const FLOOR_SHOTS = resolve(HERE, "../../.tmp/be-story-details-floor");
const KEY = "navelstar.appearance.v1";
/** 同 `src/variants/paneFit.ts` 的那几个具名常量（e2e 不 import 产品代码，数抄在这里，两边不一致这一套就红）。 */
const OUTLINE_MIN = 352;
/*
  窗口宽：~~1440~~ 1516。作者 11-14 批的左侧导航在最左边加了 68 宽的图标栏、左栏缺省 232 → 240（`CHROME` = 两样加起来 308），中间那一块窄了 76；
  这一份的数（左右排 / 上下排那条 700 的线、夹到哪、停在哪）都是按原来那一块的宽排的，窗口跟着宽 76，那一块和原来一样宽——问的是拖法，不是窗口多宽。
  作者 11-19 起图标栏缺省在上（不占这一行、占 58 高）：窗口照「图标栏在左、1516 × 原来的高」那一块一样大开（`sameRoomAsLeftRail`：宽 − 68、高 + 58），`CHROME`
  只剩左栏 240，各处 `W − CHROME − …` 算出来的数和原来一样。
*/
const W = sameRoomAsLeftRail(1516, 0).width;
const CHROME = 240;
/** 图标栏在左时窗口多高 → 现在开多高（多出图标栏那 58）。 */
const H = (height: number) => sameRoomAsLeftRail(0, height).height;
const DETAILS_DEFAULT = 348;
const DETAILS_MIN = 260;
/** 样例书里对应正文最多的那个节点（5 处，每处带对应时间）：北衙旧案的第 2 个。 */
const BUSY_LINE = "北衙旧案";
const BUSY_NODE = "核心诡计 · 青绫辨伪";

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
  await mkdir(SHOTS, { recursive: true });
  await mkdir(FLOOR_SHOTS, { recursive: true });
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
  await railItem(page, "故事线").click();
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

/**
 * 一颗按钮里的字截没截、露出几个字。按小数量：拿 Range 量那一段字多宽、每个字的右沿，和按钮里放字的那一截（去掉内边距）比——`scrollWidth` /
 * `clientWidth` 是取整的，差半个像素的截看不出来（fe-story-split 第一版 e2e 就这么在 320 上假绿过）。截了的时候，字的右边要先让出一个「…」
 * （拿按钮同一种字量一个省略号），右沿加上它还放得下的那几个字才是露出来的。
 */
async function fit(button: Locator) {
  return button.evaluate((el) => {
    const style = getComputedStyle(el);
    const outer = el.getBoundingClientRect();
    const left = outer.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
    const right = outer.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
    const all = document.createRange();
    all.selectNodeContents(el);
    const text = all.getBoundingClientRect().width;
    const full = el.textContent ?? "";
    const cut = text > right - left + 0.01;
    let ellipsis = 0;
    let shown = full.length;
    if (cut) {
      const probe = document.createElement("span");
      probe.textContent = "…";
      Object.assign(probe.style, { position: "absolute", visibility: "hidden", whiteSpace: "nowrap", fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight, letterSpacing: style.letterSpacing });
      document.body.append(probe);
      ellipsis = probe.getBoundingClientRect().width;
      probe.remove();
      shown = 0;
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      chars: for (let node = walk.nextNode(); node !== null; node = walk.nextNode()) {
        for (let at = 0; at < (node.textContent ?? "").length; at += 1) {
          const one = document.createRange();
          one.setStart(node, at);
          one.setEnd(node, at + 1);
          if (one.getBoundingClientRect().right + ellipsis > right + 0.01) break chars;
          shown += 1;
        }
      }
    }
    return { full, text, room: right - left, cut, shown, ellipsis, height: outer.height };
  });
}

/** 鼠标停在这颗按钮正中，浏览器弹的提示：指到的那个元素往上最近一个带 `title` 的。 */
async function hoverTitle(page: Page, button: Locator): Promise<string | null> {
  const b = await box(button);
  const at = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  await page.mouse.move(at.x, at.y);
  return page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("[title]")?.getAttribute("title") ?? null, at);
}

/** 对应正文小签两两不相交（对应时间折了行、伸出签的话，会压到下一枚上）。 */
async function tagsApart(tags: Locator) {
  const boxes: Box[] = [];
  for (let at = 0; at < (await tags.count()); at += 1) boxes.push(await box(tags.nth(at)));
  for (let one = 0; one < boxes.length; one += 1) {
    for (let other = one + 1; other < boxes.length; other += 1) {
      expect(overlaps(boxes[one], boxes[other]), `第 ${one + 1} 枚和第 ${other + 1} 枚对应正文小签叠在一起`).toBe(false);
    }
  }
}

/** W × 900、没换位置：这一块 = W − 图标栏 68 − 左栏 240 − 协作栏 ~~316~~ 400（作者 11-14 · A：右栏缺省加宽）= ~~892~~ 808，左右排。 */
const SIDE_PANE = W - CHROME - 400;

test("左右排：拖竖线——详情变宽、大纲变窄，加起来不变；拖的时候不选字、换光标；刷新、换到大纲再回来还是拖过的宽", async ({ page }) => {
  await page.setViewportSize({ width: W, height: H(900) });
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

test("左右排：往两头拖到底——大纲停在 352、详情停在 260，存的就是停住的那个；两列不相交，对应正文小签两两不相交、按钮整颗在详情里，对应时间一行没截，跳转按钮至少露出两个字", async ({ page }) => {
  // 窗口高一点：900 高时底部协作栏（样例世界没配模型，白胶囊上多一张「对话暂时停用」）压住后几枚对应正文，截图里看不见、鼠标也指不到它们正中。
  await page.setViewportSize({ width: W, height: H(1100) });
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

  // 往右拖到底：详情停在 260。
  await drag(page, widthLine(page), 2000, 0);
  const narrow = await sizes(page);
  expect(narrow.detailsWidth).toBe(DETAILS_MIN);
  expect(narrow.outlineWidth).toBe(SIDE_PANE - DETAILS_MIN);
  expect(overlaps(narrow.outline, narrow.details)).toBe(false);
  expect((await stored(page)).storyDetailsWidth).toBe(DETAILS_MIN);

  // 五处对应正文：每一枚悬停出 ×，跳转、对应时间、删除三颗按钮整颗在详情里，× 没被挤窄（20 宽）；对应时间那颗一行（签定高 28，折了也撑不高
  // 签，量那颗自己的高）、字没截；跳转那颗先让，截了也至少露出两个字，鼠标停上去看得到全文。截没截、露出几个字都按小数量（`fit`）。
  const tags = details(page).locator("[data-text-ref]");
  expect(await tags.count()).toBe(5);
  const cutJumps: number[] = [];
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
    expect((await box(remove)).width, `删除第 ${at + 1} 处：× 被挤窄了`).toBeGreaterThanOrEqual(20 - 0.01);
    const when = await fit(time);
    expect(when.cut, `第 ${at + 1} 处对应时间：字被截了（${JSON.stringify(when)}）`).toBe(false);
    expect(when.height, `第 ${at + 1} 处对应时间折成了两行`).toBeLessThan(24);
    const where = await fit(jump);
    expect(where.shown, `跳转到第 ${at + 1} 处对应正文：露出的字不到两个（${JSON.stringify(where)}）`).toBeGreaterThanOrEqual(2);
    if (where.cut) {
      cutJumps.push(at + 1);
      expect(await hoverTitle(page, jump), `跳转到第 ${at + 1} 处对应正文：截了，鼠标停上去看不到全文`).toContain(where.full);
    }
  }
  // 这一档上跳转那颗真的在让（不然「露出两个字」那一句问的是一颗没截的按钮）：最长的第 3 处、卡住最窄的第 5 处都截了。
  expect(cutJumps).toEqual(expect.arrayContaining([3, 5]));
  await tagsApart(tags);
  await page.mouse.move(5, 300);
  await page.screenshot({ path: resolve(FLOOR_SHOTS, "1-side-by-side-floor-260.png"), animations: "disabled" });
});

test("左右排：拖宽以后把这一块挤窄（左栏拖宽、窗口变窄），详情跟着夹、存的数不改；放宽回到拖过的宽", async ({ page }) => {
  await page.setViewportSize({ width: W, height: H(900) });
  await page.goto(world.baseURL);
  // 这一条的数（724、372……）按右栏 316 算：右栏缺省 11-14 起是 400（单子 order-collab-layout-abcf · A），这里照旧摆成 316，问的是夹不夹，和右栏缺省多宽无关。
  // 带上迁移记号：没记号的 316 会被当成没拖过、读成 400（`appearance.ts` 的 `rightWidthMigrated`）。
  await setStored(page, { rightWidth: 316, rightWidthMigrated: true });
  await go(page, "故事线");
  await drag(page, widthLine(page), -152, 0);
  expect((await sizes(page)).detailsWidth).toBe(500);
  expect((await stored(page)).storyDetailsWidth).toBe(500);

  // 左栏拖到 ~~400~~ 408（缺省 240 往右 168）：这一块 W − 68 − 408 − 316 = 724，还是左右排；详情夹到 724 − 352 = 372，大纲停在 352。存的照旧是 500。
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

  // 左栏拖回 ~~232~~ 240：回到 500。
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
  expect(Math.round(restored.pane.width)).toBe(W - CHROME - 316);
  expect(restored.detailsWidth).toBe(500);
  expect(restored.outlineWidth).toBe(W - CHROME - 316 - 500);

  // 窗口变窄到 ~~1300~~ W − 140：这一块 752，详情夹到 400；放回 W，又是 500。
  await page.setViewportSize({ width: W - 140, height: H(900) });
  await settle(page);
  const narrower = await sizes(page);
  expect(Math.round(narrower.pane.width)).toBe(752);
  expect(narrower.detailsWidth).toBe(752 - OUTLINE_MIN);
  expect(narrower.outlineWidth).toBe(OUTLINE_MIN);
  await page.setViewportSize({ width: W, height: H(900) });
  await settle(page);
  expect((await sizes(page)).detailsWidth).toBe(500);
  expect((await stored(page)).storyDetailsWidth).toBe(500);
});

/**
 * 上下排：1516 × 1100、协作栏让这一块只剩 600（< 700）。窗口高一点：没拖过时大纲最多 60%，900 高时底下那 40% 有一截压在底部协作栏（样例世界
 * 没配模型，白胶囊上多一张「对话暂时停用」，二百多高）底下，详情的抬头本来就露不全。
 */
async function stacked(page: Page, extra: Record<string, unknown> = {}) {
  await page.setViewportSize({ width: W, height: H(1100) });
  await page.goto(world.baseURL);
  await setStored(page, { rightWidth: W - CHROME - 600, ...extra });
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
  for (const [name, one] of [["抬头那颗删除", head], ["标题框", title]] as const) {
    const at = await box(one);
    expect(inside(at, low.details), `${name}露出详情`).toBe(true);
  }
  // 同样停在下限上：详情再矮 30 标题框就露不全了。~~进协作栏底下~~——作者 11-14（单子 order-collab-layout-abcf · A）：输入框不再横压这一块，下限就是详情自己的下沿。
  expect(bottom(low.details) - bottom(await box(title))).toBeLessThan(30);
  const lowShare = (await stored(page)).storyOutlineShare;
  await drag(page, heightLine(page), 0, 100);
  expect((await sizes(page)).outlineHeight).toBe(low.outlineHeight);
  expect((await stored(page)).storyOutlineShare).toBe(lowShare);
  await page.mouse.move(5, 300);
  await page.screenshot({ path: resolve(SHOTS, "4-stacked-floor-bottom.png"), animations: "disabled" });
});

/**
 * 大纲那棵树不伸出 `<main>`（作者 10-13：「这里UI显示有点交错」，截图上大纲的下边线画在第 3 个节点上方，第 3 个节点和它那行摘要压在详情的
 * 抬头上）。原来树的底边余量挂在 `pb` 上（`2.5rem` + 底部协作栏那么高），内边距算在最小高里：协作栏一高，树最矮 12 + 40 + 那么高，`<main>`
 * 装不下就从底下伸出去。现在那一截是滚动内容最后那一格垫块（`data-scroll-end`），只撑滚动内容。
 *
 * 样例世界没配模型，协作栏上多一张「对话暂时停用」，229～249 高——比输入框打满五行还高一点，就是「协作栏展开到会撑出来的高度」；每一条先断言
 * 这一档按原来那一手确实撑得出来（不然问不出修没修）。截图 2 倍、只截这一块，和作者那张一样大；修前那几张是把修改撤掉跑同一条拍的。
 */
const SPILL_SHOTS = resolve(HERE, "../../.tmp/fe-story-split-overlap");

/* ~~`OLD_TREE_PADDING`：原来树的上下内边距（`pt-3` + `pb` 里的 `2.5rem`）~~——只给下面拿掉的那两处前提用。 */

/*
  ~~`dockSpace`：这一块上 `--collab-dock-space` 的值（协作栏多高）~~——作者 11-14（单子 order-collab-layout-abcf · A）：那个变量拿掉了。下面两处「这一档按原来那一手撑得出来」的前提是
  「树底下垫着协作栏那么高」，现在没有那一截，原来那一手也撑不出来了；前提跟着拿掉，留下的判据照旧问树在不在 `<main>` 里、抬头压没压。
*/

/**
 * 大纲那一块装在 `<main>` 里、详情的抬头没被压：树的下沿 ≤ `<main>` 的下沿；详情抬头那一行（线名 · 编号 · 删除）中点打到的是详情里的东西。
 * 两句都是 soft：撤掉修改时两句各报一次。外加一句：这一块的外框（`overflow-hidden`）没被撑出能滚的余量——有的话选节点时 `scrollIntoView`
 * 会把整块往上滚、工具条顶上被切（详情那一格的垫块管的就是这个）。
 */
async function outlineStaysInMain(page: Page) {
  const main = await box(outline(page));
  const toolbar = await box(outline(page).locator(":scope > :first-child"));
  void toolbar;
  const tree = await box(outline(page).getByRole("tree", { name: "故事线大纲" }));
  expect.soft(bottom(tree), "大纲那棵树伸出了 <main> 的下沿").toBeLessThanOrEqual(bottom(main) + 0.5);
  const head = await box(details(page).locator('aside[aria-label="节点详情"] > header'));
  const hit = await page.evaluate(
    ({ x, y }) => {
      const found = document.elementFromPoint(x, y);
      const column = document.querySelector('[data-pane-fit="故事线"] [data-plan-details]');
      return { inside: found !== null && column !== null && column.contains(found), what: found === null ? "（什么都没打到）" : `<${found.tagName.toLowerCase()}> ${(found.textContent ?? "").trim().slice(0, 24)}` };
    },
    { x: head.x + head.width / 2, y: head.y + head.height / 2 },
  );
  expect.soft(hit.inside, `详情抬头那一行的中点打到的不是详情：${hit.what}`).toBe(true);
  const frame = await pane(page).evaluate((el) => el.scrollHeight - el.clientHeight);
  expect.soft(frame, "这一块的外框被撑出了能滚的余量").toBeLessThanOrEqual(0);
}

async function spillShot(page: Page, name: string) {
  await page.mouse.move(5, 300);
  await page.screenshot({ path: resolve(SPILL_SHOTS, name), clip: await box(pane(page)), animations: "disabled" });
}

test.describe("上下排：大纲那棵树不伸出 <main>、不压在详情抬头上", () => {
  test.use({ deviceScaleFactor: 2 });
  test.beforeAll(async () => {
    await mkdir(SPILL_SHOTS, { recursive: true });
  });

  test("没拖过（按内容画、最多 60%）：故事线在右组（~~换过位置~~）、这一块 556 宽、1516 × 700", async ({ page }) => {
    /*
      ~~换过位置：协作栏在中间那一格底下，不横压这一块……没换位置时协作栏高到把 60% 下面的详情抬头整个盖住~~——作者 11-15 批的标签页：协作是另一组里的一个
      标签，不压这一页；这一条照旧在右组量（互换一次），这一块 556 宽 = 协作那一格让出剩下的（`W − CHROME − 556`）。
    */
    await page.setViewportSize({ width: W, height: H(700) });
    await page.goto(world.baseURL);
    await setStored(page, { rightWidth: W - CHROME - 556 });
    await go(page, "故事线");
    await page.locator("[data-tab-swap]").click();
    await expect(page.locator('[data-tab-group="right"] [data-pane-fit="故事线"]')).toBeVisible();
    const now = await sizes(page);
    expect(Math.round(now.pane.width)).toBe(556);
    expect(now.details.y, "该上下排").toBeGreaterThanOrEqual(bottom(now.outline) - 1);
    expect((await stored(page)).storyOutlineShare ?? null, "该是没拖过").toBeNull();
    await pick(page, "主线", "1", "沈砚入巡夜司");
    await settle(page);
    await outlineStaysInMain(page);
    await spillShot(page, "stacked-auto-swapped-556x700.png");
  });

  test("拖到最矮：没换位置、这一块 556 宽（工具条折成三行，最矮 229）、1516 × 900，大纲滚过一截", async ({ page }) => {
    await page.setViewportSize({ width: W, height: H(900) });
    await page.goto(world.baseURL);
    await setStored(page, { rightWidth: W - CHROME - 556 });
    await go(page, "故事线");
    expect(Math.round((await sizes(page)).pane.width)).toBe(556);
    await pick(page, "主线", "1", "沈砚入巡夜司");
    await drag(page, heightLine(page), 0, -2000);
    const floor = await sizes(page);
    // 停在下限上：工具条那一截 + 树的上内边距 + 两三行（`STORY_SPLIT_ROWS` 96）+ 下边线。
    const toolbar = await box(outline(page).locator(":scope > :first-child"));
    expect(Math.abs(floor.outlineHeight - Math.ceil(bottom(toolbar) - floor.outline.y + 12 + 96 + 1))).toBeLessThanOrEqual(1);
    // 作者那张：树滚过一截，上沿露出被滚上去的线头。
    await outline(page).getByRole("tree", { name: "故事线大纲" }).evaluate((el) => {
      el.scrollTop = 40;
    });
    await settle(page);
    await outlineStaysInMain(page);
    await spillShot(page, "stacked-floor-556x900.png");
  });
});

test.describe("左右排对照", () => {
  test.use({ deviceScaleFactor: 2 });
  test.beforeAll(async () => {
    await mkdir(SPILL_SHOTS, { recursive: true });
  });

  test("两列都到底：大纲、详情各滚到底，最后一项落在各自那一列里（~~底部协作栏上方~~，作者 11-14（单子 order-collab-layout-abcf · A））", async ({ page }) => {
    // 高 ~~700~~ 630：作者 11-14 批的左侧导航拆了 68 高的顶栏，两列高了 69，700 时详情那一列装得下、不用滚，问不出滚到底落在哪。
    await page.setViewportSize({ width: W, height: H(630) });
    await page.goto(world.baseURL);
    await go(page, "故事线");
    await pick(page, BUSY_LINE, "2", BUSY_NODE);
    const now = await sizes(page);
    expect(Math.round(now.pane.width)).toBe(SIDE_PANE);
    expect(now.details.x, "该左右排").toBeGreaterThanOrEqual(right(now.outline) - 1);
    // 输入框不横压这两列（作者 11-14（单子 order-collab-layout-abcf · A））：~~先断言底部协作栏横压在这一列上~~。
    const dock = await box(page.locator("[data-collab-dock]"));
    for (const column of [now.outline, now.details]) {
      expect(dock.x >= right(column) || right(dock) <= column.x, "输入框那一截横压在这一列上").toBe(true);
    }
    const tree = outline(page).getByRole("tree", { name: "故事线大纲" });
    const lasts = [
      { name: "大纲最后一个节点", scroller: tree, last: tree.locator("[data-outline-row]").last() },
      { name: "详情最后一格", scroller: details(page), last: details(page).locator('aside[aria-label="节点详情"] > :last-child') },
    ];
    for (const one of lasts) {
      const room = await one.scroller.evaluate((el) => {
        el.scrollTop = el.scrollHeight;
        return el.scrollHeight - el.clientHeight;
      });
      expect(room, `${one.name}所在那一列装得下、不用滚，问不出滚到底落在哪`).toBeGreaterThan(0);
      await settle(page);
      const column = one.scroller === tree ? now.outline : now.details;
      expect.soft(bottom(await box(one.last)), `${one.name}滚到底还在那一列下沿外`).toBeLessThanOrEqual(bottom(column) + 0.5);
    }
    await spillShot(page, "side-by-side-bottom-892x700.png");
  });

  test("窗口矮（1516 × 480）：树不伸出这一块，外框没有能滚的余量——选了节点，工具条顶上不被滚掉", async ({ page }) => {
    await page.setViewportSize({ width: W, height: H(480) });
    await page.goto(world.baseURL);
    await go(page, "故事线");
    await pick(page, "主线", "1", "沈砚入巡夜司");
    await settle(page);
    const now = await sizes(page);
    expect(now.details.x, "该左右排").toBeGreaterThanOrEqual(right(now.outline) - 1);
    const toolbar = await box(outline(page).locator(":scope > :first-child"));
    const tree = await box(outline(page).getByRole("tree", { name: "故事线大纲" }));
    expect.soft(bottom(tree), "大纲那棵树伸出了这一块的下沿").toBeLessThanOrEqual(bottom(now.pane) + 0.5);
    expect.soft(await pane(page).evaluate((el) => el.scrollHeight - el.clientHeight), "这一块的外框被撑出了能滚的余量").toBeLessThanOrEqual(0);
    expect.soft(toolbar.y, "工具条顶上被切掉了（这一块被滚上去）").toBeGreaterThanOrEqual(now.pane.y - 0.5);
  });
});

test("故事线在右组（~~换过位置，右边那一格~~）：左右排拖一次照样生效，存的是同一个数——换回左组详情就是那个宽", async ({ page }) => {
  /*
    这一条照旧 1440（不用 `W`）。~~换过去没拖过时右边那一格是窗口一半（720）~~：作者 11-15 批的标签页里互换是两组整组对换，协作那一格定宽（缺省 400），
    故事线那一页在右组占剩下的 1440 − 308 − 400 = 732。
  */
  const page732 = sameRoomAsLeftRail(1440, 0).width - CHROME - 400;
  await page.setViewportSize({ width: sameRoomAsLeftRail(1440, 0).width, height: H(900) });
  await page.goto(world.baseURL);
  await go(page, "故事线");
  await page.locator("[data-tab-swap]").click();
  await expect(page.locator('[data-tab-group="right"] [data-pane-fit="故事线"]')).toBeVisible();
  const before = await sizes(page);
  expect(Math.round(before.pane.width)).toBe(page732);
  // 右沿贴着窗口右边（窗口照 `sameRoomAsLeftRail` 开，~~1440~~ 1372）。
  expect(Math.round(right(before.pane))).toBe(sameRoomAsLeftRail(1440, 0).width);
  expect(before.detailsWidth).toBe(DETAILS_DEFAULT);

  // 732 宽时详情最宽 732 − 352 = 380：往右拖 20 → 328。
  await drag(page, widthLine(page), 20, 0);
  const after = await sizes(page);
  expect(after.detailsWidth).toBe(DETAILS_DEFAULT - 20);
  expect(after.outlineWidth + after.detailsWidth).toBe(page732);
  expect((await stored(page)).storyDetailsWidth).toBe(DETAILS_DEFAULT - 20);
  // 往左拖到底：停在大纲 352。
  await drag(page, widthLine(page), -200, 0);
  expect((await sizes(page)).outlineWidth).toBe(OUTLINE_MIN);
  expect((await stored(page)).storyDetailsWidth).toBe(page732 - OUTLINE_MIN);
  await drag(page, widthLine(page), 40, 0);
  expect((await sizes(page)).detailsWidth).toBe(page732 - OUTLINE_MIN - 40);
  await page.mouse.move(5, 300);
  await page.screenshot({ path: resolve(SHOTS, "5-swapped-328.png"), animations: "disabled" });

  // 换回左组：详情还是那个宽（存的是同一个数）。
  await page.locator("[data-tab-swap]").click();
  await expect(page.locator('[data-tab-group="left"] [data-pane-fit="故事线"]')).toBeVisible();
  expect((await sizes(page)).detailsWidth).toBe(page732 - OUTLINE_MIN - 40);
});

test("双击复原缺省；方向键能挪（Shift 大步）——竖线、横线各一遍", async ({ page }) => {
  await page.setViewportSize({ width: W, height: H(900) });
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

/**
 * 缺省 348、一处对应时间长到放不下。临时书里把第 3 处挂的那个时刻（「青绫抵司」，这本书里只挂在这一处对应正文上）改成一个很长的名字，跑完改回去
 * （这个文件的几条共用一套世界）。
 */
const LONG_TIME = "青绫抵司当夜巡夜司后门第三更鼓刚刚敲过之时";

async function renamePoint(id: string, title: string) {
  const patched = await fetch(`${world.backendBase}/time-nodes/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
  });
  expect(patched.status).toBe(200);
}

test("缺省 348、一处对应时间长到放不下：对应时间一行、不伸出签、不压到下一枚——先截跳转（还露出两个字）再截对应时间；截了的那几颗鼠标停上去看得到全文", async ({ page }) => {
  const work = (await (await fetch(`${world.backendBase}/work`)).json()) as { timeNodes: { id: string; title: string; kind: string }[] };
  const point = work.timeNodes.find((one) => one.kind === "point" && one.title === "青绫抵司");
  if (point === undefined) throw new Error("样例书里找不到「青绫抵司」那个时刻");
  await renamePoint(point.id, LONG_TIME);
  try {
    await page.setViewportSize({ width: W, height: H(1100) });
    await page.goto(world.baseURL);
    await go(page, "故事线");
    await pick(page, BUSY_LINE, "2", BUSY_NODE);
    expect((await sizes(page)).detailsWidth).toBe(DETAILS_DEFAULT);

    const tags = details(page).locator("[data-text-ref]");
    expect(await tags.count()).toBe(5);
    const tag = tags.nth(2);
    const jump = tag.getByRole("button", { name: "跳转到第 3 处对应正文" });
    const time = tag.getByRole("button", { name: "第 3 处对应时间" });
    const remove = tag.getByRole("button", { name: "删除第 3 处对应正文" });
    await expect(time).toHaveText(LONG_TIME);
    await tag.hover();
    await expect.poll(() => remove.evaluate((el) => getComputedStyle(el).opacity)).toBe("1");

    // 对应时间一行（量那颗自己的高），在签里（签还是定高 28），这一枚不压到别的。
    const when = await fit(time);
    expect(when.height, `对应时间折成了两行（${JSON.stringify(when)}）`).toBeLessThan(24);
    const tagBox = await box(tag);
    expect(tagBox.height).toBeCloseTo(28, 1);
    const area = await box(details(page));
    for (const button of [jump, time, remove]) {
      const at = await box(button);
      expect(inside(at, tagBox), `${await button.getAttribute("aria-label")}：伸出了签`).toBe(true);
      expect(inside(at, area), `${await button.getAttribute("aria-label")}：露出详情`).toBe(true);
    }
    expect((await box(remove)).width, "× 被挤窄了").toBeGreaterThanOrEqual(20 - 0.01);
    await tagsApart(tags);

    // 长到 348 里放不下：先让的是跳转，截到还露出头两个字；再不够才截对应时间。
    const where = await fit(jump);
    expect(where.cut, `跳转那颗该先截（${JSON.stringify(where)}）`).toBe(true);
    expect(where.shown, `跳转那颗露出的字不到两个（${JSON.stringify(where)}）`).toBeGreaterThanOrEqual(2);
    expect(when.cut, `这个名字长到放不下，对应时间该截了（${JSON.stringify(when)}）`).toBe(true);

    // 截了的那几颗，鼠标停上去看得到全文。
    expect(await hoverTitle(page, time), "对应时间截了，鼠标停上去看不到全文").toBe(LONG_TIME);
    expect(await hoverTitle(page, jump), "跳转截了，鼠标停上去看不到全文").toContain(where.full);

    // 截图：鼠标停在签左边的空处，露出 ×。
    await page.mouse.move(tagBox.x + 3, tagBox.y + tagBox.height / 2);
    await page.screenshot({ path: resolve(FLOOR_SHOTS, "2-default-348-long-time.png"), animations: "disabled" });
  } finally {
    await renamePoint(point.id, "青绫抵司");
  }
});
