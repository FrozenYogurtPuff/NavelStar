import { expect, test, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 故事线大纲拖节点、贴着下沿自动滚：「看得见的下沿」是树的下沿减去底部协作栏**此刻真压住**这棵树的那一截（`collabDockCover`）。
 *
 * ~~`box.bottom − --collab-dock-space`~~（10-14 fe 查出、CONTROL 定修）：协作栏多高就整截扣，只在左右排对。上下排时协作栏压的是下面的
 * 详情：1440 × 900、这一块 556，大纲看得见 225～581、协作栏上沿 651.5 高 249，贴边带从 581 − 249 − 48 = 284 起，按住把手停在大纲
 * 中间，大纲自己往下滚。换过位置时协作栏在中间那一格底下，横着根本不压这一块，也照样扣。
 *
 * 每一条真拿鼠标按住把手拖起来（落点提示那一行出来了才算拖起来了），挪到算好的那一点**停住不动**，把树滚回顶上，再看它自己滚不滚——
 * 鼠标不动就没有 pointermove，之后 `scrollTop` 再变只能是 `dragAutoScroll.ts` 那一圈 rAF 在滚。先滚回顶上：错的下沿底下，拖起来、
 * 挪过去的那一路上树就已经在滚（窗口矮时一路滚到底，滚到底就再也看不出滚没滚）；`scrollTop` 是 0 时上沿那条带子也滚不动。
 * 那一点都按这一刻量到的树 / 协作栏的矩形现算，先断言摆法真是这条要问的那一种。Esc 取消，书不动，所以几条共用一套世界。
 * 不拦网络（README 第 1 条）。
 *
 * 1. 上下排没换位置、窗口高：协作栏不压大纲 → 停在老贴边带里（离下沿远过 48）不滚；
 * 2. 左右排：协作栏压在树底下 → 停在协作栏上沿往上 48 以内（离树下沿远过 48）往下滚；
 * 3. 上下排没换位置、窗口矮（协作栏压住大纲底下 9.5）：只扣压住的那一截——贴着真贴边带上沿两侧各停一下，外侧 3 不滚、里侧 3 滚
 *    （扣两倍 / 整截扣时外侧那一点在带子里，不扣时里侧那一点在带子外；~~两侧各留 15 / 一半~~：扣两倍只把上沿挪 9.5，15 的余量把它
 *    吃掉了，CONTROL 10-14 复打 D2 没红）；
 * 4. 换过位置（右边那一格 860，左右排）：协作栏在中间那一格底下，上沿比树下沿高得多但横着错开 → 停在它上沿往上 48 以内不滚；
 * 5. 拖的时候协作栏收起：照收起后的高算（每一帧重量）——收起之前停在它上沿往上 48 以内在滚，收起之后同一点不滚了。
 */

const KEY = "navelstar.appearance.v1";
/** `dragAutoScroll.ts` 的 `AUTOSCROLL_EDGE`。 */
const EDGE = 48;
/** 停多久算「停住不滚」（fe 的探针在老代码上停 700ms 滚了 11）。 */
const HOLD_MS = 700;
/**
 * #3 停在贴边带上沿两侧各多远（px）。要小过协作栏压住的那一截（9.5），扣两倍 / 不扣才分得出来；又要比边线的分辨力宽出几倍：
 * 10-14 量过，页面收到的 clientY 带小数（停 400.5 收到 400.5），上沿外侧 0.5～3 停 700ms 都是 0，里侧 0.5 / 1 / 2 / 3 滚了
 * 4 / 8 / 17 / 27（照速度公式）——边线清楚到半像素，3 留了六倍；错的那一边离边线 9.5 − 3 = 6.5。
 */
const BAND_MARGIN = 3;

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

const tree = (page: Page) => page.getByRole("tree", { name: "故事线大纲" });

/** 按这个窗口、这份摆法（写进程序设置）打开故事线。 */
async function open(page: Page, height: number, patch: Record<string, unknown>) {
  await page.setViewportSize({ width: 1440, height });
  await page.goto(world.baseURL);
  await page.evaluate(
    ({ key, patch }) => window.localStorage.setItem(key, JSON.stringify({ ...JSON.parse(window.localStorage.getItem(key) ?? "{}"), ...patch })),
    { key: KEY, patch },
  );
  await page.reload();
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "故事线", exact: true }).click();
  await expect(tree(page).locator("[data-drag-handle]")).toHaveCount(8);
}

type Rect = { top: number; bottom: number; left: number; right: number; height: number };
/** 树、协作栏此刻的矩形（树滚到哪不影响它自己的矩形），树最多能往下滚多少。 */
type Geometry = { tree: Rect; dock: Rect; scrollMax: number };

async function geometry(page: Page): Promise<Geometry> {
  return tree(page).evaluate((el) => {
    const rect = (target: Element): Rect => {
      const box = target.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, left: box.left, right: box.right, height: box.height };
    };
    const dock = document.querySelector("[data-collab-dock]");
    if (dock === null) throw new Error("这一页没有协作栏");
    return { tree: rect(el), dock: rect(dock), scrollMax: el.scrollHeight - el.clientHeight };
  });
}

const scrollTopOf = (page: Page) => tree(page).evaluate((el) => el.scrollTop);

/**
 * 按住这个节点的把手拖起来，回把手的横坐标（之后指针一直在这一竖线上挪）。按下之前先问那一点最上面的是不是这颗把手：压在协作栏
 * 底下的话按到的是协作栏，拖动根本没开始（`beat-drag-autoscroll.spec.ts` 头上记的那一回）。
 */
async function grab(page: Page, id: string): Promise<number> {
  const handle = tree(page).locator(`[data-drag-handle="${id}"]`);
  const box = (await handle.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  expect(await handle.evaluate((el, at) => el.contains(document.elementFromPoint(at.x, at.y)), { x, y }), `${id} 的把手那一点没被盖住`).toBe(true);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 12, { steps: 3 });
  await expect(tree(page).locator("[data-drop-label]"), "拖起来了").toBeVisible();
  return x;
}

/** 挪到 (x, y) 停住，把树滚回顶上。之后鼠标不再动。 */
async function stopAt(page: Page, x: number, y: number) {
  await page.mouse.move(x, y, { steps: 6 });
  await tree(page).evaluate((el) => {
    el.scrollTop = 0;
  });
}

/** 停在 (x, y)、树滚回顶上，停 `HOLD_MS`，回那时的 `scrollTop`：不滚就还是 0。 */
async function holdAt(page: Page, x: number, y: number): Promise<number> {
  await stopAt(page, x, y);
  await page.waitForTimeout(HOLD_MS);
  return scrollTopOf(page);
}

async function cancel(page: Page) {
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(tree(page).locator("[data-drop-label]")).toHaveCount(0);
}

test("上下排没换位置、1440 × 900、这一块 556：协作栏压的是下面的详情 → 停在大纲中间偏下（离下沿远过 48）树不滚", async ({ page }) => {
  await open(page, 900, { panesSwapped: false, rightWidth: 1440 - 232 - 556, storyOutlineShare: null });
  const x = await grab(page, "n1");
  const at = await geometry(page);
  expect(at.dock.height, "协作栏展开着").toBeGreaterThan(100);
  expect(at.dock.top, "协作栏整个在大纲下面").toBeGreaterThanOrEqual(at.tree.bottom);
  expect(at.scrollMax, "树滚得动，「不滚」才有意思").toBeGreaterThan(100);
  // 老下沿（整截扣协作栏）的贴边带起点和真下沿的贴边带起点，停在两者正中：老代码在这里滚得飞快。
  const oldBand = at.tree.bottom - at.dock.height - EDGE;
  const y = (oldBand + (at.tree.bottom - EDGE)) / 2;
  expect(y, "不在上沿那条带子里").toBeGreaterThan(at.tree.top + EDGE + 24);
  expect(y, "离树下沿远过 48").toBeLessThan(at.tree.bottom - EDGE - 24);
  expect(y, "在老贴边带里").toBeGreaterThan(oldBand + 24);
  expect(await holdAt(page, x, y), `停在 ${y.toFixed(1)}（树 ${at.tree.top}～${at.tree.bottom}，协作栏上沿 ${at.dock.top}）`).toBe(0);
  await cancel(page);
});

test("左右排：协作栏压在树底下 → 停在协作栏上沿往上 48 以内（离树下沿远过 48），树往下滚", async ({ page }) => {
  await open(page, 900, { panesSwapped: false, rightWidth: 316, storyOutlineShare: null });
  const x = await grab(page, "n1");
  const at = await geometry(page);
  expect(at.dock.left < at.tree.right && at.dock.right > at.tree.left, "协作栏横着压着树").toBe(true);
  expect(at.dock.top, "协作栏上沿在树下沿以上").toBeLessThan(at.tree.bottom - EDGE - 48);
  expect(at.scrollMax).toBeGreaterThan(100);
  const y = at.dock.top - EDGE / 2;
  expect(at.tree.bottom - y, "离树下沿远过 48").toBeGreaterThan(EDGE + 24);
  await stopAt(page, x, y);
  await expect.poll(() => scrollTopOf(page), `停在 ${y.toFixed(1)}（协作栏上沿 ${at.dock.top}）`).toBeGreaterThan(20);
  await cancel(page);
});

test("上下排没换位置、窗口矮（1440 × 700）：协作栏压住大纲底下一小截 → 只扣那一截，不扣协作栏整个的高", async ({ page }) => {
  await open(page, 700, { panesSwapped: false, rightWidth: 1440 - 232 - 556, storyOutlineShare: null });
  const x = await grab(page, "n1");
  const at = await geometry(page);
  const cover = at.tree.bottom - at.dock.top;
  // 贴边带上沿两侧各停 `BAND_MARGIN`：扣多了（两倍、整截）上沿往上挪 ≥ `cover`，① 落进带子；不扣上沿往下挪 `cover`，② 落到带子外。
  // 压住的那一截得比两倍余量大，错的那一边才离边线还有 ≥ `BAND_MARGIN`。
  expect(cover, "协作栏压住了一截，但远不到它自己的高").toBeGreaterThan(2 * BAND_MARGIN);
  expect(cover).toBeLessThan(EDGE);
  expect(at.scrollMax).toBeGreaterThan(100);
  const band = at.dock.top - EDGE;
  // ① 真贴边带上沿往上 `BAND_MARGIN`：不滚。
  const above = band - BAND_MARGIN;
  expect(above, "不在上沿那条带子里").toBeGreaterThan(at.tree.top + EDGE + 24);
  expect(await holdAt(page, x, above), `停在 ${above.toFixed(1)}（真贴边带上沿 ${band.toFixed(1)}，压住 ${cover.toFixed(1)}）`).toBe(0);
  // ② 真贴边带上沿往下 `BAND_MARGIN`（离树下沿 48 以外）：滚。离边线近滚得慢（每秒 BAND_MARGIN / 48 × 600），只问滚没滚。
  const below = band + BAND_MARGIN;
  expect(below).toBeLessThan(at.tree.bottom - EDGE - BAND_MARGIN);
  await stopAt(page, x, below);
  await expect.poll(() => scrollTopOf(page), `停在 ${below.toFixed(1)}（真贴边带上沿 ${band.toFixed(1)}，压住 ${cover.toFixed(1)}）`).toBeGreaterThan(0);
  await cancel(page);
});

test("换过位置（右边那一格 860、左右排）：协作栏在中间那一格底下、横着和树错开 → 停在它上沿往上 48 以内树不滚", async ({ page }) => {
  await open(page, 900, { panesSwapped: true, rightWidthSwapped: 860, storyOutlineShare: null });
  const x = await grab(page, "n1");
  const at = await geometry(page);
  expect(at.dock.height).toBeGreaterThan(100);
  expect(at.dock.right, "协作栏横着在树左边").toBeLessThanOrEqual(at.tree.left);
  expect(at.dock.top, "协作栏上沿比树下沿高得多").toBeLessThan(at.tree.bottom - EDGE - 100);
  expect(at.scrollMax).toBeGreaterThan(100);
  const y = at.dock.top - EDGE / 2;
  expect(y).toBeGreaterThan(at.tree.top + EDGE + 24);
  expect(await holdAt(page, x, y), `停在 ${y.toFixed(1)}（协作栏 ${at.dock.left}～${at.dock.right}，树 ${at.tree.left}～${at.tree.right}）`).toBe(0);
  await cancel(page);
});

test("拖的时候协作栏收起：照收起后的高算——收起之前停在它上沿往上 48 以内在滚，收起之后同一点不滚了", async ({ page }) => {
  // 左右排、窗口矮一点：收起之后树还滚得动（协作栏那么高的垫底跟着没了），「不滚」才有意思。拖的是叶子节点，拖起来树不变矮。
  await open(page, 700, { panesSwapped: false, rightWidth: 316, storyOutlineShare: null });
  const x = await grab(page, "n7");
  const at = await geometry(page);
  expect(at.dock.left < at.tree.right && at.dock.right > at.tree.left).toBe(true);
  expect(at.dock.top).toBeLessThan(at.tree.bottom - EDGE - 48);
  const y = at.dock.top - EDGE / 2;
  await stopAt(page, x, y);
  await expect.poll(() => scrollTopOf(page), `收起之前停在 ${y.toFixed(1)}（协作栏上沿 ${at.dock.top}）`).toBeGreaterThan(20);
  // 收起：真点那颗按钮会先松开鼠标、拖动就结束了，所以直接派一个 click（指针还按着、拖动还在）。
  await page.getByRole("button", { name: "收起协作栏" }).evaluate((button) => (button as HTMLButtonElement).click());
  await expect.poll(async () => (await geometry(page)).dock.height, "收起了").toBe(0);
  await expect(tree(page).locator("[data-drop-label]"), "还在拖").toBeVisible();
  const after = await geometry(page);
  expect(after.scrollMax, "收起之后树还滚得动").toBeGreaterThan(60);
  expect(after.tree.bottom - y, "离树下沿远过 48").toBeGreaterThan(EDGE + 24);
  expect(await holdAt(page, x, y), `收起之后停在 ${y.toFixed(1)}（树下沿 ${after.tree.bottom}）`).toBe(0);
  await cancel(page);
});
