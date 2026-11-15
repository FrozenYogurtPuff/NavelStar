import { expect, test, type Page } from "@playwright/test";
import { putCollabOn } from "./lib/nav";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 故事线大纲拖节点、贴着下沿自动滚：「看得见的下沿」就是树自己的下沿。
 *
 * ~~树的下沿减去底部协作栏**此刻真压住**这棵树的那一截（`collabDockCover`，10-14 fe 查出、CONTROL 定修；再往前是 `box.bottom − --collab-dock-space`）~~——
 * 作者 11-14（单子 order-collab-layout-abcf · A）：输入框挪进协作栏最底下、不再浮在中间那一栏上，谁也不压这棵树，`collabDockCover` 连同「压住多少扣多少」那五条一起拿掉。
 * 现在钉的是：三种摆法下输入框那一截都横着和树错开；停在树下沿往上 48 以外（贴边带外）树不滚，停在 48 以内（贴边带里）往下滚。
 *
 * 每一条真拿鼠标按住把手拖起来（落点提示那一行出来了才算拖起来了），挪到算好的那一点**停住不动**，把树滚回顶上，再看它自己滚不滚——
 * 鼠标不动就没有 pointermove，之后 `scrollTop` 再变只能是 `dragAutoScroll.ts` 那一圈 rAF 在滚。先滚回顶上：`scrollTop` 是 0 时上沿那条带子
 * 也滚不动。那一点都按这一刻量到的树的矩形现算。Esc 取消，书不动，所以几条共用一套世界。不拦网络（README 第 1 条）。
 *
 * 1. 左右排（1440 × 900，右栏 400）；
 * 2. 上下排没换位置、窗口矮（1440 × 700，这一块 556）；
 * 3. 换过位置（右边那一格 860、左右排）：协作栏连同输入框在中间。
 */

const KEY = "navelstar.appearance.v1";
/** `dragAutoScroll.ts` 的 `AUTOSCROLL_EDGE`。 */
const EDGE = 48;
/** 停多久算「停住不滚」（fe 的探针在老代码上停 700ms 滚了 11）。 */
const HOLD_MS = 700;
/** 停在贴边带外 / 里离带子上沿多远（px）：10-14 量过边线清楚到半像素（外侧 0.5～3 停 700ms 都是 0，里侧 3 滚了 27），这里各留 12。 */
const BAND_MARGIN = 12;

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

const tree = (page: Page) => page.getByRole("tree", { name: "故事线大纲" });

/** 按这个窗口、这份摆法（写进程序设置）打开故事线。 */
async function open(page: Page, height: number, patch: Record<string, unknown>, collabOn: "left" | "right") {
  await page.setViewportSize({ width: 1440, height });
  await page.goto(world.baseURL);
  await page.evaluate(
    ({ key, patch }) => window.localStorage.setItem(key, JSON.stringify({ ...JSON.parse(window.localStorage.getItem(key) ?? "{}"), ...patch })),
    { key: KEY, patch },
  );
  await page.reload();
  /*
    协作在哪一组：点互换钮（`lib/nav.ts` 的 `putCollabOn`；同一个 worker 里几个窗口高度轮着开，标签记录会把上一回的换法带回来，已经在那一边就不点）。
    ~~存 panesSwapped 再刷新~~：读回来的是标签记录、不换位置。
  */
  await putCollabOn(page, collabOn);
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

/**
 * 按这份摆法打开故事线，窗口从高到矮挑第一个「树滚得动 100 以上」的高度（「不滚」要有得滚才有意思）。输入框不再给树垫底边（作者 11-14 · A），
 * 同一棵树在高窗口里可能整个摆得下，所以不写死一个高度。
 */
async function openScrollable(page: Page, heights: readonly number[], patch: Record<string, unknown>, collabOn: "left" | "right" = "right") {
  for (const height of heights) {
    await open(page, height, patch, collabOn);
    if ((await tree(page).evaluate((el) => el.scrollHeight - el.clientHeight)) > 100) return;
  }
  throw new Error(`窗口矮到 ${heights.at(-1)} 树还滚不出 100：问不出贴边滚不滚`);
}

/** 输入框那一截横着和树错开；停在贴边带上沿往上 `BAND_MARGIN` 不滚，往下 `BAND_MARGIN` 滚。 */
async function edgeIsTheTreeBottom(page: Page) {
  const x = await grab(page, "n1");
  const at = await geometry(page);
  expect(at.dock.height, "输入框那一截展开着").toBeGreaterThan(40);
  expect(at.dock.left >= at.tree.right || at.dock.right <= at.tree.left, `输入框那一截横着压着树（${at.dock.left}～${at.dock.right}，树 ${at.tree.left}～${at.tree.right}）`).toBe(true);
  expect(at.scrollMax, "树滚得动，「不滚」才有意思").toBeGreaterThan(100);
  const band = at.tree.bottom - EDGE;
  const above = band - BAND_MARGIN;
  expect(above, "不在上沿那条带子里").toBeGreaterThan(at.tree.top + EDGE + 24);
  expect(await holdAt(page, x, above), `停在 ${above.toFixed(1)}（贴边带上沿 ${band.toFixed(1)}）`).toBe(0);
  const below = band + BAND_MARGIN;
  await stopAt(page, x, below);
  await expect.poll(() => scrollTopOf(page), `停在 ${below.toFixed(1)}（贴边带上沿 ${band.toFixed(1)}）`).toBeGreaterThan(0);
  await cancel(page);
}

test("左右排（1440 宽、右栏 400）：输入框在右栏、不压树；贴边带就是树下沿往上 48", async ({ page }) => {
  await openScrollable(page, [900, 760, 640, 560], { panesSwapped: false, rightWidth: 400, rightWidthMigrated: true, storyOutlineShare: null });
  await edgeIsTheTreeBottom(page);
});

test("上下排没换位置、窗口矮（1440 宽、这一块 556）：输入框在右栏、不压大纲；贴边带就是树下沿往上 48", async ({ page }) => {
  await openScrollable(page, [700, 600, 520], { panesSwapped: false, rightWidth: 1440 - 232 - 556, storyOutlineShare: null });
  await edgeIsTheTreeBottom(page);
});

/*
  ~~右边那一格 860~~（`rightWidthSwapped`：标签页里只管「两组都是页面」时右组那一页的宽，协作在一组里时页面那一组占剩下的）：换过位置是协作到左组（定宽）、
  故事线到右组占剩下的，输入框跟着协作在左边。
*/
test("换过位置（协作在左组、故事线在右组）：输入框跟着协作栏在左边、横着和树错开；贴边带就是树下沿往上 48", async ({ page }) => {
  await openScrollable(page, [900, 760, 640, 560, 480], { storyOutlineShare: null }, "left");
  await edgeIsTheTreeBottom(page);
});

/*
  ~~「拖的时候协作栏收起：照收起后的高算——收起之前停在它上沿往上 48 以内在滚，收起之后同一点不滚了」~~：输入框收不收起都不压树了（作者 11-14（单子 order-collab-layout-abcf · A）），
  收起不改树看得见的下沿，这一条要问的那件事不再有。
*/
