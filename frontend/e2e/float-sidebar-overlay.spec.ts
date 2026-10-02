import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld } from "./lib/world";

/**
 * 浮窗半透明时，窄窗口里盖在卡片上的侧栏底下，卡片的字不许透上来（作者 09-30：「当浮窗半透明时，展开侧栏应该保证：浮窗整体仍是半透明，
 * 正文未被侧栏盖住部分仍然半透明，正文被侧栏盖住部分透明度将为0，最上层侧栏也是半透明 -> 以保证最上层侧栏不会和下方文字冲突导致看不真切。」）
 *
 * 判据看**像素**：侧栏里没有字、底下卡片有字的那一块，截出来和「同样摆法、卡片清空」时同一块逐像素相同——底下的字真的没画，不是调淡了。
 * 先断「底下真有字」：把卡片那一格的裁切临时摘掉，同一块截出来要不一样（那一张也就是改之前的样子）。
 *
 * 不拦网络（README 第 1 条）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/float-layers");

test.beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

type Box = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };

async function box(locator: Locator): Promise<Box> {
  const found = await locator.boundingBox();
  if (found === null) throw new Error("量不到这个元素（不在屏幕上？）");
  return found;
}

const center = (b: Box): Point => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

async function drag(page: Page, from: Point, to: Point) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + (to.x - from.x) / 4, from.y + (to.y - from.y) / 4, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

/** 一段很长的章纲：三十段，每段折成好几行，卡片那一格从上到下都是字。 */
const LONG = Array.from({ length: 30 }, (_, index) => `第${index + 1}段：巡夜司的灯一盏接一盏亮起来，沈砚把青绫纸压在名册底下，雨声里谁也没有先开口说话。`).join("\n");

/**
 * 新建一扇浮窗，摆到 `at`、拉成 `size`，开「第 3 章」的章纲。窄窗口里开了卡，侧栏那个抽屉收起。
 *
 * **悬停之前先等下沿那一格定下来。** 浮窗那一颗的底边跟着底部协作栏走（`--collab-dock-space`）；这套世界没配模型，开页之后探模型那一条
 * 回来，协作栏里长出「对话暂时停用」那张告示，把这一颗往上顶 114px。悬停落在告示出来之前的话，这一颗从静止的鼠标底下滑走，Chrome
 * 照样补发一次 `pointerout`，列表过 `LIST_CLOSE_DELAY`（250ms）收起；机器忙、驱动慢的时候，等它去点「新建窗口」，列表已经没了，而
 * 鼠标不会再动，就再也开不出来——那就是 2026-10-02 负载 27 时等满 3 分钟的那一次。悬停之后再等「列表真开了」，再点。
 */
async function outlineWindow(page: Page, at: Point, size: { width: number; height: number }): Promise<Locator> {
  await expect(page.getByText("对话暂时停用")).toBeVisible();
  await page.mouse.move(1300, 450);
  await page.getByRole("button", { name: "浮窗", exact: true }).hover();
  const list = page.locator("[data-float-list]");
  await expect(list).toBeVisible();
  await list.getByRole("button", { name: /新建窗口/ }).click();
  const win = page.locator("[data-float-window]");
  await expect(win).toHaveCount(1);
  const blank = center(await box(win.locator("[data-float-drag]")));
  const origin = await box(win);
  await drag(page, blank, { x: blank.x + (at.x - origin.x), y: blank.y + (at.y - origin.y) });
  const corner = center(await box(win.locator('[data-float-resize="bottom-right"]')));
  await drag(page, corner, { x: at.x + size.width - 1, y: at.y + size.height - 1 });
  const sized = await box(win);
  expect(Math.abs(sized.width - size.width)).toBeLessThanOrEqual(2);
  expect(Math.abs(sized.height - size.height)).toBeLessThanOrEqual(2);
  if ((await win.locator("[data-float-sidebar]").count()) === 0) await win.getByRole("button", { name: "目录" }).click();
  await win.locator('[data-float-sidebar] [data-row-id="group:chapterOutline"]').click();
  await win.locator('[data-float-sidebar] button[data-row-id="chapterOutline:c3"]').click();
  await expect(win.locator('[data-float-body] [data-card="chapterOutline:c3"]')).toBeVisible();
  await expect(win.locator("[data-float-sidebar]")).toHaveCount(0);
  return win;
}

/** 透明度滑条拨到 `percent`（键盘：Home 是 10%，一格 5%；100 用 End）。 */
async function setOpacity(page: Page, win: Locator, percent: number) {
  const slider = win.getByRole("slider", { name: "透明度" });
  await slider.focus();
  if (percent === 100) await page.keyboard.press("End");
  else {
    await page.keyboard.press("Home");
    for (let step = 10; step < percent; step += 5) await page.keyboard.press("ArrowRight");
  }
  await expect(slider).toHaveAttribute("aria-valuetext", `透明度 ${percent}%`);
}

const outline = (win: Locator) => win.locator('[data-card="chapterOutline:c3"] textarea');
const cardArea = (win: Locator) => win.locator("[data-float-card-scroll]");
const sidebarOf = (win: Locator) => win.locator("[data-float-sidebar]");

/** 写进章纲（或清空），焦点拿走、鼠标挪开：截图里不许有光标、悬停底色。 */
async function writeOutline(page: Page, win: Locator, text: string) {
  await outline(win).fill(text);
  await expect(outline(win)).toHaveValue(text);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(1300, 450);
}

/** 打开目录、按标题搜「青绫纸」：只剩几行，侧栏下半截是空的（那一片没有字）。 */
async function openSidebar(page: Page, win: Locator) {
  if ((await sidebarOf(win).count()) === 0) await win.getByRole("button", { name: "目录" }).click();
  await expect(sidebarOf(win)).toHaveAttribute("data-float-sidebar", "overlay");
  await sidebarOf(win).getByRole("textbox", { name: "目录搜索" }).fill("青绫纸");
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(1300, 450);
}

/**
 * 侧栏里没有字的那一块：侧栏整个宽（含右边那道分隔线），目录最后一行底下 16px 起、往下至多 160px。交回之前断它真有那么高。
 */
async function emptySidebarBlock(win: Locator): Promise<Box> {
  const side = await box(sidebarOf(win));
  const rowsBottom = await sidebarOf(win)
    .locator("[data-row-id]")
    .evaluateAll((rows) => Math.max(...rows.map((row) => row.getBoundingClientRect().bottom)));
  const top = Math.ceil(rowsBottom) + 16;
  const bottom = Math.floor(side.y + side.height) - 8;
  expect(bottom - top, "侧栏下半截没有一片空的").toBeGreaterThan(80);
  return { x: Math.ceil(side.x), y: top, width: Math.floor(side.x + side.width) - Math.ceil(side.x), height: Math.min(160, bottom - top) };
}

async function shot(page: Page, clip: Box): Promise<Buffer> {
  return page.screenshot({ clip, animations: "disabled" });
}

/** 把卡片那一格的裁切临时摘掉做 `during`，做完装回去（= 改之前的画法）。 */
async function withoutClip<T>(win: Locator, during: () => Promise<T>): Promise<T> {
  const held = await cardArea(win).evaluate((node) => {
    const style = (node as HTMLElement).style;
    const was = style.clipPath;
    style.clipPath = "none";
    return was;
  });
  try {
    return await during();
  } finally {
    await cardArea(win).evaluate((node, was) => {
      (node as HTMLElement).style.clipPath = was;
    }, held);
  }
}

/** `at` 那一点上最上面的，是不是在 `selector` 那一个里面（这扇窗里的）。 */
async function hitIsIn(page: Page, win: Locator, at: Point, selector: string): Promise<string> {
  const id = await win.getAttribute("data-float-window");
  return page.evaluate(
    ({ at, selector }) => {
      const hit = document.elementFromPoint(at.x, at.y);
      if (hit !== null && hit.closest(selector) !== null) return "yes";
      return `no: ${hit?.outerHTML.slice(0, 140) ?? "null"}`;
    },
    { at, selector: `[data-float-window="${id}"] ${selector}` },
  );
}

/** 计算出来的 alpha（`rgba(…, a)` 或 `color(srgb … / a)`；没写就是 1）。 */
function alphaOf(color: string): number {
  const rgba = /^rgba?\(([^)]*)\)$/.exec(color);
  if (rgba !== null) {
    const parts = rgba[1].split(/[\s,/]+/).filter((part) => part !== "");
    return parts.length > 3 ? Number(parts[3]) : 1;
  }
  const modern = /\/\s*([\d.]+)\s*\)$/.exec(color);
  return modern === null ? 1 : Number(modern[1]);
}

test("60% 透明、窄窗口开着侧栏：侧栏盖住的那一块卡片一点不画（和清空卡片时逐像素相同），侧栏外的照旧半透明看得见，侧栏的底仍是半透明；滚动、窗口窄到侧栏变窄照样", async ({
  page,
}) => {
  const world = await startSampleWorld();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();

  const win = await outlineWindow(page, { x: 300, y: 50 }, { width: 440, height: 800 });
  await setOpacity(page, win, 60);
  await writeOutline(page, win, LONG);
  await openSidebar(page, win);

  // —— 半透明照旧：卡片那一格（字）是 (1 + 0.6) / 2，侧栏的底是 0.6（没为了挡字改成不透明）。——
  expect(await cardArea(win).evaluate((node) => getComputedStyle(node).opacity)).toBe("0.8");
  expect(alphaOf(await sidebarOf(win).evaluate((node) => getComputedStyle(node).backgroundColor))).toBeCloseTo(0.6, 3);

  const block = await emptySidebarBlock(win);
  const side = await box(sidebarOf(win));
  // 侧栏右边紧挨着的一条（卡片没被盖住的那一截）。
  const beside: Box = { x: Math.ceil(side.x + side.width) + 2, y: block.y, width: 14, height: block.height };
  const withText = await shot(page, block);
  const besideWithText = await shot(page, beside);

  // —— 侧栏里那一点是侧栏的；紧挨着侧栏右边那一点是卡片的（没裁多）。——
  const rightEdge = side.x + side.width;
  expect(await hitIsIn(page, win, { x: rightEdge - 3, y: block.y + 20 }, "[data-float-sidebar]")).toBe("yes");
  expect(await hitIsIn(page, win, { x: rightEdge + 1, y: block.y + 20 }, "[data-float-card-scroll]")).toBe("yes");

  // —— 同样摆法、卡片清空：侧栏里那一块逐像素相同；侧栏右边那一条不同（字在那里、照旧看得见）。——
  await writeOutline(page, win, "");
  expect((await shot(page, block)).equals(withText), "侧栏底下还画着卡片的字").toBe(true);
  expect((await shot(page, beside)).equals(besideWithText), "侧栏外面那一条本来有字，清空前后却一样").toBe(false);

  // —— 前提：写回长章纲，那一块底下真有字——摘掉裁切，同一块就不一样了（那一张也就是改之前的样子）。——
  await writeOutline(page, win, LONG);
  expect((await shot(page, block)).equals(withText)).toBe(true);

  // —— 卡片里往下滚：裁的是那一格自己的框，侧栏底下照旧什么都不画。——
  await cardArea(win).evaluate((node) => {
    node.scrollTop = 180;
  });
  await expect.poll(() => cardArea(win).evaluate((node) => node.scrollTop)).toBe(180);
  expect((await shot(page, block)).equals(withText), "卡片滚动之后，侧栏底下画出了卡片的字").toBe(true);
  await cardArea(win).evaluate((node) => {
    node.scrollTop = 0;
  });

  await withoutClip(win, async () => {
    expect((await shot(page, block)).equals(withText), "摘掉裁切之后那一块没变：底下没有字，上面几句问的是空气").toBe(false);
    await win.screenshot({ path: resolve(SHOTS, "5-sidebar-overlay-before.png"), animations: "disabled" });
  });
  await win.screenshot({ path: resolve(SHOTS, "6-sidebar-overlay-after.png"), animations: "disabled" });

  // —— 窗口拉到最窄（220）：侧栏跟着变窄（右边留 20px 给卡片），裁的那一块跟着变。——
  const corner = center(await box(win.locator('[data-float-resize="bottom-right"]')));
  const before = await box(win);
  await drag(page, corner, { x: corner.x - (before.width - 220), y: corner.y });
  await page.mouse.move(1300, 450);
  expect(Math.round((await box(win)).width)).toBe(220);
  const narrowSide = await box(sidebarOf(win));
  expect(narrowSide.width).toBeLessThan(200);
  const narrowBlock = await emptySidebarBlock(win);
  const narrowWithText = await shot(page, narrowBlock);
  expect(await hitIsIn(page, win, { x: narrowSide.x + narrowSide.width + 1, y: narrowBlock.y + 20 }, "[data-float-card-scroll]")).toBe(
    "yes",
  );
  await writeOutline(page, win, "");
  expect((await shot(page, narrowBlock)).equals(narrowWithText), "窄到侧栏变窄之后，侧栏底下还画着卡片的字").toBe(true);
  await writeOutline(page, win, LONG);
  await withoutClip(win, async () => {
    expect((await shot(page, narrowBlock)).equals(narrowWithText), "窄窗口里摘掉裁切之后那一块没变：底下没有字").toBe(false);
  });
});

test("100% 不透明时看起来和从前一样；侧栏收起整块都画；拉宽到侧栏贴左并排，不裁、不叠", async ({ page }) => {
  const world = await startSampleWorld();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();

  const win = await outlineWindow(page, { x: 300, y: 50 }, { width: 440, height: 800 });
  await writeOutline(page, win, LONG);
  await openSidebar(page, win);

  // —— 100%：侧栏的底本来就盖得住，裁不裁看起来一样。——
  await expect(win.getByRole("slider", { name: "透明度" })).toHaveAttribute("aria-valuetext", "透明度 100%");
  const block = await emptySidebarBlock(win);
  const clipped = await shot(page, block);
  await withoutClip(win, async () => {
    expect((await shot(page, block)).equals(clipped)).toBe(true);
  });

  // —— 侧栏收起：不裁，原来被盖住的那一点是卡片的。——
  const covered = center(block);
  await win.getByRole("button", { name: "目录" }).click();
  await expect(sidebarOf(win)).toHaveCount(0);
  expect(await cardArea(win).evaluate((node) => getComputedStyle(node).clipPath)).toBe("none");
  expect(await hitIsIn(page, win, covered, "[data-float-card-scroll]")).toBe("yes");

  // —— 拉宽到 ≥ 520：侧栏贴左挤着卡片（并排），卡片那一格不裁、左边从侧栏右边起。——
  const corner = center(await box(win.locator('[data-float-resize="bottom-right"]')));
  await drag(page, corner, { x: corner.x + 200, y: corner.y });
  await page.mouse.move(1300, 450);
  expect((await box(win)).width).toBeGreaterThanOrEqual(520);
  await win.getByRole("button", { name: "目录" }).click();
  await expect(sidebarOf(win)).toHaveAttribute("data-float-sidebar", "push");
  expect(await cardArea(win).evaluate((node) => getComputedStyle(node).clipPath)).toBe("none");
  const pushed = await box(sidebarOf(win));
  expect((await box(cardArea(win))).x).toBeGreaterThanOrEqual(pushed.x + pushed.width - 0.5);
});
