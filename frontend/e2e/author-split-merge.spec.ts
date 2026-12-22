import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 作者自己拆章、合章、撤销一步（EXP-BATCH10 单 29；作者 11-12 重做，单子 `orders/order-split-merge-redesign.md`）。真后端、真浏览器。
 *
 * 样例书第 3 章「青绫纸」七段三拍：雨停 [0,37)、未拆的信 [39,103)、南市火光 [105,242)（跨第 3–5 段），后面两段不在节拍里。段首在 39 / 105 / 152 / 178 / 244 / 295。
 * 拆：工具条拆章那一颗按下去选一种 → 正文里鼠标停在两段之间出那条线 → 点线开小确认。合：拆章旁边那一颗的下拉。撤销：工具条底下那一行「撤销」或 ⌘Z。
 * 每一条都问书里变成了什么（`GET /api/work`），撤销以后和拆 / 合之前逐章比。
 * ~~光标停在哪儿从哪儿拆、光标在节拍中间拦着、章树上「和下一章合并」、「撤回拆章 / 撤回合并」~~：作者 11-12 取消。~~UTF-16 那一条（光标停在 emoji 后面拆）~~：
 * 拆点只在段首，落不到一个字中间了。
 *
 * 截图在仓库的 `.tmp/author-split-merge/`：拆章下拉、按下状态 + 细线、两种确认框（独立成章那一张带跨节拍那一句）、合并下拉、撤销那一行。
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
const toolbar = (page: Page): Locator => page.getByRole("toolbar", { name: "正文编辑" });
const splitButton = (page: Page): Locator => toolbar(page).getByRole("button", { name: "拆分章节", exact: true });
const mergeButton = (page: Page): Locator => toolbar(page).getByRole("button", { name: "合并章节", exact: true });
const tree = (page: Page): Locator => page.getByRole("complementary").first();
const undoRow = (page: Page): Locator => page.locator("[data-structure-undo]");
const splitLine = (page: Page): Locator => page.locator("[data-split-line]");

async function openChapter(page: Page, title: string) {
  await page.goto("/");
  await railItem(page, "正文").click();
  // 按章 id 找那一行（`data-chapter-block`）：只按字找，第 1 章底下那个节拍也叫「名册」；按「· 2 名册」那个名字找，有节拍的章行首是展开钮、名字不一样。
  await tree(page).locator(`[data-chapter-block="${CHAPTER_ID[title]}"] [data-chapter-row] button`).first().click();
  await expect(editor(page)).toBeVisible();
}

/** 样例书里这几章的 id（`backend/seed/sample_work.json`）。 */
const CHAPTER_ID: Record<string, string> = { 入司: "c1", 名册: "c2", 青绫纸: "c3", 南市: "c4", 旧档重启: "c7", 认纸: "c8" };

/** 正文里 `needle` 第一个字 / 最后一个字的矩形（先把那一行滚到正文滚动区上三分之一处，同 `no-overwrite.spec.ts`）。 */
async function charBox(page: Page, needle: string, which: "first" | "last") {
  return editor(page).evaluate(
    (root, { needle, which }) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const at = (node.textContent ?? "").indexOf(needle);
        if (at < 0) continue;
        const from = which === "first" ? at : at + needle.length - 1;
        const range = document.createRange();
        range.setStart(node, from);
        range.setEnd(node, from + 1);
        let scroller = (root as HTMLElement).parentElement;
        while (scroller !== null && scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement;
        if (scroller !== null) {
          const frame = scroller.getBoundingClientRect();
          scroller.scrollTop += range.getBoundingClientRect().top - (frame.top + frame.height / 3);
        }
        const rect = [...range.getClientRects()].find((one) => one.width > 0)!;
        return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
      }
      throw new Error(`正文里没有「${needle}」`);
    },
    { needle, which },
  );
}

/**
 * 「上一段以 `above` 结尾、下一段以 `below` 开头」那两段之间的屏幕坐标：先把下一段滚到滚动区上三分之一处，**滚完再一起量两头**（~~分两次 `charBox`~~：
 * 每次都会滚一下，先量的那一头就作废了，c1 第一轮三条红在这里）。
 */
async function gapBetween(page: Page, above: string, below: string) {
  await charBox(page, below, "first");
  return editor(page).evaluate(
    (root, { above, below }) => {
      const rectOf = (needle: string, which: "first" | "last") => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
          const at = (node.textContent ?? "").indexOf(needle);
          if (at < 0) continue;
          const from = which === "first" ? at : at + needle.length - 1;
          const range = document.createRange();
          range.setStart(node, from);
          range.setEnd(node, from + 1);
          return [...range.getClientRects()].find((one) => one.width > 0)!;
        }
        throw new Error(`正文里没有「${needle}」`);
      };
      const frame = (root as HTMLElement).getBoundingClientRect();
      return { x: frame.left + frame.width / 2, y: (rectOf(above, "last").bottom + rectOf(below, "first").top) / 2 };
    },
    { above, below },
  );
}

/** 鼠标停到那两段之间，等那条线出来（拆章要先按着）。 */
async function hoverBetween(page: Page, above: string, below: string) {
  const at = await gapBetween(page, above, below);
  await page.mouse.move(at.x, at.y);
  await expect(splitLine(page)).toBeVisible();
}

async function shoot(page: Page, target: Locator, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}
/** 截一块屏幕（下拉是挂在 body 上的浮层，不在工具条里）：从 `anchor` 左上角起，宽 `width`、高 `height`。 */
async function shootArea(page: Page, anchor: Locator, name: string, width: number, height: number) {
  mkdirSync(SHOTS, { recursive: true });
  const box = (await anchor.boundingBox())!;
  await page.screenshot({ path: resolve(SHOTS, name), clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width, height }, animations: "disabled" });
}

/** 按下拆章那一颗、选一种（`label` 是下拉里那一项的字）。 */
async function pressSplit(page: Page, label: "拆分内容并入下一章" | "拆分内容独立成章") {
  await splitButton(page).click();
  const menu = page.getByRole("menu", { name: "拆分章节" });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: label }).click();
  await expect(menu).toHaveCount(0);
  await expect(splitButton(page)).toHaveAttribute("aria-pressed", "true");
}

// 第 3 章几处段落边界：第 3、4 段之间（在「南市火光」中间）、第 2、3 段之间（「未拆的信」和「南市火光」之间）。
const P3_END = "该报我们。」";
const P4_HEAD = "「报。」沈砚把信";
const P2_END = "同样的一批。";
const P3_HEAD = "「大人。」值夜的";
const CUT_IN_BEAT = 152;
const CUT_BETWEEN_BEATS = 105;

test("独立成章，拆点在节拍中间：按下 → 选「拆分内容独立成章」→ 两段之间那条线 → 小确认（默认「青绫纸（下）」、说节拍会拆成两段）→ 改名「火起」拆分；节拍拆成两段各跟各的字；撤销一次回原样", async ({ page, world }) => {
  test.setTimeout(120_000);
  const original = await volume(page, world);
  const c3Text = original.find((one) => one.title === "青绫纸")!.text;
  await openChapter(page, "青绫纸");

  await splitButton(page).click();
  await expect(page.getByRole("menu", { name: "拆分章节" })).toBeVisible();
  await shootArea(page, splitButton(page), "1-split-menu.png", 420, 190);
  await page.getByRole("menu", { name: "拆分章节" }).getByRole("menuitem", { name: "拆分内容独立成章" }).click();
  await expect(splitButton(page)).toHaveAttribute("aria-pressed", "true");
  await expect(toolbar(page).locator("[data-split-mode]")).toHaveText("独立成章");

  await hoverBetween(page, P3_END, P4_HEAD);
  await expect(splitLine(page)).toHaveAttribute("data-split-line", String(CUT_IN_BEAT));
  await expect(splitLine(page)).toContainText("✂ 在这里拆分章节");
  await expect(page.locator("[data-split-preview]")).toHaveAttribute("data-split-preview", String(CUT_IN_BEAT));
  await shoot(page, page.locator("main").first(), "2-pressed-line.png");

  await splitLine(page).click();
  const confirm = page.getByRole("dialog", { name: "拆分为新章节" });
  await expect(confirm).toBeVisible();
  const name = confirm.getByRole("textbox", { name: "新章节名" });
  await expect(name).toHaveValue("青绫纸（下）");
  await expect(name).toBeFocused();
  await expect(confirm).toContainText("拆分处在节拍「南市火光」中间：这个节拍会拆成两段，后半段叫「南市火光（续）」。");
  await shoot(page, confirm, "3-confirm-independent.png");
  // 同一刻带上下文：确认挂在那条线下面、下半截淡色底（作者看的是这一张）。
  await page.mouse.move(2, 2);
  await shoot(page, page.locator("main").first(), "3b-confirm-in-place.png");
  await name.fill("火起");
  await confirm.getByRole("button", { name: "拆分", exact: true }).click();
  await expect(confirm).toHaveCount(0);
  await expect(tree(page).getByText("火起", { exact: true })).toBeVisible();
  // 拆完一次自动松开。
  await expect(splitButton(page)).toHaveAttribute("aria-pressed", "false");

  const after = await volume(page, world);
  expect(after.map((one) => one.title)).toEqual(["入司", "名册", "青绫纸", "火起", "南市", "火班", "对质"]);
  const kept = after[2];
  const fresh = after[3];
  expect(kept.text).toBe(c3Text.slice(0, CUT_IN_BEAT));
  expect(fresh.text).toBe(c3Text.slice(CUT_IN_BEAT));
  expect(kept.beats.map((beat) => beat.title)).toEqual(["雨停", "未拆的信", "南市火光"]);
  expect(fresh.beats.map((beat) => beat.title)).toEqual(["南市火光（续）"]);
  // 两半各在各章、范围都落在各自的正文里：上半从原来的起点到拆点为止，下半从新章开头起、到原来的终点（换算到新章）为止。
  expect(kept.beats[2].range?.start).toBe(105);
  expect(kept.beats[2].range?.end ?? 0).toBeLessThanOrEqual(CUT_IN_BEAT);
  expect(fresh.beats[0].range).toEqual({ start: 0, end: 242 - CUT_IN_BEAT });

  await expect(undoRow(page)).toContainText("已拆分为「青绫纸」和「火起」。");
  await shoot(page, undoRow(page), "6-undo-row.png");
  await undoRow(page).getByRole("button", { name: "撤销", exact: true }).click();
  await expect(undoRow(page)).toContainText("已撤销拆分：「青绫纸」和「火起」合回原来那一章。");
  await expect.poll(async () => volume(page, world), { timeout: 30_000 }).toEqual(original);
});

test("并入下一章：按下 → 选「拆分内容并入下一章」→ 第 2、3 段之间那条线 → 小确认「后面 N 字将移到「第4章 南市」开头。」→ 移动；⌘Z 一次回原样", async ({ page, world }) => {
  test.setTimeout(120_000);
  const original = await volume(page, world);
  const c3Text = original.find((one) => one.title === "青绫纸")!.text;
  const moving = c3Text.slice(CUT_BETWEEN_BEATS);
  await openChapter(page, "青绫纸");
  await pressSplit(page, "拆分内容并入下一章");
  await expect(toolbar(page).locator("[data-split-mode]")).toHaveText("并入下一章");

  await hoverBetween(page, P2_END, P3_HEAD);
  await splitLine(page).click();
  const confirm = page.getByRole("dialog", { name: "拆分内容并入下一章" });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText(`后面 ${[...moving.replace(/\s/g, "")].length} 字将移到「第4章 南市」开头。`);
  // 拆点正好在两拍之间：不说节拍拆两段。
  await expect(confirm.locator("[data-split-confirm-crossing]")).toHaveCount(0);
  await shoot(page, confirm, "4-confirm-into-next.png");
  await confirm.getByRole("button", { name: "移动", exact: true }).click();
  await expect(confirm).toHaveCount(0);
  await expect(splitButton(page)).toHaveAttribute("aria-pressed", "false");

  const after = await volume(page, world);
  expect(after.map((one) => one.title)).toEqual(original.map((one) => one.title));
  const source = after.find((one) => one.title === "青绫纸")!;
  const target = after.find((one) => one.title === "南市")!;
  expect(source.text).toBe(c3Text.slice(0, CUT_BETWEEN_BEATS));
  expect(target.text.startsWith(moving)).toBe(true);
  expect(source.beats.map((beat) => beat.title)).toEqual(["雨停", "未拆的信"]);
  expect(target.beats.map((beat) => beat.title)).toEqual(["南市火光"]);
  expect(target.beats[0].range).toEqual({ start: 0, end: 242 - CUT_BETWEEN_BEATS });
  await expect(undoRow(page)).toContainText("「南市」开头");

  // ⌘Z：刚移完还没打过字，撤的是这一步（光标先放回正文里，不打字）。
  await charBox(page, "气浸透一角。", "last").then((box) => page.mouse.click(box.right - 1, (box.top + box.bottom) / 2));
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(undoRow(page)).toContainText("已撤销移动");
  await expect.poll(async () => volume(page, world), { timeout: 30_000 }).toEqual(original);
});

test("与上一章合并：第 3 章下拉选「与上一章合并」→ 直接合（不确认），留「名册」、第 3 章的字接在后面；点「撤销」回原样", async ({ page, world }) => {
  test.setTimeout(120_000);
  const original = await volume(page, world);
  await openChapter(page, "青绫纸");
  await mergeButton(page).click();
  const menu = page.getByRole("menu", { name: "合并章节" });
  await expect(menu).toBeVisible();
  await shootArea(page, mergeButton(page), "5-merge-menu.png", 360, 160);
  await menu.getByRole("menuitem", { name: "与上一章合并" }).click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(undoRow(page)).toContainText("已合并为「名册」。");
  const after = await volume(page, world);
  expect(after.map((one) => one.title)).toEqual(["入司", "名册", "南市", "火班", "对质"]);
  expect(after[1].text.startsWith(original[1].text)).toBe(true);
  expect(after[1].text.endsWith(original[2].text)).toBe(true);
  expect(after[1].beats.map((beat) => beat.title)).toEqual(["旧档", "雨停", "未拆的信", "南市火光"]);
  await undoRow(page).getByRole("button", { name: "撤销", exact: true }).click();
  await expect(undoRow(page)).toContainText("已撤销合并");
  await expect.poll(async () => volume(page, world), { timeout: 30_000 }).toEqual(original);
});

test("与下一章合并：第 2 章下拉选「与下一章合并」→ 直接合，留「名册」；⌘Z 回原样", async ({ page, world }) => {
  test.setTimeout(120_000);
  const original = await volume(page, world);
  await openChapter(page, "名册");
  await mergeButton(page).click();
  await page.getByRole("menu", { name: "合并章节" }).getByRole("menuitem", { name: "与下一章合并" }).click();
  await expect(undoRow(page)).toContainText("已合并为「名册」。");
  const after = await volume(page, world);
  expect(after.map((one) => one.title)).toEqual(["入司", "名册", "南市", "火班", "对质"]);
  expect(after[1].text.endsWith(original[2].text)).toBe(true);
  await charBox(page, "行被墨点过。", "last").then((box) => page.mouse.click(box.right - 1, (box.top + box.bottom) / 2));
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(undoRow(page)).toContainText("已撤销合并");
  await expect.poll(async () => volume(page, world), { timeout: 30_000 }).toEqual(original);
});

test("全书最后一章：「拆分内容并入下一章」灰着、说没有下一章，点了不按下；卷二第一章「与上一章合并」灰着（上一章在另一卷）；Esc 松开按下状态、线不再出", async ({ page, world }) => {
  test.setTimeout(120_000);
  await openChapter(page, "认纸");
  await splitButton(page).click();
  const menu = page.getByRole("menu", { name: "拆分章节" });
  const intoNext = menu.getByRole("menuitem", { name: /拆分内容并入下一章/ });
  await expect(intoNext).toHaveAttribute("aria-disabled", "true");
  // 同后端 409 `no_next_chapter` 那一句。
  await expect(intoNext).toContainText("已是全书最后一章，没有下一章。");
  // 灰着的那一项点了什么都不做（`aria-disabled`：Playwright 会等它变可点，`force` 跳过等待照样点下去）。
  await intoNext.click({ force: true });
  await expect(splitButton(page)).not.toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  await openChapter(page, "旧档重启");
  await mergeButton(page).click();
  const merge = page.getByRole("menu", { name: "合并章节" });
  await expect(merge.getByRole("menuitem", { name: /与上一章合并/ })).toHaveAttribute("aria-disabled", "true");
  // 合并只能同一卷：第 7 章的上一章是卷一最后一章（CONTROL 11-12）。
  await expect(merge.getByRole("menuitem", { name: /与上一章合并/ })).toContainText("上一章在另一卷，不能合并。");
  await page.keyboard.press("Escape");

  // Esc 松开：第 3 章按下 → 线出得来 → Esc → 松开、同一处再停也不出线。
  await openChapter(page, "青绫纸");
  await pressSplit(page, "拆分内容独立成章");
  await hoverBetween(page, P2_END, P3_HEAD);
  await page.keyboard.press("Escape");
  await expect(splitButton(page)).toHaveAttribute("aria-pressed", "false");
  await expect(toolbar(page).locator("[data-split-mode]")).toHaveCount(0);
  const gap = await gapBetween(page, P2_END, P3_HEAD);
  await page.mouse.move(gap.x + 5, gap.y);
  // 数 0 条先放空一拍（指针移动之后那一拍才画）。
  await page.waitForTimeout(300);
  await expect(splitLine(page)).toHaveCount(0);
});

test("有没存上的字时拆：那几个字还存不上就先不拆、说一句，一笔拆都不发；存上了再拆，那几个字在拆完的新章里，前一章不多一个字", async ({ page, world }) => {
  test.setTimeout(120_000);
  const original = await volume(page, world);
  const c3Text = original.find((one) => one.title === "青绫纸")!.text;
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
  await charBox(page, "光已经亮了。", "last").then((box) => page.mouse.click(box.right - 1, (box.top + box.bottom) / 2));
  await expect(editor(page)).toBeFocused();
  await page.keyboard.insertText(words);
  await expect(page.getByRole("alert")).toContainText("正忙着存别的东西");
  // 后端还忙着就按下、点线、确认：拆之前那一道（`settleBeforeStructure`）等到的是「没存上」，不拆。
  await pressSplit(page, "拆分内容独立成章");
  await hoverBetween(page, P2_END, P3_HEAD);
  await splitLine(page).click();
  const confirm = page.getByRole("dialog", { name: "拆分为新章节" });
  await confirm.getByRole("textbox", { name: "新章节名" }).fill("火光");
  await confirm.getByRole("button", { name: "拆分", exact: true }).click();
  // 拆不拆，确认都在那一下落定之后才收：收了再数，拆那一笔要发早发了。
  await expect(confirm).toHaveCount(0);
  await expect.soft(page.locator("[data-split-note]")).toContainText("还有改动没存上");
  expect.soft(splits).toEqual([]);
  expect.soft((await volume(page, world)).map((one) => one.title)).toEqual(original.map((one) => one.title));
  // 后端好了：那一笔存上（「重试保存」在就点；自动重试先到也行——等的是书里那一笔，不是那颗按钮）。
  busy = false;
  const retry = page.getByRole("alert").getByRole("button", { name: "重试保存" });
  await expect
    .poll(
      async () => {
        const text = (await volume(page, world)).find((one) => one.title === "青绫纸")?.text;
        if (text !== `${c3Text}${words}` && (await retry.isVisible())) await retry.click({ timeout: 2_000 }).catch(() => undefined);
        return text;
      },
      { timeout: 30_000 },
    )
    .toBe(`${c3Text}${words}`);
  // 再拆：那几个字在拆出来的新章里（拆没成时按钮还按着，接着点线）。
  await expect(splitButton(page)).toHaveAttribute("aria-pressed", "true");
  await hoverBetween(page, P2_END, P3_HEAD);
  await splitLine(page).click();
  const again = page.getByRole("dialog", { name: "拆分为新章节" });
  await again.getByRole("textbox", { name: "新章节名" }).fill("火光");
  await again.getByRole("button", { name: "拆分", exact: true }).click();
  await expect
    .poll(async () => (await volume(page, world)).find((one) => one.title === "火光")?.text ?? "（还没有这一章）", { timeout: 30_000 })
    .toBe(`${c3Text.slice(CUT_BETWEEN_BEATS)}${words}`);
  // 前面那一道是测试进程自己问后端（page.request GET /work）：`page.on("request")` 的事件要从浏览器传回来，可能比它晚到，听到的那一份要 poll（r2 add-chapter-rename 那一类）。
  await expect.poll(() => splits).toHaveLength(1);
  // 等自动重试那一拍过去：前一章照样只有拆点前那一截（~~重发的那一笔把整章——连同拆走的后半——存回前一章~~）。
  await page.waitForTimeout(5_000);
  expect((await volume(page, world)).find((one) => one.title === "青绫纸")?.text).toBe(c3Text.slice(0, CUT_BETWEEN_BEATS));
});
