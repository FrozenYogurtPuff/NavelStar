import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 笔记卡（N2，作者 09-29：「再加一个额外的笔记卡……类似草稿本，参考 Apple Notes，目前只显示在浮窗里」），真浏览器里走一遍：
 *
 * 目录「笔记」组头上点「＋ 新建」→「新建笔记」（笔记文件夹那一单起是一个下拉）→ 当前标签页开着它、光标在正文里 → 打两行字 → 目录那一行、
 * 标签名是第一行 → 再建一张、回头改第一张，它挪回最上面 → 等存进去（重读 `/api/work`）→ **刷新** → 窗口在列表里、点开还是那张、字对、
 * 目录顺序照旧 → 删掉（先在页面上的框里确认——不是浏览器自带的 confirm）→ 标签页变占位、目录少一行、后端也没了。另开一张笔记，
 * 「上下文」里那一行打「浮窗」小签。
 *
 * **只听不拦**：一个请求都不改，存没存住靠重读 `/api/work`。截图放 `.tmp/notes-n2/`：侧栏「笔记」一组、写笔记的样子、上下文里带「浮窗」
 * 小签的那一行。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/notes-n2");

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
const win = (page: Page) => page.locator("[data-float-window]").first();
const sidebar = (w: Locator) => w.locator("[data-float-sidebar]");
const noteBody = (w: Locator) => w.getByRole("textbox", { name: "浮窗 · 笔记 · 正文" });
/** 目录「笔记」那一组里的几行（卡的 id，按目录里的先后）。 */
const noteRows = (w: Locator) =>
  sidebar(w)
    .locator('button[data-row-id^="note:"]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-row-id")));

type SavedWork = { notes: { id: string; body: string }[] };

async function savedNotes(page: Page): Promise<SavedWork["notes"]> {
  const response = await page.request.get(`${world.baseURL}/api/work`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as SavedWork).notes;
}

/** 组头「＋ 新建」→ 下拉里「新建笔记」。 */
async function newNote(w: Locator) {
  await sidebar(w).getByRole("button", { name: "新建", exact: true }).click();
  await sidebar(w).getByRole("menu", { name: "新建", exact: true }).getByRole("menuitem", { name: "新建笔记" }).click();
}

async function openWrite(page: Page) {
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
}

test("笔记：新建 → 打两行 → 目录和标签名是第一行 → 改过的挪到最前 → 刷新之后还在、字对 → 删掉（先确认）→ 占位；开着的笔记进上下文", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openWrite(page);

  // —— 开一个宽窗口（≥ 520，目录贴左挤内容、开卡不收）。——
  await launcher(page).hover();
  await list(page).getByRole("button", { name: /新建窗口/ }).click();
  const w = win(page);
  const blank = await box(w.locator("[data-float-drag]"));
  const origin = await box(w);
  await drag(page, center(blank), { x: center(blank).x + (300 - origin.x), y: center(blank).y + (70 - origin.y) });
  const corner = await box(w.locator('[data-float-resize="bottom-right"]'));
  await drag(page, center(corner), { x: 300 + 620, y: 70 + 560 });
  await expect(sidebar(w)).toHaveAttribute("data-float-sidebar", "push");

  // —— 组头上「＋ 新建」→「新建笔记」：当前标签页开着它、光标在正文里，直接打字。——
  await newNote(w);
  await expect(w.locator('[data-float-body] [data-card^="note:"]')).toBeVisible();
  await expect(w.getByRole("tab")).toHaveText(["新笔记"]);
  await expect(noteBody(w)).toBeFocused();
  await page.keyboard.type("青绫纸的来路");
  await page.keyboard.press("Enter");
  await page.keyboard.type("北衙库房、三年前、一批。");
  await expect(noteBody(w)).toHaveValue("青绫纸的来路\n北衙库房、三年前、一批。");
  await expect(w.getByRole("tab")).toHaveText(["青绫纸的来路"]);
  const firstId = (await w.locator('[data-float-body] [data-card^="note:"]').getAttribute("data-card"))!;
  await expect(sidebar(w).locator(`button[data-row-id="${firstId}"]`)).toHaveAttribute("aria-label", "选择 青绫纸的来路");
  // 卡上没有 ↗，也没有「去完整页面改」那一句。
  await expect(w.getByRole("button", { name: "在主界面打开" })).toHaveCount(0);
  await expect(w.locator("[data-card-readonly-note]")).toHaveCount(0);
  await w.screenshot({ path: resolve(SHOTS, "2-writing-a-note.png") });

  // —— 再建一张：它在最上面；回头改第一张，第一张挪回最上面。——
  await newNote(w);
  await expect(noteBody(w)).toBeFocused();
  await page.keyboard.type("程录事知道多少");
  const secondId = (await w.locator('[data-float-body] [data-card^="note:"]').getAttribute("data-card"))!;
  await expect.poll(() => noteRows(w)).toEqual([secondId, firstId]);
  await sidebar(w).locator(`button[data-row-id="${firstId}"]`).click();
  await noteBody(w).click();
  await noteBody(w).evaluate((node) => (node as HTMLTextAreaElement).setSelectionRange(9999, 9999));
  await page.keyboard.type("有账可查。");
  await expect.poll(() => noteRows(w)).toEqual([firstId, secondId]);
  await w.screenshot({ path: resolve(SHOTS, "1-sidebar-notes-group.png") });

  // —— 存进去了（重读后端）：两张都在、字对、第一张在前。——
  await expect
    .poll(async () => (await savedNotes(page)).map((note) => [`note:${note.id}`, note.body]))
    .toEqual([
      [firstId, "青绫纸的来路\n北衙库房、三年前、一批。有账可查。"],
      [secondId, "程录事知道多少"],
    ]);

  // —— 刷新：窗口在列表里（读回来一律最小化），点开还是那张、字对；目录顺序照旧。——
  await page.reload();
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await launcher(page).hover();
  await list(page).locator("[data-float-row-main]").first().click();
  await expect(w.locator(`[data-float-body] [data-card="${firstId}"]`)).toBeVisible();
  await expect(noteBody(w)).toHaveValue("青绫纸的来路\n北衙库房、三年前、一批。有账可查。");
  await expect(w.getByRole("tab")).toHaveText(["青绫纸的来路"]);
  if ((await sidebar(w).count()) === 0) await w.getByRole("button", { name: "目录" }).click();
  await expect.poll(() => noteRows(w)).toEqual([firstId, secondId]);

  // —— 删：先在页面上的框里确认（浏览器自带的那个框一次都不许弹）；标签页变占位（不关）、目录少一行、后端也没了。——
  const nativeDialogs: string[] = [];
  page.on("dialog", (dialog) => {
    nativeDialogs.push(dialog.message());
    void dialog.dismiss();
  });
  await w.getByRole("button", { name: "删除这张笔记" }).click();
  const confirm = page.getByRole("alertdialog", { name: "删除笔记" });
  await expect(confirm).toContainText("删除笔记「青绫纸的来路」？");
  await expect(confirm.getByRole("button", { name: "取消" })).toBeFocused();
  await confirm.getByRole("button", { name: "删除" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(w.locator("[data-card-gone]")).toContainText("这张卡已经不在了（原来是「青绫纸的来路」）");
  expect(nativeDialogs).toEqual([]);
  await expect(w.getByRole("tab")).toHaveCount(1);
  await expect.poll(() => noteRows(w)).toEqual([secondId]);
  await expect.poll(async () => (await savedNotes(page)).map((note) => `note:${note.id}`)).toEqual([secondId]);

  // —— 开着的那张笔记进上下文：右侧「上下文」里一行，打「浮窗」小签。——
  await w.getByRole("button", { name: "从目录另挑一张" }).click();
  await sidebar(w).locator(`button[data-row-id="${secondId}"]`).click();
  await expect(w.locator(`[data-float-body] [data-card="${secondId}"]`)).toBeVisible();
  const side = page.getByRole("complementary", { name: "统一侧边栏" });
  const context = page.getByRole("region", { name: "上下文" });
  if (!(await context.isVisible())) {
    const current = side.locator('[data-collab-scroll="index"] button[aria-current="true"]');
    if ((await current.count()) > 0) await current.first().click();
    else await side.getByRole("button", { name: /新对话/ }).filter({ visible: true }).first().click();
  }
  await expect(context).toBeVisible();
  const toggle = context.getByRole("button", { name: /^上下文/ });
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  const row = context.locator(`[data-context-entry="${secondId}"]`);
  await expect(row).toBeVisible();
  // ~~「笔记 · 程录事知道多少」，在「参考资料」那一段~~：09-30 笔记单开一段「笔记」，标题不再缀「笔记 · 」。
  await expect(row).toContainText("程录事知道多少");
  await expect(context.getByRole("region", { name: "笔记" }).locator(`[data-context-entry="${secondId}"]`)).toBeVisible();
  await expect(row.locator("[data-context-float]")).toContainText("来自浮窗");
  await row.scrollIntoViewIfNeeded();
  // 围着那一行裁一块（连上面一行一起，看得出它在「笔记」那一段里）。
  const at = await box(row);
  const view = page.viewportSize()!;
  const top = Math.max(0, at.y - 150);
  await page.screenshot({
    path: resolve(SHOTS, "3-context-row-from-float.png"),
    clip: { x: Math.max(0, at.x - 16), y: top, width: Math.min(view.width - Math.max(0, at.x - 16), at.width + 32), height: Math.min(view.height - top, at.y - top + at.height + 16) },
  });
});
