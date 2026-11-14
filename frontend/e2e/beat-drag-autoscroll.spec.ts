import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";
import { readBeatsFromDisk } from "./lib/db";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 节拍模式里拖到正文上 / 下沿外，正文跟着滚（作者 10-06：「节拍编辑模式中，向上、向下拖动超出边界的时候，需要跟着滚动」）。
 *
 * 样例书第 3 章「青绫纸」开页前用真的写入端点写成 40 段长正文（一屏放不下），第一拍的范围设在开头 / 结尾几段、别的拍清空。
 * 节拍模式里真拿鼠标按住把手拖到正文**看得见的**上 / 下沿外**停住不动**：正文自己一帧帧往那边滚（不动鼠标就没有 pointermove，
 * 滚只能是 rAF 那一圈在滚）；松手后磁盘上这一拍的那一头落在**原本看不见**、松手那一刻看得见的那一段里。松手之后再过若干帧，
 * 正文不再动。
 *
 * 「看得见的下沿」是底下浮着的协作栏的上沿：这本样例书没配模型，协作栏连着「对话暂时停用」那一块盖住正文下面两百多像素。头一版
 * 用例把终点把手放在第 3 段末尾，它正好压在协作栏底下，`mouse.down` 按到的是协作栏、拖动根本没开始——所以按下之前先问一遍那一点上
 * 最上面的是不是这颗把手（`gripOf`）。
 *
 * 不拦网络（README 第 1 条）；收尾问磁盘（`lib/db.ts`）。截图 `.tmp/beat-drag-autoscroll/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/beat-drag-autoscroll");

let world: World;

test.beforeAll(async () => {
  world = await startSampleWorld();
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

test.use({ viewport: { width: 1440, height: 900 } });

const CHAPTER = "青绫纸";
const PARAGRAPHS = 40;
const paragraph = (index: number) => `第${index + 1}段。` + "夜巡".repeat(40);
const TEXT = Array.from({ length: PARAGRAPHS }, (_, index) => paragraph(index)).join("\n");
const STARTS = Array.from({ length: PARAGRAPHS }, (_, index) =>
  Array.from({ length: index }, (__, before) => paragraph(before).length + 1).reduce((sum, length) => sum + length, 0),
);
const spanOf = (from: number, to: number) => ({ start: STARTS[from], end: STARTS[to] + paragraph(to).length });
/** 下标 `offset` 落在第几段（从 0 数）。 */
const paragraphAt = (offset: number) => STARTS.reduce((found, start, index) => (start <= offset ? index : found), 0);

type WorkJson = {
  chapters: { id: string; title: string; beats: { id: string; title: string }[] }[];
};

/** 把这一章写成 40 段，第一拍的范围放在第 `from`–`to` 段，别的拍清空、不跟到章尾。回第一拍的名字。 */
async function seed(page: Page, from: number, to: number): Promise<string> {
  const work = (await (await page.request.get(`${world.backendBase}/work`)).json()) as WorkJson;
  const chapter = work.chapters.find((one) => one.title === CHAPTER);
  if (chapter === undefined || chapter.beats.length === 0) throw new Error(`样例书里「${CHAPTER}」没有节拍`);
  const text = await page.request.put(`${world.backendBase}/chapters/${chapter.id}/text`, { data: { text: TEXT } });
  expect(text.ok()).toBe(true);
  for (const beat of chapter.beats) {
    const patched = await page.request.patch(`${world.backendBase}/beats/${beat.id}`, { data: { tailFollowing: false } });
    expect(patched.ok()).toBe(true);
  }
  const ranges = await page.request.put(`${world.backendBase}/chapters/${chapter.id}/beat-ranges`, {
    data: {
      ranges: chapter.beats.map((beat, index) => ({ beatId: beat.id, range: index === 0 ? spanOf(from, to) : null })),
    },
  });
  expect(ranges.ok()).toBe(true);
  return chapter.beats[0].title;
}

async function openBeatMode(page: Page, title: string) {
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  await page.getByRole("complementary").first().getByText(CHAPTER, { exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(CHAPTER);
  await page.getByRole("button", { name: `调整节拍「${title}」的正文范围` }).click();
  await expect(page.getByRole("slider", { name: `调整节拍「${title}」结束段落` })).toBeVisible();
}

type View = { top: number; bottom: number; scrollTop: number; max: number; first: number; last: number };

/**
 * 正文滚动区此刻的样子：它**看得见**的上下沿（就是滚动区自己的上下沿；~~下沿是滚动区下沿和协作栏上沿里靠上的那一个~~——作者 11-14（单子 order-collab-layout-abcf · A）：输入框挪进
 * 协作栏，不再压正文）、滚到哪儿，和露在这一截里的第一段 / 最后一段（按每段第一个字的矩形算）。
 */
async function view(page: Page): Promise<View> {
  return page.evaluate((starts) => {
    const editor = document.querySelector<HTMLElement>('[role="textbox"][aria-label="章节正文"]')!;
    const scroll = editor.closest<HTMLElement>(".overflow-y-auto")!;
    const outer = scroll.getBoundingClientRect();
    const box = { top: outer.top, bottom: outer.bottom };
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
      throw new Error("段首超出正文");
    };
    const visible = starts
      .map((start, index) => {
        const at = point(start);
        const range = document.createRange();
        range.setStart(at.node, at.offset);
        range.setEnd(at.node, at.offset + 1);
        const rect = range.getBoundingClientRect();
        return rect.top >= box.top && rect.bottom <= box.bottom ? index : -1;
      })
      .filter((index) => index >= 0);
    return {
      top: box.top,
      bottom: box.bottom,
      scrollTop: scroll.scrollTop,
      max: scroll.scrollHeight - scroll.clientHeight,
      first: Math.min(...visible),
      last: Math.max(...visible),
    };
  }, STARTS);
}

const scrollTopOf = async (page: Page) => (await view(page)).scrollTop;

/** 把手中心那一点，且那一点上最上面的就是这颗把手（没被协作栏之类盖住）——不然 `mouse.down` 按到的是别的东西。 */
async function gripOf(page: Page, name: string): Promise<{ x: number; y: number }> {
  const handle = page.getByRole("slider", { name });
  const grip = (await handle.boundingBox())!;
  const point = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
  const onTop = await page.evaluate(
    ({ x, y, name }) => document.elementFromPoint(x, y)?.closest("[role=slider]")?.getAttribute("aria-label") === name,
    { ...point, name },
  );
  expect(onTop).toBe(true);
  return point;
}

/** 让页面真的画过 `count` 帧：「松手之后不再滚」要等的是帧，不是钟点（README 第 3 条）。 */
async function frames(page: Page, count: number) {
  await page.evaluate(
    (count) =>
      new Promise<void>((done) => {
        let left = count;
        const next = () => (--left <= 0 ? done() : requestAnimationFrame(next));
        requestAnimationFrame(next);
      }),
    count,
  );
}

test("把终点把手拖到正文下沿外停住：正文自己往下滚，松手后终点落在原本看不见的那一段，然后不再滚", async ({ page }) => {
  const title = await seed(page, 0, 0);
  await openBeatMode(page, title);
  const before = await view(page);
  expect(before.scrollTop).toBe(0);
  expect(before.max).toBeGreaterThan(1500); // 真是一屏放不下的长章
  expect(before.last).toBeLessThan(PARAGRAPHS - 10);

  const grip = await gripOf(page, `调整节拍「${title}」结束段落`);
  const x = grip.x;
  await page.mouse.move(x, grip.y);
  await page.mouse.down();
  // 拖到正文看得见的下沿上（贴边那一条里最靠下的一行）。~~下沿外 24px：那儿是浮着的协作栏~~——作者 11-14（单子 order-collab-layout-abcf · A）：正文一直铺到窗口底，下沿外就出了窗口。
  const below = Math.min(before.bottom + 24, 899);
  expect(below).toBeLessThan(900);
  expect(below).toBeGreaterThan(before.bottom - 48);
  await page.mouse.move(x, below, { steps: 8 });

  // 鼠标停在那儿不再动：之后每一次 scrollTop 变大都是自动滚动那一圈滚的。
  const settled = await scrollTopOf(page);
  await expect.poll(() => scrollTopOf(page)).toBeGreaterThan(settled + 400);
  const later = await scrollTopOf(page);
  await expect.poll(() => scrollTopOf(page)).toBeGreaterThan(later + 400);

  await page.mouse.up();
  const released = await view(page);
  await page.screenshot({ path: resolve(SHOTS, "1-dragged-down.png"), animations: "disabled" });

  /*
    等的是**松手那一份落盘**，不是「盘上变了」。拖着的时候草稿和松手走的是同一条写入（`session.setBeatRanges`，合并器静止 300ms 才发），
    帧一稀（满负载下两帧隔几百毫秒），防抖在拖到一半就到期，把中间那一份先写进盘里——~~等盘上的终点不再是原来那一段~~，读到的就是
    它（门槛里两次：终点第 1 段、第 5 段，都在松手那一屏之上）。「已保存」= 写入链空了（在途 0、合并器空）；拖着时合并器里一直压着
    草稿，松手之后要等最后那一份落下去它才回来。
  */
  await expect(page.locator("[data-book-title-row]").getByText(/^(已保存|保存中|未保存)$/)).toHaveText("已保存");
  const beat = readBeatsFromDisk(world.packagePath, CHAPTER)[0];
  // 盘上的就是屏幕上把手停的那一段（`aria-valuenow` 从 1 数）。
  const shownEnd = Number(await page.getByRole("slider", { name: `调整节拍「${title}」结束段落` }).getAttribute("aria-valuenow")) - 1;
  expect(paragraphAt(beat.rangeEnd! - 1)).toBe(shownEnd);
  expect(beat.rangeStart).toBe(spanOf(0, 0).start); // 起点没动：只加了滚动，落下的语义照旧
  const end = paragraphAt(beat.rangeEnd! - 1);
  expect(end).toBeGreaterThan(before.last); // 原本看不见的那一段
  expect(end).toBeGreaterThanOrEqual(released.first); // 松手那一刻看得见的那一屏里
  expect(end).toBeLessThanOrEqual(released.last + 1);
  expect(beat.rangeEnd).toBe(spanOf(0, end).end); // 按整段吸附

  await frames(page, 20);
  expect(await scrollTopOf(page)).toBe(released.scrollTop);
});

test("把起点把手拖到正文上沿外停住：正文自己往上滚，松手后起点落在原本看不见的那一段，然后不再滚", async ({ page }) => {
  const title = await seed(page, 34, 37);
  await openBeatMode(page, title);
  const handle = page.getByRole("slider", { name: `调整节拍「${title}」起始段落` });
  await handle.scrollIntoViewIfNeeded();
  const before = await view(page);
  expect(before.first).toBeGreaterThan(10);

  const grip = await gripOf(page, `调整节拍「${title}」起始段落`);
  const x = grip.x;
  await page.mouse.move(x, grip.y);
  await page.mouse.down();
  const above = before.top - 24;
  expect(above).toBeGreaterThan(0);
  await page.mouse.move(x, above, { steps: 8 });

  const settled = await scrollTopOf(page);
  await expect.poll(() => scrollTopOf(page)).toBeLessThan(settled - 400);
  const later = await scrollTopOf(page);
  await expect.poll(() => scrollTopOf(page)).toBeLessThan(later - 400);

  await page.mouse.up();
  const released = await view(page);
  await page.screenshot({ path: resolve(SHOTS, "2-dragged-up.png"), animations: "disabled" });

  // 同上一条：等松手那一份落盘（「已保存」），不是等盘上变了——中间那几份也会先落盘。
  await expect(page.locator("[data-book-title-row]").getByText(/^(已保存|保存中|未保存)$/)).toHaveText("已保存");
  const beat = readBeatsFromDisk(world.packagePath, CHAPTER)[0];
  expect(paragraphAt(beat.rangeStart!)).toBe(Number(await handle.getAttribute("aria-valuenow")) - 1);
  expect(beat.rangeEnd).toBe(spanOf(34, 37).end);
  const start = paragraphAt(beat.rangeStart!);
  expect(start).toBeLessThan(before.first);
  expect(start).toBeGreaterThanOrEqual(released.first - 1);
  expect(start).toBeLessThanOrEqual(released.last);
  expect(beat.rangeStart).toBe(STARTS[start]);

  await frames(page, 20);
  expect(await scrollTopOf(page)).toBe(released.scrollTop);
});
