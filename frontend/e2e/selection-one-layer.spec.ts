import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { openFloatList } from "./lib/floatList";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 正文里选中文字时，任何时刻屏幕上只有一层选区底色（作者 10-13：「现在选中文本，有两层阴影，能不能合并成一层，感觉是个 ui bug」）。
 *
 * 两层是：浏览器原生选区（`index.css` 的 `::selection`），和编辑器自己画的选区浮层（`[data-selection-overlay]`，`PlainTextManuscript.tsx`，
 * 焦点移走以后接上原生那层，`selection-regression.spec.ts` 守着它）。现在的规矩：浏览器还在这个编辑区里画原生选区（选区碰到这里、没折叠）
 * 的时候浮层不画；原生选区离开了（焦点去了协作栏的框）浮层才接上，长得同原生那层——颜色同 `::selection`、一行一块满行高、画在字底下。
 *
 * 判「屏幕上有没有两层」不只看最后那一下：从按下鼠标起每一帧（`requestAnimationFrame`）记一次「原生选区画在这里」和「浮层有块」是不是
 * 同时成立，一帧都不许有。真鼠标拖着选（作者就是这么选的）。截图 2 倍，和作者那张差不多大；修前那张是把修改撤掉跑同一条拍的。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-selection-one-layer");
const MAIN = "章节正文";
const COMPOSER = "对这一章说点什么";

let world: World;

test.use({ deviceScaleFactor: 2 });

test.beforeAll(async () => {
  world = await startSampleWorld();
  await mkdir(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

const editorOf = (page: Page, name = MAIN) => page.getByRole("textbox", { name, exact: true });

/** 打开创作页、换到「青绫纸」（样例书里有好几段正文的那一章）。 */
async function openChapter(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await page.getByText("青绫纸", { exact: true }).first().click();
  await expect(editorOf(page)).toContainText("雨落到第三更才停");
}

/** 正文里那一段字（第一次出现）开头那个字的左沿 / 最后那个字的右沿、行中间那一点。 */
async function pointAt(editor: Locator, phrase: string, side: "start" | "end") {
  return editor.evaluate(
    (node, { phrase, side }) => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const text = walker.currentNode as Text;
        const at = text.data.indexOf(phrase);
        if (at < 0) continue;
        const range = document.createRange();
        const index = side === "start" ? at : at + phrase.length - 1;
        range.setStart(text, index);
        range.setEnd(text, index + 1);
        const rect = range.getBoundingClientRect();
        return { x: side === "start" ? rect.left + 1 : rect.right - 1, y: rect.top + rect.height / 2 };
      }
      throw new Error(`正文里找不到「${phrase}」`);
    },
    { phrase, side },
  );
}

/** 真鼠标从 `from` 开头拖到 `to` 结尾。 */
async function dragSelect(page: Page, editor: Locator, from: string, to: string) {
  const start = await pointAt(editor, from, "start");
  const end = await pointAt(editor, to, "end");
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move((start.x + end.x) / 2, (start.y + end.y) / 2, { steps: 4 });
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await page.mouse.up();
}

/**
 * 从这一刻起每一帧记一次：浏览器有没有在这个编辑区里画原生选区（选区碰到它、没折叠），它那一份浮层有没有块。`stopWatch` 取回。
 * 浮层认的是和这个编辑区同在一个滚动层里的那一份（主界面、浮窗、全屏各有一份）。
 *
 * **在「这一帧真画什么」那个时点采**：每帧的 rAF 回调都跑完、排完版以后、画之前——`ResizeObserver` 的回调就在那里（产品里补那一帧的手
 * 也是 rAF 里 `flushSync`）。采在 rAF 里的话，看到的是别的 rAF 回调改之前的样子，会把一帧画出来其实没问题的记成「一层都没有」（量到过）。
 * 让 RO 每帧都回调：rAF 里每帧拨一下一个 1px 隐藏块的宽。
 */
async function startWatch(editor: Locator) {
  await editor.evaluate((node) => {
    const win = window as unknown as { __layers?: { frames: number; doubles: number; gaps: number; stop: boolean } };
    const held = { frames: 0, doubles: 0, gaps: 0, stop: false };
    win.__layers = held;
    const sample = () => {
      const selection = window.getSelection();
      const native =
        selection !== null &&
        selection.rangeCount > 0 &&
        !selection.isCollapsed &&
        ((selection.anchorNode !== null && node.contains(selection.anchorNode)) || (selection.focusNode !== null && node.contains(selection.focusNode)));
      const blocks = [...document.querySelectorAll("[data-selection-overlay]")]
        .filter((overlay) => overlay.parentElement?.contains(node))
        .flatMap((overlay) => [...overlay.children]).length;
      held.frames += 1;
      if (native && blocks > 0) held.doubles += 1;
      if (!native && blocks === 0) held.gaps += 1;
    };
    const pulse = document.createElement("div");
    pulse.setAttribute("aria-hidden", "true");
    pulse.style.cssText = "position:fixed;left:-20px;top:0;width:1px;height:1px;pointer-events:none";
    document.body.append(pulse);
    const observer = new ResizeObserver(() => {
      if (!held.stop) sample();
    });
    observer.observe(pulse);
    let wide = false;
    const tick = () => {
      if (held.stop) {
        observer.disconnect();
        pulse.remove();
        return;
      }
      wide = !wide;
      pulse.style.width = wide ? "2px" : "1px";
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/** `doubles`：两层同时在的帧；`gaps`：一层都没有的帧（只在选区一直该在的那几条里问）。 */
async function stopWatch(page: Page): Promise<{ frames: number; doubles: number; gaps: number }> {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  return page.evaluate(() => {
    const win = window as unknown as { __layers: { frames: number; doubles: number; gaps: number; stop: boolean } };
    win.__layers.stop = true;
    return { frames: win.__layers.frames, doubles: win.__layers.doubles, gaps: win.__layers.gaps };
  });
}

/** 这一刻的两层：原生选区在不在这里画着、选中的字；浮层那几块；`::selection` 的底色；正文的行高；字色登记（`::highlight`）里是哪几段。 */
async function layersOf(editor: Locator) {
  return editor.evaluate((node) => {
    const selection = window.getSelection();
    const native =
      selection !== null &&
      selection.rangeCount > 0 &&
      !selection.isCollapsed &&
      ((selection.anchorNode !== null && node.contains(selection.anchorNode)) || (selection.focusNode !== null && node.contains(selection.focusNode)));
    const blocks = [...document.querySelectorAll("[data-selection-overlay]")]
      .filter((overlay) => overlay.parentElement?.contains(node))
      .flatMap((overlay) => [...overlay.children] as HTMLElement[])
      .map((block) => {
        const rect = block.getBoundingClientRect();
        const style = getComputedStyle(block);
        return { top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height, background: style.backgroundColor, opacity: Number(style.opacity) };
      });
    let selectionBackground: string | null = null;
    // `@layer` / `@media` 里的规则也翻（Tailwind 4 会把东西包进层里）。
    const visit = (rules: CSSRuleList) => {
      for (const rule of [...rules]) {
        // 规则写的是简写 `background: var(--c-f4dba4)`（主题第 1 段收成了调色板）：简写里带 var() 时 CSSOM 读长属性 `backgroundColor` 是空串，
        // ~~只读 `backgroundColor`~~（整门槛 @dd6584f 这里拿到空串、换算成透明，4 条红；真页面上原生选区的颜色没变，探针量过），读不到就读简写原文。
        if (rule instanceof CSSStyleRule && rule.selectorText === "::selection") selectionBackground = rule.style.backgroundColor || rule.style.getPropertyValue("background");
        else if ("cssRules" in rule) visit((rule as CSSGroupingRule).cssRules);
      }
    };
    for (const sheet of [...document.styleSheets]) {
      try {
        visit(sheet.cssRules);
      } catch {
        continue;
      }
    }
    // 规则里写的是 `var(--c-f4dba4)`（~~`#f4dba4`~~）：拿一个挂在页面上的临时元素换算成 `rgb(...)`（var() 照 :root 的调色板解析），和浮层算出来的底色同一种写法。
    if (selectionBackground !== null) {
      const probe = document.createElement("span");
      probe.style.backgroundColor = selectionBackground;
      document.body.append(probe);
      selectionBackground = getComputedStyle(probe).backgroundColor;
      probe.remove();
    }
    const registry = (CSS as unknown as { highlights?: Map<string, Set<AbstractRange>> }).highlights;
    const kept = registry?.get("manuscript-kept-selection");
    return {
      native,
      nativeText: native ? (selection?.toString() ?? "") : "",
      focused: document.activeElement?.getAttribute("aria-label") ?? null,
      blocks,
      selectionBackground,
      lineHeight: Number.parseFloat(getComputedStyle(node).lineHeight),
      highlightSupported: registry !== undefined,
      highlighted: kept === undefined ? [] : [...kept].map((range) => (range instanceof Range ? range.toString() : "")),
    };
  });
}

/**
 * 原生选区走了以后，浮层要等 `selectionchange` 那一下重画才出来（异步，晚一两拍）：等它出来再量，最多 2 秒；等不到不在这里红，交给后面那句断言。
 */
async function settleBlocks(editor: Locator) {
  const until = Date.now() + 2000;
  while (Date.now() < until) {
    if ((await layersOf(editor)).blocks.length > 0) return;
    await editor.page().waitForTimeout(50);
  }
}

/** 截正文那一栏顶上一截（选中的那几行都在里面）。 */
async function shoot(page: Page, editor: Locator, name: string) {
  const box = await editor.boundingBox();
  if (box === null) throw new Error("量不到正文");
  await page.mouse.move(5, 5);
  await page.screenshot({ path: resolve(SHOTS, name), clip: { x: box.x - 40, y: box.y, width: box.width + 80, height: 420 }, animations: "disabled" });
}

test("1 · 正文里选中、焦点还在正文：只有原生那层，浮层一块都没有（拖的过程中一帧都没有两层）", async ({ page }) => {
  await openChapter(page);
  const editor = editorOf(page);
  await startWatch(editor);
  await dragSelect(page, editor, "更才停", "伍长");
  await expect.poll(async () => (await layersOf(editor)).nativeText).toContain("沈砚站在巡夜司廊下");
  const watched = await stopWatch(page);
  const now = await layersOf(editor);
  expect(now.native, "原生选区不在正文里").toBe(true);
  expect(now.focused).toBe(MAIN);
  expect(watched.frames, "一帧都没记到，问不出有没有两层").toBeGreaterThan(5);
  expect.soft(now.blocks, "焦点还在正文，选区浮层也画了：两层").toEqual([]);
  expect.soft(watched.doubles, `拖的过程中有 ${watched.doubles} 帧原生选区和浮层同时在`).toBe(0);
  await shoot(page, editor, "after-focus-in-editor.png");
});

test("2 · 接着点协作栏的框：浮层接上——有宽有高、颜色同 ::selection、一行一块满行高连成一片；字色登记进 ::highlight", async ({ page }) => {
  await openChapter(page);
  const editor = editorOf(page);
  await dragSelect(page, editor, "更才停", "伍长");
  await expect.poll(async () => (await layersOf(editor)).nativeText).toContain("沈砚站在巡夜司廊下");
  const selected = (await layersOf(editor)).nativeText;
  await startWatch(editor);
  await page.getByRole("textbox", { name: COMPOSER }).click();
  await expect(page.getByRole("textbox", { name: COMPOSER })).toBeFocused();
  await expect.poll(async () => (await layersOf(editor)).native, "点了协作栏，原生选区还在正文上画着").toBe(false);
  await settleBlocks(editor);
  const watched = await stopWatch(page);
  const now = await layersOf(editor);
  // 从原生那层换到浮层：一帧都不许两层，也一帧都不许什么都没有（选区一闪没了）。
  expect.soft(watched.doubles, `换层的时候有 ${watched.doubles} 帧两层同时在`).toBe(0);
  expect.soft(watched.gaps, `换层的时候有 ${watched.gaps} 帧选区一层都没有`).toBe(0);
  expect(now.selectionBackground, "找不到 ::selection 那条规则").not.toBeNull();
  expect.soft(now.blocks.length, "原生选区走了，浮层没接上：选区看不见了").toBeGreaterThan(0);
  for (const [index, block] of now.blocks.entries()) {
    expect.soft(block.width > 0 && block.height > 0 && block.opacity > 0, `第 ${index + 1} 块没宽没高或全透明`).toBe(true);
    expect.soft(block.background, `第 ${index + 1} 块的底色不是 ::selection 那一色`).toBe(now.selectionBackground);
    // 满行高：同原生选区（行距也涂上），不是字那么高。
    expect.soft(Math.abs(block.height - now.lineHeight), `第 ${index + 1} 块不是满行高（${block.height} ≠ ${now.lineHeight}）`).toBeLessThanOrEqual(0.5);
    if (index > 0) expect.soft(Math.abs(block.top - now.blocks[index - 1].bottom), `第 ${index} / ${index + 1} 块之间有缝或叠着`).toBeLessThanOrEqual(0.5);
  }
  if (now.highlightSupported) expect.soft(now.highlighted, "那一段的字色没登记进 ::highlight").toEqual([selected]);
  await shoot(page, editor, "after-focus-in-composer.png");
});

test("3 · 再点回正文、重新选一截：浮层又没了，只剩原生那层；字色登记也撤了", async ({ page }) => {
  await openChapter(page);
  const editor = editorOf(page);
  await dragSelect(page, editor, "更才停", "伍长");
  await expect.poll(async () => (await layersOf(editor)).nativeText).toContain("沈砚站在巡夜司廊下");
  await page.getByRole("textbox", { name: COMPOSER }).click();
  await expect.poll(async () => (await layersOf(editor)).native).toBe(false);
  // 点回正文，换一截选（第二段里）。
  await startWatch(editor);
  await dragSelect(page, editor, "这种纸只在", "外面仿得再像");
  await expect.poll(async () => (await layersOf(editor)).nativeText).toBe("这种纸只在北衙内库里有，外面仿得再像");
  const watched = await stopWatch(page);
  const now = await layersOf(editor);
  expect(now.focused).toBe(MAIN);
  expect.soft(now.blocks, "点回正文重新选了一截，浮层还在：两层").toEqual([]);
  expect.soft(watched.doubles, `点回去重选的过程中有 ${watched.doubles} 帧两层同时在`).toBe(0);
  expect.soft(now.highlighted, "浮层不画了，字色登记还留着").toEqual([]);
});

/*
  章内查找：单子的说法是「焦点在查找框里、原生选区落在正文上」。~~原生选区落在正文上、浮层不画~~是 fe-find-keeps-focus 那一笔（同一条分支上
  前一笔）之前的样子：那时命中 `addRange` 进正文，Chrome 把焦点一起挪了进去，查找框里接着打的字落进正文。那一笔以后查找那几下不碰原生
  选区，命中由选区浮层画、焦点留在查找框里——这时原生选区不在正文上（在查找框里），屏幕上只有浮层那一层。所以这一条问的是「浮层接得上、
  没有第二层」；「焦点不在正文、原生选区在正文」那一种由第 6 条（只读镜像）守。
*/
test("4 · 章内查找停到一处命中：焦点在查找框里，命中由浮层画、原生选区不在正文上——只有一层", async ({ page }) => {
  await openChapter(page);
  const editor = editorOf(page);
  // 先留一段选区在浮层上（选中、点协作栏）：查找停到一处以后，浮层那一段该换成命中。
  await dragSelect(page, editor, "更才停", "伍长");
  await expect.poll(async () => (await layersOf(editor)).nativeText).toContain("沈砚站在巡夜司廊下");
  await page.getByRole("textbox", { name: COMPOSER }).click();
  await expect.poll(async () => (await layersOf(editor)).native).toBe(false);
  await page.getByRole("button", { name: "章内查找", exact: true }).click();
  const needle = page.getByRole("textbox", { name: "查找", exact: true });
  await needle.fill("青绫纸");
  await startWatch(editor);
  await needle.press("Enter");
  await expect.poll(async () => (await layersOf(editor)).highlighted, "浮层那一段没换成查找停着的那一处").toEqual(["青绫纸"]);
  await settleBlocks(editor);
  const watched = await stopWatch(page);
  const now = await layersOf(editor);
  expect(now.focused, "焦点该还在查找框里").toBe("查找");
  expect(now.native, "查找那几下不该把原生选区放进正文").toBe(false);
  expect.soft(now.blocks.length, "查找停着的那一处没画出来").toBeGreaterThan(0);
  for (const block of now.blocks) expect.soft(block.background).toBe(now.selectionBackground);
  expect.soft(watched.doubles, `查找停到一处的过程中有 ${watched.doubles} 帧两层同时在`).toBe(0);
});

/** 浮窗开一张「青绫纸」章卡（主界面先换到空着的「火班」，免得浮窗那一张是只读镜像）。 */
async function floatChapter(page: Page): Promise<Locator> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await page.locator("[data-tree-row]").filter({ hasText: "火班" }).locator("button").first().click();
  const frames = page.locator("[data-float-window]");
  const before = await frames.count();
  await (await openFloatList(page)).getByRole("button", { name: /新建窗口/ }).click();
  await expect(frames).toHaveCount(before + 1);
  const win = frames.last();
  if ((await win.locator("[data-float-sidebar]").count()) === 0) await win.getByRole("button", { name: "目录" }).click();
  const row = win.locator('[data-float-sidebar] button[data-row-id="chapter:c3"]');
  if ((await row.count()) === 0) await win.locator('[data-float-sidebar] [data-row-id="group:chapter"]').click();
  await row.click();
  const editor = win.getByRole("textbox", { name: "浮窗正文 · 第3章 青绫纸" });
  await expect(editor).toContainText("雨落到第三更才停");
  return editor;
}

/** 章纲全屏（第 2 章）：填两段字。 */
async function chapterOutline(page: Page): Promise<Locator> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await page.getByRole("button", { name: "大纲", exact: true }).click();
  await page.locator('[data-chapter-heading="c2"]').hover();
  await page.getByRole("button", { name: "展开第2章全屏编辑" }).click();
  const editor = page.getByRole("region", { name: "第2章章纲文档" }).getByRole("textbox", { name: "第2章章纲" });
  await editor.fill("名册被点那一夜，沈砚第一次看见墨点。\n第二天他去北衙抄档，找到同一批青绫纸。");
  await expect(editor).toContainText("同一批青绫纸");
  return editor;
}

/** 用代码选中这一段（浮窗窄、全屏的版面各不一样，不按坐标拖）：从 `from` 开头到 `to` 结尾，再发一下 mouseup，同作者松手。 */
async function selectByCode(editor: Locator, from: string, to: string) {
  await editor.evaluate(
    (node, { from, to }) => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      let start: { text: Text; at: number } | null = null;
      let end: { text: Text; at: number } | null = null;
      while (walker.nextNode()) {
        const text = walker.currentNode as Text;
        if (start === null && text.data.includes(from)) start = { text, at: text.data.indexOf(from) };
        if (start !== null && text.data.includes(to)) end = { text, at: text.data.indexOf(to) + to.length };
        if (end !== null) break;
      }
      if (start === null || end === null) throw new Error("找不到要选的那一段");
      const range = document.createRange();
      range.setStart(start.text, start.at);
      range.setEnd(end.text, end.at);
      (node as HTMLElement).focus();
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    },
    { from, to },
  );
}

const elsewhere = [
  { name: "浮窗章卡", open: floatChapter, from: "更才停", to: "青绫纸封的" },
  { name: "章纲全屏", open: chapterOutline, from: "沈砚第一次", to: "北衙抄档" },
] as const;

for (const where of elsewhere) {
  test(`5a · ${where.name}：选中、焦点还在里面——只有原生那层`, async ({ page }) => {
    const editor = await where.open(page);
    await startWatch(editor);
    await selectByCode(editor, where.from, where.to);
    await expect.poll(async () => (await layersOf(editor)).native).toBe(true);
    const watched = await stopWatch(page);
    const now = await layersOf(editor);
    expect(now.nativeText.length).toBeGreaterThan(0);
    expect.soft(now.blocks, `${where.name}：焦点还在里面，浮层也画了`).toEqual([]);
    expect.soft(watched.doubles, `${where.name}：有 ${watched.doubles} 帧两层同时在`).toBe(0);
  });

  test(`5b · ${where.name}：点协作栏的框——浮层接上，颜色同 ::selection、满行高`, async ({ page }) => {
    const editor = await where.open(page);
    await selectByCode(editor, where.from, where.to);
    await expect.poll(async () => (await layersOf(editor)).native).toBe(true);
    const composer = page.getByRole("textbox", { name: /说点什么/ }).first();
    await startWatch(editor);
    await composer.click();
    await expect.poll(async () => (await layersOf(editor)).native).toBe(false);
    await settleBlocks(editor);
    const watched = await stopWatch(page);
    const now = await layersOf(editor);
    expect.soft(watched.doubles, `${where.name}：换层的时候有 ${watched.doubles} 帧两层同时在`).toBe(0);
    expect.soft(watched.gaps, `${where.name}：换层的时候有 ${watched.gaps} 帧选区一层都没有`).toBe(0);
    expect.soft(now.blocks.length, `${where.name}：原生选区走了，浮层没接上`).toBeGreaterThan(0);
    for (const block of now.blocks) {
      expect.soft(block.background).toBe(now.selectionBackground);
      expect.soft(Math.abs(block.height - now.lineHeight)).toBeLessThanOrEqual(0.5);
    }
  });
}

/** 浮窗里开主界面正在写的那一章：只读镜像（`contenteditable="false"`），选区放进去焦点不跟着进去。 */
async function mirrorChapter(page: Page): Promise<Locator> {
  await openChapter(page);
  const frames = page.locator("[data-float-window]");
  const before = await frames.count();
  await (await openFloatList(page)).getByRole("button", { name: /新建窗口/ }).click();
  await expect(frames).toHaveCount(before + 1);
  const win = frames.last();
  if ((await win.locator("[data-float-sidebar]").count()) === 0) await win.getByRole("button", { name: "目录" }).click();
  const row = win.locator('[data-float-sidebar] button[data-row-id="chapter:c3"]');
  if ((await row.count()) === 0) await win.locator('[data-float-sidebar] [data-row-id="group:chapter"]').click();
  await row.click();
  const editor = win.getByRole("textbox", { name: "浮窗正文 · 第3章 青绫纸" });
  await expect(editor).toHaveAttribute("contenteditable", "false");
  await expect(editor).toContainText("雨落到第三更才停");
  return editor;
}

test("6 · 只读镜像里选中：焦点不在这个编辑区、原生选区在——判据看选区不看焦点，只有一层", async ({ page }) => {
  const editor = await mirrorChapter(page);
  await startWatch(editor);
  await editor.evaluate((node) => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = walker.currentNode as Text;
      const at = text.data.indexOf("沈砚站在");
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(text, at);
      range.setEnd(text, at + "沈砚站在巡夜司廊下".length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      return;
    }
    throw new Error("镜像里找不到那一段");
  });
  await expect.poll(async () => (await layersOf(editor)).nativeText).toBe("沈砚站在巡夜司廊下");
  const watched = await stopWatch(page);
  const now = await layersOf(editor);
  expect(now.focused, "焦点进了只读镜像，问不出「焦点不在这里」那一种").not.toBe("浮窗正文 · 第3章 青绫纸");
  expect.soft(now.blocks, "原生选区在镜像里画着，浮层也画了：两层").toEqual([]);
  expect.soft(watched.doubles, `有 ${watched.doubles} 帧两层同时在`).toBe(0);
});

/*
  底栏引用条点一下（`reveal`，不带 `keepFocus`）：那一段放回正文成了原生选区、焦点进正文。这时浮层正画着（作者先点了协作栏），放回去的那一下
  浮层要当场撤：`reveal` 那段是 `useLayoutEffect`、放完选区当场记（换回 `useEffect` 就会叠一帧）。
*/
test("7 · 点底栏引用条：那一段放回正文成了原生选区——浮层当场撤，一帧都没有两层", async ({ page }) => {
  await openChapter(page);
  const editor = editorOf(page);
  await dragSelect(page, editor, "更才停", "伍长");
  await expect.poll(async () => (await layersOf(editor)).nativeText).toContain("沈砚站在巡夜司廊下");
  const selected = (await layersOf(editor)).nativeText;
  await page.getByRole("textbox", { name: COMPOSER }).click();
  await expect.poll(async () => (await layersOf(editor)).native).toBe(false);
  await settleBlocks(editor);
  expect((await layersOf(editor)).blocks.length, "点了协作栏浮层没接上，问不出撤得及不及时").toBeGreaterThan(0);
  await startWatch(editor);
  await page.locator('[role="group"][aria-label="引用"] button[title="滚到正文里这一处"]').click();
  await expect.poll(async () => (await layersOf(editor)).native, "点了引用条，那一段没放回正文").toBe(true);
  const watched = await stopWatch(page);
  const now = await layersOf(editor);
  expect(now.nativeText).toBe(selected);
  expect.soft(now.blocks, "那一段放回正文了，浮层还画着：两层").toEqual([]);
  expect.soft(watched.doubles, `放回正文的那一下有 ${watched.doubles} 帧两层同时在`).toBe(0);
});

/**
 * 浮层那几块里**屏幕上画出来的**像素：多少是底色（`::selection` 那一黄）、多少是深色的字、多少是浅色的字。截那几块的外接框（2 倍），
 * 在页面里拿 canvas 解开逐像素数，只数落在块里的（块的上下各让 2px，免得数到相邻行的边）。
 *
 * 问的是「选中的字看得见、是深色」，不是「字色登记了没有」：登记只说 `Highlight` 里是哪几个字，不管那条 `::highlight` 规则在不在、浮层是不是
 * 盖到了字上面（CONTROL 复打：删掉 `index.css` 里那条 `color`、浮层换成 `z-[6]` 叠到字上，原来十条全绿）。
 * 深：三个通道加起来 < 300（字色 `#172c2a` 是 109，纸白那一档的墨 `#302d2a` 是 137）；浅：夜间那一档的墨 `#ded7cc` 那一片（蓝 > 190，底色
 * 的蓝是 164）；底色：离浮层那几块**画出来的底色**各通道 18 以内。字的边是混色，三样都不算。
 * ~~底色认 `#f4dba4`~~：主题第 2 段起选区底色是调色板那一格，夜间纸面是一块深色区域、那一格在那里是深琥珀（`theme/engine.ts`），照浮层那一块的
 * 计算样式认；缺省纸白那一档还是 `#f4dba4`。
 */
async function inkOf(page: Page, editor: Locator) {
  /*
    只量露在外面的那几块：底部协作栏（`[data-collab-dock]`）浮在正文下半截上，压在它底下的那一截量到的是协作栏的白底，不是选中的字。10-15 创作页
    常驻副标题那一行（作者：「创作页也常驻这一行」），正文往下让了 36px，选到的第三段那一块正好落到协作栏底下，白底被数成了「浅色字」（6.5%）。
    块被协作栏压着的那一截裁掉（下沿收到协作栏上沿），整块都在底下的不量。
  */
  const blocks = await editor.evaluate((node) => {
    const dock = document.querySelector("[data-collab-dock]")?.getBoundingClientRect() ?? null;
    return [...document.querySelectorAll("[data-selection-overlay]")]
      .filter((overlay) => overlay.parentElement?.contains(node))
      .flatMap((overlay) => [...overlay.children] as HTMLElement[])
      .map((block) => {
        const rect = block.getBoundingClientRect();
        const under = dock !== null && dock.width > 0 && rect.right > dock.left && rect.left < dock.right ? dock.top : Infinity;
        return { left: rect.left, top: rect.top, right: rect.right, bottom: Math.min(rect.bottom, under) };
      })
      .filter((block) => block.bottom - block.top > 6);
  });
  if (blocks.length === 0) return { blocks: 0, total: 0, background: 0, dark: 0, light: 0, paint: "" };
  const paint = await editor.evaluate((node) => {
    const block = [...document.querySelectorAll("[data-selection-overlay]")].find((overlay) => overlay.parentElement?.contains(node))?.firstElementChild;
    return block === null || block === undefined ? "" : getComputedStyle(block).backgroundColor;
  });
  const tone = (/rgba?\(([^)]+)\)/.exec(paint)?.[1] ?? "244, 219, 164").split(/[\s,]+/).map(Number);
  const clip = {
    x: Math.floor(Math.min(...blocks.map((b) => b.left))),
    y: Math.floor(Math.min(...blocks.map((b) => b.top))),
    width: 0,
    height: 0,
  };
  clip.width = Math.ceil(Math.max(...blocks.map((b) => b.right))) - clip.x;
  clip.height = Math.ceil(Math.max(...blocks.map((b) => b.bottom))) - clip.y;
  await page.mouse.move(5, 5);
  const png = await page.screenshot({ clip, animations: "disabled" });
  const counts = await page.evaluate(
    async ({ data, blocks, clip, tone }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const scale = canvas.width / clip.width;
      let total = 0;
      let background = 0;
      let dark = 0;
      let light = 0;
      for (const block of blocks) {
        const x0 = Math.ceil((block.left - clip.x) * scale);
        const x1 = Math.floor((block.right - clip.x) * scale);
        const y0 = Math.ceil((block.top - clip.y + 2) * scale);
        const y1 = Math.floor((block.bottom - clip.y - 2) * scale);
        for (let y = Math.max(0, y0); y < Math.min(canvas.height, y1); y += 1) {
          for (let x = Math.max(0, x0); x < Math.min(canvas.width, x1); x += 1) {
            const at = (y * canvas.width + x) * 4;
            const [r, g, b] = [pixels[at], pixels[at + 1], pixels[at + 2]];
            total += 1;
            if (Math.abs(r - tone[0]) <= 18 && Math.abs(g - tone[1]) <= 18 && Math.abs(b - tone[2]) <= 18) background += 1;
            else if (r + g + b < 300) dark += 1;
            else if (r > 200 && g > 195 && b > 190) light += 1;
          }
        }
      }
      return { total, background, dark, light };
    },
    { data: png.toString("base64"), blocks, clip, tone },
  );
  return { blocks: blocks.length, ...counts, paint };
}

/** 选中、点协作栏的框，等浮层接上。`night`：先把外观换成夜间那一档（深底浅字）。 */
async function keptSelection(page: Page, night: boolean) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(world.baseURL);
  await page.evaluate(
    ({ night }) => {
      const key = "navelstar.appearance.v1";
      const held = JSON.parse(window.localStorage.getItem(key) ?? "{}");
      window.localStorage.setItem(key, JSON.stringify({ ...held, background: night ? "night" : "paper" }));
    },
    { night },
  );
  await page.reload();
  await railItem(page, "正文").click();
  await page.getByText("青绫纸", { exact: true }).first().click();
  const editor = editorOf(page);
  await expect(editor).toContainText("雨落到第三更才停");
  await dragSelect(page, editor, "更才停", "伍长");
  await expect.poll(async () => (await layersOf(editor)).nativeText).toContain("沈砚站在巡夜司廊下");
  await page.getByRole("textbox", { name: COMPOSER }).click();
  await expect.poll(async () => (await layersOf(editor)).native).toBe(false);
  await settleBlocks(editor);
  return editor;
}

test("8 · 浮层接上以后选中的字看得见（缺省纸白那一档）：浮层那几块里屏幕上画着深色的字，不是一整块黄", async ({ page }) => {
  const editor = await keptSelection(page, false);
  const ink = await inkOf(page, editor);
  expect(ink.blocks, "点了协作栏浮层没接上，问不出字看不看得见").toBeGreaterThan(0);
  expect(ink.background / ink.total, `浮层那几块里底色太少，量的不是浮层（${JSON.stringify(ink)}）`).toBeGreaterThan(0.5);
  expect.soft(ink.dark / ink.total, `选中的字被盖住了：浮层那几块里只剩底色、几乎没有字（${JSON.stringify(ink)}）`).toBeGreaterThan(0.02);
});

test("9 · 浮层接上以后选中的字看得见（夜间那一档，深底浅字）：~~字色换成 ::selection 的深色~~——主题第 2 段起夜间是一块深色的正文纸面，选区跟着成了深琥珀底、浅色字", async ({ page }) => {
  const editor = await keptSelection(page, true);
  const ink = await inkOf(page, editor);
  expect(ink.blocks, "点了协作栏浮层没接上，问不出字看不看得见").toBeGreaterThan(0);
  expect(ink.background / ink.total, `浮层那几块里底色太少，量的不是浮层（${JSON.stringify(ink)}）`).toBeGreaterThan(0.5);
  // 选区底色是深的（不是原来那一黄）：浅色字压在浅黄上那种看不清的样子不会再有。
  const tone = (/rgba?\(([^)]+)\)/.exec(ink.paint)?.[1] ?? "").split(/[\s,]+/).map(Number);
  expect(tone[0] + tone[1] + tone[2], `夜间纸面上选区底色应是深的（${ink.paint}）`).toBeLessThan(300);
  // 字是浅的、看得见。~~深色像素不超过 0.5%~~：深底上浅字的抗锯齿边比底色只亮一点，「三个通道加起来 < 300」会把边数成深色字（实测 0.7%）。
  expect.soft(ink.light / ink.total, `选中的字不是浅色，深底上看不清（${JSON.stringify(ink)}）`).toBeGreaterThan(0.02);
});
