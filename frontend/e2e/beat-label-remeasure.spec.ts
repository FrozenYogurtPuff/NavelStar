import { expect, test, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 节拍标签跟着正文那一列的**实际排版**重量（作者 2026-09-29：「节奏在正文中的显示严重错位了……刷新了一下又对了」）。
 *
 * fe-beat-remeasure 在真浏览器里复现过（样例书第 3 章，3 拍）：拖左栏宽 170px 之后三个标签一起横着错 66px，拖右栏宽 200px 错 66px，
 * 样式热更新把正文那一列左内边距改成 9rem 错 88px——窗口一像素没动，旧代码只在 `window` 的 `resize` 时重量。浮窗、协作栏收起展开
 * 不改正文那一列，本来就不错。
 *
 * **真值不从应用里来**：`/work` 给每一拍的起点，页面里照正文的文本节点走到那个字、量它的字形盒，按标签的摆法（字形盒顶 − 行间空隙
 * 一半 − 标签半高；左 = 字左 − 3）算出标签该在哪，和屏幕上那一颗比。
 *
 * 不拦网络（README 第 1 条）。样式热更新用「往页面里插一段样式」来造：Vite 推 CSS 更新做的就是换掉页面里的样式，不经过 React。
 */

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

const CHAPTER = "青绫纸";

type BeatRef = { title: string; start: number };

async function beatsOf(chapterTitle: string): Promise<BeatRef[]> {
  const response = await fetch(`${world.backendBase}/work`);
  const work = (await response.json()) as {
    chapters: { title: string; beats: { title: string; range: { start: number } | null }[] }[];
  };
  const chapter = work.chapters.find((one) => one.title.includes(chapterTitle));
  if (chapter === undefined) throw new Error(`样例书里没有「${chapterTitle}」`);
  return chapter.beats.filter((beat) => beat.range !== null).map((beat) => ({ title: beat.title, start: beat.range!.start }));
}

/** 每个标签离它该在的位置差多少（横、竖取绝对值最大的那个，px）。 */
async function worstOffset(page: Page, beats: BeatRef[]): Promise<number> {
  const rows = await page.evaluate((beats) => {
    const editor = document.querySelector<HTMLElement>('[role="textbox"][aria-label="章节正文"]')!;
    const scroll = editor.closest<HTMLElement>(".overflow-y-auto")!;
    const fontSize = parseFloat(getComputedStyle(editor).fontSize);
    const gap = Math.round(fontSize * (2.15 - 29 / 20));
    const scrollRect = scroll.getBoundingClientRect();
    const point = (offset: number) => {
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      let remaining = offset;
      let node = walker.nextNode();
      while (node !== null) {
        const length = node.textContent?.length ?? 0;
        if (remaining < length) return { node, offset: remaining };
        remaining -= length;
        node = walker.nextNode();
      }
      throw new Error("起点超出正文");
    };
    return beats.map(({ title, start }) => {
      const at = point(start);
      const range = document.createRange();
      range.setStart(at.node, at.offset);
      range.setEnd(at.node, at.offset + 1);
      // 用原版量：页面里的计数器（`countRects`）只数应用自己量了几趟，不数这把尺。
      const original = (window as unknown as { __heldRects?: Range["getClientRects"] }).__heldRects ?? Range.prototype.getClientRects;
      const glyph = [...original.call(range)].filter((rect) => rect.height > 0 && rect.width > 2)[0];
      const label = document.querySelector<HTMLElement>(`button[aria-label="调整节拍「${title}」的正文范围"]`)!.getBoundingClientRect();
      const glyphTop = glyph.top - scrollRect.top + scroll.scrollTop;
      const labelTop = label.top - scrollRect.top + scroll.scrollTop;
      return Math.max(
        Math.abs(labelTop - Math.max(6, glyphTop - gap / 2 - 6)),
        Math.abs(label.left - (glyph.left - 3)),
      );
    });
  }, beats);
  return Math.max(...rows);
}

async function openChapter(page: Page) {
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await page.getByRole("button", { name: new RegExp(CHAPTER) }).first().click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(CHAPTER);
  await expect(page.locator('button[aria-label^="调整节拍「"]').first()).toBeVisible();
}

async function dragSeparator(page: Page, name: string, dx: number) {
  const box = (await page.getByRole("separator", { name }).boundingBox())!;
  const x = box.x + box.width / 2;
  // 按在线的上四分之一处：右边那条线的竖向正中是「交换」那颗按钮（`CollabBoundary`，2026-10-01）。~~按在它上面不起拖~~：作者 10-20 起
  // 按住它也拖线（`pane-swap.spec.ts` 最后一条）；这里照旧按在线自己身上。
  const y = box.y + box.height / 4;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 30 });
  await page.mouse.up();
}

/** 在页面里数 `Range.getClientRects` 被调了几次（量一趟，每一拍调一次）。 */
async function countRects(page: Page): Promise<void> {
  await page.evaluate(() => {
    const held = Range.prototype.getClientRects;
    (window as unknown as { __heldRects: typeof held }).__heldRects = held;
    (window as unknown as { __rects: number }).__rects = 0;
    Range.prototype.getClientRects = function (this: Range) {
      (window as unknown as { __rects: number }).__rects += 1;
      return held.call(this);
    };
  });
}
const rectsSoFar = (page: Page) => page.evaluate(() => (window as unknown as { __rects: number }).__rects);

const aligned = (page: Page, beats: BeatRef[]) => expect.poll(() => worstOffset(page, beats), { timeout: 5000 });

test("拖左栏、拖右栏：松手之后标签回到段首上方原来的距离；拖一次只量个位数趟", async ({ page }) => {
  const beats = await beatsOf(CHAPTER);
  expect(beats.length).toBeGreaterThanOrEqual(3);
  await openChapter(page);
  await aligned(page, beats).toBeLessThanOrEqual(0.5);

  await countRects(page);
  await dragSeparator(page, "调整左侧栏宽度", 170);
  await aligned(page, beats).toBeLessThanOrEqual(0.5);
  await page.waitForTimeout(300);
  // 这一段只有量标签在调它：量一趟 = 每一拍一次（这一章没有选区、没有 live、没有落点）。
  const leftMeasures = (await rectsSoFar(page)) / beats.length;
  expect(Number.isInteger(leftMeasures)).toBe(true);
  expect(leftMeasures).toBeGreaterThanOrEqual(1);
  expect(leftMeasures).toBeLessThanOrEqual(9);

  await dragSeparator(page, "调整左侧栏宽度", -120);
  await aligned(page, beats).toBeLessThanOrEqual(0.5);

  await dragSeparator(page, "调整右侧栏宽度", -200);
  await aligned(page, beats).toBeLessThanOrEqual(0.5);
  test.info().annotations.push({ type: "measures-per-left-drag", description: String(leftMeasures) });
});

/**
 * 协作栏和正文那一列换位置（2026-10-01，`variants/paneSwap.ts`）：正文那一列从中间那一大块换到右边那一格（换过时那一个宽），整章重新折行，
 * 标签要跟着重量；换回来再量一次。走的是真鼠标点分界线正中那颗交换按钮，不是改设置。
 */
test("协作栏和正文那一列换位置：正文换到右边那一格、再换回来，标签都回到段首上方", async ({ page }) => {
  const beats = await beatsOf(CHAPTER);
  await openChapter(page);
  await aligned(page, beats).toBeLessThanOrEqual(0.5);
  const column = page.locator("main").filter({ has: page.getByRole("textbox", { name: "章节正文" }) });
  const wide = (await column.boundingBox())!.width;

  const swap = async (label: string) => {
    const line = (await page.getByRole("separator", { name: "调整右侧栏宽度" }).boundingBox())!;
    await page.mouse.move(line.x + line.width / 2, line.y + line.height / 4);
    await page.mouse.move(line.x + line.width / 2, line.y + line.height / 2, { steps: 4 });
    const button = page.getByRole("button", { name: label });
    await expect(button).toHaveCSS("opacity", "1");
    await button.click();
    await page.mouse.move(700, 450);
  };

  await swap("把协作栏换到中间");
  // 换过去右边那一格是换过时那一个宽（还没拖过：窗口一半，1440 宽时 720）。
  await expect.poll(async () => Math.round((await column.boundingBox())!.width)).toBe(720);
  await aligned(page, beats).toBeLessThanOrEqual(0.5);

  await swap("把协作栏换回右边");
  await expect.poll(async () => (await column.boundingBox())!.width).toBe(wide);
  await aligned(page, beats).toBeLessThanOrEqual(0.5);
});

test("样式换了（热更新推来的 CSS 改了正文那一列的内边距）：标签跟过去，换回来也跟回来", async ({ page }) => {
  const beats = await beatsOf(CHAPTER);
  await openChapter(page);
  await aligned(page, beats).toBeLessThanOrEqual(0.5);
  await page.evaluate(() => {
    const style = document.createElement("style");
    style.id = "hmr-like";
    style.textContent = ".px-14 { padding-left: 9rem; }";
    document.head.append(style);
  });
  await expect
    .poll(() =>
      page.evaluate(
        () => getComputedStyle(document.querySelector('[role="textbox"][aria-label="章节正文"]')!.parentElement!).paddingLeft,
      ),
    )
    .toBe("144px");
  await aligned(page, beats).toBeLessThanOrEqual(0.5);
  await page.evaluate(() => document.getElementById("hmr-like")?.remove());
  await aligned(page, beats).toBeLessThanOrEqual(0.5);
});

test("窗口缩放：照样对齐（原来那条 window resize 监听删了，由 ResizeObserver 接）", async ({ page }) => {
  const beats = await beatsOf(CHAPTER);
  await openChapter(page);
  await aligned(page, beats).toBeLessThanOrEqual(0.5);
  await page.setViewportSize({ width: 1240, height: 900 });
  await aligned(page, beats).toBeLessThanOrEqual(0.5);
  await page.setViewportSize({ width: 1440, height: 760 });
  await aligned(page, beats).toBeLessThanOrEqual(0.5);
});
