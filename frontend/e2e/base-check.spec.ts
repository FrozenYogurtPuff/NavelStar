import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Browser, type Locator, type Page, type Request, type Route } from "@playwright/test";
import { readChapterTextFromDisk } from "./lib/db";
import { openBookHistory, railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/*
 * 保存时检查内容有没有过时（BASECHECK，单子 orders/order-base-check.md；合同 contracts/base-check.json）。
 *
 * **两个浏览器环境**（Playwright 的两个 context），不是同一个浏览器里的两个标签页：同一个浏览器里同一本书只有先开的那一页能写，后开的那一页只能看
 * （作者 11-03 定 D-2，`bookLease.ts`）；两个 context 存储分开、各自拿得到那把锁，就是「两个浏览器 / 两台机器各开一个窗口」那种情形（CONTROL 11-25 定）。
 *
 * 写法：A 在章纲（或正文）里打字，**拦住那一笔保存**（`route` 只把它压住、回包前原样放给真后端，`route.continue()`，一个字不改——单子第 4 步要的那一下，
 * 同 adopt-on-backend 那几条）；B 改同一格存上；放行 A → 后端回 409 base_changed，A 上出那句话、A 的字还在、书里是 B 那一份；A 选〔保留我的修改〕
 * → 书里是 A 的；另一条选〔改用最新内容〕→ A 的屏幕上换成 B 的、书里还是 B 的。这几条都 `world.expectBaseChanged()`：守卫照它放过。
 */

const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
    try {
      await use(world);
    } finally {
      await world.dispose();
    }
  },
  baseURL: async ({ world }, use) => {
    await use(world.baseURL);
  },
});
test.use({ viewport: { width: 1440, height: 900 } });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/base-check");
const CHAPTER = "青绫纸";
const CHAPTER_ID = "c3";
const OUTLINE_BOX = `章纲 · 第3章 ${CHAPTER}`;
const KEEP_MINE = "保留我的修改";
const TAKE_LATEST = "改用最新内容";
const SENTENCE_TAIL = "在你编辑期间已被其他地方修改（可能是 AI，也可能是另一个窗口），你的修改还没有保存。";

const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const banner = (page: Page): Locator => page.locator("[data-conflicts]");

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

function readOutline(world: World, chapterId: string): string {
  const db = new DatabaseSync(join(world.packagePath, "work.sqlite3"), { readOnly: true, timeout: 5_000 });
  try {
    const row = db.prepare("SELECT outline FROM chapter WHERE id = ?").get(chapterId) as { outline: string } | undefined;
    if (row === undefined) throw new Error(`no chapter ${chapterId}`);
    return row.outline;
  } finally {
    db.close();
  }
}

/** 另开一个浏览器环境（存储分开：各自拿得到这本书那把锁）。 */
async function openWindow(browser: Browser, world: World): Promise<Page> {
  const context = await browser.newContext({ baseURL: world.baseURL, viewport: { width: 1440, height: 900 } });
  return context.newPage();
}

async function openChapter(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText(CHAPTER, { exact: true }).click();
  await expect(editor(page)).toBeVisible();
  await expect(editor(page)).toHaveAttribute("contenteditable", "true");
}

async function openOutline(page: Page): Promise<Locator> {
  await openChapter(page);
  await page.getByRole("button", { name: "大纲", exact: true }).click();
  const box = page.getByRole("textbox", { name: OUTLINE_BOX, exact: true });
  await expect(box).toBeVisible();
  return box;
}

async function appendTo(page: Page, box: Locator, words: string) {
  await box.click();
  await box.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(field.value.length, field.value.length));
  await page.keyboard.insertText(words);
  await box.blur();
}

async function typeAtEnd(page: Page, words: string) {
  await editor(page).click();
  await editor(page).evaluate((root) => {
    const range = document.createRange();
    range.selectNodeContents(root);
    range.collapse(false);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await page.keyboard.insertText(words);
}

/**
 * 把 `page` 发出的下一笔 `PUT {path}` 压住（回包前原样放给后端，一个字不改）。交回：等它真发出来的那一下、放行那一下（放行以后当场撤掉拦截，
 * 之后的请求一趟都不截）。
 */
async function holdNextPut(page: Page, path: string) {
  let held: Route | null = null;
  let seen: (request: Request) => void = () => {};
  const arrived = new Promise<Request>((resolve) => {
    seen = resolve;
  });
  await page.route(`**/api${path}`, async (route) => {
    if (route.request().method() !== "PUT" || held !== null) return route.continue();
    held = route;
    seen(route.request());
  });
  return {
    arrived,
    release: async () => {
      const route = held as Route | null;
      if (route === null) throw new Error("那一笔还没发出来");
      const answered = page.waitForResponse((response) => response.url().endsWith(`/api${path}`) && response.request().method() === "PUT");
      await route.continue();
      const response = await answered;
      await page.unrouteAll({ behavior: "ignoreErrors" });
      return response;
    },
  };
}

/** A 的章纲那一笔压在路上时，B 把同一格改了、存上。交回 A、B 两页和各自打进去的那一份。 */
async function collideOnOutline(browser: Browser, world: World) {
  world.expectBaseChanged();
  const original = readOutline(world, CHAPTER_ID);
  const a = await openWindow(browser, world);
  const b = await openWindow(browser, world);
  const boxA = await openOutline(a);
  const boxB = await openOutline(b);
  const held = await holdNextPut(a, `/chapters/${CHAPTER_ID}/outline`);
  await appendTo(a, boxA, "A 在这里补了一句。");
  const sent = await held.arrived;
  expect((sent.postDataJSON() as { base?: { text?: string } }).base?.text).toBe(original);
  await appendTo(b, boxB, "B 在另一个窗口改了这一句。");
  await expect.poll(() => readOutline(world, CHAPTER_ID), { timeout: 15_000 }).toBe(`${original}B 在另一个窗口改了这一句。`);
  const answered = await held.release();
  expect(answered.status()).toBe(409);
  expect(((await answered.json()) as { error?: string }).error).toBe("base_changed");
  return { a, b, boxA, boxB, original, mine: `${original}A 在这里补了一句。`, theirs: `${original}B 在另一个窗口改了这一句。` };
}

test("章纲：A 的那一笔在路上、B 在另一个浏览器改了同一格 → A 上出那句话、A 的字还在、书里是 B 的；没选之前接着打字也不存；〔保留我的修改〕→ 书里是 A 的", async ({ browser, world }) => {
  test.setTimeout(150_000);
  const { a, boxA, mine, theirs } = await collideOnOutline(browser, world);
  const sentence = `「第3章 ${CHAPTER}」的章纲${SENTENCE_TAIL}`;
  await expect(banner(a)).toContainText(sentence);
  await expect(a.locator(`[data-conflict-inline="chapterOutline:${CHAPTER_ID}"]`)).toContainText(sentence);
  await expect(boxA).toHaveValue(mine);
  expect(readOutline(world, CHAPTER_ID)).toBe(theirs);
  await shoot(a, "outline-conflict.png");

  // 没选之前这一格不再自动存：接着打字，过两拍书里照旧是 B 的。
  await appendTo(a, boxA, "又补一句。");
  await a.waitForTimeout(1_500);
  expect(readOutline(world, CHAPTER_ID)).toBe(theirs);
  await expect(banner(a)).toBeVisible();

  await banner(a).getByRole("button", { name: KEEP_MINE, exact: true }).click();
  await expect.poll(() => readOutline(world, CHAPTER_ID), { timeout: 15_000 }).toBe(`${mine}又补一句。`);
  await expect(banner(a)).toHaveCount(0);
  await expect(boxA).toHaveValue(`${mine}又补一句。`);
});

test("章纲：撞上以后选〔改用最新内容〕→ A 的屏幕上换成 B 的，书里还是 B 的，A 那一份不再发", async ({ browser, world }) => {
  test.setTimeout(150_000);
  const { a, boxA, theirs } = await collideOnOutline(browser, world);
  await expect(banner(a)).toBeVisible();
  let putsAfter = 0;
  a.on("request", (request) => {
    if (request.method() === "PUT" && request.url().endsWith(`/api/chapters/${CHAPTER_ID}/outline`)) putsAfter += 1;
  });
  await a.locator(`[data-conflict-inline="chapterOutline:${CHAPTER_ID}"]`).getByRole("button", { name: TAKE_LATEST, exact: true }).click();
  await expect(boxA).toHaveValue(theirs);
  await expect(banner(a)).toHaveCount(0);
  await a.waitForTimeout(1_000);
  expect(putsAfter).toBe(0);
  expect(readOutline(world, CHAPTER_ID)).toBe(theirs);
});

test("正文：A 那一笔在路上、B 在另一个浏览器改了这一章 → A 上出那句话（横条 + 正文抬头那一行）、A 的字还在、书里是 B 的；〔保留我的修改〕→ 书里是 A 的", async ({ browser, world }) => {
  test.setTimeout(150_000);
  world.expectBaseChanged();
  const original = readChapterTextFromDisk(world.packagePath, CHAPTER);
  const a = await openWindow(browser, world);
  const b = await openWindow(browser, world);
  await openChapter(a);
  await openChapter(b);
  const held = await holdNextPut(a, `/chapters/${CHAPTER_ID}/text`);
  await typeAtEnd(a, "A 在这一章末尾补了一句。");
  const sent = await held.arrived;
  expect((sent.postDataJSON() as { base?: { text?: string } }).base?.text).toBe(original);
  await typeAtEnd(b, "B 在另一个窗口改了这一章。");
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, CHAPTER), { timeout: 15_000 }).toBe(`${original}B 在另一个窗口改了这一章。`);
  const answered = await held.release();
  expect(answered.status()).toBe(409);

  const sentence = `「第3章 ${CHAPTER}」的正文${SENTENCE_TAIL}`;
  await expect(banner(a)).toContainText(sentence);
  await expect(a.locator(`[data-conflict-inline="chapterText:${CHAPTER_ID}"]`)).toContainText(sentence);
  await expect(editor(a)).toContainText("A 在这一章末尾补了一句。");
  expect(readChapterTextFromDisk(world.packagePath, CHAPTER)).toBe(`${original}B 在另一个窗口改了这一章。`);
  await shoot(a, "text-conflict.png");

  await a.locator(`[data-conflict-inline="chapterText:${CHAPTER_ID}"]`).getByRole("button", { name: KEEP_MINE, exact: true }).click();
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, CHAPTER), { timeout: 15_000 }).toBe(`${original}A 在这一章末尾补了一句。`);
  await expect(banner(a)).toHaveCount(0);
});

test("防误报：整本还原以后接着在被还原的那一章打字、改章纲，照常存上，一次都不撞（守卫不放过）", async ({ page, world }) => {
  test.setTimeout(150_000);
  await openChapter(page);
  // 先存一份手动版本，再在这一章、章纲里各改一笔（存上）。
  let history = await openBookHistory(page);
  await history.locator("[data-save-origin='header']").click();
  await history.getByRole("textbox", { name: "版本名称" }).press("Enter");
  await expect(history.getByRole("status")).toHaveText("已保存。");
  await railItem(page, "正文").click();
  await typeAtEnd(page, "还原之前补的一句。");
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, CHAPTER), { timeout: 15_000 }).toContain("还原之前补的一句。");
  await page.getByRole("button", { name: "大纲", exact: true }).click();
  const box = page.getByRole("textbox", { name: OUTLINE_BOX, exact: true });
  await appendTo(page, box, "还原之前补的章纲。");
  await expect.poll(() => readOutline(world, CHAPTER_ID), { timeout: 15_000 }).toContain("还原之前补的章纲。");

  // 还原到刚存的那一份：这一章、章纲都回去了。
  history = await openBookHistory(page);
  await history.getByRole("listbox").getByRole("option").nth(1).click();
  await history.getByRole("button", { name: "还原到此版本" }).click();
  await page.getByRole("dialog", { name: "还原确认" }).getByRole("button", { name: "还原" }).click();
  await expect(history.getByRole("status")).toContainText("已还原到");
  const restoredText = readChapterTextFromDisk(world.packagePath, CHAPTER);
  const restoredOutline = readOutline(world, CHAPTER_ID);
  expect(restoredText).not.toContain("还原之前补的一句。");

  // 接着在同一章、同一格打字：底稿跟着还原换过了，照常存上（底稿没跟上就是 409，守卫在收尾时红）。
  await railItem(page, "正文").click();
  await expect(editor(page)).toHaveText(restoredText);
  await typeAtEnd(page, "还原以后接着写。");
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, CHAPTER), { timeout: 15_000 }).toBe(`${restoredText}还原以后接着写。`);
  await page.getByRole("button", { name: "大纲", exact: true }).click();
  await expect(box).toHaveValue(restoredOutline);
  await appendTo(page, box, "还原以后改的章纲。");
  await expect.poll(() => readOutline(world, CHAPTER_ID), { timeout: 15_000 }).toBe(`${restoredOutline}还原以后改的章纲。`);
  await expect(banner(page)).toHaveCount(0);
});
