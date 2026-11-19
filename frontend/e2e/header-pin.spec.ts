import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 正文抬头压矮 + 随滚动收起 + 钉住（作者 11-19：「压缩正文中顶端章节名等的空间……添加pin固定钉按钮在历史按钮旁边，若未按下（默认）状态，向下滚动时表头也随滚动
 * 渐隐藏，只剩下工具栏；除非用户向上滚动一下、或者在章节开始的位置才会重现」，单子 order-1119-layout-text C）。真浏览器、真后端、样书。
 *
 * 判据（单子第 3、5 条）：
 * - **正文不跳**：每一帧量一次正文里同一个字的位置和 `scrollTop`，字只跟着滚的量走——相邻两帧「字挪的 + 滚的」差不过 1px。收起、出来、滑回来那几帧都在里面。
 *   这一条是「收起时正文跳一截」那把刀要红的（`knife`：抬头在排版里收，下面的滚动区跟着往上长，字多走一截）。
 * - **scrollTop 一路不回退**：连续往下滚时每一帧都 ≥ 上一帧。
 * - **不来回抖**：停在收起的样子（中间、到底）以后，接下来几十帧状态不变、`scrollTop` 不变。
 * - 收起后工具栏还在顶上、点得到（量那一点上是不是工具栏）；抬头整个滑出去（不压在标签栏上）。
 * - 光标、选区不因为收起 / 出来挪。
 * - 往上滚一下出来、滚回开头出来；按钉一直在、刷新还钉着（「钉住刷新后丢了」那把刀要红）；减少动态效果时一下收起 / 一下出来、不渐变。
 * - 正文自己滚过去的那一下（章内查找跳到下一处）：那一处落在露出来的那一块里，不被工具栏、查找条盖住。
 *
 * 第 3 章写成 160 段的长章（每段两行多），滚得开。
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

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/headerpin");
const KEY = "navelstar.appearance.v1";

async function shoot(page: Page, name: string, target?: Locator): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  if (target === undefined) await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
  else await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

const PARAGRAPHS = 160;
const LONG = Array.from({ length: PARAGRAPHS }, (_, i) => `第${i + 1}段。${"雨夜里有人提着灯从巷口走过，青石板上一路是水光，檐下的铜铃响了两声。".repeat(2)}`).join("\n");

async function longChapter(world: World): Promise<void> {
  const answer = await fetch(`${world.backendBase}/chapters/c3/text`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: LONG }) });
  if (!answer.ok) throw new Error(`PUT /chapters/c3/text → ${answer.status}`);
}

const editorOf = (page: Page) => page.getByRole("textbox", { name: "章节正文" });
const zoneOf = (page: Page) => page.locator("[data-header-zone]");
const scrollerOf = (page: Page) => page.locator('[data-page-scroll^="write:manuscript:"]');
const toolbarOf = (page: Page) => page.getByRole("toolbar", { name: "正文编辑" });
const pinOf = (page: Page) => toolbarOf(page).getByRole("button", { name: "固定标题栏" });

async function openLongChapter(page: Page): Promise<void> {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.locator("[data-list-column]").getByText("青绫纸", { exact: true }).click();
  await expect(editorOf(page)).toContainText(`第${PARAGRAPHS}段。`);
  await expect(zoneOf(page)).toHaveAttribute("data-header-overlay", "");
}

const scrollTop = (page: Page) => scrollerOf(page).evaluate((box) => box.scrollTop);
const headerState = (page: Page) => zoneOf(page).getAttribute("data-header-state");

/** 鼠标停在正文上滚一下，等滚动停下来（连着几帧 `scrollTop` 不变）。 */
async function wheel(page: Page, dy: number): Promise<void> {
  const box = (await editorOf(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, Math.min(box.y + box.height - 10, 600));
  await page.mouse.wheel(0, dy);
  await settle(page);
}

async function settle(page: Page): Promise<void> {
  await scrollerOf(page).evaluate(
    (box) =>
      new Promise<void>((done) => {
        let last = box.scrollTop;
        let still = 0;
        const tick = () => {
          if (box.scrollTop === last) still += 1;
          else {
            still = 0;
            last = box.scrollTop;
          }
          if (still >= 8) done();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
}

type Sample = { t: number; y: number; s: string; z: number };

/** 每一帧（外加每一个 scroll 事件）记一次：`scrollTop`、正文里 `probe` 那个字的上沿、那一整块的状态和上沿。 */
async function record(page: Page, probe: string): Promise<void> {
  await scrollerOf(page).evaluate((box, needle) => {
    const zone = document.querySelector<HTMLElement>("[data-header-zone]")!;
    const editor = box.querySelector<HTMLElement>('[contenteditable="true"]')!;
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let node: Text | null = null;
    while (walker.nextNode()) {
      const text = walker.currentNode as Text;
      if (text.data.includes(needle)) {
        node = text;
        break;
      }
    }
    if (node === null) throw new Error(`正文里没有「${needle}」`);
    const at = node.data.indexOf(needle);
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, at + 1);
    const log: { t: number; y: number; s: string; z: number }[] = [];
    const take = () => log.push({ t: box.scrollTop, y: range.getBoundingClientRect().top, s: zone.dataset.headerState ?? "", z: zone.getBoundingClientRect().top });
    const holder = window as unknown as { __headerPin?: { log: typeof log; stop: () => void } };
    let on = true;
    const frame = () => {
      if (!on) return;
      take();
      requestAnimationFrame(frame);
    };
    box.addEventListener("scroll", take);
    holder.__headerPin = {
      log,
      stop: () => {
        on = false;
        box.removeEventListener("scroll", take);
      },
    };
    frame();
  }, probe);
}

async function stopRecording(page: Page): Promise<Sample[]> {
  return page.evaluate(() => {
    const holder = window as unknown as { __headerPin: { log: Sample[]; stop: () => void } };
    holder.__headerPin.stop();
    return holder.__headerPin.log;
  });
}

/** 相邻两次「字挪的 + 滚的」差多少（字只跟着滚走时是 0）。 */
function jumps(samples: readonly Sample[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < samples.length; i += 1) out.push(Math.abs(samples[i].y - samples[i - 1].y + (samples[i].t - samples[i - 1].t)));
  return out;
}

/** 正文里 `needle` 第 `index` 个字的正中（视口坐标）。 */
async function charCenter(page: Page, needle: string, index: number): Promise<{ x: number; y: number }> {
  return scrollerOf(page).evaluate(
    (box, [text, at]) => {
      const walker = document.createTreeWalker(box.querySelector('[contenteditable="true"]')!, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        const start = node.data.indexOf(text as string);
        if (start < 0) continue;
        const range = document.createRange();
        range.setStart(node, start + (at as number));
        range.setEnd(node, start + (at as number) + 1);
        const rect = range.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      }
      throw new Error(`正文里没有「${String(text)}」`);
    },
    [needle, index] as const,
  );
}

/** 抬头那一截截图的框：正文那一列从顶上到工具栏底（新旧两版同一个口径，前后对比用）。 */
async function headerClip(page: Page): Promise<{ x: number; y: number; width: number; height: number }> {
  return page.evaluate(() => {
    const main = document.querySelector<HTMLElement>('main[data-theme-zone="paper"]')!.getBoundingClientRect();
    const bar = document.querySelector<HTMLElement>('[role="toolbar"][aria-label="正文编辑"]')!.getBoundingClientRect();
    return { x: main.left, y: main.top, width: main.width, height: bar.bottom + 8 - main.top };
  });
}

/** 收起以后：那一整块的上沿在滚动区上沿以上整整一个抬头高，工具栏贴着滚动区上沿、那一点上真的是工具栏。 */
async function expectCollapsed(page: Page): Promise<void> {
  await expect.poll(() => headerState(page)).toBe("hidden");
  const geometry = await page.evaluate(() => {
    const stage = document.querySelector<HTMLElement>("[data-write-stage]")!.getBoundingClientRect();
    const header = document.querySelector<HTMLElement>("[data-header-zone] header")!.getBoundingClientRect();
    const toolbar = document.querySelector<HTMLElement>('[role="toolbar"][aria-label="正文编辑"]')!;
    const bar = toolbar.getBoundingClientRect();
    const hit = document.elementFromPoint(bar.left + 20, bar.top + bar.height / 2);
    return { stageTop: stage.top, headerBottom: header.bottom, barTop: bar.top, hitIsToolbar: hit !== null && toolbar.contains(hit) };
  });
  expect(geometry.headerBottom).toBeLessThanOrEqual(geometry.stageTop + 1);
  expect(Math.abs(geometry.barTop - geometry.stageTop)).toBeLessThanOrEqual(8);
  expect(geometry.hitIsToolbar).toBe(true);
}

/** 停下以后接下来 `frames` 帧：状态和 `scrollTop` 都不变（不来回抖）。 */
async function expectStill(page: Page, frames = 40): Promise<void> {
  const seen = await scrollerOf(page).evaluate(
    (box, count) =>
      new Promise<{ t: number; s: string }[]>((done) => {
        const zone = document.querySelector<HTMLElement>("[data-header-zone]")!;
        const out: { t: number; s: string }[] = [];
        const tick = () => {
          out.push({ t: box.scrollTop, s: zone.dataset.headerState ?? "" });
          if (out.length >= count) done(out);
          else requestAnimationFrame(tick);
        };
        tick();
      }),
    frames,
  );
  expect(new Set(seen.map((one) => one.s)).size).toBe(1);
  expect(new Set(seen.map((one) => one.t)).size).toBe(1);
}

test("往下滚：抬头跟着字一起往上走、收完只剩工具栏；字只跟着滚的量走（不跳）、scrollTop 一路不回退、停下不抖；光标不挪", async ({ page, world }) => {
  await longChapter(world);
  await openLongChapter(page);
  await expect.poll(() => headerState(page)).toBe("shown");
  // 光标放在第 6 段里（真点那一段第 3 个字的正中）：收起 / 出来以后它还在原处。
  const point = await charCenter(page, "第6段。", 2);
  await page.mouse.click(point.x, point.y);
  const caretBefore = await page.evaluate(() => {
    const selection = window.getSelection()!;
    return { node: selection.anchorNode?.textContent?.slice(0, 8) ?? null, offset: selection.anchorOffset };
  });
  expect(caretBefore.node).not.toBeNull();

  await record(page, "第14段。");
  for (let i = 0; i < 14; i += 1) await wheel(page, 25);
  const samples = await stopRecording(page);

  // 走过「露着 → 一半 → 收起」三种样子。
  expect(samples.map((one) => one.s)).toEqual(expect.arrayContaining(["shown", "partial", "hidden"]));
  expect(Math.max(...jumps(samples))).toBeLessThanOrEqual(1);
  for (let i = 1; i < samples.length; i += 1) expect(samples[i].t).toBeGreaterThanOrEqual(samples[i - 1].t);
  await expectCollapsed(page);
  await expectStill(page);

  const caretAfter = await page.evaluate(() => {
    const selection = window.getSelection()!;
    return { node: selection.anchorNode?.textContent?.slice(0, 8) ?? null, offset: selection.anchorOffset };
  });
  expect(caretAfter).toEqual(caretBefore);
  await shoot(page, "2-collapsed.png");

  // 滚到底：收着，不抖（到底时滚动区不会被夹——收起不改排版）。
  await wheel(page, 100000);
  await expectCollapsed(page);
  await expectStill(page, 60);
});

test("往上滚一下整块滑回来（字照样不跳）；再往下又收；滚回这一章开头整块在", async ({ page, world }) => {
  await longChapter(world);
  await openLongChapter(page);
  await wheel(page, 1500);
  await expectCollapsed(page);
  const before = await scrollTop(page);

  await record(page, "第40段。");
  await wheel(page, -40);
  // 滑回来那几帧（REVEAL_MS 180ms）也在记录里：等它滑完再停。
  await page.waitForTimeout(400);
  const samples = await stopRecording(page);
  expect(await headerState(page)).toBe("shown");
  expect(samples.at(-1)!.t).toBeLessThan(before);
  expect(Math.max(...jumps(samples))).toBeLessThanOrEqual(1);
  // 滑回来是渐变的（不是减少动态效果）：中间至少有一帧那一块在半路上。
  const stageTop = await page.locator("[data-write-stage]").evaluate((stage) => stage.getBoundingClientRect().top);
  const offsets = samples.map((one) => Math.round(one.z - stageTop));
  expect(offsets.some((one) => one < -1 && one > -80)).toBe(true);
  expect(offsets.at(-1)).toBe(0);
  await expectStill(page);

  await wheel(page, 300);
  await expectCollapsed(page);
  await wheel(page, -100000);
  expect(await scrollTop(page)).toBe(0);
  await expect.poll(() => headerState(page)).toBe("shown");
});

test("钉住：往下滚抬头一直在；刷新以后还钉着、照样不收；放开以后往下滚又收", async ({ page, world }) => {
  await longChapter(world);
  await openLongChapter(page);
  await expect(pinOf(page)).toHaveAttribute("aria-pressed", "false");
  await pinOf(page).click();
  await expect(pinOf(page)).toHaveAttribute("aria-pressed", "true");
  await wheel(page, 1200);
  expect(await scrollTop(page)).toBeGreaterThan(1000);
  expect(await headerState(page)).toBe("shown");
  await shoot(page, "3-pinned.png");

  await page.reload();
  await expect(editorOf(page)).toContainText(`第${PARAGRAPHS}段。`);
  await expect(pinOf(page)).toHaveAttribute("aria-pressed", "true");
  const stored = await page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "{}").headerPinned, KEY);
  expect(stored).toBe(true);
  await wheel(page, 1500);
  expect(await headerState(page)).toBe("shown");

  await pinOf(page).click();
  await expect(pinOf(page)).toHaveAttribute("aria-pressed", "false");
  await wheel(page, 300);
  await expectCollapsed(page);
});

test("减少动态效果：往下滚一下就整块收起、往上滚一下就整块出来，都不渐变；字照样不跳", async ({ page, world }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await longChapter(world);
  await openLongChapter(page);
  await record(page, "第8段。");
  await wheel(page, 20);
  expect(await headerState(page)).toBe("hidden");
  await expect(zoneOf(page)).toHaveCSS("transition-duration", "0s");
  await wheel(page, 400);
  await wheel(page, -40);
  expect(await headerState(page)).toBe("shown");
  await expect(zoneOf(page)).toHaveCSS("transition-duration", "0s");
  const samples = await stopRecording(page);
  expect(Math.max(...jumps(samples))).toBeLessThanOrEqual(1);
  // 不渐变：那一块的位置只有「整块在」和「收完」两种。
  const stageTop = await page.locator("[data-write-stage]").evaluate((stage) => stage.getBoundingClientRect().top);
  const header = await zoneOf(page).locator("header").evaluate((element: HTMLElement) => element.offsetHeight);
  const offsets = new Set(samples.map((one) => Math.round(one.z - stageTop)));
  for (const offset of offsets) expect([0, -header]).toContain(offset);
});

test("收起时工具栏照常能用：开章内查找、跳到下一处——跳到的那一处落在工具栏和查找条底下看得见的地方", async ({ page, world }) => {
  await longChapter(world);
  await openLongChapter(page);
  await wheel(page, 600);
  await expectCollapsed(page);
  await toolbarOf(page).getByRole("button", { name: "章内查找" }).click();
  const find = page.getByRole("search", { name: "章内查找" });
  await expect(find).toBeVisible();
  // 查找条在那一整块里、工具栏底下；抬头还收着。
  expect(await zoneOf(page).locator('[role="search"]').count()).toBe(1);
  expect(await headerState(page)).toBe("hidden");
  await find.getByRole("textbox", { name: "查找" }).fill("第150段");
  await find.getByRole("button", { name: "下一处" }).click();
  await settle(page);
  const where = await page.evaluate(() => {
    const scroller = document.querySelector<HTMLElement>('[data-page-scroll^="write:manuscript:"]')!;
    const zone = document.querySelector<HTMLElement>("[data-header-zone]")!.getBoundingClientRect();
    const walker = document.createTreeWalker(scroller.querySelector('[contenteditable="true"]')!, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = walker.currentNode as Text;
      const at = text.data.indexOf("第150段");
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(text, at);
      range.setEnd(text, at + 1);
      const rect = range.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, zoneBottom: zone.bottom, scrollerBottom: scroller.getBoundingClientRect().bottom };
    }
    return null;
  });
  expect(where).not.toBeNull();
  expect(where!.top).toBeGreaterThanOrEqual(where!.zoneBottom);
  expect(where!.bottom).toBeLessThanOrEqual(where!.scrollerBottom);
});

/** 每一个有范围的节拍：它的标签离它开头那个字差多少（视口坐标，竖 / 横）。字和标签一起挪时这两个数不变。 */
async function labelGaps(page: Page, beats: readonly { title: string; start: number }[]): Promise<{ title: string; dy: number; dx: number; glyphTop: number }[]> {
  return page.evaluate((list) => {
    const editor = document.querySelector<HTMLElement>('[role="textbox"][aria-label="章节正文"]')!;
    const point = (offset: number) => {
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      let remaining = offset;
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const length = node.textContent?.length ?? 0;
        if (remaining < length) return { node, offset: remaining };
        remaining -= length;
      }
      throw new Error("起点超出正文");
    };
    return list.map(({ title, start }) => {
      const at = point(start);
      const range = document.createRange();
      range.setStart(at.node, at.offset);
      range.setEnd(at.node, at.offset + 1);
      const glyph = [...range.getClientRects()].filter((rect) => rect.height > 0 && rect.width > 2)[0];
      const label = document.querySelector<HTMLElement>(`button[aria-label="调整节拍「${title}」的正文范围"]`)!.getBoundingClientRect();
      return { title, dy: label.top - glyph.top, dx: label.left - glyph.left, glyphTop: glyph.top };
    });
  }, beats);
}

test("那一整块变高（开章内查找，工具栏底下多一行）：正文顶上的空白跟着变，节拍标签当场跟着字走、不留在旧位置", async ({ page, world }) => {
  const chapter = ((await (await fetch(`${world.backendBase}/work`)).json()) as { chapters: { id: string; beats: { title: string; range: { start: number } | null }[] }[] }).chapters.find((one) => one.id === "c3")!;
  const beats = chapter.beats.filter((beat) => beat.range !== null).map((beat) => ({ title: beat.title, start: beat.range!.start }));
  expect(beats.length).toBeGreaterThanOrEqual(2);
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.locator("[data-list-column]").getByText("青绫纸", { exact: true }).click();
  await expect(page.locator('button[aria-label^="调整节拍「"]').first()).toBeVisible();
  const before = await labelGaps(page, beats);
  const zoneBefore = await zoneOf(page).evaluate((zone: HTMLElement) => zone.offsetHeight);
  await toolbarOf(page).getByRole("button", { name: "章内查找" }).click();
  await expect(page.getByRole("search", { name: "章内查找" })).toBeVisible();
  // 先等字真的往下挪了（那一整块变高 → 空白变大），再比标签：不然量到的可能还是挪之前那一帧，两边都没动、空对空。
  const grown = (await zoneOf(page).evaluate((zone: HTMLElement) => zone.offsetHeight)) - zoneBefore;
  expect(grown).toBeGreaterThan(20);
  await expect.poll(async () => (await labelGaps(page, beats))[0].glyphTop - before[0].glyphTop).toBeGreaterThan(grown - 2);
  const after = await labelGaps(page, beats);
  for (const [index, one] of after.entries()) {
    expect(Math.abs(one.dy - before[index].dy), `「${one.title}」标签竖着错位`).toBeLessThanOrEqual(1);
    expect(Math.abs(one.dx - before[index].dx), `「${one.title}」标签横着错位`).toBeLessThanOrEqual(1);
  }
});

test("截图：压矮以后的抬头（章开头）", async ({ page, world }) => {
  await longChapter(world);
  await openLongChapter(page);
  await expect.poll(() => headerState(page)).toBe("shown");
  await shoot(page, "1-after.png");
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, "1-after-header.png"), clip: await headerClip(page), animations: "disabled" });
  const heights = await zoneOf(page).evaluate((zone: HTMLElement) => ({ zone: zone.offsetHeight, header: zone.querySelector("header")!.offsetHeight }));
  console.log(`[header-pin] header=${heights.header} zone=${heights.zone}`);
});
