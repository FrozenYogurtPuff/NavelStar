import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 浮窗的目录侧栏 +「在主界面打开」（F2），在真浏览器里走一遍：宽窗口里侧栏挤内容 → 从目录开第 3 章 → ⌘ 点、中键点各在后台开一张 →
 * 类型筛选 + 按别名搜 → 连正文一起搜（真的 `GET /search`，一张卡一行）→ 真鼠标拖选卡上的字（选得中，底栏不出引用条）→ 空白标签页和
 * 「最近打开的」→ 窗口缩窄，侧栏变成盖在内容上的抽屉，开一张卡就收 → 在主界面打开（跳到世界观页、选中那张卡；回创作页窗口还在）。
 *
 * jsdom 那一份（`src/variants/float-sidebar.test.tsx`）问得到手势、筛选、落点这些状态；问不到**真排版下侧栏是挤还是盖、真鼠标能不能
 * 在卡上拖出一段选区**——那两样只有这里量得到。
 *
 * **只听不拦**：`page.on("request")` 记下这一路上发往 `/api` 的写请求（不是 GET 的）——浮窗一格都不写，一个都不该有。
 *
 * 截图放 `.tmp/cards-f2/`：宽窗口侧栏挤内容、窄窗口抽屉、搜索结果（含正文命中那一段）、空白标签页。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/cards-f2");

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
const allFrames = (page: Page) => page.locator("[data-float-window]");

async function openList(page: Page) {
  await page.mouse.move(720, 120);
  await expect(list(page)).toBeHidden();
  await launcher(page).hover();
  await expect(list(page)).toBeVisible();
}

/**
 * 新建一个浮窗，挪到 `at`、拉成 `size` 那么大。~~**窗口底边要停在底部协作栏上面**：协作栏压在浮窗上（`z-30` 对 `z-[25]`），右下角要是
 * 落在它底下，按下去按的是协作栏。~~ 09-30 起浮窗压在协作栏上面（`layers.ts`，判据在 `float-layers.spec.ts`），这一份的几处摆法照旧
 * 停在协作栏上面，没改。
 */
async function newWindow(page: Page, at: { x: number; y: number }, size: { width: number; height: number }): Promise<Locator> {
  await openList(page);
  await list(page).getByRole("button", { name: /新建窗口/ }).click();
  const win = allFrames(page).last();
  await expect(win).toBeVisible();
  const blank = await box(win.locator("[data-float-drag]"));
  const origin = await box(win);
  await drag(page, center(blank), { x: center(blank).x + (at.x - origin.x), y: center(blank).y + (at.y - origin.y) });
  const now = await box(win);
  const corner = await box(win.locator('[data-float-resize="bottom-right"]'));
  await drag(page, center(corner), { x: center(corner).x + (size.width - now.width), y: center(corner).y + (size.height - now.height) });
  const sized = await box(win);
  expect(Math.abs(sized.width - size.width)).toBeLessThanOrEqual(2);
  expect(Math.abs(sized.height - size.height)).toBeLessThanOrEqual(2);
  return win;
}

/** 只改宽：拖右边那条边（高度不动）。 */
async function resizeWidth(page: Page, win: Locator, width: number) {
  const now = await box(win);
  const edge = await box(win.locator('[data-float-resize="right"]'));
  await drag(page, center(edge), { x: center(edge).x + (width - now.width), y: center(edge).y });
  expect(Math.abs((await box(win)).width - width)).toBeLessThanOrEqual(2);
}

const sidebar = (win: Locator) => win.locator("[data-float-sidebar]");
const row = (win: Locator, id: string) => sidebar(win).locator(`button[data-row-id="${id}"]`);

/** 目录里那一行（侧栏收着先点 ☰，那一组折着先摊开）。 */
async function directoryRow(win: Locator, id: string): Promise<Locator> {
  if ((await sidebar(win).count()) === 0) await win.getByRole("button", { name: "目录" }).click();
  if ((await row(win, id).count()) === 0) await sidebar(win).locator(`[data-row-id="group:${id.split(":")[0]}"]`).click();
  await expect(row(win, id)).toBeVisible();
  return row(win, id);
}

test("浮窗目录：宽窄两种侧栏、目录开卡、⌘ / 中键后台开、筛选搜索、连正文搜、卡上选字、空白页最近打开的、在主界面打开", async ({ page }) => {
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  const writes: string[] = [];
  page.on("request", (request) => {
    if (!new URL(request.url()).pathname.startsWith("/api/")) return;
    if (request.method() !== "GET") writes.push(`${request.method()} ${request.url()}`);
  });

  // —— 宽窗口（≥ 520）：侧栏贴左、挤内容；从目录开第 3 章，侧栏不收。——
  const win = await newWindow(page, { x: 260, y: 40 }, { width: 660, height: 600 });
  await expect(sidebar(win)).toHaveAttribute("data-float-sidebar", "push");
  await (await directoryRow(win, "chapter:c3")).click();
  await expect(win.getByRole("tab")).toHaveText(["第3章 青绫纸"]);
  await expect(sidebar(win)).toBeVisible();
  const side = await box(sidebar(win));
  const content = await box(win.locator("[data-float-card-scroll]"));
  expect(content.x).toBeGreaterThanOrEqual(side.x + side.width - 1);
  await win.screenshot({ path: resolve(SHOTS, "1-wide-push.png") });

  // —— ⌘ / Ctrl 点、中键点：后台新标签页（名字是卡名），当前那一页不动。——
  await (await directoryRow(win, "concept:k1")).click({ modifiers: ["ControlOrMeta"] });
  await (await directoryRow(win, "timeNode:t3")).click({ button: "middle" });
  await expect(win.getByRole("tab")).toHaveText(["第3章 青绫纸", "沈砚", "青绫抵司"]);
  await expect(win.getByRole("tab").first()).toHaveAttribute("aria-selected", "true");
  await expect(win.locator('[data-float-body] [data-card="chapter:c3"]')).toBeVisible();

  // —— 类型筛选 + 按标题搜（前端即时，零请求；保留祖先：组头、「人物」那一格都在）。样例书里没有别名，搜别名那一条在 jsdom 那份里。——
  const chips = win.getByRole("group", { name: "按类型筛选" });
  await chips.getByRole("button", { name: "设定", exact: true }).click();
  await expect(sidebar(win).locator('[data-row-id^="group:"]')).toHaveCount(1);
  const search = sidebar(win).getByRole("textbox", { name: "目录搜索" });
  await search.fill("程录");
  await expect(row(win, "concept:k5")).toBeVisible();
  await expect(sidebar(win).locator("button[data-row-id]")).toHaveCount(3);
  await expect(sidebar(win).locator('[data-row-id="shelf:concept:人物"]')).toBeVisible();
  await chips.getByRole("button", { name: "全部", exact: true }).click();

  // —— 连正文一起搜：真的 GET /search，一张卡一行，抬头说只搜哪几类。——
  await sidebar(win).getByRole("button", { name: "连正文一起搜" }).click();
  await search.fill("青绫");
  const hits = win.locator("[data-float-hit]");
  await expect(hits.first()).toBeVisible();
  const hitIds = await hits.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-float-hit")));
  expect(new Set(hitIds).size).toBe(hitIds.length);
  expect(hitIds).toContain("chapter:c3");
  await expect(win.getByRole("region", { name: "正文命中" })).toContainText("只搜章、章纲、卷纲、计划节点、设定卡、关系卡、参考资料");
  // 截图取景：目录那一列滚到「正文命中」的抬头贴着顶（只滚那一列自己，不用 scrollIntoView——它会顺着祖先一路滚）。
  await win.getByRole("region", { name: "正文命中" }).evaluate((section) => {
    const list = section.parentElement!;
    list.scrollTop = Math.max(0, (section as HTMLElement).offsetTop - list.offsetTop - 60);
  });
  await win.screenshot({ path: resolve(SHOTS, "3-search-fulltext.png") });
  await sidebar(win).getByRole("button", { name: "连正文一起搜" }).click();
  await search.fill("");

  // —— 卡上的字：真鼠标拖选，选得中；主界面的选区不动，底栏不出引用条。F3′ 起章卡上的正文是编辑器（浮窗里那块，不报选区给
  //    session），在它的第一行里拖（上内边距 12px + 半个行盒）。——
  const paragraph = win.getByRole("textbox", { name: "浮窗正文 · 第3章 青绫纸" });
  await paragraph.scrollIntoViewIfNeeded();
  const para = await box(paragraph);
  await drag(page, { x: para.x + 8, y: para.y + 27 }, { x: para.x + 180, y: para.y + 27 });
  const selected = await page.evaluate(() => window.getSelection()?.toString() ?? "");
  expect(selected.length).toBeGreaterThan(3);
  expect((await paragraph.textContent()) ?? "").toContain(selected);
  await expect(page.locator("[data-quote-text]")).toHaveCount(0);

  // —— 空白标签页：侧栏开着，「从左边挑一张卡打开」，下面是最近换掉的几张。——
  await (await directoryRow(win, "concept:k3")).click();
  await win.getByRole("button", { name: "后退" }).click();
  await expect(win.locator('[data-float-body] [data-card="chapter:c3"]')).toBeVisible();
  await win.getByRole("button", { name: "新标签页", exact: true }).click();
  await expect(win.locator("[data-float-blank]")).toContainText("从左边挑一张卡打开");
  await expect(win.locator("[data-float-recent]")).toHaveCount(2);
  await expect(win.locator("[data-float-recent]").first()).toHaveAttribute("data-float-recent", "concept:k3");
  await win.screenshot({ path: resolve(SHOTS, "4-blank-tab.png") });

  // —— 缩到 < 520：侧栏盖在内容上（抽屉，不挤），开一张卡就收。——
  await resizeWidth(page, win, 420);
  await expect(sidebar(win)).toHaveAttribute("data-float-sidebar", "overlay");
  const drawer = await box(sidebar(win));
  const under = await box(win.locator("[data-float-card-scroll]"));
  expect(under.x).toBeLessThan(drawer.x + drawer.width - 50);
  await win.screenshot({ path: resolve(SHOTS, "2-narrow-drawer.png") });
  await (await directoryRow(win, "material:m1")).click();
  await expect(sidebar(win)).toHaveCount(0);
  await expect(win.locator('[data-float-body] [data-card="material:m1"]')).toBeVisible();

  // —— 在主界面打开：沈砚那一页 → 世界观页、选中沈砚；浮窗照样在（F3′ 追加 3 起跨页，~~跟着创作页卸掉~~），回来还在。——
  await win.getByRole("tab", { name: "沈砚" }).click();
  await win.getByRole("button", { name: "在主界面打开" }).click();
  await expect(page.getByRole("textbox", { name: "设定标题" })).toHaveValue("沈砚");
  await expect(allFrames(page)).toHaveCount(1);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await expect(allFrames(page)).toHaveCount(1);

  await page.waitForTimeout(300);
  expect(writes).toEqual([]);
});
