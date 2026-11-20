import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { readChapterTextFromDisk } from "./lib/db";
import { startSampleWorld, type World } from "./lib/world";
import { pickOpenCopy, railItem } from "./lib/nav";

/**
 * 屏幕上空几行，书里就存几行（单子 order-fe-editor-r 第一条；exp 11-04 审 main 355586f 的 R1）。
 *
 * Chromium 回车造出来的空行是 `<div><br></div>`。~~存字取 `innerText`~~：它在那里数三个换行（块前 1 + `<br>` 1 + 块后 1），屏幕上只空一行——章末回车两次
 * 再打「新的一段」存成 `\n\n\n新的一段`，粘贴 `甲\n\n乙` 存成 `甲\n\n\n乙`，刷新 / 换章以后屏幕上空两行。现在存的字照屏幕的样子数（`src/editorOffsets.ts`
 * 抬头），浏览器回车包的 `<div>` 上那道段距也只在重铺以后那里也有段距的地方给（`PlainTextManuscript` 的 `markBlockGaps`），刷新前后那一段在同一个位置。
 *
 * 每一条：真按键 / 真 ⌘V → 断存下的字 → 量那一段离编辑区顶多远 → 换章再换回来（重铺，同刷新）→ 再量，一样。真浏览器、产品原样的后端，不拦网络
 * （README 第 1 条）。段中一次回车、Shift+回车在 `enter-paragraphs.spec.ts`（一字不改）。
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
// 高一点：样例书第 3 章整章摆得下。
test.use({ viewport: { width: 1440, height: 1300 }, permissions: ["clipboard-read", "clipboard-write"] });

/** 样例书第 3 章「青绫纸」原文（`backend/seed/sample_work.json`）的最后一段。 */
const LAST = "可火光已经亮了。";
const PASTE = process.platform === "darwin" ? "Meta+v" : "Control+v";

const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const saveStatus = (page: Page): Locator => page.locator("[data-book-title-row]").getByText(/^(已保存|保存中|未保存)$/);

async function openChapter(page: Page, title: string) {
  await page.getByRole("complementary").first().getByText(title, { exact: true }).first().click();
  // 换走再换回来、刷新以后标签记录摆回来的：那一章开着（作者 11-19 多开，单子 order-1119-layout-text D 第 2 条：点到已经开着的弹小列表，点头一行切过去，`pickOpenCopy`）。
  await pickOpenCopy(page);
  await expect(editor(page)).toBeVisible();
}

async function openWriting(page: Page, title: string) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await openChapter(page, title);
}

/** 光标放到这一章末尾、焦点进正文（同 `editor-outside-caret.spec.ts`）。 */
async function caretAtEnd(page: Page) {
  await editor(page).evaluate((root) => {
    (root as HTMLElement).focus();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let last: Text | null = null;
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) last = node as Text;
    if (last === null) getSelection()!.collapse(root, 0);
    else getSelection()!.collapse(last, last.data.length);
  });
}

async function savedIs(page: Page, world: World, title: string, want: string) {
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, title), { timeout: 15_000 }).toBe(want);
  await expect(saveStatus(page)).toHaveText("已保存");
}

/** 正文里 `needle` 第一个字的顶边离编辑区顶多少像素（那一段的位置）。 */
const topOf = (page: Page, needle: string) =>
  editor(page).evaluate((root, needle) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(needle);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      const rect = [...range.getClientRects()].find((one) => one.width > 0)!;
      return Math.round(rect.top - root.getBoundingClientRect().top);
    }
    throw new Error(`正文里没有「${needle}」`);
  }, needle);

/** 换到别的章再换回来：整章按存下的字重铺（同刷新、同作者换章回来）。 */
async function reopen(page: Page, title: string) {
  await openChapter(page, "入司");
  await openChapter(page, title);
}

test("章末回车两次再写「新的一段」：存的是 \\n\\n新的一段（屏幕上空一行），刷新前后那一段在同一个位置", async ({ page, world }) => {
  test.setTimeout(90_000);
  await openWriting(page, "青绫纸");
  const original = readChapterTextFromDisk(world.packagePath, "青绫纸");
  expect(original.endsWith(LAST)).toBe(true);
  await caretAtEnd(page);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("新的一段");
  // 空行是浏览器自己造的那一种（`<div><br></div>`），不是重铺过的平的样子。
  expect(await editor(page).evaluate((root) => root.querySelectorAll("div > br:only-child").length)).toBe(1);
  await savedIs(page, world, "青绫纸", `${original}\n\n新的一段`);
  const typed = await topOf(page, "新的一段");
  await reopen(page, "青绫纸");
  await expect(editor(page)).toContainText("新的一段");
  expect(await topOf(page, "新的一段")).toBe(typed);
});

/*
  粘贴进来的空行去掉（作者 11-19，单子 order-1119-layout-text B 第 7 条）：~~存的就是「甲\n\n乙」~~ 现在存「甲\n乙」。这一条原来守的「粘出来的空行数成
  3 个换行」粘贴这一路已经造不出来了（同一件事回车造的空行由上一条、末一条守）；留下的是粘完以后「乙」那一段（浏览器包的 `<div>`、这回带段距）和换章重铺以后
  在同一个位置。
*/
test("粘贴「甲\\n\\n乙」（⌘V）：空行去掉，存的是「甲\\n乙」，刷新前后「乙」在同一个位置", async ({ page, world }) => {
  test.setTimeout(90_000);
  await openWriting(page, "南市");
  await editor(page).click();
  await page.evaluate(() => navigator.clipboard.writeText("甲\n\n乙"));
  await page.keyboard.press(PASTE);
  await savedIs(page, world, "南市", "甲\n乙");
  const pasted = await topOf(page, "乙");
  await reopen(page, "南市");
  await expect(editor(page)).toContainText("乙");
  expect(await topOf(page, "乙")).toBe(pasted);
});

/** 样例那种一段话，第 `i` 段（同 exp 第六轮量粘贴卡多久那一份 `probe-paste-perf.mjs`）。 */
const paragraph = (i: number) => `第${i}段，夜雨打在青瓦上，巡夜司的灯笼一盏一盏亮过去，没有人说话。`;

test("粘一大段空行隔开的字（200 段，⌘V）：空行去掉、每段一行；整章 layout 不随段数一遍遍重建、data-tight 不随攒下的 input 一遍遍对；存的是去掉空行的那一串，每一段都加段距，刷新前后最后一段在同一个位置", async ({ page, world }) => {
  test.setTimeout(120_000);
  // 数整章 layout 重建了几遍（EXP-BATCH6 单 24 · R4）：`editorOffsets` 的 `buildLayout` 给正文里每个元素问一次 `getComputedStyle`，
  // 调的次数 ÷ 元素数 ≈ 重建了几遍。~~问一个 `<div>` 的字头、改一个 `data-tight`~~：改完那一下 layout 作废，下一个又整章重建，标几个就重建几遍。
  // 再数 `data-tight` 对了几遍：`markBlockGaps` 每对一遍，给每个 `<div>` 问一次 `hasAttribute("data-tight")`。一次粘几百段，Chromium 把每一小步的
  // `input` 攒到最后一起派（200 段空行隔开是 600 个），~~每一个都对一遍~~——DOM 没再动就不该再对。
  await page.addInitScript(() => {
    const original = window.getComputedStyle.bind(window);
    let calls = 0;
    window.getComputedStyle = ((element: Element, pseudo?: string | null) => {
      calls += 1;
      return original(element, pseudo);
    }) as typeof window.getComputedStyle;
    const hasAttribute = Element.prototype.hasAttribute;
    let tightChecks = 0;
    Element.prototype.hasAttribute = function (name: string) {
      if (name === "data-tight") tightChecks += 1;
      return hasAttribute.call(this, name);
    };
    (window as unknown as { styleCalls: () => number }).styleCalls = () => calls;
    (window as unknown as { tightChecks: () => number }).tightChecks = () => tightChecks;
  });
  await openWriting(page, "南市");
  await editor(page).click();
  const text = Array.from({ length: 200 }, (_, i) => paragraph(i + 1)).join("\n\n");
  await page.evaluate((text) => navigator.clipboard.writeText(text), text);
  const before = await page.evaluate(() => {
    const counters = window as unknown as { styleCalls: () => number; tightChecks: () => number };
    return { calls: counters.styleCalls(), checks: counters.tightChecks() };
  });
  await page.keyboard.press(PASTE);
  // 空行去掉（单子 order-1119-layout-text B 第 7 条）：~~存的字一字不差~~，存的是每段一行的那一串。
  await savedIs(page, world, "南市", text.replaceAll("\n\n", "\n"));
  const { calls, checks, elements, blocks, tight } = await editor(page).evaluate((root, before) => {
    const counters = window as unknown as { styleCalls: () => number; tightChecks: () => number };
    return {
      calls: counters.styleCalls() - before.calls,
      checks: counters.tightChecks() - before.checks,
      elements: root.querySelectorAll("*").length,
      blocks: root.querySelectorAll(":scope > div").length,
      tight: root.querySelectorAll(":scope > div[data-tight]").length,
    };
  }, before);
  // 浏览器自己包的那一两百个 `<div>` 还在（没重铺过）：数的就是边粘边标的那一条路。~~几百个（空行也包一个）~~：空行去掉了，每段一个。
  expect(blocks).toBeGreaterThanOrEqual(199);
  // 每段一行（正好一个 `\n` 分段），重铺以后段和段之间都有段距占位：浏览器包的 `<div>` 一个都不标 `data-tight`。~~每一个都标~~：那是空行隔开的时候。
  expect(tight).toBe(0);
  const rebuilds = calls / elements;
  // 数记进报告（绿的时候也看得见量到多少）：底子 38e8962 上是 238203 次 ÷ 597 个元素 ≈ 399 遍——浏览器包的每个 `<div>` 一遍。
  test.info().annotations.push({ type: "layout-rebuilds", description: `getComputedStyle ${calls} 次、正文里 ${elements} 个元素、约 ${rebuilds.toFixed(1)} 遍` });
  const marks = checks / blocks;
  test.info().annotations.push({ type: "tight-marks", description: `hasAttribute("data-tight") ${checks} 次、${blocks} 个 <div>、约 ${marks.toFixed(1)} 遍` });
  expect(rebuilds, `getComputedStyle ${calls} 次、正文里 ${elements} 个元素`).toBeLessThanOrEqual(10);
  expect(marks, `hasAttribute("data-tight") ${checks} 次、${blocks} 个 <div>`).toBeLessThanOrEqual(5);
  const last = paragraph(200);
  const pasted = await topOf(page, last);
  await reopen(page, "南市");
  await expect(editor(page)).toContainText(last);
  expect(await topOf(page, last)).toBe(pasted);
});

test("屏幕上连着空两行（章末回车三次）：存两行空行，刷新前后那一段在同一个位置", async ({ page, world }) => {
  test.setTimeout(90_000);
  await openWriting(page, "青绫纸");
  const original = readChapterTextFromDisk(world.packagePath, "青绫纸");
  await caretAtEnd(page);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.keyboard.insertText("新的一段");
  expect(await editor(page).evaluate((root) => root.querySelectorAll("div > br:only-child").length)).toBe(2);
  await savedIs(page, world, "青绫纸", `${original}\n\n\n新的一段`);
  const typed = await topOf(page, "新的一段");
  await reopen(page, "青绫纸");
  await expect(editor(page)).toContainText("新的一段");
  expect(await topOf(page, "新的一段")).toBe(typed);
});
