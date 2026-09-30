import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 笔记文件夹（作者 09-29：「笔记支持文件夹，「+ 新建」点击后下面有下拉选项新建笔记和新建文件夹，可以多层次嵌套，可以拖动文件进行组织」），
 * 真浏览器里走一遍：
 *
 * 侧栏「笔记」组头「＋ 新建」→ 新建文件夹、名字全选着直接打「甲」→ 在「甲」那一行的「＋」里新建子文件夹「乙」→ 新建一张笔记、打一行字 →
 * 把它**拖**进「乙」（拖着的时候「乙」那一行亮）→ 存进去了（重读 `/api/work`）→ **刷新**之后树还在（甲 → 乙 → 那张笔记）→ 「甲」的「···」
 * → 删除 → 确认框说清数目 → 确认：目录里都没了、开着的那张变占位、后端也没了，「历史版本」里多了「删除文件夹「甲」前」。
 *
 * **只听不拦**：一个请求都不改，存没存住靠重读 `/api/work`、`/api/history`。截图放 `.tmp/note-folders-ui/`：两层文件夹展开的目录、
 * 「＋ 新建」下拉、拖动时目标文件夹亮着、删文件夹的确认框。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/note-folders-ui");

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
const nameBox = (w: Locator) => sidebar(w).getByRole("textbox", { name: "文件夹名" });
const folderRowNamed = (w: Locator, name: string) => sidebar(w).locator("[data-row-folder]", { hasText: new RegExp(`^${name}$`) });

/** 「笔记」那一组此刻画出来的那几行（id，从组头到下一组之前）。 */
const noteGroup = (w: Locator) =>
  sidebar(w)
    .locator("[data-row-id]")
    .evaluateAll((rows) => {
      const ids = rows.map((row) => row.getAttribute("data-row-id")!);
      const start = ids.indexOf("group:note");
      const end = ids.findIndex((id, at) => at > start && id.startsWith("group:"));
      return ids.slice(start, end < 0 ? undefined : end);
    });

type SavedWork = {
  notes: { id: string; body: string; folderId: string | null }[];
  noteFolders: { id: string; parentId: string | null; title: string }[];
};

async function saved(page: Page): Promise<SavedWork> {
  const response = await page.request.get(`${world.baseURL}/api/work`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as SavedWork;
}

async function openWrite(page: Page) {
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
}

test("笔记文件夹：新建「甲」→ 在里面「＋」新建「乙」→ 新建笔记 → 拖进「乙」→ 刷新后树还在 → 删「甲」（先确认）→ 都没了、后端没了、历史版本里多了「删除文件夹「甲」前」", async ({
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

  // —— 「＋ 新建」下拉：两项。——
  await sidebar(w).getByRole("button", { name: "新建", exact: true }).click();
  const menu = sidebar(w).getByRole("menu", { name: "新建", exact: true });
  await expect(menu.getByRole("menuitem")).toHaveCount(2);
  await expect(menu.getByRole("menuitem").nth(0)).toHaveAccessibleName("新建笔记");
  await expect(menu.getByRole("menuitem").nth(1)).toHaveAccessibleName("新建文件夹");
  await w.screenshot({ path: resolve(SHOTS, "2-new-menu.png"), animations: "disabled" });

  // —— 新建文件夹：那一行直接进改名，「新建文件夹」全选着——直接打就是新名字。——
  await menu.getByRole("menuitem", { name: "新建文件夹" }).click();
  await expect(nameBox(w)).toBeFocused();
  await expect(nameBox(w)).toHaveValue("新建文件夹");
  await page.keyboard.type("甲");
  await page.keyboard.press("Enter");
  await expect(nameBox(w)).toHaveCount(0);
  const jia = folderRowNamed(w, "甲");
  await expect(jia).toHaveCount(1);
  const jiaId = (await jia.getAttribute("data-row-id"))!.replace("folder:note:", "");

  // —— 「甲」那一行悬停出来的「＋」→ 新建文件夹 →「乙」，建在「甲」里。——
  await jia.hover();
  await sidebar(w).getByRole("button", { name: "在「甲」里新建" }).click();
  await sidebar(w).getByRole("menu").getByRole("menuitem", { name: "新建文件夹" }).click();
  await expect(nameBox(w)).toBeFocused();
  await page.keyboard.type("乙");
  await page.keyboard.press("Enter");
  const yi = folderRowNamed(w, "乙");
  await expect(yi).toHaveCount(1);
  const yiId = (await yi.getAttribute("data-row-id"))!.replace("folder:note:", "");
  await expect
    .poll(async () => (await saved(page)).noteFolders.map((one) => [one.title, one.parentId]))
    .toEqual([
      ["甲", null],
      ["乙", jiaId],
    ]);

  // —— 新建一张笔记（最外层）：当前标签页开着它、光标在正文里。——
  await sidebar(w).getByRole("button", { name: "新建", exact: true }).click();
  await sidebar(w).getByRole("menu").getByRole("menuitem", { name: "新建笔记" }).click();
  await expect(noteBody(w)).toBeFocused();
  await page.keyboard.type("乙里的第一张");
  const noteRef = (await w.locator('[data-float-body] [data-card^="note:"]').getAttribute("data-card"))!;
  const noteId = noteRef.replace("note:", "");
  await expect(sidebar(w).locator(`button[data-row-id="${noteRef}"]`)).toHaveAttribute("aria-label", "选择 乙里的第一张");

  // —— 拖进「乙」：挪过 4px 才算拖；拖着的时候「乙」那一行亮。——
  const from = center(await box(sidebar(w).locator(`button[data-row-id="${noteRef}"]`)));
  const to = center(await box(yi));
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x, from.y + (to.y - from.y) / 4, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await expect(yi).toHaveAttribute("data-drop-target", "");
  await expect(sidebar(w).locator("[data-drop-target]")).toHaveCount(1);
  await w.screenshot({ path: resolve(SHOTS, "3-drag-target-lit.png"), animations: "disabled" });
  await page.mouse.up();
  await expect(sidebar(w).locator("[data-drop-target]")).toHaveCount(0);
  // 拖完那一下不算点：当前标签页还是这张笔记，正文还是那一行字。
  await expect(noteBody(w)).toHaveValue("乙里的第一张");
  // 存进去了：挪进了「乙」，正文也在。
  await expect
    .poll(async () => (await saved(page)).notes.map((one) => [one.id, one.folderId, one.body]))
    .toEqual([[noteId, yiId, "乙里的第一张"]]);
  // 当前开着的那张在「甲 › 乙」里：两层自己摊开了。
  await expect.poll(() => noteGroup(w)).toEqual(["group:note", `folder:note:${jiaId}`, `folder:note:${yiId}`, noteRef]);
  await page.mouse.move(1300, 850);
  await w.screenshot({ path: resolve(SHOTS, "1-two-level-folders.png"), animations: "disabled" });

  // —— 刷新：树还在（甲 → 乙 → 那张笔记）。——
  await page.reload();
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await launcher(page).hover();
  await list(page).locator("[data-float-row-main]").first().click();
  await expect(w.locator(`[data-float-body] [data-card="${noteRef}"]`)).toBeVisible();
  if ((await sidebar(w).count()) === 0) await w.getByRole("button", { name: "目录" }).click();
  await expect.poll(() => noteGroup(w)).toEqual(["group:note", `folder:note:${jiaId}`, `folder:note:${yiId}`, noteRef]);

  // —— 删「甲」：先确认，说清数目。——
  await folderRowNamed(w, "甲").hover();
  await sidebar(w).getByRole("button", { name: "「甲」的更多操作" }).click();
  await sidebar(w).getByRole("menu").getByRole("menuitem", { name: "删除" }).click();
  const dialog = page.getByRole("alertdialog", { name: "删除文件夹" });
  await expect(dialog).toContainText(
    "删除文件夹「甲」？里面的 1 条笔记、1 个文件夹会一起删掉。删之前会自动存一份，删错了可以在「历史版本」里找回。",
  );
  await page.screenshot({ path: resolve(SHOTS, "4-delete-confirm.png"), animations: "disabled" });
  await dialog.getByRole("button", { name: "删除" }).click();
  await expect(dialog).toHaveCount(0);

  // 目录里都没了；开着的那张变占位（标签页不关）。
  await expect.poll(() => noteGroup(w)).toEqual(["group:note"]);
  await expect(w.locator("[data-card-gone]")).toContainText("这张卡已经不在了（原来是「乙里的第一张」）");
  // 后端也没了。
  await expect.poll(async () => {
    const after = await saved(page);
    return [after.noteFolders.length, after.notes.length];
  }).toEqual([0, 0]);

  // 「历史版本」里多了删之前那一份。
  const listed = await page.request.get(`${world.baseURL}/api/history`);
  expect(listed.ok()).toBe(true);
  const versions = (await listed.json()) as { source: string; label: string }[];
  expect(versions.filter((one) => one.source === "before-delete").map((one) => one.label)).toEqual(["删除文件夹「甲」前"]);
  await page.getByRole("button", { name: "作品菜单" }).click();
  await page.getByRole("button", { name: "历史版本…" }).click();
  const history = page.getByRole("dialog", { name: "历史版本" });
  // ~~自动存的那几份收在「自动存下的（N 份）」底下~~：2026-09-30 起列表不按来源分组、不折叠（历史版本面板重做 H2a），删之前那一份
  // 照时间排在「当前」下面，行上的名字就是后端那句标签。认行上名字那一格（`data-row-title`）：H2b 起每一行下面还有一行摘要、
  // 「当前」那一行写「和「X」一样」，在整张面板里按字找会撞上别的格子（`restore.spec.ts` 这样撞过）。
  await expect(history.getByRole("listbox").locator("[data-row-title]", { hasText: "删除文件夹「甲」前" })).toBeVisible();
});
