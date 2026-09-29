import { mkdir } from "node:fs/promises";
import path, { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { floatLayoutKey } from "../src/floatLayout";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 浮窗里的卡（F1，只读），在真浏览器里走一遍：开一个浮窗 → 从空白标签页开第 3 章的章卡 → 点「节拍」链到「未拆的信」那一拍 →
 * 「被链到」里有那一章 → ← 回到章卡 → 刷新之后（布局 v2）标签页还记得是这张卡。
 *
 * jsdom 那一份（`src/variants/float-cards.test.tsx`）问得到每一类画了哪几格、链接对不对称；问不到**真排版下这一串点得通不通**
 * （卡片区里的按钮点下去是不是被浮窗外壳的「不挪焦点」吃掉、链接是不是在小窗里够得着）。
 *
 * **只听不拦**：`page.on("request")` 记下这一路上发往 `/api` 的写请求（不是 GET 的）——F1 一格都不写，一个都不该有。
 *
 * 截图放 `.tmp/cards-f1/`：章卡、节拍卡、设定卡（带版本轴）、时间点卡（「被链到」很多的那种）、卡被删了的占位。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/cards-f1");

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

async function openList(page: Page) {
  await page.mouse.move(720, 120);
  await expect(list(page)).toBeHidden();
  await launcher(page).hover();
  await expect(list(page)).toBeVisible();
}

async function openWrite(page: Page) {
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
}

/** 新建一个浮窗，挪到左上、拉大到放得下一张卡（默认 1/5 × 1/5 只够一个标题）。 */
async function bigWindow(page: Page, at: { x: number; y: number }): Promise<string> {
  const before = await allFrames(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-float-window")));
  await openList(page);
  await list(page).getByRole("button", { name: /新建窗口/ }).click();
  await expect(allFrames(page)).toHaveCount(before.length + 1);
  const after = await allFrames(page).evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-float-window")));
  const id = after.find((one) => !before.includes(one))!;
  const win = frame(page, id);
  const blank = await box(win.locator("[data-float-drag]"));
  const origin = await box(win);
  await drag(page, center(blank), { x: center(blank).x + (at.x - origin.x), y: center(blank).y + (at.y - origin.y) });
  const corner = await box(win.locator('[data-float-resize="bottom-right"]'));
  await drag(page, center(corner), { x: at.x + 440, y: at.y + 640 });
  const sized = await box(win);
  expect(Math.round(sized.width)).toBeGreaterThanOrEqual(430);
  expect(Math.round(sized.height)).toBeGreaterThanOrEqual(620);
  return id;
}

/**
 * 从目录侧栏开一张卡（F2 起；F1 那一版是空白标签页里的临时清单）：侧栏收着先点 ☰，那一组折着先摊开组头，再点那一行（本页打开）。
 */
async function openFromDirectory(win: Locator, key: string) {
  if ((await win.locator("[data-float-sidebar]").count()) === 0) await win.getByRole("button", { name: "目录" }).click();
  const row = win.locator(`[data-float-sidebar] button[data-row-id="${key}"]`);
  if ((await row.count()) === 0) await win.locator(`[data-float-sidebar] [data-row-id="group:${key.split(":")[0]}"]`).click();
  await row.click();
}

test("浮窗卡片：开章卡 → 点「节拍」到节拍卡 → 被链到里有那一章 → ← 回到章卡；刷新之后标签页还是那张卡；一个写请求都没有", async ({
  page,
}) => {
  await openWrite(page);
  await page.waitForLoadState("networkidle");
  const writes: string[] = [];
  page.on("request", (request) => {
    if (!new URL(request.url()).pathname.startsWith("/api/")) return;
    if (request.method() !== "GET") writes.push(`${request.method()} ${request.url()}`);
  });

  const id = await bigWindow(page, { x: 300, y: 60 });
  const win = frame(page, id);
  const cardIn = (key: string) => win.locator(`[data-float-body] [data-card="${key}"]`);

  // —— 空白标签页：目录侧栏开着（F2；F1 那一版是临时清单）。从目录点「第3章 青绫纸」就在这个标签页里打开章卡。——
  await expect(win.locator("[data-float-blank]")).toBeVisible();
  await expect(win.locator("[data-float-sidebar]")).toBeVisible();
  await expect(win.getByRole("button", { name: "后退" })).toBeDisabled();
  await openFromDirectory(win, "chapter:c3");
  await expect(cardIn("chapter:c3")).toBeVisible();
  await expect(win.getByRole("tab")).toHaveText(["第3章 青绫纸"]);
  // 只有一个标签页、窗口有地方：标签页是整 150px，卡名不被截成一两个字（外壳那一版量下来永远停在最窄的 64px）。
  expect(Math.round((await box(win.locator("[data-float-tab]"))).width)).toBe(150);
  await expect(cardIn("chapter:c3").locator('[data-field="where"]')).toContainText("卷一 · 青绫 · 第 3 章");
  await expect(cardIn("chapter:c3").locator("[data-card-manuscript]")).toContainText("雨落到第三更才停");
  await win.screenshot({ path: resolve(SHOTS, "1-chapter.png") });

  // —— 点「链到 · 节拍」里的「未拆的信」：同一个标签页换成节拍卡；被链到里有第 3 章。——
  const beatChip = win.locator('[data-card-links="out"] [data-link-group="节拍"] [data-card-link="beat:b5"]');
  await beatChip.scrollIntoViewIfNeeded();
  await beatChip.click();
  await expect(cardIn("beat:b5")).toBeVisible();
  await expect(win.getByRole("tab")).toHaveText(["未拆的信"]);
  const backToChapter = win.locator('[data-card-links="in"] [data-link-group="节拍"] [data-card-link="chapter:c3"]');
  await expect(backToChapter).toBeVisible();
  await expect(backToChapter).toContainText("第3章 青绫纸");
  await win.screenshot({ path: resolve(SHOTS, "2-beat.png") });

  // —— ←：回到章卡。——
  await win.getByRole("button", { name: "后退" }).click();
  await expect(cardIn("chapter:c3")).toBeVisible();
  await expect(win.getByRole("tab")).toHaveText(["第3章 青绫纸"]);

  // 这一路一个写请求都没有；布局存在这本书自己那一格里，记着这张卡。
  await page.waitForTimeout(300);
  expect(writes).toEqual([]);
  const key = floatLayoutKey(path.basename(world.packagePath));
  const saved = await page.evaluate((one) => JSON.parse(window.localStorage.getItem(one) ?? "null"), key);
  expect(saved.windows[0].tabs[0]).toMatchObject({ card: { kind: "chapter", id: "c3" }, title: "第3章 青绫纸" });

  // —— 刷新：窗口在列表里（最小化）；点开，标签页还是第 3 章那张卡。——
  await page.reload();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  // 刷新后应用自己开页那几条（读设置、探模型的 `POST /agent/chat`）会晚到：等它们落定再重新记（同 `float-windows.spec.ts`）。
  await page.waitForLoadState("networkidle");
  writes.length = 0;
  await expect(win).toBeHidden();
  await openList(page);
  await expect(page.locator(`[data-float-row="${id}"] [data-float-row-title]`)).toHaveText("第3章 青绫纸");
  await page.locator(`[data-float-row="${id}"] [data-float-row-main]`).click();
  await expect(win).toBeVisible();
  await expect(cardIn("chapter:c3")).toBeVisible();
  await expect(win.getByRole("tab")).toHaveText(["第3章 青绫纸"]);
  // ← 不存盘：刷新之后是灰的。
  await expect(win.getByRole("button", { name: "后退" })).toBeDisabled();
  expect(writes).toEqual([]);
});

test("截图：设定卡（带卡自己的版本轴）、时间点卡（被链到很多）、卡被删了的占位", async ({ page }) => {
  await openWrite(page);
  const id = await bigWindow(page, { x: 300, y: 60 });
  const win = frame(page, id);

  // 换卡从头看起：章卡滚到底，点最下面「被链到」里的一个计划节点——新那张卡的滚动位置是 0、标题在眼前，不停在章卡滚到的地方。
  const scroller = win.locator("[data-float-card-scroll]");
  await openFromDirectory(win, "chapter:c3");
  const planChip = win.locator('[data-card-links="in"] [data-link-group="对应正文"] [data-card-link="planNode:n3"]');
  await planChip.scrollIntoViewIfNeeded();
  expect(await scroller.evaluate((node) => node.scrollTop)).toBeGreaterThan(200);
  await planChip.click();
  const planCard = win.locator('[data-float-body] [data-card="planNode:n3"]');
  await expect(planCard).toBeVisible();
  expect(await scroller.evaluate((node) => node.scrollTop)).toBe(0);
  await expect(planCard.locator('[data-field="title"]')).toBeInViewport();

  // 设定卡「沈砚」：此刻停在第 1 章（入司夜），描述是那一刻的；版本轴在卡里。
  await openFromDirectory(win, "concept:k1");
  const concept = win.locator('[data-float-body] [data-card="concept:k1"]');
  await expect(concept).toBeVisible();
  await expect(concept.locator('[data-field="title"]')).toBeInViewport();
  await expect(concept.getByRole("group", { name: "版本轴" })).toBeVisible();
  await win.screenshot({ path: resolve(SHOTS, "3-concept-rail.png") });

  // 时间点「青绫抵司」：哪一章、哪几个节点、谁登场、谁在这一刻有变化。
  await openFromDirectory(win, "timeNode:t3");
  const moment = win.locator('[data-float-body] [data-card="timeNode:t3"]');
  await expect(moment).toBeVisible();
  const incoming = moment.locator('[data-card-links="in"]');
  await incoming.scrollIntoViewIfNeeded();
  await expect(incoming.locator('[data-link-group="故事时间"] [data-card-link="chapter:c3"]')).toBeVisible();
  await expect(incoming.locator('[data-link-group="登场"] [data-card-link="concept:k5"]')).toBeVisible();
  await expect(incoming.locator('[data-link-group="描述有更新"] [data-card-link]')).toHaveCount(3);
  await win.screenshot({ path: resolve(SHOTS, "4-timepoint-backlinks.png") });

  // 卡被删了：这本书的布局里记着一张已经不在的资料卡（像是作者在资料页删了它）。刷新之后标签页还在，就地说一声。
  const key = floatLayoutKey(path.basename(world.packagePath));
  await page.evaluate(
    ([one, windowId]) => {
      const stored = JSON.parse(window.localStorage.getItem(one)!);
      const target = stored.windows.find((win: { id: string }) => win.id === windowId);
      target.tabs[0] = { ...target.tabs[0], card: { kind: "material", id: "早就删了的" }, title: "北衙旧档抄本" };
      window.localStorage.setItem(one, JSON.stringify(stored));
    },
    [key, id] as const,
  );
  await page.reload();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await openList(page);
  await page.locator(`[data-float-row="${id}"] [data-float-row-main]`).click();
  await expect(win.locator("[data-card-gone]")).toContainText("这张卡已经不在了（原来是「北衙旧档抄本」）");
  await expect(win.getByRole("tab")).toHaveText(["北衙旧档抄本"]);
  await expect(win.locator("[data-float-tab][data-gone]")).toHaveCount(1);
  await win.screenshot({ path: resolve(SHOTS, "5-gone.png") });
});
