import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { openSettingsCategory, railItem } from "./lib/nav";

/**
 * 搜得到、跳得准、写着顺手（单子 FINDWRITE，作者 12-22 清单 12、14 和同一片的几处），真浏览器里走一遍：
 *
 * 1. 搜人名「沈砚」：设定卡排最前，按类分组、标类名；章那一类排在后面。卡名中间夹空格也对得上（搜「沈 砚」一样找到那张卡）。拍图。
 * 2. 点正文命中：到那一章、滚到中的那一句（三百段的章，第 250 段），那几个字亮一下，光标在那几个字后面（接着打字就落在那里）。拍图。
 *    守则、时间点的命中落到那一条 / 那一格：亮一下、光标在中的字后面。
 * 3. 刷新以后回到上次写的地方：还是那一章、滚到那里、光标在那里（接着打字落在原处）。
 * 4. ⌘K 打开再按 Esc，光标回到原来那个字后面；上下键选结果、回车打开。
 * 5. 打字时光标下面留一截空白（章中间、章末都量）；作者自己往上滚，不被拽回去。
 * 6. 新建章、改完名回车：光标在那一章的正文里。设置里「快捷键」那一页（拍图）。
 *
 * 不拦网络：开页之前用真的写入端点写长章、建守则、写时间点的说明。截图放 `.tmp/find-write/`（交活时拷进 worker-out/findwrite/shots/），1440×900。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/find-write");

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
  await mkdir(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

test.use({ viewport: { width: 1440, height: 900 } });

const HOTKEY = "ControlOrMeta+K";
const searchBox = (page: Page) => page.getByRole("textbox", { name: "搜索全书", exact: true });
const results = (page: Page) => page.getByRole("list", { name: "搜索结果" });
const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });

/** 一章三百段，第 250 段里有一个全书只有这一处的词。 */
const WORD = "铜绿钥匙";
const LONG = Array.from({ length: 300 }, (_, index) =>
  index === 249 ? `第250段，他在廊下摸到那把${WORD}，雨还在下。` : `第${index + 1}段，巡夜司廊下的雨一直没停，沈砚把那封信又看了一遍。`,
).join("\n");
const RULE = "01K6S00000000000000000FW01";

async function seedLongChapter(page: Page) {
  const put = await page.request.put(`${world.backendBase}/chapters/c4/text`, { data: { text: LONG } });
  expect(put.ok(), await put.text()).toBe(true);
}

async function search(page: Page, word: string) {
  await page.keyboard.press(HOTKEY);
  await expect(searchBox(page)).toBeFocused();
  await searchBox(page).fill(word);
  await expect(results(page)).toBeVisible();
  return results(page);
}

/** 正文里光标在第几个字（同编辑器自己的数法：段与段之间算一个换行）。不在正文里是 null。 */
const caretOffset = (page: Page) =>
  editor(page).evaluate((root) => {
    const selection = getSelection();
    if (selection === null || selection.rangeCount === 0 || !root.contains(selection.anchorNode)) return null;
    const range = document.createRange();
    range.selectNodeContents(root);
    range.setEnd(selection.anchorNode!, selection.anchorOffset);
    return { text: range.toString(), collapsed: selection.isCollapsed };
  });

/** 那几个字此刻在不在窗口里（不只是在滚动区里排着）。 */
const wordOnScreen = (page: Page, word: string) =>
  editor(page).evaluate((root, word) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(word);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + word.length);
      const rect = range.getBoundingClientRect();
      return rect.height > 0 && rect.top >= 0 && rect.bottom <= window.innerHeight;
    }
    return false;
  }, word);

test("搜人名：设定卡排最前、按类分组标类名；卡名中间夹空格也对得上（拍图）", async ({ page }) => {
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(editor(page)).toBeVisible();
  const list = await search(page, "沈砚");
  const headings = list.locator("[data-search-group] > h3");
  await expect(headings.first()).toHaveText("设定");
  const titles = await headings.allTextContents();
  expect(titles.indexOf("设定")).toBeLessThan(titles.indexOf("章"));
  await expect(list.locator('[data-search-group="concept"]').getByRole("button", { name: "打开设定「沈砚」的卡名" })).toBeVisible();
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, "1-搜人名-按类分组.png") });

  // 词里夹一个空格：卡名「沈砚」照样对得上（名字两边不看空白）。
  await searchBox(page).fill("沈 砚");
  await expect(list.locator('[data-search-group="concept"]').getByRole("button", { name: "打开设定「沈砚」的卡名" })).toBeVisible();
  await page.keyboard.press("Escape");
});

test("点正文命中：滚到那一句、那几个字亮一下、光标在它后面，接着打字落在那里（拍图）", async ({ page }) => {
  await seedLongChapter(page);
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(editor(page)).toBeVisible();
  const list = await search(page, WORD);
  await list.getByRole("button", { name: /^打开章「.*」的正文$/ }).click();
  await expect(searchBox(page)).toHaveCount(0);

  const at = LONG.indexOf(WORD);
  await expect(page.locator("[data-search-jump]")).toHaveAttribute("data-search-jump", `${at}:${at + WORD.length}`);
  await expect(page.locator("[data-paragraph-flash]")).toBeVisible();
  await expect.poll(() => wordOnScreen(page, WORD)).toBe(true);
  await page.screenshot({ path: resolve(SHOTS, "2-跳到那一句-高亮.png") });
  await expect(editor(page)).toBeFocused();
  expect(await caretOffset(page)).toEqual({ text: LONG.slice(0, at + WORD.length), collapsed: true });
  // 闪完就撤，什么都不留。
  await expect(page.locator("[data-paragraph-flash]")).toHaveCount(0, { timeout: 5_000 });
  await page.keyboard.insertText("★");
  await expect(editor(page)).toContainText(`${WORD}★，雨还在下`);
});

test("守则、时间点的命中落到那一条 / 那一格：亮一下，光标在中的字后面", async ({ page }) => {
  const rule = await page.request.post(`${world.baseURL}/api/writing-rules`, {
    data: { id: RULE, text: "旧档的纸色前后要一致", sourceChangeItemId: null },
  });
  expect(rule.ok(), await rule.text()).toBe(true);
  const point = await page.request.patch(`${world.baseURL}/api/time-nodes/t0`, { data: { description: "北衙抄档那一年，灯芯草铺满了库房。" } });
  expect(point.ok(), await point.text()).toBe(true);
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(editor(page)).toBeVisible();

  let list = await search(page, "纸色");
  await list.getByRole("button", { name: "打开写作守则「旧档的纸色前后要一致」的正文" }).click();
  const ruleBox = page.locator(`[data-rule-row="${RULE}"] textarea`);
  await expect(ruleBox).toBeFocused();
  await expect(ruleBox).toHaveAttribute("data-search-flash", "");
  expect(await ruleBox.evaluate((box: HTMLTextAreaElement) => [box.selectionStart, box.selectionEnd])).toEqual([5, 5]);
  await page.keyboard.press("Escape");

  list = await search(page, "灯芯草");
  await list.getByRole("button", { name: "打开时间轴「三年前」的说明" }).click();
  const described = page.locator('[data-pane-fit="时间轴"] textarea[aria-label="描述"]');
  await expect(described).toBeFocused();
  const end = "北衙抄档那一年，灯芯草".length;
  expect(await described.evaluate((box: HTMLTextAreaElement) => [box.selectionStart, box.selectionEnd])).toEqual([end, end]);
});

test("刷新以后回到上次写的地方：还是那一章、滚到那里、光标在那里", async ({ page }) => {
  await seedLongChapter(page);
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("南市", { exact: true }).first().click();
  await expect(editor(page)).toContainText("第300段");
  // 光标放到第 200 段那一句里、把它滚到眼前（作者正写到这里）。
  const target = "第200段，";
  await editor(page).evaluate((root, target) => {
    (root as HTMLElement).focus();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(target);
      if (at < 0) continue;
      getSelection()!.collapse(node, at + target.length);
      node.parentElement?.scrollIntoView({ block: "center" });
      return;
    }
    throw new Error("没有第 200 段");
  }, target);
  const before = await caretOffset(page);
  const scroller = page.locator('[data-page-scroll^="write:manuscript:"]');
  const top = await scroller.evaluate((element) => element.scrollTop);
  expect(top).toBeGreaterThan(1000);
  // 停一下：本机那一格停 800ms 写一次（刷新那一下也会当场写，这里不靠它）。
  await page.waitForTimeout(1_200);

  await page.reload();
  await expect(editor(page)).toContainText("第300段");
  await expect.poll(() => scroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(top - 2);
  expect(Math.abs((await scroller.evaluate((element) => element.scrollTop)) - top)).toBeLessThanOrEqual(2);
  await expect.poll(() => caretOffset(page)).toEqual(before);
  await page.keyboard.insertText("☆");
  await expect(editor(page)).toContainText("第200段，☆巡夜司");
});

test("⌘K 打开再按 Esc：光标回到原来那个字后面；上下键选结果、回车打开", async ({ page }) => {
  await seedLongChapter(page);
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("南市", { exact: true }).first().click();
  await expect(editor(page)).toContainText("第300段");
  await editor(page).evaluate((root) => {
    (root as HTMLElement).focus();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const first = walker.nextNode() as Text;
    getSelection()!.collapse(first, 3);
  });
  const before = await caretOffset(page);
  await page.keyboard.press(HOTKEY);
  await expect(searchBox(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(searchBox(page)).toHaveCount(0);
  await expect(editor(page)).toBeFocused();
  expect(await caretOffset(page)).toEqual(before);
  await page.keyboard.insertText("◇");
  await expect(editor(page)).toContainText("第1段◇，");

  // 上下键选、回车打开。
  const list = await search(page, "青绫");
  const active = list.locator("[data-search-active]");
  const rows = list.getByRole("button");
  await expect(active).toHaveCount(1);
  await expect(active).toHaveAttribute("aria-label", (await rows.nth(0).getAttribute("aria-label"))!);
  await page.keyboard.press("ArrowDown");
  const second = (await rows.nth(1).getAttribute("aria-label"))!;
  await expect(active).toHaveAttribute("aria-label", second);
  await expect(active).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(searchBox(page)).toHaveCount(0);
});

/** 光标底边离正文滚动区底边多远（px）。光标刚打完字、在一行字后面：折叠的选区量得出矩形。 */
const roomBelowCaret = (page: Page) =>
  editor(page).evaluate((root) => {
    const rect = getSelection()!.getRangeAt(0).getBoundingClientRect();
    if (rect.height === 0) throw new Error("光标量不出位置");
    let scroller = (root as HTMLElement).parentElement;
    while (scroller !== null && scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement;
    return scroller!.getBoundingClientRect().bottom - rect.bottom;
  });

test("打字时光标下面留一截空白（章中间、章末）；作者自己往上滚不被拽回去", async ({ page }) => {
  await seedLongChapter(page);
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("南市", { exact: true }).first().click();
  await expect(editor(page)).toContainText("第300段");

  // 章中间：第 150 段末尾贴着滚动区最底下，回车打字。
  await editor(page).evaluate((root) => {
    (root as HTMLElement).focus();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const text = node.textContent ?? "";
      const at = text.indexOf("第150段");
      if (at < 0) continue;
      const end = text.indexOf("\n", at);
      getSelection()!.collapse(node, end < 0 ? text.length : end);
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      let scroller = (root as HTMLElement).parentElement;
      while (scroller !== null && scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement;
      scroller!.scrollTop += range.getBoundingClientRect().bottom - scroller!.getBoundingClientRect().bottom + 4;
      return;
    }
  });
  for (let line = 0; line < 3; line += 1) {
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("又添了一行");
  }
  await expect.poll(() => roomBelowCaret(page)).toBeGreaterThanOrEqual(100);

  // 章末：光标放到最后，滚到底下贴着，回车打字。
  await editor(page).evaluate((root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let last: Text | null = null;
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) last = node as Text;
    getSelection()!.collapse(last!, last!.data.length);
    last!.parentElement?.scrollIntoView({ block: "end" });
  });
  for (let line = 0; line < 4; line += 1) {
    await page.keyboard.press("Enter");
    await page.keyboard.insertText("章末接着写");
  }
  await expect.poll(() => roomBelowCaret(page)).toBeGreaterThanOrEqual(60);

  // 作者自己往上滚：停在滚到的地方。
  const scroller = page.locator('[data-page-scroll^="write:manuscript:"]');
  await editor(page).hover();
  await page.mouse.wheel(0, -600);
  await expect.poll(() => scroller.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeGreaterThan(400);
  const parked = await scroller.evaluate((element) => element.scrollTop);
  await page.waitForTimeout(500);
  expect(await scroller.evaluate((element) => element.scrollTop)).toBe(parked);
});

test("新建章、改完名按回车：光标在那一章的正文里；点 ✓ 一样", async ({ page }) => {
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(editor(page)).toBeVisible();
  const add = page.getByRole("button", { name: "在「卷一 · 青绫」末尾添加章", exact: true });
  await add.click();
  const name = page.getByRole("textbox", { name: /^第\d+章章名$/ });
  await expect(name).toBeFocused();
  await page.keyboard.type("雨夜");
  await page.keyboard.press("Enter");
  await expect(name).toHaveCount(0);
  await expect(editor(page)).toBeFocused();
  await page.keyboard.insertText("第一句。");
  await expect(editor(page)).toHaveText("第一句。");

  await add.click();
  await expect(name).toBeFocused();
  await page.keyboard.type("风停");
  await page.getByRole("button", { name: /^确认第\d+章章名$/ }).click();
  await expect(editor(page)).toBeFocused();
});

test("设置里「快捷键」那一页：一张表，Mac 印 ⌘（拍图）", async ({ page }) => {
  await page.goto(world.baseURL);
  const area = await openSettingsCategory(page, "快捷键");
  const mac = process.platform === "darwin";
  const search = area.locator("section", { has: page.getByRole("heading", { name: "全书", exact: true }) });
  await expect(search.getByRole("row", { name: /搜索全书/ })).toContainText(mac ? "⌘K" : "Ctrl+K");
  await expect(area.getByRole("row", { name: /^章内查找 / })).toContainText(mac ? "⌘F" : "Ctrl+F");
  await expect(area.getByRole("row", { name: /^重做 / }).first()).toContainText(mac ? "⇧⌘Z" : "Ctrl+Shift+Z");
  await expect(area.locator("kbd").first()).toBeVisible();
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, "3-设置-快捷键.png") });
});
