import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { readChapterTextFromDisk } from "./lib/db";
import { railItem } from "./lib/nav";
import { E2E_PAGE_KEY, startSampleWorld, type World } from "./lib/world";

/**
 * 只能看的那一页一笔不写；作品包导入加代次（单子 order-fix-readonly-import，作者 11-27「毛病也修」；清点 `worker-out/fix-readonly-import/inventory.md`）。
 *
 * - 同一个浏览器两页开同一本书，后开的那一页只能看：改书的入口都灰着、悬停说那一句（章树删章 / 新增卷 / 锁、新建设定 / 删卡、手动保存）；正文、章纲只读；
 *   协作栏能看、输入框换成一句话；⌘Z 不做；逐个点了也**一笔写请求都没有**（拦请求断言：`fetch` 外包那一道挡下的根本不出页面）。先开的那一页照常写。
 * - 先开的那一页关了：这一页接手——那一句收起、灰的回来、只读解开、写得进去（照 bookLease「先重读一遍再放开写」）。
 * - 两个浏览器各开同一本（各自都能写）：A 导入作品包（整本换成另一份）→ B 下一次存稿被代次挡下、提示在、没往旧书上写。
 *
 * 截图（1440×900，`VITE_AGENTATION=off`）在仓库的 `.tmp/fix-readonly-import/`。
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
const SHOTS = resolve(HERE, "../../.tmp/fix-readonly-import");
const CHAPTER = "青绫纸";
const BOOK_ELSEWHERE = "这本书在另一个页面里开着，这一页只能看。关掉那一页，这里就能接着写。";
const step = (what: string) => `这本书在另一个页面里开着，这一页只能看，先不能${what}。关掉那一页，这里就能接着写。`;
const COMPOSER = "这本书在另一个页面里开着，这一页只能看，对话能看、不能发。关掉那一页，这里就能接着聊。";
const SWITCHED = "别的地方已经切换了作品";

const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const elsewhere = (page: Page): Locator => page.locator("[data-book-elsewhere]");
const composerNote = (page: Page): Locator => page.locator("[data-book-elsewhere-composer]");

async function openChapter(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText(CHAPTER, { exact: true }).click();
  await expect(editor(page)).toBeVisible();
}

/** 这一页发出去的写请求（拦请求：页面里发出去的才数得到；`fetch` 外包挡下的根本不出页面）。开页之前挂。 */
function watchWrites(page: Page): string[] {
  const writes: string[] = [];
  page.on("request", (request) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method())) writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  return writes;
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

async function appendTo(page: Page, box: Locator, words: string) {
  await box.click();
  await box.evaluate((field: HTMLTextAreaElement | HTMLInputElement) => field.setSelectionRange(field.value.length, field.value.length));
  await page.keyboard.insertText(words);
}

function readOutlineFromDisk(world: World, title: string): string {
  const db = new DatabaseSync(join(world.packagePath, "work.sqlite3"), { readOnly: true, timeout: 5_000 });
  try {
    const row = db.prepare("SELECT outline FROM chapter WHERE title = ?").get(title) as { outline: string } | undefined;
    if (row === undefined) throw new Error(`no chapter titled ${title}`);
    return row.outline;
  } finally {
    db.close();
  }
}

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: join(SHOTS, name) });
}

/**
 * 截图时把一颗按钮的悬停那一句画出来：浏览器原生的悬停提示（`title`）截图截不到，这里照它的字在按钮底下贴一个小框，截完拿掉。只在截图里，不是产品界面。
 */
async function withTitleShown(page: Page, button: Locator, shot: () => Promise<void>) {
  await button.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const tip = document.createElement("div");
    tip.setAttribute("data-e2e-title-shown", "");
    tip.textContent = element.getAttribute("title");
    Object.assign(tip.style, {
      position: "fixed", left: `${rect.left}px`, top: `${rect.bottom + 6}px`, maxWidth: "300px", padding: "6px 8px", borderRadius: "6px",
      background: "#3b342e", color: "#fffaf2", font: "12px/1.5 system-ui, sans-serif", zIndex: "99999", boxShadow: "0 4px 14px rgba(0,0,0,0.18)",
    });
    document.body.appendChild(tip);
  });
  await shot();
  await page.evaluate(() => document.querySelectorAll("[data-e2e-title-shown]").forEach((one) => one.remove()));
}

/** 灰着、悬停那一句；强点一下（灰着的按钮浏览器不派 click）。 */
async function greyed(button: Locator, what: string) {
  await expect(button).toBeDisabled();
  await expect(button).toHaveAttribute("title", step(what));
  await button.click({ force: true });
}

test("只能看的那一页：改书的入口都灰着、悬停说那一句，正文和章纲只读、协作栏发不了，逐个点了一笔写请求都没有；先开的那一页照常写", async ({ context, world }) => {
  test.setTimeout(150_000);
  const first = await context.newPage();
  await openChapter(first);
  const second = await context.newPage();
  const writes = watchWrites(second);
  await openChapter(second);
  await expect(elsewhere(second)).toHaveText(BOOK_ELSEWHERE);

  // 正文只读，⌘Z 不做（撤销换的是本地这一份，存不上）。
  await expect(editor(second)).toHaveAttribute("contenteditable", "false");
  const disk = readChapterTextFromDisk(world.packagePath, CHAPTER);
  await editor(second).click();
  await second.keyboard.press("ControlOrMeta+z");

  // 章树：删章、新增卷、锁。
  await greyed(second.getByRole("button", { name: `删除「第3章 ${CHAPTER}」` }), "删除");
  await greyed(second.getByRole("button", { name: "+ 新增卷" }), "新增卷");
  await greyed(second.getByRole("button", { name: "锁定这一章" }).first(), "改锁定");
  await withTitleShown(second, second.getByRole("button", { name: "+ 新增卷" }), () => shoot(second, "1-只能看的那一页-正文.png"));

  // 章纲只读：打不进字。
  await railItem(second, "大纲").click();
  const outline = second.getByRole("textbox", { name: `章纲 · 第3章 ${CHAPTER}`, exact: true });
  const outlineBefore = await outline.inputValue();
  await expect(outline).toHaveAttribute("readonly", "");
  await appendTo(second, outline, "只能看的那一页补的章纲。");
  await expect(outline).toHaveValue(outlineBefore);

  // 设定卡：新建、删卡。
  await railItem(second, "设定卡").click();
  await greyed(second.getByRole("button", { name: "新建设定" }), "新建");
  await greyed(second.getByRole("button", { name: "删除 沈砚", exact: true }), "删除");

  // 协作栏：能看、发不了。
  await railItem(second, "协作").click();
  await expect(composerNote(second).first()).toHaveText(COMPOSER);

  // 历史：手动保存。
  await railItem(second, "历史").click();
  const save = second.locator('[data-save-origin="header"]');
  await expect(save).toBeDisabled();
  await expect(save).toHaveAttribute("title", step("手动保存"));

  // 放空一拍：一笔写请求都没有，书一个字没动。
  await second.waitForTimeout(1_000);
  expect(writes, "只能看的那一页发出去的写请求").toEqual([]);
  expect(readChapterTextFromDisk(world.packagePath, CHAPTER)).toBe(disk);
  expect(readOutlineFromDisk(world, CHAPTER)).toBe(outlineBefore);

  // 先开的那一页照常写。
  await typeAtEnd(first, "先开的那一页照常写。");
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, CHAPTER), { timeout: 15_000 }).toBe(`${disk}先开的那一页照常写。`);
});

test("先开的那一页关了：这一页接手——那一句收起、灰的回来、只读解开、协作栏能发，写得进去", async ({ context, world }) => {
  test.setTimeout(120_000);
  const first = await context.newPage();
  await openChapter(first);
  const second = await context.newPage();
  await openChapter(second);
  await expect(elsewhere(second)).toBeVisible();
  const remove = second.getByRole("button", { name: `删除「第3章 ${CHAPTER}」` });
  await expect(remove).toBeDisabled();

  await first.close();
  await expect(elsewhere(second)).toHaveCount(0, { timeout: 15_000 });
  await expect(remove).toBeEnabled();
  await expect(remove).not.toHaveAttribute("title", step("删除"));
  await expect(second.getByRole("button", { name: "+ 新增卷" })).toBeEnabled();
  await expect(editor(second)).toHaveAttribute("contenteditable", "true");
  await expect(composerNote(second)).toHaveCount(0);

  const disk = readChapterTextFromDisk(world.packagePath, CHAPTER);
  await typeAtEnd(second, "接手以后写的一句。");
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, CHAPTER), { timeout: 15_000 }).toBe(`${disk}接手以后写的一句。`);
  await railItem(second, "大纲").click();
  const outline = second.getByRole("textbox", { name: `章纲 · 第3章 ${CHAPTER}`, exact: true });
  await expect(outline).not.toHaveAttribute("readonly", "");
  const outlineBefore = await outline.inputValue();
  await appendTo(second, outline, "接手以后补的章纲。");
  await expect.poll(() => readOutlineFromDisk(world, CHAPTER), { timeout: 15_000 }).toBe(`${outlineBefore}接手以后补的章纲。`);
});

test("两个浏览器各开同一本：A 导入作品包（整本换成另一份）→ B 下一次存稿被代次挡下、提示在、没往旧书上写", async ({ browser, context, world }) => {
  test.setTimeout(150_000);
  // 先导出一份（当时的书），A 再写一句、然后把这一份导回来：书换成了「另一份」。
  const exported = await fetch(`${world.backendBase}/packages/export`, { headers: { "x-navelstar-page-key": E2E_PAGE_KEY } });
  expect(exported.ok).toBe(true);
  const file = join(world.dir, "导回来的那一份.zip");
  writeFileSync(file, Buffer.from(await exported.arrayBuffer()));

  const a = await context.newPage();
  await openChapter(a);
  const other = await browser.newContext({
    baseURL: world.baseURL,
    viewport: { width: 1440, height: 900 },
    extraHTTPHeaders: { "x-navelstar-page-key": E2E_PAGE_KEY },
  });
  try {
    const b = await other.newPage();
    await openChapter(b);
    await expect(elsewhere(b), "另一个浏览器：各自都能写").toHaveCount(0);
    const disk = readChapterTextFromDisk(world.packagePath, CHAPTER);
    await typeAtEnd(a, "导入之前 A 写的一句。");
    await expect.poll(() => readChapterTextFromDisk(world.packagePath, CHAPTER), { timeout: 15_000 }).toBe(`${disk}导入之前 A 写的一句。`);

    await railItem(a, "更多").click();
    await a.getByRole("button", { name: "导出 / 导入作品包…" }).click();
    const box = a.getByRole("dialog", { name: "导出 / 导入作品包" });
    await box.getByLabel("要导入的作品包文件").setInputFiles(file);
    await box.getByRole("button", { name: "导入并覆盖" }).click();
    await a.getByRole("dialog", { name: "导入确认" }).getByRole("button", { name: "导入", exact: true }).click();
    await expect.poll(() => readChapterTextFromDisk(world.packagePath, CHAPTER), { timeout: 15_000 }).toBe(disk);

    // B 手里还是导入之前的代次：存稿被挡下、说那一句，盘上没有 B 的字。
    await typeAtEnd(b, "B 在旧代次上写的一句。");
    await expect(b.getByText(SWITCHED).first()).toBeVisible({ timeout: 15_000 });
    await b.waitForTimeout(1_000);
    expect(readChapterTextFromDisk(world.packagePath, CHAPTER)).toBe(disk);
    await shoot(b, "2-B页被代次挡下.png");
  } finally {
    await other.close();
  }
});
