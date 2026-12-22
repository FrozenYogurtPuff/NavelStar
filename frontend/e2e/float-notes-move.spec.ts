import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { openFloatList } from "./lib/floatList";
import { railItem } from "./lib/nav";

/**
 * 浮窗目录里笔记 / 文件夹的「移到…」（不用拖的挪法：触控板不好拖、键盘挪不了），删笔记的页面确认框，真浏览器里走一遍：
 *
 * 笔记行悬停出来的「···」（移到… / 删除）→ **只用键盘**：Tab 到「···」、回车开下拉、方向键 + 回车选「移到…」、选择框里方向键 + 回车
 * 挑「人物」→ `PUT /notes/{id}/location` 带那个文件夹、存住了、修改时间没动，焦点没掉到页首 → 文件夹「人物」的「···」→ 移到…：它自己和它
 * 里面的「配角」灰掉；选「现在在这里」那一层不发请求；选「灵感」挪进去 → 笔记行「···」→ 删除：页面上的框、焦点在「取消」、Tab /
 * Shift+Tab 圈在框里、Esc 不删；卡上
 * 「删除这张笔记」同一个框，确认 → 标签页变占位、后端没了。浏览器自带的 confirm 一次都没弹。
 *
 * jsdom 那一份（`src/variants/float-note-folders.test.tsx`）按不出真的 Tab：焦点从笔记行走到那颗悬停才出来的「···」、下拉和选择框里
 * 真的按键，只有这里走得到。
 *
 * **只听不拦**：一个请求都不改；开页之前用真的写入端点建三个文件夹、两张笔记；挪了几次靠听请求（`page.on("request")`）和重读
 * `/api/work`。截图放 `.tmp/notes-move/`：笔记行的「···」下拉、挪文件夹时的选择框（它自己和它里面的灰掉）、删笔记的页面确认框。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/notes-move");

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

const sidebar = (w: Locator) => w.locator("[data-float-sidebar]");
const row = (w: Locator, id: string) => sidebar(w).locator(`button[data-row-id="${id}"]`);

/** 书里的三个文件夹（人物 › 配角；灵感）、两张笔记（「青绫纸的来路」在最外层，「程录事」在「人物」里）。id 是 ULID 的样子。 */
const FA = "01K6B00000000000000000FA01";
const FB = "01K6B00000000000000000FB01";
const FC = "01K6B00000000000000000FC01";
const NA = "01K6B00000000000000000NA01";
const NB = "01K6B00000000000000000NB01";

async function seed(page: Page) {
  for (const folder of [
    { id: FA, title: "人物", parentId: null },
    { id: FB, title: "配角", parentId: FA },
    { id: FC, title: "灵感", parentId: null },
  ]) {
    const response = await page.request.post(`${world.baseURL}/api/note-folders`, { data: folder });
    expect(response.ok()).toBe(true);
  }
  for (const note of [
    { id: NA, body: "青绫纸的来路\n北衙库房、三年前、一批。" },
    { id: NB, body: "程录事\n知道多少？", folderId: FA },
  ]) {
    const response = await page.request.post(`${world.baseURL}/api/notes`, { data: note });
    expect(response.ok()).toBe(true);
  }
}

type SavedWork = {
  notes: { id: string; folderId: string | null; updatedAt: string }[];
  noteFolders: { id: string; parentId: string | null; title: string }[];
};

async function saved(page: Page): Promise<SavedWork> {
  const response = await page.request.get(`${world.baseURL}/api/work`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as SavedWork;
}

test("「移到…」：键盘走完整条挪一张笔记；挪文件夹时它自己和它里面的灰掉、「现在在这里」不发请求；删笔记是页面上的框", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seed(page);
  const before = (await saved(page)).notes.find((one) => one.id === NA)!.updatedAt;

  // 听：挪了几次、删了几次（不拦）。
  const moves: string[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (["PUT", "DELETE"].includes(request.method()) && /^\/api\/note(s|-folders)\//.test(url.pathname)) {
      moves.push(`${request.method()} ${url.pathname.replace("/api", "")} ${request.postData() ?? ""}`.trim());
    }
  });
  const nativeDialogs: string[] = [];
  page.on("dialog", (dialog) => {
    nativeDialogs.push(dialog.message());
    void dialog.dismiss();
  });

  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();

  // —— 开一个宽窗口（≥ 520，目录贴左挤内容），摊开「笔记」那一组。——
  await (await openFloatList(page)).getByRole("button", { name: /新建窗口/ }).click();
  const w = page.locator("[data-float-window]").first();
  const blank = await box(w.locator("[data-float-drag]"));
  const origin = await box(w);
  await drag(page, center(blank), { x: center(blank).x + (300 - origin.x), y: center(blank).y + (70 - origin.y) });
  const corner = await box(w.locator('[data-float-resize="bottom-right"]'));
  await drag(page, center(corner), { x: 300 + 620, y: 70 + 560 });
  await expect(sidebar(w)).toHaveAttribute("data-float-sidebar", "push");
  await row(w, "group:note").click();
  await expect(row(w, `note:${NA}`)).toBeVisible();

  // —— 笔记行悬停出来的「···」：两项。——
  await row(w, `note:${NA}`).hover();
  const noteMore = sidebar(w).getByRole("button", { name: "「青绫纸的来路」的更多操作" });
  await expect(noteMore).toBeVisible();
  await noteMore.click();
  const noteMenu = sidebar(w).getByRole("menu", { name: "「青绫纸的来路」的更多操作" });
  await expect(noteMenu.getByRole("menuitem")).toHaveText(["移到…", "删除"]);
  await w.screenshot({ path: resolve(SHOTS, "1-note-row-menu.png"), animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(noteMenu).toHaveCount(0);
  await page.mouse.move(1300, 850);

  // —— 只用键盘：Tab 从那一行走到它的「···」→ 回车开下拉（焦点在「移到…」）→ ↓ ↑ → 回车 → 选择框（焦点在搜索框）→ ↓ ↓ 到「人物」→ 回车。——
  await row(w, `note:${NA}`).focus();
  await page.keyboard.press("Tab");
  await expect(noteMore).toBeFocused();
  // 键盘停在上面：看得见（悬停才出来的那一颗，`focus-within`）。
  await expect.poll(() => noteMore.evaluate((node) => getComputedStyle(node.parentElement!).opacity)).toBe("1");
  await page.keyboard.press("Enter");
  await expect(noteMenu.getByRole("menuitem", { name: "移到…" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(noteMenu.getByRole("menuitem", { name: "删除" })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(noteMenu.getByRole("menuitem", { name: "移到…" })).toBeFocused();
  await page.keyboard.press("Enter");
  const notePicker = page.getByRole("dialog", { name: "把笔记「青绫纸的来路」移到…" });
  await expect(notePicker).toBeVisible();
  await expect(notePicker.getByRole("textbox")).toBeFocused();
  // 最外层那一行标「现在在这里」。
  await expect(notePicker.getByRole("button", { name: "选择 笔记（最外层）" })).toContainText("现在在这里");
  await page.keyboard.press("ArrowDown");
  await expect(notePicker.getByRole("button", { name: "选择 笔记（最外层）" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(notePicker.getByRole("button", { name: "选择 人物" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(notePicker).toHaveCount(0);
  // 存住了：挪进了「人物」，修改时间没动。
  await expect.poll(async () => (await saved(page)).notes.find((one) => one.id === NA)?.folderId).toBe(FA);
  expect((await saved(page)).notes.find((one) => one.id === NA)!.updatedAt).toBe(before);
  // 前面那一道是测试进程自己问后端（page.request GET /work）：`page.on("request")` 的事件要从浏览器传回来，可能比它晚到，听到的那一份要 poll（r2 add-chapter-rename 那一类）。
  await expect.poll(() => moves).toEqual([`PUT /notes/${NA}/location {"folderId":"${FA}"}`]);
  // 那一行跟着进了折着的「人物」：焦点落在「人物」那一行上，没掉到页首。
  await expect(row(w, `note:${NA}`)).toHaveCount(0);
  await expect(row(w, `folder:note:${FA}`)).toBeFocused();

  // —— 文件夹「人物」→ 移到…：它自己和它里面的「配角」灰掉；最外层标「现在在这里」。——
  await row(w, `folder:note:${FA}`).hover();
  await sidebar(w).getByRole("button", { name: "「人物」的更多操作" }).click();
  await expect(sidebar(w).getByRole("menu").getByRole("menuitem")).toHaveText(["改名", "移到…", "删除"]);
  await sidebar(w).getByRole("menu").getByRole("menuitem", { name: "移到…" }).click();
  const folderPicker = page.getByRole("dialog", { name: "把文件夹「人物」移到…" });
  await expect(folderPicker).toBeVisible();
  await expect(folderPicker.getByRole("button", { name: "选择 人物 · 就是它" })).toBeDisabled();
  await expect(folderPicker.getByRole("button", { name: "选择 配角 · 在它里面" })).toBeDisabled();
  await expect(folderPicker.getByRole("button", { name: "选择 灵感" })).toBeEnabled();
  await expect(folderPicker.getByRole("button", { name: "选择 笔记（最外层）" })).toContainText("现在在这里");
  await page.mouse.move(1300, 850);
  await page.screenshot({ path: resolve(SHOTS, "2-move-folder-picker.png"), animations: "disabled" });
  // 选「现在在这里」那一层：框收起，不发请求（下面接着真挪一次：请求是按先后排队发的，那一次之前没有别的）。
  await folderPicker.getByRole("button", { name: "选择 笔记（最外层）" }).click();
  await expect(folderPicker).toHaveCount(0);
  await row(w, `folder:note:${FA}`).hover();
  await sidebar(w).getByRole("button", { name: "「人物」的更多操作" }).click();
  await sidebar(w).getByRole("menu").getByRole("menuitem", { name: "移到…" }).click();
  await folderPicker.getByRole("button", { name: "选择 灵感" }).click();
  await expect.poll(async () => (await saved(page)).noteFolders.find((one) => one.id === FA)?.parentId).toBe(FC);
  await expect.poll(() => moves).toEqual([
    `PUT /notes/${NA}/location {"folderId":"${FA}"}`,
    `PUT /note-folders/${FA}/location {"parentId":"${FC}"}`,
  ]);

  // —— 笔记行「···」→ 删除：页面上的框，焦点在「取消」，Esc 不删。——
  await row(w, `folder:note:${FC}`).click();
  await row(w, `folder:note:${FA}`).click();
  await expect(row(w, `note:${NB}`)).toBeVisible();
  await row(w, `note:${NB}`).hover();
  await sidebar(w).getByRole("button", { name: "「程录事」的更多操作" }).click();
  await sidebar(w).getByRole("menu").getByRole("menuitem", { name: "删除" }).click();
  const confirm = page.getByRole("alertdialog", { name: "删除笔记" });
  await expect(confirm).toContainText("删除笔记「程录事」？");
  await expect(confirm.getByRole("button", { name: "取消" })).toBeFocused();
  await page.mouse.move(1300, 850);
  await page.screenshot({ path: resolve(SHOTS, "3-delete-note-confirm.png"), animations: "disabled" });
  // Tab 圈在框里（真按键：浏览器自己走中间那一步，框只接管走到头那一下）——取消 → 删除 → 绕回取消；Shift+Tab 反过来。焦点一次都不出框。
  for (const [key, name] of [
    ["Tab", "删除"],
    ["Tab", "取消"],
    ["Shift+Tab", "删除"],
    ["Shift+Tab", "取消"],
  ] as const) {
    await page.keyboard.press(key);
    await expect(confirm.getByRole("button", { name, exact: true }), `${key} 之后`).toBeFocused();
  }
  await page.keyboard.press("Escape");
  await expect(confirm).toHaveCount(0);

  // —— 卡上「删除这张笔记」：同一个框；确认 → 标签页变占位、后端没了。——
  await row(w, `note:${NB}`).click();
  await expect(w.locator(`[data-float-body] [data-card="note:${NB}"]`)).toBeVisible();
  await w.getByRole("button", { name: "删除这张笔记" }).click();
  await expect(confirm).toContainText("删除笔记「程录事」？");
  await confirm.getByRole("button", { name: "删除" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(w.locator("[data-card-gone]")).toContainText("这张卡已经不在了（原来是「程录事」）");
  await expect.poll(async () => (await saved(page)).notes.map((one) => one.id)).toEqual([NA]);
  await expect.poll(() => moves.at(-1)).toBe(`DELETE /notes/${NB}`);
  expect(moves).toHaveLength(3);
  expect(nativeDialogs).toEqual([]);
});
