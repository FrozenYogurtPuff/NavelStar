import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 写作页章字数旁边的「今日 +N」（CHAPTERSTATE 第 2 节；CONTROL 12-23 要一条真浏览器的）。真后端、样书，不拦网络。
 *
 * 1. 开书：今天没动过这本书，不显示。
 * 2. 在正文末尾打「夜深了。」（不数空白，4 个字）：显示「今日 +4」，后端那一份起点也记下了。
 * 3. 刷新页面：数还是 +4（起点存在书的文件夹里，不只在页面里）。
 * 4. 全书替换「沈砚」→「霍临渊」（三处，全书多 3 个字）：数不变，还是 +4——替换不算写的字，只把起点跟着挪。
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

type Today = { day: string; baseline: number | null; total: number };
async function today(world: World): Promise<Today> {
  const response = await fetch(`${world.backendBase}/today-words`);
  expect(response.ok).toBe(true);
  return (await response.json()) as Today;
}
async function chapters(world: World): Promise<{ id: string; text: string }[]> {
  return ((await (await fetch(`${world.backendBase}/work`)).json()) as { chapters: { id: string; text: string }[] }).chapters;
}
async function chapterText(world: World, id: string): Promise<string> {
  return (await chapters(world)).find((one) => one.id === id)?.text ?? "";
}

const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const badge = (page: Page): Locator => page.locator("[data-today-words]");

/** 光标放到正文里 `needle` 那几个字后面（同 `book-replace.spec.ts` 的 `clickAfter`）：Mac 上 ⌘End 不是「到正文末尾」，不靠它。 */
async function clickAfter(page: Page, needle: string) {
  const box = await page.getByRole("textbox", { name: "章节正文" }).evaluate((root, needle) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(needle);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at + needle.length - 1);
      range.setEnd(node, at + needle.length);
      // 那一句可能在屏幕外（样书第 3 章末句在 1440×900 下要往下滚）：先滚进来再量，点在屏幕外是空点。按那几个字自己的位置滚（同 `no-overwrite.spec.ts`）；
      // ~~`node.parentElement.scrollIntoView({ block: "center" })`~~ 居中的是整段正文，末句还在外面（12-23 门槛红：点在 y=919，窗口只有 900 高）。
      let scroller = (root as HTMLElement).parentElement;
      while (scroller !== null && scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement;
      if (scroller !== null) {
        const frame = scroller.getBoundingClientRect();
        scroller.scrollTop += range.getBoundingClientRect().top - (frame.top + frame.height / 3);
      }
      const rect = [...range.getClientRects()].find((one) => one.width > 0)!;
      return { x: rect.right - 1, y: rect.top + rect.height / 2 };
    }
    throw new Error(`正文里没有「${needle}」`);
  }, needle);
  await page.mouse.click(box.x, box.y);
  await expect(editor(page)).toBeFocused();
}

async function openChapter(page: Page, title: string) {
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText(title, { exact: true }).click();
  await expect(editor(page)).toBeVisible();
}

test("打字跟着变、刷新还对、全书替换不变", async ({ page, world }) => {
  test.setTimeout(90_000);
  await page.goto("/");
  await openChapter(page, "青绫纸");
  // 1. 今天没动过：不显示，后端也没有起点。
  await expect(page.getByText(/^\d+ 字$/).first()).toBeVisible();
  await expect(badge(page)).toHaveCount(0);
  expect((await today(world)).baseline).toBeNull();

  // 2. 打字：不数空白，「夜深了。」是 4 个字。
  // 接在这一章最后一句后面（样书第 3 章的末句）。
  await clickAfter(page, "可火光已经亮了。");
  await page.keyboard.type(" 夜深了。");
  await expect(badge(page)).toHaveText("今日 +4", { timeout: 15_000 });
  await expect.poll(async () => (await chapterText(world, "c3")).endsWith("夜深了。")).toBe(true);
  await expect.poll(async () => (await today(world)).baseline).not.toBeNull();
  const afterTyping = await today(world);
  expect(afterTyping.total - (afterTyping.baseline ?? 0)).toBe(4);

  // 3. 刷新：数还对。
  await page.reload();
  await openChapter(page, "青绫纸");
  await expect(badge(page)).toHaveText("今日 +4", { timeout: 15_000 });

  // 4. 全书替换「沈砚」→「霍临渊」：全书多出 3 个字，今天的数不变。
  // 全书正文里有几处（替换缺省只勾正文）；每处多 1 个字。
  const occurrences = (await chapters(world)).reduce((sum, one) => sum + one.text.split("沈砚").length - 1, 0);
  expect(occurrences).toBeGreaterThan(0);
  await page.getByRole("button", { name: /搜索全书/ }).click();
  await page.locator("[data-search-input]").fill("沈砚");
  await page.locator("[data-search-replace-toggle]").click();
  await page.getByRole("textbox", { name: "替换为", exact: true }).fill("霍临渊");
  await page.locator("[data-replace-preview]").click();
  await expect(page.locator("[data-replace-preview-list]")).toBeVisible();
  await page.locator("[data-replace-run]").click();
  await expect(page.locator("[data-replace-notice]")).toHaveText(/^已替换 \d+ 处。$/);
  await expect.poll(async () => (await today(world)).total).toBe(afterTyping.total + occurrences);
  // 起点跟着挪了，今天净增还是 4；屏幕上那一格也是。
  const afterReplace = await today(world);
  expect(afterReplace.total - (afterReplace.baseline ?? 0)).toBe(4);
  await expect(badge(page)).toHaveText("今日 +4");
});
