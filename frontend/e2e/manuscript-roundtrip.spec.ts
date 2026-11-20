import { expect, test, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { pickOpenCopy, railItem } from "./lib/nav";

/**
 * **取出来的字，和写进去的一字不差。**
 *
 * 这一条守的是整个正文那一层最贵的一件事：正文那串字和它的偏移量，是 AI 的「改第 5 段」、
 * live 的 diff、光标换算共同依赖的东西。任何一处让取字多出或少掉一个字符，那些定位会整体
 * 错位——**而屏幕上完全看不出来**。作者那本书 161 万字，错位之后没人找得回来。
 *
 * 所以每一件「只该影响怎么画」的事，都要在这里再过一遍：
 *
 * - 段与段之间那个**不含文字的占位**（2026-09-20 加的，让单个 `\n` 分的段看得出来）；
 * - 排版那五样（字体、字号、宽度、背景、**首行缩进**）。
 *
 * 首行缩进是这一族里最容易走错的一条：用 `text-indent` 画是对的，往正文里插两个全角空格
 * 屏幕上看起来一模一样——而那正是这条用例要拦的事。
 *
 * **三条取字路都问**：`innerText`（换行按块算）、`textContent`（只拼文本节点）、
 * `Range#toString()`（选区取字，AI 的选区和光标走的就是它）。只问一条的话，一个只污染
 * 另外两条的改动会照样绿。
 *
 * 这一份的第一版是 CONTROL 2026-09-20 的一次性探针，这里把它固化下来，并且**在每一样
 * 排版设置打开的情况下各跑一遍**。
 */

/*
  整份共用一个世界，标签记录跟着书走：章树里点的那一章常常已经在一个标签里开着（换走再换回来、上一条开过的）——作者 11-19 多开起点到开着的弹小列表
  （单子 order-1119-layout-text D 第 2 条），点头一行切过去（`pickOpenCopy`），同从前点一下就切过去。
*/
let world: World;

/** 第一段特意长到会自动折行——折行和分段都得在，不然这条用例问不到「哪一种换行」。 */
const P1 = "雨落到第三更才停，沈砚站在巡夜司的廊下，手里那封未拆的信被潮气浸透了一角。";
const P2 = "信是用旧年的青绫纸封的。";
const P3 = "他把信收进袖里，没有拆。";
const WRITTEN = [P1, P2, P3].join("\n");

test.beforeAll(async () => {
  world = await startSampleWorld();
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

/** 打开创作页，在空章「南市」里铺三段（中间真的按回车）。 */
async function writeThreeParagraphs(page: Page) {
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await page.getByText("南市", { exact: true }).first().click();
  await pickOpenCopy(page);
  const editor = page.getByRole("textbox", { name: "章节正文" });
  await expect(editor).toBeVisible();
  await editor.click();
  /*
   * **先清空。** 整份用例共用一个世界（`beforeAll` 起一次），每一条都往同一章里写——
   * 不清的话第二条拿到的是「三段 × 2」，而红出来的样子是「取字多了一份」，看着像占位
   * 污染了取字。2026-09-20 实测踩过一次，红的是夹具不是产品。
   */
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  await editor.pressSequentially(P1);
  await page.keyboard.press("Enter");
  await editor.pressSequentially(P2);
  await page.keyboard.press("Enter");
  await editor.pressSequentially(P3);
  return editor;
}

/** 换走再换回来：走「重新铺一遍」那条路——作者打开一本已有的书走的就是它。 */
async function reload(page: Page) {
  await page.getByText("火班", { exact: true }).first().click();
  await pickOpenCopy(page);
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await page.getByText("南市", { exact: true }).first().click();
  await pickOpenCopy(page);
  await expect(page.getByRole("textbox", { name: "章节正文" })).toContainText("青绫纸");
}

/** 三条取字路各取一次，外加屏幕上真的画出了什么（拿来确认设置确实生效了）。 */
async function readBack(page: Page) {
  return page.evaluate(() => {
    const ed = document.querySelector(
      "[role='textbox'][aria-label='章节正文']",
    ) as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(ed);
    const style = getComputedStyle(ed);
    return {
      innerText: (ed.innerText ?? "").replace(/\n+$/, ""),
      textContent: ed.textContent ?? "",
      rangeText: range.toString().replace(/\n+$/, ""),
      fontSize: style.fontSize,
      fontFamily: style.fontFamily,
      textIndent: style.textIndent,
      // 底色在**滚动那一层**上，不是正文的父节点（父节点是限宽那一列，它没有底色）。
      background: getComputedStyle(
        ed.closest("[class*='overflow-y-auto']") as HTMLElement,
      ).backgroundColor,
    };
  });
}

/** 逐条断言：三条路取出来的都是写进去的那一份，一个字符不多不少。 */
function expectClean(got: Awaited<ReturnType<typeof readBack>>) {
  // 1) innerText：段与段之间**恰好一个** \n。
  expect(got.innerText).toBe(WRITTEN);
  // 2) textContent：占位不含文字，所以它把三段紧挨着接起来（这一条只问「没有多余字符」）。
  expect(got.textContent.replace(/\n/g, "")).toBe([P1, P2, P3].join(""));
  // 3) Range#toString()：同 1。AI 的选区和光标偏移走的就是这一条。
  expect(got.rangeText).toBe(WRITTEN);
  // 4) 字数：三段加起来多少字，取出来就该是多少字。占位、缩进，一个字都不许贡献。
  expect(got.textContent.replace(/\n/g, "").length).toBe(
    P1.length + P2.length + P3.length,
  );
  // 5) 直说一遍：没有任何一处被塞进空白。首行缩进插空格的做法在这里当场露馅。
  expect(got.textContent).not.toMatch(/[　\t]/);
}

/**
 * 打开排版面板，在某一格里点一档。~~「首行缩进」那一格点「2 字」~~：作者 11-19 的文本设置里首行缩进在「特殊格式」（缺省度量值 2 字符，单子
 * order-1119-layout-text B），那一格改成选「首行缩进」。
 */
async function pickSetting(page: Page, group: string, option: string) {
  await page.getByRole("button", { name: "排版设置" }).click();
  const panel = page.getByRole("group", { name: "排版" });
  if (group === "首行缩进") {
    await panel.getByRole("combobox", { name: "特殊格式" }).selectOption("first");
    await expect(panel.getByRole("textbox", { name: "度量值" })).toHaveValue(option.replace(" 字", ""));
  } else await panel.getByRole("group", { name: group }).getByRole("button", { name: option, exact: true }).click();
  // ~~按名字认（不带 exact）~~：11-19 起宽度多了「很窄」「很宽」，「窄」会认到两颗——收紧成整名相同。
  // 收起来，免得这一片盖住后面要点的东西。
  await page.keyboard.press("Escape");
}

test("默认排版：三条取字路都和写进去的一字不差", async ({ page }) => {
  await writeThreeParagraphs(page);
  await reload(page);
  expectClean(await readBack(page));
});

test("首行缩进 2 字：屏幕上缩进了，正文里一个空格都没多", async ({ page }) => {
  await writeThreeParagraphs(page);
  await pickSetting(page, "首行缩进", "2 字");
  await reload(page);

  const got = await readBack(page);
  // 正向对照：**这一档真的生效了**。没有这一句，下面那些 `not` 可能只是因为设置没点上。
  expect(got.textIndent).toContain("each-line");
  expectClean(got);

  /*
   * 再往前一步：每一段的**第一行**真的往右挪了，而折行没有。缩进如果是靠往正文里插
   * 空格实现的，上面那几条会红；如果 `each-line` 漏了，这一条会红（只有整篇第一行缩进）。
   */
  const lefts = await page.evaluate(() => {
    const ed = document.querySelector(
      "[role='textbox'][aria-label='章节正文']",
    ) as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(ed);
    return [...range.getClientRects()]
      .filter((r) => r.width > 0 && r.height > 0)
      .map((r) => Math.round(r.left));
  });
  const leftmost = Math.min(...lefts);
  const indented = lefts.filter((one) => one > leftmost);
  // 三段 → 三行首行缩进；第一段折了行，那一行不缩进，所以「没缩进的」至少有一行。
  expect(indented.length).toBeGreaterThanOrEqual(3);
  expect(lefts.length).toBeGreaterThan(indented.length);
});

test("字号 28：正文变大了，取出来的字一个不变", async ({ page }) => {
  await writeThreeParagraphs(page);
  await pickSetting(page, "字号", "28");
  await reload(page);

  const got = await readBack(page);
  expect(got.fontSize).toBe("28px");
  expectClean(got);
});

test("宽度「窄」：正文那一列窄了，取出来的字一个不变", async ({ page }) => {
  await writeThreeParagraphs(page);
  await pickSetting(page, "宽度", "窄");
  await reload(page);

  const column = await page.evaluate(() => {
    const ed = document.querySelector(
      "[role='textbox'][aria-label='章节正文']",
    ) as HTMLElement;
    return Math.round((ed.parentElement as HTMLElement).getBoundingClientRect().width);
  });
  // 「标准」是 760，「窄」是 620。断的是**真的窄了**，不是「有个 max-width」。
  expect(column).toBeLessThan(760);
  expectClean(await readBack(page));
});

test("字体与背景各换一档：画出来变了，取出来的字一个不变", async ({ page }) => {
  await writeThreeParagraphs(page);
  const before = await readBack(page);
  await pickSetting(page, "字体", "楷体");
  await pickSetting(page, "背景", "夜间");
  await reload(page);

  const got = await readBack(page);
  expect(got.fontFamily).not.toBe(before.fontFamily);
  expect(got.background).not.toBe(before.background);
  expectClean(got);
});

test("五样一起开着，取出来的字仍旧一字不差", async ({ page }) => {
  await writeThreeParagraphs(page);
  await pickSetting(page, "字体", "黑体");
  await pickSetting(page, "字号", "24");
  await pickSetting(page, "宽度", "窄");
  await pickSetting(page, "背景", "米黄");
  await pickSetting(page, "首行缩进", "2 字");
  await reload(page);

  const got = await readBack(page);
  expect(got.fontSize).toBe("24px");
  expect(got.textIndent).toContain("each-line");
  expectClean(got);
});
