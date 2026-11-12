import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { readChapterPlacesFromDisk, readChapterTextFromDisk, readPlanNodeFromDisk } from "./lib/db";
import { makeSamplePackage, seedHistory, startSampleWorld, type World } from "./lib/world";

/**
 * 保存可靠性（EXP-BATCH2 单 4 · H5 / M1 / M2 / L3 / L4 + EXP-BATCH4 B8，单子 order-fe-save-reliability）。
 *
 * 真后端、真浏览器、不拦网络（停后端用 `world.stopBackend()`，同 `restore-confirmed-state.spec.ts` 那一套）。
 *
 * - H5：同一个浏览器（同一个 context）里两页开同一本书：后开的那一页顶上说「这本书在另一个页面里开着……」，正文打不进字；先开的那一页关掉，后开的那一页重读
 *   一遍书（回来之前照旧只能看），然后能写。只开一页时那一句一次都不出现（开发版 StrictMode 先卸再挂，不把自己挡成「别处开着」）。三页开同一本书、第一页
 *   后来建的那一章里有没存上的字：接过来的那一页重读回来以后提示找回它；重读回来之前关掉的那一页不盖掉留底。
 *   两页开不同的书（CONTROL 11-06 改的判据；~~两页都能写~~：后端一次只开一本，第二页开另一本就是换书）：锁按书分、两页互不挡；第一页再写照旧收到换书
 *   那一句，字不丢（屏幕上还在、浏览器里留了底）。
 * - M1：后端断开时在正文里打一句：关页先问一声（beforeunload）；这一页关掉、后端回来以后再打开这本书，顶上提示找回，「找回」以后那句字回来、
 *   存进去。后端断开时打的字，后端回来不用再打字也自己存上。
 * - M2：后端断开时在章纲里补一句：字还在、横条给「重试保存」；别处一笔结构写入（建章）失败退回去，章纲的字照样在；后端回来自己存上。
 * - L4：库正被别的写入占着（测试自己拿一条连接 `BEGIN IMMEDIATE`，同后端 `test_plan.py` 造 503 的办法）时改计划节点摘要：横条说「忙」，不说
 *   连不上；放开以后自己存上。
 * - B8：有一笔存失败挂着时，导出整书、导出作品包、导入作品包、整书还原都拦住，话同切换书那一句（`blockedBefore`）。
 *
 * 截图在仓库的 `.tmp/fe-save-shots/`（交给 CONTROL 时拷进 `worker-out/save/shots-N/`；不直接写过去：打刀的游离树也跑这一份）。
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
const SHOTS = resolve(HERE, "../../.tmp/fe-save-shots");
const CHAPTER = "青绫纸";
const ELSEWHERE = "这本书在另一个页面里开着，这一页只能看。关掉那一页，这里就能接着写。";

const NODE = "青绫私信";
const BUSY = "这本书这会儿正忙着存别的东西，过一会儿再试就好，不用刷新。";
/** 同 `packages/library.ts` 的 `blockedBefore`（切换书那一句也是它）。 */
// 单 copy-pass B 段：~~「没有{verb}：有改动没保存成功。先把它保存好再{again}——{now}。」~~
const blocked = (verb: "导出" | "导入" | "还原", now: string) => `无法${verb}：有改动未保存。请先保存再${verb}，${now}。`;
/** 后端每次失败后重试的退避最长 30 秒：等「自己存上」给到 45 秒。 */
const RETRY_WAIT = 45_000;

const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const elsewhere = (page: Page): Locator => page.locator("[data-book-elsewhere]");
const recovery = (page: Page): Locator => page.locator("[data-draft-recovery]");

/** 那一句在这一页出现过没有（一闪而过的也算：MutationObserver 记，`toHaveCount(0)` 只看此刻）。开页之前挂。 */
async function watchElsewhere(page: Page) {
  await page.addInitScript(() => {
    const flag = window as unknown as { __elsewhereSeen?: boolean };
    flag.__elsewhereSeen = false;
    new MutationObserver(() => {
      if (document.querySelector("[data-book-elsewhere]") !== null) flag.__elsewhereSeen = true;
    }).observe(document, { subtree: true, childList: true });
  });
}
const elsewhereSeen = (page: Page): Promise<boolean> => page.evaluate(() => (window as unknown as { __elsewhereSeen?: boolean }).__elsewhereSeen === true);

/**
 * 这本书那把锁此刻几页拿着、几页排着（同一来源下所有页的锁都看得见）。先开的那一页关掉以后「排着的」少一个，就是排在最前面的那一页拿到了。
 */
const bookLockQueue = (page: Page): Promise<{ held: number; waiting: number }> =>
  page.evaluate(async () => {
    const state = await navigator.locks.query();
    const book = (lock: { name?: string }) => lock.name?.startsWith("navelstar-book:") === true;
    return { held: (state.held ?? []).filter(book).length, waiting: (state.pending ?? []).filter(book).length };
  });

/** 浏览器里留着的底里有没有这一句。 */
const backedUp = (page: Page, words: string): Promise<boolean> =>
  page.evaluate((words) => Object.entries(localStorage).some(([key, value]) => key.startsWith("navelstar:unsaved:") && value.includes(words)), words);

async function openChapter(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText(CHAPTER, { exact: true }).click();
  await expect(editor(page)).toBeVisible();
}

/** 光标放到正文最后，打一句（不靠快捷键：⌘↓ / Ctrl+End 在不同系统上落点不一样）。 */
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

/** 输入框 / 文本框：光标放到最后，打一句。 */
async function appendTo(page: Page, box: Locator, words: string) {
  await box.click();
  await box.evaluate((field: HTMLTextAreaElement | HTMLInputElement) => field.setSelectionRange(field.value.length, field.value.length));
  await page.keyboard.insertText(words);
}

/** 测试自己占住这本书的写锁（同后端 `test_write_lock_timeout_is_fast_typed_response`）。交回放手的那一下，放过一次就不再放。 */
function holdWriteLock(world: World): () => void {
  const db = new DatabaseSync(join(world.packagePath, "work.sqlite3"), { timeout: 5_000 });
  db.exec("BEGIN IMMEDIATE");
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    db.exec("ROLLBACK");
    db.close();
  };
}

function readChapterOutlineFromDisk(world: World, title: string): string {
  const db = new DatabaseSync(join(world.packagePath, "work.sqlite3"), { readOnly: true, timeout: 5_000 });
  try {
    const row = db.prepare("SELECT outline FROM chapter WHERE title = ?").get(title) as { outline: string } | undefined;
    if (row === undefined) throw new Error(`no chapter titled ${title}`);
    return row.outline;
  } finally {
    db.close();
  }
}

/** 故事计划 · 故事线：点大纲里「主线」第 2 个节点，详情里那一格「摘要」。 */
async function openNodeBody(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "故事线", exact: true }).click();
  const pane = page.locator('[data-pane-fit="故事线"]');
  await pane.getByRole("tree", { name: "故事线大纲" }).getByRole("region", { name: "主线", exact: true }).getByRole("textbox", { name: "2 标题", exact: true }).click();
  const details = pane.locator("[data-plan-details]");
  await expect(details.getByRole("textbox", { name: "节点标题" })).toHaveValue(NODE);
  return details.getByRole("textbox", { name: "摘要", exact: true });
}

async function openFromMenu(page: Page, item: string, title: string): Promise<Locator> {
  await page.getByRole("button", { name: "作品菜单" }).click();
  await page.getByRole("button", { name: item, exact: true }).click();
  const box = page.getByRole("dialog", { name: title, exact: true });
  await expect(box).toBeVisible();
  return box;
}

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("同一本书开两页：只开一页时那一句从没出现过；后开的那一页顶上说在另一个页面里开着、正文打不进字；先开的那一页关掉、重读回来之前照旧只能看，回来以后能写", async ({ context, world }) => {
  test.setTimeout(120_000);
  const first = await context.newPage();
  await watchElsewhere(first);
  await openChapter(first);
  await expect(elsewhere(first)).toHaveCount(0);
  // 只开了这一页：那一句一次都没出现过（11-06 门槛：开发版 StrictMode 先卸再挂，这一页把自己挡成「别处开着」闪一下、再重读一遍书，重读撞上头一下操作）。
  expect(await elsewhereSeen(first)).toBe(false);

  const second = await context.newPage();
  await openChapter(second);
  await expect(elsewhere(second)).toHaveText(ELSEWHERE);
  await shoot(second, "h5-second-page.png");
  const disk = readChapterTextFromDisk(world.packagePath, CHAPTER);
  await expect(editor(second)).toHaveAttribute("contenteditable", "false");

  // 先停住后端再关第一页：锁交到第二页手上以后，那一遍重读回不来——这期间照旧只能看（不然重读回来会把这期间打的字整份换掉）。
  world.pauseBackend();
  await first.close();
  await expect.poll(() => bookLockQueue(second), { timeout: 15_000 }).toEqual({ held: 1, waiting: 0 });
  // 过一拍再看（拿到锁到屏幕换样子之间隔着一次重渲；当场看会看到上一拍）。
  await second.waitForTimeout(1_000);
  expect(await elsewhere(second).count()).toBe(1);
  expect(await editor(second).getAttribute("contenteditable")).toBe("false");
  // 不是正文的格子照旧能打，但一笔不发、退回去（同「别处开着」时）：发出去的话，那一笔落了库、屏幕被重读回来的那一份换掉。
  const outlineBefore = readChapterOutlineFromDisk(world, CHAPTER);
  await second.getByRole("button", { name: "故事计划", exact: true }).click();
  await second.getByRole("button", { name: "大纲", exact: true }).click();
  const outline = second.getByRole("textbox", { name: `章纲 · 第3章 ${CHAPTER}`, exact: true });
  await appendTo(second, outline, "重读回来之前补的章纲。");
  await expect(outline).toHaveValue(outlineBefore);
  world.resumeBackend();
  await expect(elsewhere(second)).toHaveCount(0, { timeout: 15_000 });
  // 放空一拍再问磁盘（发出去的那一笔这时也该落了）。
  await second.waitForTimeout(1_000);
  expect(readChapterOutlineFromDisk(world, CHAPTER)).toBe(outlineBefore);
  await second.getByRole("button", { name: "创作", exact: true }).click();
  await second.getByRole("complementary").first().getByText(CHAPTER, { exact: true }).click();
  await expect(editor(second)).toHaveAttribute("contenteditable", "true");
  await typeAtEnd(second, "后开的那一页接着写。");
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, CHAPTER), { timeout: 15_000 }).toBe(`${disk}后开的那一页接着写。`);
});

test("同一本书开三页，第一页后来建了一章、在里面打的字没存上就关了：第二页接过来、重读回来之前关掉，留底还在；第三页接过来以后顶上提示找回那一章", async ({
  context,
  world,
}) => {
  test.setTimeout(150_000);
  const words = "新建那一章里没存上的一句。";
  const first = await context.newPage();
  await openChapter(first);
  const second = await context.newPage();
  await openChapter(second);
  const third = await context.newPage();
  await openChapter(third);
  await expect(elsewhere(second)).toHaveText(ELSEWHERE);
  await expect(elsewhere(third)).toHaveText(ELSEWHERE);

  // 第一页建一章「雨夜」（后两页打开时没有它），落了库再在里面打字；这时测试占着写锁，这一笔存不上，留底写进浏览器。正文这一路撞上写锁等 1 秒回 503
  // `write_busy`（单 7 · L6；~~回的是 500「database is locked」~~），前端按「忙」挂着自己再试；这里只要它存不上（锁在这一段里一直占着），不等「重试保存」那颗。
  const known = readChapterPlacesFromDisk(world.packagePath);
  await first.getByRole("button", { name: "在「卷一 · 青绫」末尾添加章", exact: true }).click();
  const name = first.getByRole("textbox", { name: "第7章章名", exact: true });
  await expect(name).toBeFocused();
  await first.keyboard.type("雨夜");
  await first.keyboard.press("Enter");
  await expect
    .poll(() => readChapterPlacesFromDisk(world.packagePath).filter((one) => !known.some((old) => old.id === one.id)).map((one) => one.title), { timeout: 15_000 })
    .toEqual(["雨夜"]);
  await first.getByRole("complementary").first().getByText("雨夜", { exact: true }).click();
  await expect(editor(first)).toBeVisible();
  const release = holdWriteLock(world);
  try {
    await typeAtEnd(first, words);
    await expect(first.getByRole("alert")).toContainText("正文「第7章 雨夜」还没存进包里");
    await expect.poll(() => backedUp(first, words), { timeout: 10_000 }).toBe(true);

    // 停住后端再关第一页：第二页接过来，重读回不来。这时第二页关页那一下（`pagehide`，照规矩写一次留底）不能拿它手上空的那一份把留底盖掉。
    world.pauseBackend();
    await first.close();
    await expect.poll(() => bookLockQueue(third), { timeout: 15_000 }).toEqual({ held: 1, waiting: 1 });
    await second.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
    await second.close();
    expect(await backedUp(third, words)).toBe(true);

    // 第三页接过来、重读回来：「雨夜」那一章在新读到的那一本里，提示找回（~~拿到锁就照手上那几章算~~：它打开时没有「雨夜」，那一章的底被当成「章不在了」清掉）。
    world.resumeBackend();
    await expect(elsewhere(third)).toHaveCount(0, { timeout: 15_000 });
    await expect(recovery(third)).toContainText("「第7章 雨夜」还有字没存上");
  } finally {
    release();
  }
  await recovery(third).getByRole("button", { name: "找回", exact: true }).click();
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, "雨夜"), { timeout: 15_000 }).toBe(words);
});

test("两页开不同的书：锁按书分、互不挡；第二页换到另一本能写，第一页再写收到换书那一句、字不丢（屏幕上还在、浏览器里留了底）", async ({ context, world }) => {
  test.setTimeout(150_000);
  const otherPath = join(world.runFolder, "data", "第二本.navelstar");
  await makeSamplePackage(world, otherPath);
  const first = await context.newPage();
  await openChapter(first);
  const disk = readChapterTextFromDisk(world.packagePath, CHAPTER);
  const second = await context.newPage();
  await openChapter(second);
  await expect(elsewhere(second)).toHaveText(ELSEWHERE);

  // 第二页换到另一本（作品菜单 → 导出 / 导入作品包 → 这台机器上的作品 → 切换）：那一本没人开着，这一页能写；第一页那一把锁照旧在它手里，它也不被挡。
  const box = await openFromMenu(second, "导出 / 导入作品包…", "导出 / 导入作品包");
  await box.getByRole("radiogroup", { name: "这台机器上的作品" }).getByRole("radio", { name: /第二本/ }).check();
  await box.getByRole("button", { name: "切换", exact: true }).click();
  await second.getByRole("dialog", { name: "切换确认" }).getByRole("button", { name: "切换", exact: true }).click();
  await expect(elsewhere(second)).toHaveCount(0, { timeout: 15_000 });
  await openChapter(second);
  await expect(editor(second)).toHaveAttribute("contenteditable", "true");
  const otherDisk = readChapterTextFromDisk(otherPath, CHAPTER);
  await typeAtEnd(second, "第二页在另一本里写的。");
  await expect.poll(() => readChapterTextFromDisk(otherPath, CHAPTER), { timeout: 15_000 }).toBe(`${otherDisk}第二页在另一本里写的。`);
  await expect(elsewhere(first)).toHaveCount(0);

  // 第一页再写：后端开着的已经是另一本，这一笔被拒（换书那一句）；字留在屏幕上、浏览器里留了底，两本书的磁盘都没被它写。
  await expect(editor(first)).toHaveAttribute("contenteditable", "true");
  await typeAtEnd(first, "第一页后来写的。");
  await expect(first.getByRole("alert")).toContainText("别的地方已经切换了作品，这一笔没有写下去");
  await expect(editor(first)).toContainText("第一页后来写的。");
  await expect
    .poll(() =>
      first.evaluate(() =>
        Object.entries(localStorage).some(([key, value]) => key.startsWith("navelstar:unsaved:") && !key.includes("第二本") && value.includes("第一页后来写的。")),
      ),
    )
    .toBe(true);
  await shoot(first, "h5-other-book-switched.png");
  expect(readChapterTextFromDisk(world.packagePath, CHAPTER)).toBe(disk);
  expect(readChapterTextFromDisk(otherPath, CHAPTER)).toBe(`${otherDisk}第二页在另一本里写的。`);
});

test("后端断开时打的字：这一页关掉、后端回来以后再打开，顶上提示找回；「找回」以后那句字回来、存进去", async ({ context, world }) => {
  test.setTimeout(120_000);
  const page = await context.newPage();
  await openChapter(page);
  const disk = readChapterTextFromDisk(world.packagePath, CHAPTER);
  await world.stopBackend();
  await typeAtEnd(page, "断网时写的一句。");
  // 留底写进了浏览器（隔一小会儿写一次）。
  await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some((key) => key.startsWith("navelstar:unsaved:"))), { timeout: 10_000 }).toBe(true);
  // 关页 / 刷新先问一声：选「留下」，这一页和那句字都还在。
  const asked = new Promise<string>((done) =>
    page.once("dialog", (dialog) => {
      done(dialog.type());
      void dialog.dismiss();
    }),
  );
  await page.close({ runBeforeUnload: true });
  expect(await asked).toBe("beforeunload");
  await expect(editor(page)).toContainText("断网时写的一句。");
  await page.close({ runBeforeUnload: false });
  await world.startBackend();
  expect(readChapterTextFromDisk(world.packagePath, CHAPTER)).toBe(disk);

  const again = await context.newPage();
  await openChapter(again);
  await expect(recovery(again)).toContainText(`「第3章 ${CHAPTER}」还有字没存上`);
  await shoot(again, "m1-recover.png");
  await recovery(again).getByRole("button", { name: "找回", exact: true }).click();
  await expect(recovery(again)).toHaveCount(0);
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, CHAPTER), { timeout: 15_000 }).toBe(`${disk}断网时写的一句。`);
  expect(await again.evaluate(() => Object.keys(localStorage).some((key) => key.startsWith("navelstar:unsaved:")))).toBe(false);
});

test("后端断开时打的正文：后端回来不用再打字，自己存上", async ({ page, world }) => {
  test.setTimeout(120_000);
  await openChapter(page);
  const disk = readChapterTextFromDisk(world.packagePath, CHAPTER);
  await world.stopBackend();
  await typeAtEnd(page, "断网时又写的一句。");
  await expect(page.getByRole("alert")).toBeVisible();
  await world.startBackend();
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, CHAPTER), { timeout: RETRY_WAIT }).toBe(`${disk}断网时又写的一句。`);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("后端断开时在章纲里补一句：字还在、横条给「重试保存」；别处建一章失败退回去，章纲的字照样在；后端回来自己存上", async ({ page, world }) => {
  test.setTimeout(150_000);
  const words = "断网时补的章纲。";
  await page.goto("/");
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "大纲", exact: true }).click();
  const outline = page.getByRole("textbox", { name: `章纲 · 第3章 ${CHAPTER}`, exact: true });
  const before = readChapterOutlineFromDisk(world, CHAPTER);
  await expect(outline).toHaveValue(before);

  await world.stopBackend();
  await appendTo(page, outline, words);
  await expect(page.getByRole("alert").getByRole("button", { name: "重试保存" })).toBeVisible();
  await expect(outline).toHaveValue(`${before}${words}`);
  await shoot(page, "m2-retry.png");

  // 别处一笔结构写入：创作页左栏「＋ 添加章」。后端还断着，建章失败、新那一章退回去。
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("button", { name: "在「卷一 · 青绫」末尾添加章", exact: true }).click();
  const added = page.getByRole("textbox", { name: "第7章章名", exact: true });
  await expect(added).toHaveCount(0, { timeout: 15_000 });
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "大纲", exact: true }).click();
  await expect(outline).toHaveValue(`${before}${words}`);

  await world.startBackend();
  await expect.poll(() => readChapterOutlineFromDisk(world, CHAPTER), { timeout: RETRY_WAIT }).toBe(`${before}${words}`);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("库正被别的写入占着时改计划节点摘要：横条说「忙」、不说连不上；字留在框里；放开以后自己存上", async ({ page, world }) => {
  test.setTimeout(120_000);
  const words = "忙的时候补的一句。";
  await page.goto("/");
  const body = await openNodeBody(page);
  const before = readPlanNodeFromDisk(world.packagePath, NODE).body;
  const release = holdWriteLock(world);
  try {
    await appendTo(page, body, words);
    const alert = page.getByRole("alert");
    await expect(alert).toContainText(BUSY);
    await expect(alert).not.toContainText("无法连接本机服务");
    await expect(body).toHaveValue(`${before}${words}`);
    await shoot(page, "l4-busy.png");
  } finally {
    release();
  }
  await expect.poll(() => readPlanNodeFromDisk(world.packagePath, NODE).body, { timeout: RETRY_WAIT }).toBe(`${before}${words}`);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("有一笔存失败挂着时：导出整书、导出作品包、导入作品包、整书还原都拦住，话同切换书那一句；放开以后照常", async ({ page, world }) => {
  test.setTimeout(150_000);
  await seedHistory(world, [{ source: "manual", label: "开工那一版", minutesAgo: 30 }]);
  await page.goto("/");
  const body = await openNodeBody(page);
  const release = holdWriteLock(world);
  try {
    await appendTo(page, body, "挂着没存上的一句。");
    await expect(page.getByRole("alert")).toContainText(BUSY);
    let downloads = 0;
    page.on("download", () => {
      downloads += 1;
    });

    // 导出整书（作品菜单里那一颗）。
    await page.getByRole("button", { name: "作品菜单" }).click();
    await page.getByRole("button", { name: "导出整书", exact: true }).click();
    await expect(page.getByText(blocked("导出", "否则导出的文件中不会有这些改动"), { exact: true })).toBeVisible();
    await shoot(page, "b8-export-manuscript-blocked.png");

    // 导出作品包、导入作品包。
    const box = await openFromMenu(page, "导出 / 导入作品包…", "导出 / 导入作品包");
    await box.getByRole("button", { name: "导出作品包" }).click();
    // 单 34 起先勾带哪几样（这里照缺省），按框里那颗「导出」那一下才拦。
    await box.getByRole("dialog", { name: "导出作品包" }).getByRole("button", { name: "导出", exact: true }).click();
    const exportBlocked = blocked("导出", "否则导出的文件中不会有这些改动");
    await expect(box.getByText(exportBlocked, { exact: true })).toBeVisible();
    await shoot(page, "b8-export-package-blocked.png");
    const zip = join(world.dir, "别处的作品包.zip");
    writeFileSync(zip, "PK");
    await box.getByLabel("要导入的作品包文件").setInputFiles(zip);
    await box.getByRole("button", { name: "导入并覆盖" }).click();
    await page.getByRole("dialog", { name: "导入确认" }).getByRole("button", { name: "导入", exact: true }).click();
    await expect(box.getByText(blocked("导入", "否则未保存的改动会被覆盖，版本「导入前」中也不会有这些改动"), { exact: true })).toBeVisible();
    await expect(page.getByRole("dialog", { name: "导入确认" })).toHaveCount(0);
    await shoot(page, "b8-import-blocked.png");
    await box.getByRole("button", { name: "关闭导出 / 导入作品包" }).click();

    // 整书还原。
    await page.getByRole("button", { name: "作品菜单" }).click();
    await page.getByRole("button", { name: "历史版本…" }).click();
    const history = page.getByRole("dialog", { name: "历史版本" });
    // 认名字那一格、整句相等（同 `restore-confirmed-state.spec.ts` 的 `versionRow`：「当前」那一行的摘要里也可能有这个名字）。
    await history.getByRole("option").filter({ has: page.locator("[data-row-title]").getByText("开工那一版", { exact: true }) }).click();
    await history.getByRole("button", { name: "还原到此版本" }).click();
    await page.getByRole("dialog", { name: "还原确认" }).getByRole("button", { name: "还原" }).click();
    await expect(history.getByText(blocked("还原", "否则未保存的改动会被覆盖，版本「还原前」中也不会有这些改动"), { exact: true })).toBeVisible();
    await shoot(page, "b8-restore-blocked.png");
    await history.getByRole("button", { name: "关闭历史版本" }).click();
    expect(downloads).toBe(0);
  } finally {
    release();
  }
  // 放开以后那一笔自己存上，导出照常。
  await expect(page.getByRole("alert")).toHaveCount(0, { timeout: RETRY_WAIT });
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "作品菜单" }).click();
  await page.getByRole("button", { name: "导出整书", exact: true }).click();
  expect((await downloading).suggestedFilename()).toMatch(/\.txt$/);
});
