import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 浮窗目录重新排（作者 09-29：「笔记移动到侧边栏的第一条，并且笔记和下面的内容有个简单的淡分割线。……重新组织侧边栏：章改名为正文
 * （因为里面已经有卷和章）；最外层的卷改名为卷纲」），真浏览器里看一遍：
 *
 * 笔记那一组在最上面 → 它底下、书里那些组上面一条分割线，**颜色和侧栏里已有的分隔线（搜索框底下那一条）是同一个** → 组名「正文」
 * 「卷纲」→ 只看「笔记」、只看「正文」都没有线 → 回到「全部」线回来。jsdom 那一份（`src/variants/float-sidebar.test.tsx`）问得到
 * 先后和筛选；问不到**线画出来是什么颜色、落在哪两行中间**——那两样只有这里量得到。
 *
 * 样例书里没有笔记：开页之前用真的写入端点建两张（`POST /api/notes`）。截图放 `.tmp/sidebar-reorg/`：侧栏全部展开、只看笔记、只看正文。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/sidebar-reorg");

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

const center = (b: Box) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 });

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + (to.x - from.x) / 4, from.y + (to.y - from.y) / 4, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

const launcher = (page: Page) => page.getByRole("button", { name: "浮窗", exact: true });
const list = (page: Page) => page.locator("[data-float-list]");
const sidebar = (win: Locator) => win.locator("[data-float-sidebar]");
const groupHead = (win: Locator, kind: string) => sidebar(win).locator(`button[data-row-id="group:${kind}"]`);
const dividers = (win: Locator) => sidebar(win).locator("[data-row-divider]");
/** 组头的先后（画出来的）。 */
const groupOrder = (win: Locator) =>
  sidebar(win)
    .locator('button[data-row-id^="group:"]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-row-id")));

/** 开页之前往书里写两张笔记（id 是 ULID，后端只认这个）。后写的那张修改时间晚，排在前面。 */
async function seedNotes(page: Page) {
  for (const note of [
    { id: "01K6A0000000000000000000A1", body: "巡夜用鼓还是用铃？\n查过两本书，都说是鼓。" },
    { id: "01K6A0000000000000000000A2", body: "程录事知道多少\n北衙库房、三年前、一批。" },
  ]) {
    const response = await page.request.post(`${world.baseURL}/api/notes`, { data: note });
    expect(response.ok()).toBe(true);
  }
}

test("浮窗目录：笔记在最上面、底下一条和已有分隔线同色的淡线；组名「正文」「卷纲」；只看笔记 / 只看正文都没有线", async ({ page }) => {
  // 高一点的视口：全部摊开的那一张要把整个目录装进一个窗口里（下面量过它不用滚）。
  await page.setViewportSize({ width: 1440, height: 3000 });
  await seedNotes(page);
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await page.waitForLoadState("networkidle");

  // —— 开一个宽窗口（≥ 520，目录贴左挤内容），底边停在底部协作栏上面（压在它底下的话，右下角按到的是协作栏）。——
  await page.mouse.move(720, 120);
  await launcher(page).hover();
  await expect(list(page)).toBeVisible();
  await list(page).getByRole("button", { name: /新建窗口/ }).click();
  const win = page.locator("[data-float-window]").last();
  await expect(win).toBeVisible();
  const blank = await box(win.locator("[data-float-drag]"));
  const origin = await box(win);
  await drag(page, center(blank), { x: center(blank).x + (300 - origin.x), y: center(blank).y + (30 - origin.y) });
  const dock = await page.locator("[data-collab-dock]").boundingBox();
  const bottom = Math.min(2930, (dock?.y ?? 3000) - 20);
  const corner = await box(win.locator('[data-float-resize="bottom-right"]'));
  await drag(page, center(corner), { x: 300 + 640, y: bottom });
  await expect(sidebar(win)).toHaveAttribute("data-float-sidebar", "push");

  // —— 一打开（各组折着）：笔记第一，线在笔记组头底下、正文组头上面。——
  expect((await groupOrder(win)).slice(0, 3)).toEqual(["group:note", "group:chapter", "group:chapterOutline"]);
  await expect(dividers(win)).toHaveCount(1);
  await expect(dividers(win)).toHaveAttribute("data-row-divider", "group:chapter");

  // —— 组名：「正文」「卷纲」，章纲、节拍照旧。——
  await expect(groupHead(win, "chapter")).toHaveText(/^正文\d+$/);
  await expect(groupHead(win, "volume")).toHaveText(/^卷纲\d+$/);
  await expect(groupHead(win, "chapterOutline")).toHaveText(/^章纲\d+$/);
  await expect(groupHead(win, "note")).toHaveText(/^笔记2$/);

  // —— 全部摊开：线跟到笔记最后一张底下，落在它和「正文」组头中间。点下面的组头时浏览器会把列表滚过去，点完滚回顶；整列装得下、不用滚，
  //    截出来的就是整个目录。——
  for (const id of await groupOrder(win)) await sidebar(win).locator(`button[data-row-id="${id}"]`).click();
  const fits = await groupHead(win, "note").evaluate((node) => {
    let list: HTMLElement | null = node.parentElement;
    while (list !== null && getComputedStyle(list).overflowY !== "auto") list = list.parentElement;
    if (list === null) throw new Error("找不到目录那一列的滚动容器");
    list.scrollTop = 0;
    return list.scrollHeight <= list.clientHeight;
  });
  expect(fits).toBe(true);
  const notes = sidebar(win).locator('button[data-row-id^="note:"]');
  await expect(notes).toHaveCount(2);
  const lastNote = await box(notes.last());
  const line = await box(dividers(win));
  const chapterHead = await box(groupHead(win, "chapter"));
  expect(line.y).toBeGreaterThanOrEqual(lastNote.y + lastNote.height);
  expect(line.y + line.height).toBeLessThanOrEqual(chapterHead.y);
  // 摊开的「正文」里，卷还是灰字抬头（卷名），章挂在底下。
  await expect(sidebar(win).locator('[data-row-id="chapter>volume:v1"]')).toBeVisible();
  await expect(sidebar(win).locator('button[data-row-id="volume:v1"]')).toBeVisible();

  // —— 线的颜色：和侧栏里已有的分隔线（搜索框那一格底下那一条）同一个；一像素、看得见。——
  const searchRow = sidebar(win).getByRole("textbox", { name: "目录搜索" }).locator("..");
  const existing = await searchRow.evaluate((node) => getComputedStyle(node).borderBottomColor);
  const drawn = await dividers(win).evaluate((node) => {
    const style = getComputedStyle(node);
    return { color: style.borderTopColor, width: style.borderTopWidth, style: style.borderTopStyle };
  });
  expect(drawn).toEqual({ color: existing, width: "1px", style: "solid" });
  expect(existing).not.toBe("rgba(0, 0, 0, 0)");

  const whole = await box(win);
  /**
   * 截窗口那一块。先把鼠标挪到窗口外面（刚点过的那一行 / 那一枚小签别带着悬停的底色），过渡快进到终态（筛选小签按下去有一段变色
   * 过渡，按完立刻截会截到半截的颜色）。
   */
  const shoot = async (name: string, clip: Box) => {
    await page.mouse.move(whole.x + whole.width + 200, whole.y + 400);
    await page.screenshot({ path: resolve(SHOTS, name), clip, animations: "disabled" });
  };
  await shoot("1-all-expanded.png", whole);
  // 下面两张只有几行：截窗口上半截就够。
  const top = { ...whole, height: Math.min(whole.height, 760) };

  // —— 只看笔记：只剩笔记那一组，下面没有线。——
  const chips = win.getByRole("group", { name: "按类型筛选" });
  await chips.getByRole("button", { name: "笔记", exact: true }).click();
  expect(await groupOrder(win)).toEqual(["group:note"]);
  await expect(notes).toHaveCount(2);
  await expect(dividers(win)).toHaveCount(0);
  await shoot("2-notes-only.png", top);

  // —— 只看正文：「正文」「节拍」两组，上面没有线。——
  await chips.getByRole("button", { name: "笔记", exact: true }).click();
  await chips.getByRole("button", { name: "正文", exact: true }).click();
  expect(await groupOrder(win)).toEqual(["group:chapter", "group:beat"]);
  await expect(dividers(win)).toHaveCount(0);
  await expect(groupHead(win, "chapter")).toHaveText(/^正文\d+$/);
  await shoot("3-manuscript-only.png", top);

  // —— 回到全部：线回来，还在笔记和正文中间。——
  await chips.getByRole("button", { name: "全部", exact: true }).click();
  await expect(dividers(win)).toHaveCount(1);
  await expect(dividers(win)).toHaveAttribute("data-row-divider", "group:chapter");
});
