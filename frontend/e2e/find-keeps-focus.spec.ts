import { expect, test, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 章内查找：作者的手在查找框里的时候（打字、输入法上屏、回车、↓ 键、点 ↓ 按钮、点「区分大小写」），焦点一直留在查找框里，正文一个字
 * 都不变（10-14 fe 报的：在查找框里打一个字，第一处命中被选中、焦点跳进正文，后面打的字、回车落进正文换掉命中——「北衙」→「衙衙」，
 * main 13a296d 上就这样）。根因：`PlainTextManuscript` 把命中 `addRange` 进可编辑区，Chrome 把焦点一起挪了进去；现在查找那几下
 * （`ManuscriptReveal.keepFocus`）不碰原生选区，命中画在编辑器自己的选区浮层上。
 *
 * 每一步之后断三样：焦点在「查找」框、框里是打进去的字、正文全文和打开查找前逐字相同（soft，一步红了照样问下一步）；另断命中那一处
 * 看得见（选区浮层有块）。真键盘：`keyboard.type` 逐字打、字间停 250ms；输入法上屏用 `keyboard.insertText`。
 */

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

const editorOf = (page: Page) => page.getByRole("textbox", { name: "章节正文", exact: true });
const needleOf = (page: Page) => page.getByRole("textbox", { name: "查找", exact: true });
const textOf = (page: Page) => editorOf(page).evaluate((node) => node.textContent ?? "");

async function openFind(page: Page): Promise<string> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await page.getByText("青绫纸", { exact: true }).first().click();
  await expect(editorOf(page)).toContainText("这种纸只在北衙内库里有");
  const before = await textOf(page);
  await page.getByRole("button", { name: "章内查找", exact: true }).click();
  await expect(needleOf(page)).toBeFocused();
  return before;
}

/** 这一刻：焦点在哪、查找框里是什么、正文、命中画没画（主界面那一份选区浮层有几块）。 */
async function stateOf(page: Page) {
  return {
    focused: await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName ?? null),
    needle: await needleOf(page).inputValue(),
    text: await textOf(page),
    hitBlocks: await editorOf(page).evaluate(
      (node) =>
        [...document.querySelectorAll("[data-selection-overlay]")]
          .filter((overlay) => overlay.parentElement?.contains(node))
          .flatMap((overlay) => [...overlay.children]).length,
    ),
  };
}

async function check(page: Page, step: string, before: string, needle: string) {
  await page.waitForTimeout(250);
  const now = await stateOf(page);
  expect.soft(now.focused, `${step}：焦点不在查找框`).toBe("查找");
  expect.soft(now.needle, `${step}：查找框里的字不对`).toBe(needle);
  expect.soft(now.text === before, `${step}：正文变了`).toBe(true);
  expect.soft(now.hitBlocks, `${step}：命中那一处没画出来`).toBeGreaterThan(0);
}

test("逐字打两个字（字间 250ms），再按回车、↓ 键、点 ↓ 按钮、点「区分大小写」：焦点一直在查找框，正文一字不变，命中看得见", async ({ page }) => {
  const before = await openFind(page);
  await page.keyboard.type("北", { delay: 0 });
  await check(page, "打「北」", before, "北");
  await page.keyboard.type("衙", { delay: 0 });
  await check(page, "打「衙」", before, "北衙");
  await expect(page.getByRole("search", { name: "章内查找" })).toContainText("第 1 / 共");
  await page.keyboard.press("Enter");
  await check(page, "回车", before, "北衙");
  await expect(page.getByRole("search", { name: "章内查找" })).toContainText("第 2 / 共");
  await page.keyboard.press("ArrowDown");
  await check(page, "↓ 键", before, "北衙");
  await page.getByRole("button", { name: "下一处", exact: true }).click();
  await check(page, "点 ↓ 按钮", before, "北衙");
  await page.getByText("区分大小写", { exact: true }).click();
  await check(page, "点「区分大小写」", before, "北衙");
  // 再接着打一个字：还进查找框。
  await page.keyboard.type("内", { delay: 0 });
  await check(page, "接着打「内」", before, "北衙内");
});

test("输入法一次上屏两个字、再上屏一个（`insertText`）：焦点一直在查找框，正文一字不变", async ({ page }) => {
  const before = await openFind(page);
  await page.keyboard.insertText("北衙");
  await check(page, "上屏「北衙」", before, "北衙");
  await page.keyboard.insertText("内");
  await check(page, "上屏「内」", before, "北衙内");
  await page.keyboard.press("Enter");
  await check(page, "回车", before, "北衙内");
});

for (const how of ["Esc", "×"] as const) {
  test(`关查找（${how}）：停着的那一处变成正文里真的选区、焦点回正文，正文一字不变`, async ({ page }) => {
    const before = await openFind(page);
    await page.keyboard.insertText("北衙");
    await page.keyboard.press("Enter");
    await check(page, "停到第 2 处", before, "北衙");
    if (how === "Esc") await page.keyboard.press("Escape");
    else await page.getByRole("button", { name: "关闭章内查找" }).click();
    await expect(needleOf(page)).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null)).toBe("章节正文");
    const selected = await editorOf(page).evaluate((node) => {
      const selection = window.getSelection();
      if (selection === null || selection.rangeCount === 0 || !node.contains(selection.anchorNode)) return null;
      const range = selection.getRangeAt(0);
      const head = document.createRange();
      head.setStart(node, 0);
      head.setEnd(range.startContainer, range.startOffset);
      return { text: selection.toString(), at: head.toString().length };
    });
    // 停着的是第 2 处「北衙」：选中的就是它（按全文里的位置认，不只认字）。
    const second = before.indexOf("北衙", before.indexOf("北衙") + 1);
    expect(second).toBeGreaterThan(0);
    expect(selected).toEqual({ text: "北衙", at: second });
    expect(await textOf(page)).toBe(before);
    // 底栏引用条印的是这一段。
    await expect(page.getByRole("group", { name: "引用" })).toContainText("北衙");
  });
}

/** 在正文里真选中 `needle` 第一次出现的那一段（按 `textContent` 的位置走文本节点，`addRange` 后浏览器自己派 `selectionchange`）。 */
async function selectInEditor(page: Page, needle: string): Promise<void> {
  await editorOf(page).evaluate((node, word) => {
    const at = (node.textContent ?? "").indexOf(word);
    if (at < 0) throw new Error(`正文里没有「${word}」`);
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let seen = 0;
    let started = false;
    for (let text = walker.nextNode(); text !== null; text = walker.nextNode()) {
      const length = text.textContent?.length ?? 0;
      if (!started && at < seen + length) {
        range.setStart(text, at - seen);
        started = true;
      }
      if (started && at + word.length <= seen + length) {
        range.setEnd(text, at + word.length - seen);
        break;
      }
      seen += length;
    }
    (node as HTMLElement).focus();
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, needle);
  await expect(page.getByRole("group", { name: "引用" })).toContainText(needle);
}

/**
 * 通读清单 11（CONTROL 12-22 手试）：查找条开着、点进正文，再按 ⌘F 接着打字——~~光标留在正文、打的字写进正文~~。判据：正文一个字不变、字进了查找框。
 * 框里原来的字全选着，打的字换掉它（同浏览器、常见编辑器）；替换为那一格的字照留、查找条不关。
 */
test("查找条开着时点进正文、再按 ⌘F、接着打字：正文一字不变，字进了查找框（换掉原来全选着的字），替换为照留", async ({ page }) => {
  const before = await openFind(page);
  await page.keyboard.insertText("北衙");
  await check(page, "上屏「北衙」", before, "北衙");
  const replace = page.getByRole("textbox", { name: "替换为", exact: true });
  await replace.fill("南衙");
  await editorOf(page).click();
  await expect(editorOf(page)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+f");
  await expect(needleOf(page)).toBeFocused();
  await page.keyboard.type("内", { delay: 0 });
  await check(page, "再按 ⌘F 后打「内」", before, "内");
  await expect(replace).toHaveValue("南衙");
  await expect(page.getByRole("search", { name: "章内查找" })).toBeVisible();
});

test("正文里选着一段字时按 ⌘F：那段字填进查找框并全选；查找条开着时再选一段再按，换成新选的那段；接着打字正文一字不变", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await page.getByText("青绫纸", { exact: true }).first().click();
  await expect(editorOf(page)).toContainText("这种纸只在北衙内库里有");
  const before = await textOf(page);
  await selectInEditor(page, "内库");
  await page.keyboard.press("ControlOrMeta+f");
  await expect(needleOf(page)).toBeFocused();
  await expect(needleOf(page)).toHaveValue("内库");
  expect(await needleOf(page).evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd])).toEqual([0, 2]);
  await check(page, "选着「内库」按 ⌘F", before, "内库");
  await selectInEditor(page, "北衙");
  await page.keyboard.press("ControlOrMeta+f");
  await expect(needleOf(page)).toBeFocused();
  await expect(needleOf(page)).toHaveValue("北衙");
  await page.keyboard.type("纸", { delay: 0 });
  await check(page, "开着时选「北衙」再按 ⌘F、打「纸」", before, "纸");
});

test("「替换」：替的是停着的那一处，正文只变那一处；焦点不进正文", async ({ page }) => {
  const before = await openFind(page);
  await page.keyboard.insertText("北衙");
  await check(page, "上屏「北衙」", before, "北衙");
  await page.getByRole("textbox", { name: "替换为", exact: true }).fill("南衙");
  await page.getByRole("button", { name: "替换", exact: true }).click();
  const first = before.indexOf("北衙");
  const expected = `${before.slice(0, first)}南衙${before.slice(first + 2)}`;
  await expect.poll(() => textOf(page)).toBe(expected);
  expect(await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? null)).not.toBe("章节正文");
});
