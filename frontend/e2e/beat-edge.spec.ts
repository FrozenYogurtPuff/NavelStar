import { expect, test as base, type CDPSession, type Locator, type Page } from "@playwright/test";
import { enterFromDirectory } from "./lib/openThread";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 节拍交界上补的段落归哪个节拍（EXP-BATCH16 单 36 · R14，作者 11-10 批；EXP-BATCH17「单 36 补」，作者「可以」）。
 *
 * 摆法照 exp 的探针（`exp-batch8-evidence/r/probe-beat-newline-ui.mjs`）：样例书第 1 章「入司」的正文写成「第一段A。\n第二段A。\n第三段B。」，「夜试」圈前两段
 * （0–11）、「名册」圈第三段（12–17；样例里它打着跟随文末的旗）。真浏览器、产品原样的后端；每一条都问**存进后端的**范围（`GET /work`），不问屏幕。
 *
 * - 「夜试」最后一段末尾回车、逐字打一句 → 这一句在「夜试」里（~~两边都不归~~，R14）；
 * - 同处一次贴两段（真 ⌘V）→ 两段都在「夜试」里，「名册」没变大（~~贴进来的两段归了名册~~）；
 * - 「名册」第一段段首回车、回上一行打一句 → 这一句在「名册」里；
 * - 输入法拼字（`compositionstart` / `end`，CDP 发）那一路同第一条；
 * - ⌘Z 撤掉那一句 → 两个节拍回到原来的范围；
 * - AI 提一条「插在第 2 段后面」的正文提议 → 采纳后新的一段在「夜试」里、「名册」没变大；撤回后回到原来的范围（「单 36 补」）；
 * - 「名册」中间换掉一段（replace_range）→ 换进来的仍在「名册」里。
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
test.use({ viewport: { width: 1440, height: 1000 }, permissions: ["clipboard-read", "clipboard-write"] });

const PASTE = process.platform === "darwin" ? "Meta+v" : "Control+v";
const UNDO = process.platform === "darwin" ? "Meta+z" : "Control+z";
const A = "第一段A。\n第二段A。";
const B = "第三段B。";
const TEXT = `${A}\n${B}`;
const CHAPTER = "入司";

type Beat = { id: string; title: string; position: number; range: { start: number; end: number } | null };
type Chapter = { id: string; text: string; beats: Beat[] };

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

/** 后端存着的第 1 章。 */
async function stored(world: World): Promise<Chapter> {
  const work = (await api(world, "GET", "/work")) as { chapters: Chapter[] };
  return work.chapters.find((one) => one.id === "c1")!;
}

/** 每一段归哪个节拍（同探针的 `ownerOf`）：「那一段的字 → 节拍名」，不在任何节拍里是「（没有节拍）」。 */
function owners(chapter: Chapter): string[] {
  const out: string[] = [];
  let from = 0;
  for (const line of chapter.text.split("\n")) {
    if (line.trim() !== "") {
      const to = from + line.length;
      const hit = chapter.beats.find((beat) => beat.range !== null && beat.range.start <= from && to <= beat.range.end);
      out.push(`${line} → ${hit?.title ?? "（没有节拍）"}`);
    }
    from += line.length + 1;
  }
  return out;
}

/** 一个节拍在后端圈着的那一截字。 */
const beatText = (chapter: Chapter, title: string): string | null => {
  const range = chapter.beats.find((beat) => beat.title === title)?.range ?? null;
  return range === null ? null : chapter.text.slice(range.start, range.end);
};

/** 第 1 章的正文写成 `text`，前两个节拍（「夜试」「名册」）各圈给定的那一截。 */
async function seed(world: World, text: string, ranges: readonly [{ start: number; end: number }, { start: number; end: number }]): Promise<void> {
  const beats = [...(await stored(world)).beats].sort((a, b) => a.position - b.position);
  await api(world, "PUT", "/chapters/c1/text", { text });
  await api(world, "PUT", "/chapters/c1/beat-ranges", {
    ranges: [
      { beatId: beats[0].id, range: ranges[0] },
      { beatId: beats[1].id, range: ranges[1] },
    ],
  });
}

const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });

async function openChapter(page: Page): Promise<void> {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText(CHAPTER, { exact: true }).click();
  await expect(editor(page)).toContainText("第二段A。");
}

/** 光标放到 `needle` 那几个字的后面（`side: "after"`）或前面（`"before"`）：真点下去（同 `author-split-merge.spec.ts` 的 `clickAfter`）。 */
async function caretAt(page: Page, needle: string, side: "after" | "before"): Promise<void> {
  const point = await editor(page).evaluate(
    (root, { needle, side }) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const at = (node.textContent ?? "").indexOf(needle);
        if (at < 0) continue;
        const range = document.createRange();
        const char = side === "after" ? at + needle.length - 1 : at;
        range.setStart(node, char);
        range.setEnd(node, char + 1);
        const rect = [...range.getClientRects()].find((one) => one.width > 0)!;
        return { x: side === "after" ? rect.right - 1 : rect.left + 1, y: rect.top + rect.height / 2 };
      }
      throw new Error(`正文里没有「${needle}」`);
    },
    { needle, side },
  );
  await page.mouse.click(point.x, point.y);
  await expect(editor(page)).toBeFocused();
}

/** 一个字一个字打（同作者按键）：每个字一次 `insertText`，中间空一拍。 */
async function typeSlowly(page: Page, text: string): Promise<void> {
  for (const char of text) {
    await page.keyboard.insertText(char);
    await page.waitForTimeout(60);
  }
}

/** 等后端存下的正文变成 `text`（打字是防抖存的）。 */
async function savedAs(world: World, text: string): Promise<Chapter> {
  await expect.poll(async () => (await stored(world)).text, { timeout: 20_000 }).toBe(text);
  return stored(world);
}

test.describe("节拍交界上补的段落（单 36 · R14）", () => {
  test.beforeEach(async ({ page, world }) => {
    await seed(world, TEXT, [
      { start: 0, end: A.length },
      { start: A.length + 1, end: TEXT.length },
    ]);
    await openChapter(page);
  });

  test("「夜试」最后一段末尾回车、逐字打一句 → 存进后端，这一句在「夜试」里，「名册」只往后挪", async ({ page, world }) => {
    await caretAt(page, "第二段A。", "after");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(150);
    await typeSlowly(page, "接着写A。");
    const chapter = await savedAs(world, `${A}\n接着写A。\n${B}`);
    expect.soft(owners(chapter)).toEqual(["第一段A。 → 夜试", "第二段A。 → 夜试", "接着写A。 → 夜试", "第三段B。 → 名册"]);
    expect.soft(beatText(chapter, "名册")).toBe(B);
  });

  test("同处一次贴两段（⌘V）→ 两段都在「夜试」里，「名册」范围没变大", async ({ page, world }) => {
    await caretAt(page, "第二段A。", "after");
    await page.evaluate((text) => navigator.clipboard.writeText(text), "\n贴一。\n贴二。");
    await page.keyboard.press(PASTE);
    const chapter = await savedAs(world, `${A}\n贴一。\n贴二。\n${B}`);
    expect.soft(owners(chapter)).toEqual(["第一段A。 → 夜试", "第二段A。 → 夜试", "贴一。 → 夜试", "贴二。 → 夜试", "第三段B。 → 名册"]);
    expect.soft(beatText(chapter, "名册")).toBe(B);
  });

  test("「名册」第一段段首回车、回上一行打一句 → 这一句在「名册」里，「夜试」不变", async ({ page, world }) => {
    await caretAt(page, "第三段B。", "before");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(150);
    await page.keyboard.press("ArrowUp");
    await page.waitForTimeout(150);
    await typeSlowly(page, "补一句。");
    const chapter = await savedAs(world, `${A}\n补一句。\n${B}`);
    expect.soft(owners(chapter)).toEqual(["第一段A。 → 夜试", "第二段A。 → 夜试", "补一句。 → 名册", "第三段B。 → 名册"]);
    expect.soft(beatText(chapter, "夜试")).toBe(A);
  });

  test("输入法拼字（compositionstart / end）：「夜试」最后一段末尾回车、拼一句上屏 → 这一句在「夜试」里", async ({ page, world }) => {
    await caretAt(page, "第二段A。", "after");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(150);
    const cdp: CDPSession = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "jie", selectionStart: 3, selectionEnd: 3 });
    await cdp.send("Input.imeSetComposition", { text: "jiezhe", selectionStart: 6, selectionEnd: 6 });
    await cdp.send("Input.insertText", { text: "接着写A。" });
    const chapter = await savedAs(world, `${A}\n接着写A。\n${B}`);
    expect.soft(owners(chapter)).toEqual(["第一段A。 → 夜试", "第二段A。 → 夜试", "接着写A。 → 夜试", "第三段B。 → 名册"]);
    expect.soft(beatText(chapter, "名册")).toBe(B);
  });

  test("⌘Z 撤掉回车接着打的那一句 → 两个节拍回到原来的范围", async ({ page, world }) => {
    await caretAt(page, "第二段A。", "after");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(150);
    await typeSlowly(page, "接着写A。");
    await savedAs(world, `${A}\n接着写A。\n${B}`);
    // 撤到正文回到原样（撤销一下撤多少由快照那一层定，`draftHistory.ts`）：一下一下按，看编辑区。
    const screen = () => editor(page).evaluate((root) => (root as HTMLElement).innerText.replaceAll(" ", " "));
    for (let presses = 0; presses < 20 && (await screen()) !== TEXT; presses += 1) {
      await page.keyboard.press(UNDO);
      await page.waitForTimeout(120);
    }
    const chapter = await savedAs(world, TEXT);
    expect.soft(beatText(chapter, "夜试")).toBe(A);
    expect.soft(beatText(chapter, "名册")).toBe(B);
    expect.soft(chapter.beats.map((beat) => beat.range)).toEqual([
      { start: 0, end: A.length },
      { start: A.length + 1, end: TEXT.length },
    ]);
  });
});

test.describe("采纳 / 撤回 AI 的正文提议也按确知的位置挪节拍（EXP-BATCH17「单 36 补」）", () => {
  const card = (page: Page, itemId: string): Locator => sidebar(page).locator(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`).first();

  async function openProposal(page: Page, itemId: string): Promise<void> {
    page.on("dialog", (dialog) => void dialog.accept());
    await openChapter(page);
    await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
    await expect(card(page, itemId).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 30_000 });
  }

  test("插在第 2 段后面（insert_after）→ 采纳后新的一段在「夜试」里、「名册」没变大；撤回后回到原来的范围", async ({ page, world }) => {
    await seed(world, TEXT, [
      { start: 0, end: A.length },
      { start: A.length + 1, end: TEXT.length },
    ]);
    const [[itemId]] = await proposeToolRounds(world, {
      threadId: "e2e-beat-edge-insert",
      chapterId: "c1",
      rounds: [[
        { tool: "read_chapter", args: { chapter_id: "c1" } },
        {
          tool: "propose_text_change",
          args: { chapter_id: "c1", action: "insert_after", after_paragraph: 2, head: "第二段A。", new_text: "AI 补的一段。", rationale: "接着第 2 段写一段" },
        },
      ]],
    });
    await openProposal(page, itemId);
    await card(page, itemId).getByRole("button", { name: "应用", exact: true }).click();
    const adopted = await savedAs(world, `${A}\nAI 补的一段。\n${B}`);
    expect.soft(owners(adopted)).toEqual(["第一段A。 → 夜试", "第二段A。 → 夜试", "AI 补的一段。 → 夜试", "第三段B。 → 名册"]);
    expect.soft(beatText(adopted, "名册")).toBe(B);

    await card(page, itemId).getByRole("button", { name: "撤回", exact: true }).click();
    const back = await savedAs(world, TEXT);
    expect.soft(back.beats.map((beat) => beat.range)).toEqual([
      { start: 0, end: A.length },
      { start: A.length + 1, end: TEXT.length },
    ]);
  });

  test("「名册」中间换掉一段（replace_range）→ 换进来的仍在「名册」里，「夜试」不变", async ({ page, world }) => {
    const longB = "第三段B。\n第四段B。\n第五段B。";
    const text = `${A}\n${longB}`;
    await seed(world, text, [
      { start: 0, end: A.length },
      { start: A.length + 1, end: text.length },
    ]);
    const [[itemId]] = await proposeToolRounds(world, {
      threadId: "e2e-beat-edge-replace",
      chapterId: "c1",
      rounds: [[
        { tool: "read_chapter", args: { chapter_id: "c1" } },
        {
          tool: "propose_text_change",
          args: { chapter_id: "c1", action: "replace_range", from_paragraph: 4, to_paragraph: 4, head: "第四段B。", new_text: "换进来的一段。", rationale: "换掉第 4 段" },
        },
      ]],
    });
    await openProposal(page, itemId);
    await card(page, itemId).getByRole("button", { name: "应用", exact: true }).click();
    const adopted = await savedAs(world, `${A}\n第三段B。\n换进来的一段。\n第五段B。`);
    expect.soft(owners(adopted)).toEqual(["第一段A。 → 夜试", "第二段A。 → 夜试", "第三段B。 → 名册", "换进来的一段。 → 名册", "第五段B。 → 名册"]);
    expect.soft(beatText(adopted, "夜试")).toBe(A);
  });
});
