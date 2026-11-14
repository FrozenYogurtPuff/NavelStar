import { expect, test as base, type CDPSession, type Locator, type Page } from "@playwright/test";
import { readChapterTextFromDisk } from "./lib/db";
import { startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 粘贴、拖放一律按纯文本插（单子 order-fe-editor-b2 第四条；exp 11-03 审 main b0f3444 的 W7 / M3）。
 *
 * ~~交给浏览器~~：从 Word、网页、微信粘进来，Chromium 把剪贴板里的 HTML 原样插进正文——屏幕上有粗体、颜色、图片，存下的是 `innerText`（`<p>` 还
 * 多出一行空行），刷新以后格式、图都没了。现在取 `text/plain`、`\r\n` / `\r` 规整成 `\n`，`execCommand("insertText")` 插。
 *
 * 粘贴走真的 ⌘V（Playwright 在 mac 上把它发成编辑命令 `paste:`，同作者按的那一下），剪贴板用 `navigator.clipboard.write` / `writeText` 放进去；`\r\n`
 * 那一条另走工具栏「粘贴」：⌘V 那一路 Chromium 的 `insertText` 自己也把 `\r` 当换行插（不规整也存成 `\n`），工具栏那一路把剪贴板里的字直接拼进这一章，
 * 不规整就原样存下 `\r`。拖放走 CDP 的 `Input.dispatchDragEvent`（浏览器自己派 `dragenter` / `dragover` / `drop`，同从别的程序拖进来）。真浏览器、产品
 * 原样的后端，不拦网络（README 第 1 条）。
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
test.use({ viewport: { width: 1440, height: 900 }, permissions: ["clipboard-read", "clipboard-write"] });

const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const saveStatus = (page: Page): Locator => page.locator("[data-book-title-row]").getByText(/^(已保存|保存中|未保存)$/);
const PASTE = process.platform === "darwin" ? "Meta+v" : "Control+v";
const UNDO = process.platform === "darwin" ? "Meta+z" : "Control+z";
const HISTORY_PAUSE = 1_000;

/** Word / 网页复制出来的那种：粗体、颜色、字号、两个 `<p>`、一张图；`text/plain` 是对应的那一串。 */
const RICH_HTML =
  '<p style="color:#c00;font-size:30px"><b>第一段</b>粗体字</p><p>第二段<img src="data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==" width="40" height="40">图后</p>';
const RICH_PLAIN = "第一段粗体字\n第二段图后";

async function openEmpty(page: Page, title: string) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText(title, { exact: true }).first().click();
  await expect(editor(page)).toBeVisible();
  await editor(page).click();
}

async function savedIs(page: Page, world: World, title: string, want: string) {
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, title), { timeout: 15_000 }).toBe(want);
  await expect(saveStatus(page)).toHaveText("已保存");
}

const screenText = (page: Page) => editor(page).evaluate((root) => (root as HTMLElement).innerText.replaceAll(" ", " "));

/** 编辑区里有没有带格式、图片、段落块的元素（纯文字插进来只会有浏览器回车那种 `<div>` / `<br>` 和段距占位）。 */
const formattedNodes = (page: Page) =>
  editor(page).evaluate((root) => root.querySelectorAll("b, strong, i, em, img, p, font, [style*='color'], [style*='font-size']").length);

async function writeRichClipboard(page: Page) {
  await page.evaluate(
    ({ html, plain }) =>
      navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([html], { type: "text/html" }),
          "text/plain": new Blob([plain], { type: "text/plain" }),
        }),
      ]),
    { html: RICH_HTML, plain: RICH_PLAIN },
  );
}

/** 编辑区里 `needle` 后面那一点在屏幕上的位置（拖放的落点）。 */
async function pointAfter(page: Page, needle: string): Promise<{ x: number; y: number }> {
  return editor(page).evaluate((root, needle) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(needle);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at + needle.length - 1);
      range.setEnd(node, at + needle.length);
      const rect = [...range.getClientRects()].find((one) => one.width > 0)!;
      return { x: rect.right - 1, y: rect.top + rect.height / 2 };
    }
    throw new Error(`正文里没有「${needle}」`);
  }, needle);
}

async function drop(cdp: CDPSession, at: { x: number; y: number }, items: { mimeType: string; data: string }[]) {
  const data = { items, dragOperationsMask: 1 };
  for (const type of ["dragEnter", "dragOver", "drop"] as const) {
    await cdp.send("Input.dispatchDragEvent", { type, x: at.x, y: at.y, data });
  }
}

test("⌘V 一段带粗体、颜色、图片、两个 <p> 的 HTML：正文里没有 <b> / <img> / <p>，存下的 = 屏幕上的 = text/plain 那一串，没有多出空行；⌘Z 撤掉这一次粘贴", async ({
  page,
  world,
}) => {
  test.setTimeout(90_000);
  await openEmpty(page, "南市");
  await page.keyboard.insertText("开头一句。");
  await savedIs(page, world, "南市", "开头一句。");
  await page.waitForTimeout(HISTORY_PAUSE);

  await writeRichClipboard(page);
  await page.keyboard.press(PASTE);
  await savedIs(page, world, "南市", `开头一句。${RICH_PLAIN}`);
  expect(await formattedNodes(page)).toBe(0);
  expect(await screenText(page)).toBe(`开头一句。${RICH_PLAIN}`);

  // 撤销：回到粘贴之前。
  await page.keyboard.press(UNDO);
  await savedIs(page, world, "南市", "开头一句。");
  expect(await screenText(page)).toBe("开头一句。");
});

test("粘贴的 text/plain 带 \\r\\n、\\r（⌘V、工具栏「粘贴」两路）：存下的是 \\n", async ({ page, world }) => {
  test.setTimeout(90_000);
  await openEmpty(page, "火班");
  await page.keyboard.insertText("前面。");
  await savedIs(page, world, "火班", "前面。");
  // 剪贴板里的 `\r` 原样留得住（11-03 无头 Chromium 量过：writeText 进去、readText / paste 事件里读出来都还是 `\r\n`、`\r`）。
  await page.evaluate(() => navigator.clipboard.writeText("一行\r\n二行\r三行"));
  await page.keyboard.press(PASTE);
  await savedIs(page, world, "火班", "前面。一行\n二行\n三行");
  // 工具栏「粘贴」：读剪贴板、把字直接拼进这一章（不经浏览器插字），光标在末尾。
  await page.getByRole("toolbar", { name: "正文编辑" }).getByRole("button", { name: "粘贴", exact: true }).click();
  await savedIs(page, world, "火班", "前面。一行\n二行\n三行一行\n二行\n三行");
  expect(readChapterTextFromDisk(world.packagePath, "火班")).not.toContain("\r");
});

test("从别处拖进来一段带格式的字：按纯文本插在落点，存下的 = 屏幕上的；只拖进来一张图（没有字）什么都不插", async ({ page, world }) => {
  test.setTimeout(90_000);
  await openEmpty(page, "对质");
  await page.keyboard.insertText("拖到这里：后面。");
  await savedIs(page, world, "对质", "拖到这里：后面。");
  const cdp = await page.context().newCDPSession(page);

  await drop(cdp, await pointAfter(page, "这里："), [
    { mimeType: "text/html", data: RICH_HTML },
    { mimeType: "text/plain", data: "拖进来的\r\n一段" },
  ]);
  await savedIs(page, world, "对质", "拖到这里：拖进来的\n一段后面。");
  expect(await formattedNodes(page)).toBe(0);
  expect(await screenText(page)).toBe("拖到这里：拖进来的\n一段后面。");

  // 只有图（`text/html` 里一个 `<img>`，没有 `text/plain`）：一个字不插、一个元素不进。
  await drop(cdp, await pointAfter(page, "后面"), [
    { mimeType: "text/html", data: '<img src="data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==">' },
  ]);
  await page.waitForTimeout(500);
  expect(await formattedNodes(page)).toBe(0);
  expect(await screenText(page)).toBe("拖到这里：拖进来的\n一段后面。");
  await savedIs(page, world, "对质", "拖到这里：拖进来的\n一段后面。");
});

test("在正文里拖一段字挪到后面：挪过去，原来那里没了，不多一份", async ({ page, world }) => {
  test.setTimeout(90_000);
  await openEmpty(page, "认纸");
  await page.keyboard.insertText("甲乙丙丁戊己庚。");
  await savedIs(page, world, "认纸", "甲乙丙丁戊己庚。");
  // 无头 Chromium 不从选中的字起一次真的拖动（按在选区上拖，浏览器当成重新划选区；11-03 探针里 API 放的选区、鼠标划的选区都一样），所以这一条
  // 直接派那三下：选中「乙丙」、在它上面 dragstart，在「己」后面那一点 drop，dragend。编辑区记下拖起那一段、放下时先删再插，是这一条要看的。
  const to = await pointAfter(page, "己");
  const prevented = await editor(page).evaluate((root, to) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf("乙丙");
      if (at >= 0) getSelection()!.setBaseAndExtent(node, at, node, at + 2);
    }
    const data = new DataTransfer();
    data.setData("text/plain", getSelection()!.toString());
    root.dispatchEvent(new DragEvent("dragstart", { dataTransfer: data, bubbles: true, cancelable: true }));
    const drop = new DragEvent("drop", { dataTransfer: data, clientX: to.x, clientY: to.y, bubbles: true, cancelable: true });
    root.dispatchEvent(drop);
    root.dispatchEvent(new DragEvent("dragend", { dataTransfer: data, bubbles: true }));
    return drop.defaultPrevented;
  }, to);
  expect(prevented).toBe(true);
  await savedIs(page, world, "认纸", "甲丁戊己乙丙庚。");
  expect(await screenText(page)).toBe("甲丁戊己乙丙庚。");
});
