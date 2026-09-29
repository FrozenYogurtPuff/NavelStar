import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startGatedWorld, type World } from "./lib/world";

/**
 * 上下文补齐浮窗能开的每一类（作者 09-30：「笔记可以被当作上下文的一部分……侧边协作栏的上下文 section 中应该能显示并调整笔记选取……
 * 如果现在有什么内容浮窗能够显示但是上下文中不支持（比如笔记），那么尽快添加相关类型在上下文中的支持」），真浏览器里走一遍：
 *
 * 1. 右侧「上下文」：「计划」底下多了「＋ 添加故事线」「＋ 添加时间点」，「关联正文」底下多了「＋ 添加节拍」，新的一段「笔记」底下
 *    「＋ 添加笔记」；
 * 2. 从「＋ 添加笔记」挑一张、从「＋ 添加时间点」挑「青绫抵司」→ 各在自己那一段（笔记在「笔记」、时间点在「计划」），📌、× 都有；
 * 3. 发一句：请求体（`POST /api/agent/chat` 的 `forwardedProps.contextText`）里有【笔记】和那张笔记的全文、有那个时间点那一条；
 * 4. 同一张笔记再开在浮窗里 → 面板上还是一行，多「浮窗」小签（📌、× 照旧）；另一张只开在浮窗里 → 在「笔记」段、没有 ×。
 *
 * **只听不拦**：`page.waitForRequest` 读请求体，同 `float-context.spec.ts`。样例书里没有笔记：开页之前用真的写入端点建两张。
 * 手动加的那几行是前端的状态（不存盘），所以浮窗在页面上点出来，中途不刷新。
 *
 * 截图放 `.tmp/context-kinds/`：「＋ 添加」里新的几组（面板上那几颗按钮、四个选择框）、面板的「笔记」段（手动加的一张；再加上浮窗开着的）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/context-kinds");

let world: World;

test.beforeAll(async () => {
  world = await startGatedWorld();
  await mkdir(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

/** 两张笔记（id 是 ULID，后端只认这个）。后写的那张修改时间晚，目录里排在前面。 */
const HAND = { id: "01K6B0000000000000000000N1", body: "巡夜用鼓还是用铃？\n查过两本书，都说是鼓。" };
const FLOAT_ONLY = { id: "01K6B0000000000000000000N2", body: "程录事知道多少\n北衙库房、三年前、一批。" };

async function seedNotes(page: Page) {
  for (const note of [HAND, FLOAT_ONLY]) {
    const response = await page.request.post(`${world.baseURL}/api/notes`, { data: note });
    expect(response.ok()).toBe(true);
  }
}

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const contextCard = (page: Page) => page.getByRole("region", { name: "上下文" });
const sectionOf = (page: Page, title: string) => contextCard(page).getByRole("region", { name: title, exact: true });
const rowOf = (page: Page, id: string): Locator => contextCard(page).locator(`[data-context-entry="${id}"]`);

/** 进到正在说的那一条（「上下文」卡只挂在那里）：还没有对话时点目录抬头上那颗「＋ 新对话」。同 `float-context.spec.ts`。 */
async function openContextCard(page: Page) {
  if (!(await contextCard(page).isVisible())) {
    const current = sidebar(page).locator('[data-collab-scroll="index"] button[aria-current="true"]');
    if ((await current.count()) > 0) await current.first().click();
    else await sidebar(page).getByRole("button", { name: /新对话/ }).filter({ visible: true }).first().click();
  }
  await expect(contextCard(page)).toBeVisible();
  const toggle = contextCard(page).getByRole("button", { name: /^上下文/ });
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

async function send(page: Page, text: string): Promise<string> {
  const request = page.waitForRequest((item) => item.url().includes("/api/agent/chat") && item.method() === "POST");
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(text);
  await page.getByRole("button", { name: "发送" }).click();
  const body = JSON.parse((await request).postData() ?? "{}") as { forwardedProps?: { contextText?: string } };
  return body.forwardedProps?.contextText ?? "";
}

/** 发出去的字里，一个小标题底下到下一个小标题之前的那一段。 */
function blockAfter(sent: string, heading: string): string {
  const from = sent.indexOf(heading);
  expect(from, `发出去的字里没有「${heading}」`).toBeGreaterThanOrEqual(0);
  const next = sent.indexOf("\n【", from + heading.length);
  return next < 0 ? sent.slice(from) : sent.slice(from, next);
}

/**
 * 框整个在屏幕里、不被右栏裁：从前「＋ 添加…」那几把直接画在右栏里，520px 的框左边被栏裁掉一截、右边伸出屏幕（09-30 量的）。标题那一行
 * 要整个看得见——左边被裁的时候它只剩「加计划节点」。
 */
async function expectInsideViewport(page: Page, dialog: Locator) {
  const box = await dialog.boundingBox();
  const view = page.viewportSize()!;
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(view.width);
  const title = await dialog.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    // 框左上角往里一点那个点上，最上面那一层是不是框自己（被右栏裁掉的话，那一点上是别的东西）。
    const hit = document.elementFromPoint(rect.left + 8, rect.top + 8);
    return hit !== null && node.contains(hit);
  });
  expect(title).toBe(true);
}

/** 新建一个浮窗、在它那一页从目录里开这张笔记，再把窗口收起来（最小化的窗口也算进上下文），不挡右边的面板。 */
async function openNoteInFloat(page: Page, noteId: string) {
  await page.mouse.move(720, 120);
  await page.getByRole("button", { name: "浮窗", exact: true }).hover();
  const list = page.locator("[data-float-list]");
  await expect(list).toBeVisible();
  await list.getByRole("button", { name: /新建窗口/ }).click();
  const win = page.locator("[data-float-window]").last();
  await expect(win).toBeVisible();
  const directory = win.locator("[data-float-sidebar]");
  if ((await directory.count()) === 0) await win.getByRole("button", { name: "目录" }).click();
  const row = directory.locator(`button[data-row-id="note:${noteId}"]`);
  if ((await row.count()) === 0) await directory.locator('[data-row-id="group:note"]').click();
  await row.click();
  await expect(win.locator(`[data-float-body] [data-card="note:${noteId}"]`)).toBeVisible();
  await win.getByRole("button", { name: "最小化", exact: true }).click();
  await expect(win).toBeHidden();
}

test("上下文：「＋ 添加」挑一张笔记和一个时间点，各在自己那一段；发一句带【笔记】全文和那个时间点；同一张笔记再开在浮窗里还是一行、多「浮窗」；只开在浮窗里的在「笔记」段、没有 ×", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await seedNotes(page);
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await openContextCard(page);

  // —— 新的几颗「＋ 添加」：计划底下故事线、时间点，关联正文底下节拍，笔记那一段底下笔记。笔记那一段一开始是空的（不自动带）。——
  for (const [section, buttons] of [
    ["计划", ["＋ 添加计划节点", "＋ 添加大纲", "＋ 添加故事线", "＋ 添加时间点"]],
    ["关联正文", ["＋ 添加正文", "＋ 添加节拍"]],
    ["笔记", ["＋ 添加笔记"]],
  ] as const) {
    for (const name of buttons) await expect(sectionOf(page, section).getByRole("button", { name, exact: true })).toBeVisible();
  }
  await expect(sectionOf(page, "笔记").locator("[data-context-entry]")).toHaveCount(0);
  await expect(sectionOf(page, "笔记")).toContainText("这一区暂时没有内容");
  await sectionOf(page, "计划").screenshot({ path: resolve(SHOTS, "1a-plan-add-buttons.png"), animations: "disabled" });
  await sectionOf(page, "关联正文").screenshot({ path: resolve(SHOTS, "1b-text-add-buttons.png"), animations: "disabled" });
  await sectionOf(page, "笔记").screenshot({ path: resolve(SHOTS, "1c-note-section-empty.png"), animations: "disabled" });

  // —— 四个新的选择框：节拍（卷 → 章 → 节拍）、故事线、时间点（文件夹也能挑）、笔记（按最后修改时间）。——
  for (const [button, dialog, shot] of [
    ["＋ 添加节拍", "添加节拍", "2a-picker-beats.png"],
    ["＋ 添加故事线", "添加故事线", "2b-picker-lines.png"],
    ["＋ 添加时间点", "添加时间点或时间段", "2c-picker-time.png"],
  ] as const) {
    await contextCard(page).getByRole("button", { name: button, exact: true }).click();
    const picker = page.getByRole("dialog", { name: dialog });
    await expect(picker).toBeVisible();
    await expectInsideViewport(page, picker);
    await picker.screenshot({ path: resolve(SHOTS, shot), animations: "disabled" });
    await page.keyboard.press("Escape");
    await expect(picker).toBeHidden();
  }

  // —— 挑一张笔记：「笔记」段一行，📌、× 都有。——
  await contextCard(page).getByRole("button", { name: "＋ 添加笔记", exact: true }).click();
  const notePicker = page.getByRole("dialog", { name: "添加笔记" });
  await expect(notePicker.getByRole("button", { name: "选择 程录事知道多少" })).toBeVisible();
  await expectInsideViewport(page, notePicker);
  await notePicker.screenshot({ path: resolve(SHOTS, "2d-picker-notes.png"), animations: "disabled" });
  await notePicker.getByRole("button", { name: "选择 巡夜用鼓还是用铃？" }).click();
  const hand = rowOf(page, `note:${HAND.id}`);
  await expect(sectionOf(page, "笔记").locator(`[data-context-entry="note:${HAND.id}"]`)).toBeVisible();
  await expect(hand.getByLabel("手动添加")).toBeVisible();
  await expect(hand.getByRole("button", { name: "移除 巡夜用鼓还是用铃？" })).toBeVisible();
  await expect(hand.getByRole("checkbox")).toBeChecked();

  // —— 挑一个时间点：「计划」段一行「时间点 · 青绫抵司」。——
  await contextCard(page).getByRole("button", { name: "＋ 添加时间点", exact: true }).click();
  await page.getByRole("dialog", { name: "添加时间点或时间段" }).getByRole("button", { name: "选择 青绫抵司" }).click();
  const moment = sectionOf(page, "计划").locator('[data-context-entry^="time:"]');
  await expect(moment).toHaveCount(1);
  await expect(moment).toHaveAttribute("aria-label", "时间点 · 青绫抵司");
  const timeId = (await moment.getAttribute("data-context-entry"))!.slice("time:".length);
  await hand.scrollIntoViewIfNeeded();
  await sectionOf(page, "笔记").screenshot({ path: resolve(SHOTS, "3a-note-section-manual.png"), animations: "disabled" });

  // —— 发一句：【笔记】底下是那张笔记的全文；时间点那一条在。——
  const sent = await send(page, "这张笔记和这个时间点你看看。");
  expect(blockAfter(sent, "【笔记】")).toContain(`${HAND.id} · 巡夜用鼓还是用铃？\n${HAND.body}`);
  expect(sent).toContain(`${timeId} · 时间点 · 青绫抵司`);
  expect(sent.indexOf("【笔记】")).toBeGreaterThan(sent.indexOf("【这一段的安排"));

  // —— 同一张笔记再开在浮窗里：还是一行，多「浮窗」小签，📌、× 照旧；另一张只开在浮窗里：在「笔记」段、没有 ×、没有 📌。——
  await openNoteInFloat(page, HAND.id);
  await openNoteInFloat(page, FLOAT_ONLY.id);
  await openContextCard(page);
  await expect(contextCard(page).locator(`[data-context-entry="note:${HAND.id}"]`)).toHaveCount(1);
  await expect(hand.locator("[data-context-float]")).toContainText("来自浮窗");
  await expect(hand.getByLabel("手动添加")).toBeVisible();
  await expect(hand.getByRole("button", { name: "移除 巡夜用鼓还是用铃？" })).toBeVisible();
  const floated = sectionOf(page, "笔记").locator(`[data-context-entry="note:${FLOAT_ONLY.id}"]`);
  await expect(floated).toBeVisible();
  await expect(floated.locator("[data-context-float]")).toContainText("来自浮窗");
  await expect(floated.getByRole("button", { name: /^移除/ })).toHaveCount(0);
  await expect(floated.getByLabel("手动添加")).toHaveCount(0);
  await floated.scrollIntoViewIfNeeded();
  await sectionOf(page, "笔记").screenshot({ path: resolve(SHOTS, "3b-note-section-manual-and-float.png"), animations: "disabled" });
});
