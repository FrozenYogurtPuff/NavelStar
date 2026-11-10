import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 作者自己拆章、合章、撤回一步（EXP-BATCH10 单 29，作者 11-10「允许作者自己合拆章」；单子 order-fe-author-split-merge）。真后端、真浏览器。
 *
 * 样例书第 3 章「青绫纸」三拍：雨停 [0,37)、未拆的信 [39,103)、南市火光 [105,242)，后面还有一截不在节拍里的字。拆在正文工具条那一颗（「从光标处拆成两章」），
 * 合在章树那一行（「把下一章并进「…」」），撤回在工具条底下那一行（「撤回拆章 / 撤回合并」）。每一条都问书里变成了什么（`GET /api/work`）。
 *
 * 截图在仓库的 `.tmp/author-split-merge/`：入口（工具条那一颗、章树那一颗）、灰着那一句、确认框（起名窗、合并那一问）、撤回那一行（单子要的四样）。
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
test.use({ viewport: { width: 1440, height: 1100 } });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/author-split-merge");

type Beat = { id: string; title: string; position: number; range: { start: number; end: number } | null };
type Chapter = { id: string; title: string; volumeId: string | null; position: number; text: string; outline: string; beats: Beat[] };

async function book(page: Page, world: World): Promise<Chapter[]> {
  const answer = await page.request.get(`${world.baseURL}/api/work`);
  expect(answer.ok()).toBe(true);
  return ((await answer.json()) as { chapters: Chapter[] }).chapters;
}
/** 一卷里各章（按先后）：名字、正文、节拍（名字 + 范围）、章纲——「书里是什么样」。 */
async function volume(page: Page, world: World, volumeId = "v1") {
  return (await book(page, world))
    .filter((one) => one.volumeId === volumeId)
    .sort((a, b) => a.position - b.position)
    .map((one) => ({
      title: one.title,
      text: one.text,
      outline: one.outline,
      beats: [...one.beats].sort((a, b) => a.position - b.position).map((beat) => ({ title: beat.title, range: beat.range })),
    }));
}

const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const splitButton = (page: Page): Locator => page.getByRole("button", { name: "从光标处拆成两章", exact: true });
const tree = (page: Page): Locator => page.getByRole("complementary").first();
const undoRow = (page: Page): Locator => page.locator("[data-structure-undo]");

async function openChapter(page: Page, title: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await tree(page).getByText(title, { exact: true }).click();
  await expect(editor(page)).toBeVisible();
}

/** 光标放到正文里 `needle` 那几个字后面（同 `no-overwrite.spec.ts`：先把那一行滚到正文滚动区上三分之一处）。 */
async function clickAfter(page: Page, needle: string) {
  const box = await editor(page).evaluate((root, needle) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(needle);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at + needle.length - 1);
      range.setEnd(node, at + needle.length);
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

async function shoot(page: Page, target: Locator, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 第 3 章正文、第二拍末尾那几个字（光标停在它后面 = 第二、三拍之间）和第二拍中间那几个字。 */
async function c3(page: Page, world: World) {
  const chapter = (await book(page, world)).find((one) => one.id === "c3") as Chapter;
  const [, second, third] = [...chapter.beats].sort((a, b) => a.position - b.position);
  const secondRange = second.range as { start: number; end: number };
  const thirdRange = third.range as { start: number; end: number };
  return {
    chapter,
    second,
    third,
    endOfSecond: chapter.text.slice(secondRange.end - 6, secondRange.end),
    insideSecond: chapter.text.slice(secondRange.start + 10, secondRange.start + 16),
    cut: thirdRange.start,
  };
}

/** 光标停在第二、三拍之间，点拆章那一颗，起名、确认，等它拆好（章树上出现新那一章）。 */
async function splitBetweenSecondAndThird(page: Page, world: World, name: string, shots = false) {
  const { endOfSecond } = await c3(page, world);
  await clickAfter(page, endOfSecond);
  await expect(splitButton(page)).toHaveAttribute("aria-disabled", "false");
  if (shots) await shoot(page, page.getByRole("toolbar", { name: "正文编辑" }), "1-entry-toolbar.png");
  await splitButton(page).click();
  const dialog = page.getByRole("dialog", { name: "从光标处拆成两章" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("textbox", { name: "新章名" }).fill(name);
  if (shots) await shoot(page, dialog, "3-confirm-split.png");
  await dialog.getByRole("button", { name: "拆成两章", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(tree(page).getByText(name, { exact: true })).toBeVisible();
}

test("拆：光标停在第二、三拍之间 → 拆成两章：前一章留前两拍和前面的字，新的一章带第三拍和后面的字，章名是作者填的，排在它后面", async ({ page, world }) => {
  const before = await c3(page, world);
  await openChapter(page, "青绫纸");
  await splitBetweenSecondAndThird(page, world, "火光", true);

  await expect
    .poll(async () => (await volume(page, world)).map((one) => one.title))
    .toEqual(["入司", "名册", "青绫纸", "火光", "南市", "火班", "对质"]);
  const after = await volume(page, world);
  const kept = after.find((one) => one.title === "青绫纸");
  const fresh = after.find((one) => one.title === "火光");
  expect(kept?.text).toBe(before.chapter.text.slice(0, before.cut));
  expect(kept?.beats.map((beat) => beat.title)).toEqual(["雨停", "未拆的信"]);
  expect(fresh?.text).toBe(before.chapter.text.slice(before.cut));
  expect(fresh?.beats).toEqual([{ title: before.third.title, range: { start: 0, end: (before.third.range as { end: number }).end - before.cut } }]);
  // 撤回那一行在、说的是刚才那一下。
  await expect(undoRow(page)).toContainText("已从光标处把「青绫纸」拆成两章，后面那一段成为「火光」。");
});

test("撤回拆章：拆完点「撤回拆章」一次，书回到拆之前（章、字、节拍都一样）", async ({ page, world }) => {
  const original = await volume(page, world);
  await openChapter(page, "青绫纸");
  await splitBetweenSecondAndThird(page, world, "火光");
  await expect.poll(async () => (await volume(page, world)).length).toBe(original.length + 1);
  await shoot(page, undoRow(page), "4-undo-row.png");
  await undoRow(page).getByRole("button", { name: "撤回拆章", exact: true }).click();
  await expect(undoRow(page)).toContainText("撤回了：「青绫纸」和「火光」合回原来那一章。");
  await expect.poll(() => volume(page, world)).toEqual(original);
  await expect(tree(page).getByText("火光", { exact: true })).toHaveCount(0);
});

test("光标停在第二拍中间：拆的那一颗灰着，悬停、点它都说是「未拆的信」那个节拍挡着、怎么办；点「挪到「未拆的信」结尾」以后能拆", async ({ page, world }) => {
  const { insideSecond, second } = await c3(page, world);
  await openChapter(page, "青绫纸");
  await clickAfter(page, insideSecond);
  await expect(splitButton(page)).toHaveAttribute("aria-disabled", "true");
  await expect(splitButton(page)).toHaveAttribute("title", `光标在节拍「${second.title}」中间：一个节拍不能拆到两章里。把光标挪到这个节拍的开头或结尾再拆。`);
  const books = await volume(page, world);
  // 灰着也点得动（`aria-disabled`，不是 `disabled`）：作者点了说为什么。Playwright 把 `aria-disabled` 当成按不下去、一直等，所以 `force`。
  await splitButton(page).click({ force: true });
  const note = page.locator("[data-split-note]");
  await expect(note).toContainText(`光标在节拍「${second.title}」中间`);
  await expect(page.getByRole("dialog", { name: "从光标处拆成两章" })).toHaveCount(0);
  await shoot(page, page.locator("[data-split-note]"), "2-blocked-note.png");
  // 一笔都没发：书没动。
  expect(await volume(page, world)).toEqual(books);
  await note.getByRole("button", { name: `挪到「${second.title}」结尾`, exact: true }).click();
  await expect(splitButton(page)).toHaveAttribute("aria-disabled", "false");
});

test("合：拆完从章树上把刚拆出来的两章合回去 → 字、节拍、章纲和拆之前一样（换行照合章那一路）", async ({ page, world }) => {
  const original = await volume(page, world);
  await openChapter(page, "青绫纸");
  await splitBetweenSecondAndThird(page, world, "火光");
  await expect.poll(async () => (await volume(page, world)).length).toBe(original.length + 1);

  const row = tree(page).locator("[data-chapter-row]").filter({ hasText: "青绫纸" });
  await row.hover();
  await shoot(page, row, "1-entry-tree-merge.png");
  await row.getByRole("button", { name: "把下一章并进「第3章 青绫纸」", exact: true }).click();
  const ask = page.getByRole("alertdialog", { name: "和下一章合并" });
  await expect(ask).toContainText("把「第4章 火光」并进「第3章 青绫纸」？");
  await shoot(page, ask, "3-confirm-merge.png");
  await ask.getByRole("button", { name: "合并", exact: true }).click();
  await expect(ask).toHaveCount(0);
  await expect.poll(() => volume(page, world)).toEqual(original);
  await expect(undoRow(page)).toContainText("已把「火光」并进「青绫纸」。");
});

test("撤回合并：拆完、合回去，再点「撤回合并」一次 → 回到合之前（两章、各自的字和节拍）", async ({ page, world }) => {
  await openChapter(page, "青绫纸");
  await splitBetweenSecondAndThird(page, world, "火光");
  await expect.poll(async () => (await volume(page, world)).map((one) => one.title)).toContain("火光");
  const splitState = await volume(page, world);
  const row = tree(page).locator("[data-chapter-row]").filter({ hasText: "青绫纸" });
  await row.hover();
  await row.getByRole("button", { name: "把下一章并进「第3章 青绫纸」", exact: true }).click();
  await page.getByRole("alertdialog", { name: "和下一章合并" }).getByRole("button", { name: "合并", exact: true }).click();
  await expect.poll(async () => (await volume(page, world)).map((one) => one.title)).not.toContain("火光");
  await undoRow(page).getByRole("button", { name: "撤回合并", exact: true }).click();
  await expect(undoRow(page)).toContainText("撤回了：「火光」从「青绫纸」里拆回来，回到原来的位置。");
  await expect.poll(() => volume(page, world)).toEqual(splitState);
});

test("有没存上的字时拆：那几个字还存不上就先不拆、说一句，一笔拆都不发；存上了再拆，那几个字在拆完的新章里，前一章不多一个字", async ({ page, world }) => {
  test.setTimeout(120_000);
  const before = await c3(page, world);
  const original = await volume(page, world);
  const words = "（拆之前刚补、还没存上的一句）";
  await openChapter(page, "青绫纸");
  // 正文那一笔存不上（后端忙）：打的字留在写入链的合并器里等重发。
  let busy = true;
  await page.route("**/api/chapters/c3/text", async (route) => {
    if (route.request().method() === "PUT" && busy) {
      await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "write_busy", detail: "busy" }) });
      return;
    }
    await route.fallback();
  });
  const splits: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /^\/api\/chapters\/[^/]+\/split$/.test(new URL(request.url()).pathname)) splits.push(request.url());
  });
  const tail = before.chapter.text.slice(-6);
  await clickAfter(page, tail);
  await page.keyboard.insertText(words);
  await expect(page.getByRole("alert")).toContainText("正忙着存别的东西");
  /*
    后端还忙着就点拆、起名、确认。点「拆成两章」那一下起名框失焦，失焦那一冲（`session.tsx` 的「离开一个字段就是一次提交」）照样存不上，字回到合并器里——
    拆之前那一道（`settleBeforeStructure`）等到的是「没存上」，不拆。~~起完名先放开 busy 再点确认~~：那样失焦那一冲先把字存好了，那一道拿掉这条也照绿
    （刀 k3 第一轮：`worker-out/splitmerge/knife-675fad2/`；请求先后见 `probe-k3a/`）。
  */
  await clickAfter(page, before.endOfSecond);
  await splitButton(page).click();
  const dialog = page.getByRole("dialog", { name: "从光标处拆成两章" });
  await dialog.getByRole("textbox", { name: "新章名" }).fill("火光");
  await dialog.getByRole("button", { name: "拆成两章", exact: true }).click();
  // 拆不拆，确认框都在那一下落定之后才收（`confirmSplit` 等 `splitChapterHere` 回来）：收了再数，拆那一笔要发早发了。
  await expect(dialog).toHaveCount(0);
  await expect.soft(page.locator("[data-split-note]")).toContainText("还有改动没存上");
  expect.soft(splits).toEqual([]);
  expect.soft((await volume(page, world)).map((one) => one.title)).toEqual(original.map((one) => one.title));
  // 后端好了：那一笔存上（「重试保存」在就点；自动重试先到也行——等的是书里那一笔，不是那颗按钮，同 `history-take-back.spec.ts`）。
  busy = false;
  const retry = page.getByRole("alert").getByRole("button", { name: "重试保存" });
  await expect
    .poll(
      async () => {
        const text = (await volume(page, world)).find((one) => one.title === "青绫纸")?.text;
        if (text !== `${before.chapter.text}${words}` && (await retry.isVisible())) await retry.click({ timeout: 2_000 }).catch(() => undefined);
        return text;
      },
      { timeout: 30_000 },
    )
    .toBe(`${before.chapter.text}${words}`);
  // 再拆：那几个字在拆出来的新章里。
  await splitBetweenSecondAndThird(page, world, "火光");
  await expect
    .poll(async () => (await volume(page, world)).find((one) => one.title === "火光")?.text ?? "（还没有这一章）", { timeout: 30_000 })
    .toBe(`${before.chapter.text.slice(before.cut)}${words}`);
  expect(splits).toHaveLength(1);
  // 等自动重试那一拍过去：前一章照样只有拆点前那一截（~~重发的那一笔把整章——连同拆走的后半——存回前一章~~）。
  await page.waitForTimeout(5_000);
  expect((await volume(page, world)).find((one) => one.title === "青绫纸")?.text).toBe(before.chapter.text.slice(0, before.cut));
});

test("卷里最后一章：「和下一章合并」灰着，悬停、点它都说为什么（不跨卷），一笔不发", async ({ page, world }) => {
  const original = await volume(page, world);
  await openChapter(page, "对质");
  const row = tree(page).locator("[data-chapter-row]").filter({ hasText: "对质" });
  await row.hover();
  const merge = row.getByRole("button", { name: "把下一章并进「第6章 对质」", exact: true });
  await expect(merge).toHaveAttribute("aria-disabled", "true");
  await expect(merge).toHaveAttribute("title", "这是这一卷的最后一章，后面没有下一章可合（不跨卷合并）。");
  // 灰着也点得动（同拆章那一颗）。
  await merge.click({ force: true });
  await expect(page.locator("[data-merge-note]")).toHaveText(/这是这一卷的最后一章，后面没有下一章可合（不跨卷合并）。/);
  await expect(page.getByRole("alertdialog", { name: "和下一章合并" })).toHaveCount(0);
  expect(await volume(page, world)).toEqual(original);
});

test("UTF-16：emoji、生僻字前后拆——光标停在「前😀后」后面，书里切在那儿（一个字不多不少、不劈字）", async ({ page, world }) => {
  const text = "前😀后𠀀尾\n第二段";
  const put = await page.request.put(`${world.baseURL}/api/chapters/c4/text`, { data: { text } });
  expect(put.ok(), await put.text()).toBe(true);
  await openChapter(page, "南市");
  await clickAfter(page, "前😀后");
  await splitButton(page).click();
  const dialog = page.getByRole("dialog", { name: "从光标处拆成两章" });
  await expect(dialog).toContainText("「…前😀后｜𠀀尾 第二段…」");
  await dialog.getByRole("textbox", { name: "新章名" }).fill("后半");
  await dialog.getByRole("button", { name: "拆成两章", exact: true }).click();
  await expect
    .poll(async () => (await volume(page, world)).filter((one) => one.title === "南市" || one.title === "后半").map((one) => one.text))
    .toEqual(["前😀后", "𠀀尾\n第二段"]);
});
