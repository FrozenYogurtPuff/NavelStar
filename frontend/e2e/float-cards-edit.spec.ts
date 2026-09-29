import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startGatedWorld, startSampleWorld, type World } from "./lib/world";

/**
 * 浮窗卡上改正文（F3′），在真浏览器里走一遍：
 *
 * 1. 主界面第 5 章打字、浮窗开第 4 章打字：两边都点得进去、打得进字（外壳的 `keepFocus` 放行可编辑区），两边的字各存进各自那一章
 *    （重读 `GET /api/work` 核），主界面的光标不丢；浮窗另开一个标签页开第 5 章 → 只读镜像，主界面接着打字，镜像跟着变、主界面的
 *    光标还在（镜像重铺时不清主界面的选区）。
 * 2. 浮窗里改计划节点正文（textarea）→ 「在主界面打开 ↗」切到故事计划页，节点详情里就是新字。
 * 3. live 正画着 diff：浮窗卡上的正文一律只读，顶上一行说为什么。
 *
 * jsdom 那一份（`src/variants/float-cards-edit.test.tsx`）问得到写进的是不是 session、只读的格子有没有长出控件、两个浮窗谁在写、⌘Z
 * 撤到哪一章；问不到**真排版、真焦点下点不点得进去、光标丢不丢**，那是这里的事。
 *
 * **只听不拦**：一个请求都不改，存没存住靠重读 `/api/work`。截图放 `.tmp/cards-f3/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/cards-f3");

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
const frame = (page: Page, windowId: string) => page.locator(`[data-float-window="${windowId}"]`);
const allFrames = (page: Page) => page.locator("[data-float-window]");
const mainEditor = (page: Page) => page.getByRole("textbox", { name: "章节正文" });

async function openList(page: Page) {
  await page.mouse.move(720, 120);
  await expect(list(page)).toBeHidden();
  await launcher(page).hover();
  await expect(list(page)).toBeVisible();
}

async function openWrite(page: Page, base: string) {
  await page.goto(base);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(mainEditor(page)).toBeVisible();
}

/** 新建一个浮窗，挪到 `at`、拉到 `size` 那么大（默认 1/5 × 1/5 只够一个标题）。 */
async function bigWindow(page: Page, at: { x: number; y: number }, size = { width: 440, height: 560 }): Promise<Locator> {
  const before = await allFrames(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-float-window")));
  await openList(page);
  await list(page).getByRole("button", { name: /新建窗口/ }).click();
  await expect(allFrames(page)).toHaveCount(before.length + 1);
  const after = await allFrames(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-float-window")));
  const win = frame(page, after.find((one) => !before.includes(one))!);
  const blank = await box(win.locator("[data-float-drag]"));
  const origin = await box(win);
  await drag(page, center(blank), { x: center(blank).x + (at.x - origin.x), y: center(blank).y + (at.y - origin.y) });
  const corner = await box(win.locator('[data-float-resize="bottom-right"]'));
  await drag(page, center(corner), { x: at.x + size.width, y: at.y + size.height });
  return win;
}

/** 从目录开一张卡。窗口窄（< 520），目录是盖在卡上的抽屉，开了卡它自己收起。 */
async function openFromDirectory(win: Locator, key: string) {
  if ((await win.locator("[data-float-sidebar]").count()) === 0) await win.getByRole("button", { name: "目录" }).click();
  const row = win.locator(`[data-float-sidebar] button[data-row-id="${key}"]`);
  if ((await row.count()) === 0) await win.locator(`[data-float-sidebar] [data-row-id="group:${key.split(":")[0]}"]`).click();
  await row.click();
  await expect(win.locator("[data-float-sidebar]")).toHaveCount(0);
}

/** 主界面换到这一章（左边章树那一行）。 */
async function goToChapter(page: Page, title: string) {
  await page.locator("[data-tree-row]").filter({ hasText: title }).locator("button").first().click();
}

/**
 * 点进主界面正文、光标放到最后。点左上角那一处（浮窗摆在右边，正文中间那一块可能被它盖着）；再把光标挪到末尾——`End` 只到这一行的末尾。
 */
async function clickMainToEnd(page: Page) {
  await mainEditor(page).click({ position: { x: 24, y: 24 } });
  await caretToEnd(mainEditor(page));
}

/** 光标挪到这一块的最后（contentEditable 按选区挪，textarea 按 `setSelectionRange`）。 */
async function caretToEnd(target: Locator) {
  await target.evaluate((node) => {
    if (node instanceof HTMLTextAreaElement) {
      node.setSelectionRange(node.value.length, node.value.length);
      return;
    }
    const range = document.createRange();
    range.selectNodeContents(node);
    range.collapse(false);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
}

/** 此刻有焦点的是哪一块（按可访问名）。 */
const focusedName = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null);

/** 选区的落点在不在主界面那块正文里。 */
const caretInMain = (page: Page) =>
  page.evaluate(() => {
    const main = document.querySelector('[role="textbox"][aria-label="章节正文"]');
    const selection = window.getSelection();
    return main !== null && selection !== null && selection.rangeCount > 0 && main.contains(selection.anchorNode);
  });

type SavedWork = { chapters: { id: string; text: string }[]; nodes: { id: string; body: string }[] };

async function savedWork(page: Page, base: string): Promise<SavedWork> {
  const response = await page.request.get(`${base}/api/work`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as SavedWork;
}

test("主界面写第 5 章、浮窗写第 4 章：两边都打得进字、各存各的、主界面光标不丢；浮窗开第 5 章是只读镜像、跟着主界面变", async ({
  page,
}) => {
  await openWrite(page, world.baseURL);
  await goToChapter(page, "火班");
  await expect(mainEditor(page)).toHaveText("");

  const win = await bigWindow(page, { x: 760, y: 60 });
  await openFromDirectory(win, "chapter:c4");
  const floatEditor = win.getByRole("textbox", { name: "浮窗正文 · 第4章 南市" });
  await expect(floatEditor).toHaveAttribute("contenteditable", "true");

  // —— 主界面第 5 章：点进去打字。浮窗开着第 4 章，一个字一个字都落在主界面、光标一直在主界面。——
  await clickMainToEnd(page);
  await page.keyboard.type("主界面第五章的第一句。");
  await expect(mainEditor(page)).toHaveText("主界面第五章的第一句。");
  expect(await focusedName(page)).toBe("章节正文");
  expect(await caretInMain(page)).toBe(true);

  // —— 浮窗第 4 章：点得进去（外壳不再吃掉这一下）、打得进字；主界面那一章一个字不动。——
  await floatEditor.click();
  expect(await focusedName(page)).toBe("浮窗正文 · 第4章 南市");
  await page.keyboard.type("浮窗里第四章的第一句。");
  await expect(floatEditor).toHaveText("浮窗里第四章的第一句。");
  await expect(mainEditor(page)).toHaveText("主界面第五章的第一句。");
  await win.screenshot({ path: resolve(SHOTS, "1-float-writes-chapter.png") });

  // —— 回主界面接着写：光标落回主界面、字接在后面。——
  await clickMainToEnd(page);
  await page.keyboard.type("第二句。");
  await expect(mainEditor(page)).toHaveText("主界面第五章的第一句。第二句。");
  await expect(floatEditor).toHaveText("浮窗里第四章的第一句。");

  // —— 浮窗另开一个标签页开第 5 章（主界面正在写的那一章）：只读镜像，顶上一行说明。——
  await win.getByRole("button", { name: "新标签页", exact: true }).click();
  await openFromDirectory(win, "chapter:c5");
  const mirror = win.getByRole("textbox", { name: "浮窗正文 · 第5章 火班" });
  await expect(mirror).toHaveAttribute("contenteditable", "false");
  await expect(win.locator('[data-card-lock="main"]')).toHaveText("这一章正在正文里写，这里只看。");
  await expect(mirror).toHaveText("主界面第五章的第一句。第二句。");

  // 主界面接着打：每一个字都落在主界面（镜像重铺时不清主界面的光标），镜像跟着变。
  await clickMainToEnd(page);
  await page.keyboard.type("第三句，一个字一个字地打。");
  await expect(mainEditor(page)).toHaveText("主界面第五章的第一句。第二句。第三句，一个字一个字地打。");
  await expect(mirror).toHaveText("主界面第五章的第一句。第二句。第三句，一个字一个字地打。");
  expect(await focusedName(page)).toBe("章节正文");
  expect(await caretInMain(page)).toBe(true);
  // 镜像点不进去写：点它一下再打字，字不进镜像。
  await mirror.click();
  await page.keyboard.type("不该进去");
  await expect(mirror).toHaveText("主界面第五章的第一句。第二句。第三句，一个字一个字地打。");
  await win.screenshot({ path: resolve(SHOTS, "2-mirror-of-main-chapter.png") });

  // —— 存进了各自那一章（重读后端）。——
  await expect
    .poll(async () => {
      const saved = await savedWork(page, world.baseURL);
      return [saved.chapters.find((one) => one.id === "c4")?.text, saved.chapters.find((one) => one.id === "c5")?.text];
    })
    .toEqual(["浮窗里第四章的第一句。", "主界面第五章的第一句。第二句。第三句，一个字一个字地打。"]);
});

test("浮窗里改计划节点正文（textarea 点得进去、打得进字）→ 在主界面打开 ↗，故事计划页的节点详情里就是新字", async ({ page }) => {
  await openWrite(page, world.baseURL);
  const win = await bigWindow(page, { x: 300, y: 60 });
  await openFromDirectory(win, "planNode:n8");
  const body = win.getByRole("textbox", { name: "浮窗 · 计划节点 · 正文" });
  await expect(body).toHaveValue("同一手法要用五次，读者第五次才该看懂。");
  await body.click();
  expect(await focusedName(page)).toBe("浮窗 · 计划节点 · 正文");
  await caretToEnd(body);
  await page.keyboard.type("第三次要换一个见证人。");
  await expect(body).toHaveValue("同一手法要用五次，读者第五次才该看懂。第三次要换一个见证人。");
  // 其余的格子（标题、时间）仍是字，不是框。
  await expect(win.locator('[data-float-body] [data-card] :is(textarea, input, [contenteditable="true"])')).toHaveCount(1);
  await win.screenshot({ path: resolve(SHOTS, "3-float-edits-node-body.png") });

  await win.getByRole("button", { name: "在主界面打开" }).click();
  await expect(page.getByRole("textbox", { name: "节点正文" })).toHaveValue(
    "同一手法要用五次，读者第五次才该看懂。第三次要换一个见证人。",
  );
  await expect
    .poll(async () => (await savedWork(page, world.baseURL)).nodes.find((one) => one.id === "n8")?.body)
    .toBe("同一手法要用五次，读者第五次才该看懂。第三次要换一个见证人。");
});

test("live 正画着 diff：浮窗卡上的正文一律只读，顶上一行说为什么", async ({ page }) => {
  test.setTimeout(120_000);
  const lit = await startGatedWorld();
  try {
    await openWrite(page, lit.baseURL);
    const win = await bigWindow(page, { x: 300, y: 60 });
    await openFromDirectory(win, "planNode:n8");
      const body = win.getByRole("textbox", { name: "浮窗 · 计划节点 · 正文" });
    await expect(body).not.toHaveAttribute("readonly", /.*/);

    const composer = page.getByRole("textbox", { name: "对这一章说点什么" });
    await composer.fill("请分两步处理这一段");
    await page.getByRole("button", { name: "发送" }).click();
    await lit.waitForGate!();
    lit.releaseGate!();
    await expect(page.locator("[data-live-capsule]")).toBeVisible({ timeout: 30_000 });
    // 这一条提议落在世界观页（浮窗那一层只挂在创作页，跟着卸掉）；回创作页，live 还开着、diff 还画着。
    await page.getByRole("button", { name: "创作", exact: true }).click();
    await expect(page.locator("[data-live-capsule]")).toBeVisible();

    await expect(win.locator('[data-card-lock="live"]')).toHaveText("live mode 正在正文上画改动，浮窗里先只看。");
    await expect(body).toHaveAttribute("readonly", "");
    await body.click();
    await page.keyboard.type("不该写进去");
    await expect(body).toHaveValue("同一手法要用五次，读者第五次才该看懂。");
    await win.screenshot({ path: resolve(SHOTS, "4-live-locked.png") });
  } finally {
    await lit.dispose();
  }
});
