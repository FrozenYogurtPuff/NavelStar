import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { readChapterTextFromDisk } from "./lib/db";
import { startSampleEchoWorld, type World } from "./lib/world";

/**
 * 按过回车以后的偏移（单子 order-fe-editor-b2 第三条；exp 11-03 审 main b0f3444 的 W3 / H3）。
 *
 * Chromium 按回车把新的一段包进一个 `<div>`，存的字里块和块之间算一个换行（照屏幕的样子数，`src/editorOffsets.ts` 的 `editorText`）。~~偏移用 `Range#toString` 数~~：块边界一个不算，这一次打开里
 * 每按一次回车，后面的偏移就少算一格——exp 复跑：打三段，选「丑寅」，引用栏是「段子」；工具栏「粘贴」存到了光标前两格。现在偏移和存的字是同一份数出来的
 * （`src/editorOffsets.ts`）。末尾两条在回车两次造出来的空行（`<div><br></div>`）前后各做一处（单子 order-fe-editor-r 第一条：空行存成 `\n\n`，偏移跟着
 * 同一个规矩）。
 *
 * 每一条都是在空章里真按回车打出三段（DOM 里真有那两个 `<div>`），再在最后一段上做：选字 → 引用栏和发出去的请求体；工具栏「粘贴」→ 存下的位置；
 * 章内查找 → 高亮落在哪；中间夹一次多段的纯文字粘贴（第四条之后粘贴都是纯文字）以后再选。真浏览器、产品原样的后端，不拦网络（README 第 1 条）；
 * 请求体只听不拦（`page.waitForRequest`，同 `context-kinds.spec.ts`）。
 */
const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startSampleEchoWorld();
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
test.use({ viewport: { width: 1440, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });

const P1 = "甲段一二三四五。";
const P2 = "乙段六七八九十。";
const P3 = "丙段子丑寅卯辰巳。";

const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const saveStatus = (page: Page): Locator => page.getByRole("banner").getByText(/^(已保存|保存中|未保存)$/);
const quote = (page: Page): Locator => page.locator("[data-quote-text]").filter({ visible: true }).first();

async function openChapter(page: Page, title: string) {
  await page.getByRole("complementary").first().getByText(title, { exact: true }).first().click();
  await expect(editor(page)).toBeVisible();
}

async function savedIs(page: Page, world: World, want: string) {
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, "南市"), { timeout: 15_000 }).toBe(want);
  await expect(saveStatus(page)).toHaveText("已保存");
}

/** 空章「南市」里真按回车打三段：DOM 里是浏览器自己包的那两个 `<div>`（不是重铺过的平的样子）。 */
async function typeThreeParagraphs(page: Page, world: World) {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await openChapter(page, "南市");
  await editor(page).click();
  await editor(page).pressSequentially(P1);
  await page.keyboard.press("Enter");
  await editor(page).pressSequentially(P2);
  await page.keyboard.press("Enter");
  await editor(page).pressSequentially(P3);
  await savedIs(page, world, `${P1}\n${P2}\n${P3}`);
  expect(await editor(page).evaluate((root) => root.querySelectorAll("div").length)).toBe(2);
}

/** 选中正文里 `needle` 那几个字（作者拖着选的那一下，用选区 API 放；之后的 `selectionchange` 照常走）。`caret` 给了就只放一个光标，在 `needle` 后面。 */
async function select(page: Page, needle: string, caret = false) {
  await editor(page).evaluate(
    (root, { needle, caret }) => {
      (root as HTMLElement).focus();
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const at = (node.textContent ?? "").indexOf(needle);
        if (at < 0) continue;
        if (caret) getSelection()!.collapse(node, at + needle.length);
        else getSelection()!.setBaseAndExtent(node, at, node, at + needle.length);
        return;
      }
      throw new Error(`正文里没有「${needle}」`);
    },
    { needle, caret },
  );
}

test("真回车打三段，选中最后一段里的「丑寅」：引用栏是「丑寅」，发出去的请求体里也是「丑寅」", async ({ page, world }) => {
  test.setTimeout(90_000);
  await typeThreeParagraphs(page, world);
  await select(page, "丑寅");
  await expect(quote(page)).toHaveText("“丑寅”");

  const request = page.waitForRequest((item) => item.url().includes("/api/agent/chat") && item.method() === "POST");
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("这两个字换个说法");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const body = JSON.parse((await request).postData() ?? "{}") as { forwardedProps?: { contextText?: string } };
  expect(body.forwardedProps?.contextText ?? "").toContain("选区：丑寅");
  expect(body.forwardedProps?.contextText ?? "").not.toContain("选区：段子");
});

test("真回车打三段，光标停在最后一段「丑」后面，按工具栏「粘贴」：存下的字里，粘贴的内容在光标处", async ({ page, world }) => {
  test.setTimeout(90_000);
  await typeThreeParagraphs(page, world);
  await page.evaluate(() => navigator.clipboard.writeText("【插】"));
  await select(page, "丑", true);
  await page.getByRole("toolbar", { name: "正文编辑" }).getByRole("button", { name: "粘贴", exact: true }).click();
  await savedIs(page, world, `${P1}\n${P2}\n丙段子丑【插】寅卯辰巳。`);
});

test("真回车打三段，章内查找最后一段里的「寅卯」：高亮落在那两个字上", async ({ page, world }) => {
  test.setTimeout(90_000);
  await typeThreeParagraphs(page, world);
  await page.getByRole("button", { name: "章内查找", exact: true }).click();
  const find = page.getByRole("textbox", { name: "查找", exact: true });
  await expect(find).toBeFocused();
  await find.fill("寅卯");
  // 命中画在选区浮层上（查找时不动原生选区，`ManuscriptReveal.keepFocus`），字色那一层登记在 `::highlight(manuscript-kept-selection)` 里：读它圈住的字。
  await expect
    .poll(() =>
      page.evaluate(() => {
        const highlight = CSS.highlights.get("manuscript-kept-selection");
        return highlight === undefined ? [] : [...highlight].map((range) => (range as Range).toString());
      }),
    )
    .toEqual(["寅卯"]);
  await expect(quote(page)).toHaveText("“寅卯”");
});

test("中间夹一次多段的纯文字粘贴（⌘V）以后，选中最后一段里的字：引用栏照样是选中的那几个字", async ({ page, world }) => {
  test.setTimeout(90_000);
  await typeThreeParagraphs(page, world);
  await page.evaluate(() => navigator.clipboard.writeText("插进来第一段。\n插进来第二段。"));
  await select(page, "六七", true);
  await page.keyboard.press(process.platform === "darwin" ? "Meta+v" : "Control+v");
  await savedIs(page, world, `${P1}\n乙段六七插进来第一段。\n插进来第二段。八九十。\n${P3}`);
  await select(page, "辰巳");
  await expect(quote(page)).toHaveText("“辰巳”");
  await select(page, "插进来第二");
  await expect(quote(page)).toHaveText("“插进来第二”");
});

/**
 * 空章「南市」里真按回车打两段、中间空一行（回车两次：DOM 里是浏览器自己造的空行 `<div><br></div>`，单子 order-fe-editor-r 第一条）。存的字照屏幕的
 * 样子数（空一行就是 `\n\n`），偏移跟着同一个规矩——两套各数各的，空行后面的偏移就差一格。
 */
async function typeAroundBlankLine(page: Page, world: World) {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await openChapter(page, "南市");
  await editor(page).click();
  await editor(page).pressSequentially(P1);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await editor(page).pressSequentially(P3);
  await savedIs(page, world, `${P1}\n\n${P3}`);
  expect(await editor(page).evaluate((root) => root.querySelectorAll("div > br:only-child").length)).toBe(1);
}

test("回车两次空一行，空行前后各选一处：引用栏是选中的那几个字；空行后面那一处，发出去的请求体里也是它", async ({ page, world }) => {
  test.setTimeout(90_000);
  await typeAroundBlankLine(page, world);
  await select(page, "二三");
  await expect(quote(page)).toHaveText("“二三”");
  await select(page, "丑寅");
  await expect(quote(page)).toHaveText("“丑寅”");

  const request = page.waitForRequest((item) => item.url().includes("/api/agent/chat") && item.method() === "POST");
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("这两个字换个说法");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const body = JSON.parse((await request).postData() ?? "{}") as { forwardedProps?: { contextText?: string } };
  expect(body.forwardedProps?.contextText ?? "").toContain("选区：丑寅");
});

test("回车两次空一行，章内查找空行前后的字：高亮各落在那几个字上", async ({ page, world }) => {
  test.setTimeout(90_000);
  await typeAroundBlankLine(page, world);
  await page.getByRole("button", { name: "章内查找", exact: true }).click();
  const find = page.getByRole("textbox", { name: "查找", exact: true });
  await expect(find).toBeFocused();
  const highlighted = () =>
    page.evaluate(() => {
      const highlight = CSS.highlights.get("manuscript-kept-selection");
      return highlight === undefined ? [] : [...highlight].map((range) => (range as Range).toString());
    });
  await find.fill("二三");
  await expect.poll(highlighted).toEqual(["二三"]);
  await find.fill("寅卯");
  await expect.poll(highlighted).toEqual(["寅卯"]);
  await expect(quote(page)).toHaveText("“寅卯”");
});
