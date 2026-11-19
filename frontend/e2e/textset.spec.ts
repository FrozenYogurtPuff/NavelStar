import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 正文排版那一整套（作者 11-19：「更全面的文本设置……参考 Word 的段落设置……这些都要支持手工设置数字」，单子 order-1119-layout-text B）。真浏览器、真后端、样书。
 *
 * - 第 5 条：节拍标签、划范围的那几条线（节拍调整时的色带）、选区、光标落点都按段落量位置。每一项改一次（经「字」那一片真点真填，改完不刷新）各量一遍：
 *   **真值不从应用里来**——`/work` 给每一拍的起点，页面里照正文的文本节点走到那个字、量它的字形盒，按标签的摆法（字形盒顶 − 行间空隙一半 − 标签半高；
 *   左 = 字左 − 3）算出标签该在哪，和屏幕上那一颗比（同 `beat-label-remeasure.spec.ts`，行间空隙改成按此刻的行高算）；色带第一块和那个字的字形盒比；点那一拍
 *   第 3 个字的正中，光标落在它前后。
 * - 第 1 条：「字」里改了，设置 → 正文排版当场跟着变，反过来一样。
 * - 第 6 条：截图（面板、设置那一处、作者附图那样排、勾「段落间显示空行」前后）。
 * - 第 7 条：⌘V 粘进来的空行去掉（粘在一段中间、只粘一行、粘的全是空白），⌘Z 一次撤回整次粘贴。
 *
 * 样书第 3 章段与段之间本来空一行（`\n\n`）：那种分段处不补段距占位（空行自己已经占一整行，`renderEditorText` 头上），段距、空行那几项在它上面看不出来。
 * 这里先把它写成单个 `\n` 分段（作者那本书就是这样），节拍的起点从 `/work` 读回来。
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
const SHOTS = resolve(HERE, "../../.tmp/textset");
const KEY = "navelstar.appearance.v1";

async function shoot(page: Page, name: string, target?: Locator): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  if (target === undefined) await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
  else await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

type Work = { chapters: { id: string; title: string; text: string; beats: { title: string; range: { start: number } | null }[] }[] };
async function work(world: World): Promise<Work> {
  return (await (await fetch(`${world.backendBase}/work`)).json()) as Work;
}

/** 第 3 章改成单个 `\n` 分段，读回节拍起点。 */
async function singleBreakChapter(world: World): Promise<{ text: string; beats: { title: string; start: number }[] }> {
  const before = (await work(world)).chapters.find((one) => one.id === "c3")!;
  const text = before.text.replace(/\n\n/g, "\n");
  const answer = await fetch(`${world.backendBase}/chapters/c3/text`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });
  if (!answer.ok) throw new Error(`PUT /chapters/c3/text → ${answer.status}`);
  const after = (await work(world)).chapters.find((one) => one.id === "c3")!;
  expect(after.text).toBe(text);
  const beats = after.beats.filter((beat) => beat.range !== null).map((beat) => ({ title: beat.title, start: beat.range!.start }));
  expect(beats.length).toBeGreaterThanOrEqual(3);
  return { text, beats };
}

const editorOf = (page: Page) => page.getByRole("textbox", { name: "章节正文" });

async function openChapter3(page: Page): Promise<void> {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.locator("[data-list-column]").getByText("青绫纸", { exact: true }).click();
  await expect(editorOf(page)).toContainText("雨落到第三更才停");
}

/** 打开正文工具栏「字」那一片（排版设置）。 */
async function openPanel(page: Page): Promise<Locator> {
  const panel = page.getByRole("group", { name: "排版" });
  if ((await panel.count()) === 0) await page.getByRole("button", { name: "排版设置" }).first().click();
  await expect(panel).toBeVisible();
  return panel;
}

/** 光标放在正文第 `offset` 个字前面（照文本节点数，占位里没有字）。 */
async function caretAt(page: Page, offset: number): Promise<void> {
  await page.evaluate((at) => {
    const node = document.querySelector<HTMLElement>('[role="textbox"][aria-label="章节正文"]')!;
    node.focus();
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let left = at;
    for (let text = walker.nextNode(); text !== null; text = walker.nextNode()) {
      const length = text.textContent?.length ?? 0;
      if (left <= length) {
        window.getSelection()!.collapse(text, left);
        return;
      }
      left -= length;
    }
  }, offset);
}

async function closePanel(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(page.getByRole("group", { name: "排版" })).toHaveCount(0);
}

type Change = { name: string; apply: (panel: Locator) => Promise<void> };
const fill = (label: string, value: string) => async (panel: Locator) => {
  const field = panel.getByRole("textbox", { name: label, exact: true });
  await field.fill(value);
  await field.press("Enter");
  await expect(field).toHaveValue(value);
};
const choose = (label: string, value: string) => async (panel: Locator) => {
  await panel.getByRole("combobox", { name: label }).selectOption(value);
};

/*
  每一项从缺省改一次（单子第 5 条「改了缩进 / 段距 / 行距 / 空行以后都要对齐」）。字号那一项旧测试里量过，这里也带上。
*/
const CHANGES: Change[] = [
  { name: "文本之前 2 字符", apply: fill("文本之前", "2") },
  { name: "文本之后 4 字符", apply: fill("文本之后", "4") },
  { name: "首行缩进 2 字符", apply: choose("特殊格式", "first") },
  {
    name: "悬挂缩进 2 字符",
    apply: async (panel) => {
      await choose("特殊格式", "hanging")(panel);
    },
  },
  { name: "段前 1 行", apply: fill("段前", "1") },
  { name: "段后 1.5 行", apply: fill("段后", "1.5") },
  { name: "单倍行距", apply: choose("行距", "single") },
  { name: "2 倍行距", apply: choose("行距", "double") },
  {
    name: "多倍行距 3",
    apply: async (panel) => {
      await choose("行距", "multiple")(panel);
      await fill("设置值", "3")(panel);
    },
  },
  {
    name: "固定值 36 px",
    apply: async (panel) => {
      await choose("行距", "fixed")(panel);
      await fill("设置值", "36")(panel);
    },
  },
  {
    name: "段落间显示空行",
    apply: async (panel) => {
      await panel.getByRole("checkbox", { name: "段落间显示空行" }).check();
    },
  },
  { name: "字号 28", apply: fill("字号", "28") },
];

type Probe = { label: number; caret: { at: number; want: number }; text: string };

/**
 * 量一遍：每颗标签离真值多远（横竖取大的那个，取最差那颗）；点第 2 拍第 3 个字的正中，光标落在第几个字后面。正文那串字一起带回来（排版改不了字）。
 */
async function probe(page: Page, beats: { title: string; start: number }[]): Promise<Probe> {
  const target = beats[1].start + 2;
  const centre = await page.evaluate((offset) => {
    const editor = document.querySelector<HTMLElement>('[role="textbox"][aria-label="章节正文"]')!;
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let left = offset;
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const length = node.textContent?.length ?? 0;
      if (left < length) {
        const range = document.createRange();
        range.setStart(node, left);
        range.setEnd(node, left + 1);
        const glyph = [...range.getClientRects()].filter((rect) => rect.width > 2 && rect.height > 0)[0];
        return { x: glyph.left + glyph.width / 2, y: glyph.top + glyph.height / 2 };
      }
      left -= length;
    }
    throw new Error("超出正文");
  }, target);
  await page.mouse.click(centre.x, centre.y);
  const at = await page.evaluate(() => {
    const editor = document.querySelector<HTMLElement>('[role="textbox"][aria-label="章节正文"]')!;
    const selection = window.getSelection()!;
    const range = document.createRange();
    range.setStart(editor, 0);
    range.setEnd(selection.anchorNode!, selection.anchorOffset);
    return range.toString().length;
  });
  const label = await page.evaluate((beats) => {
    const editor = document.querySelector<HTMLElement>('[role="textbox"][aria-label="章节正文"]')!;
    const scroll = editor.closest<HTMLElement>(".overflow-y-auto")!;
    const style = getComputedStyle(editor);
    const fontSize = parseFloat(style.fontSize);
    // 行间空隙 = 行盒 − 字形盒（字号 × 1.45），同 `textLayout.ts` 的 `lineGap`（1.5 倍那一档照原来的式子，结果一样）。
    const gap = Math.round(parseFloat(style.lineHeight) - fontSize * 1.45);
    const scrollRect = scroll.getBoundingClientRect();
    const glyphAt = (offset: number) => {
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      let left = offset;
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const length = node.textContent?.length ?? 0;
        if (left < length) {
          const range = document.createRange();
          range.setStart(node, left);
          range.setEnd(node, left + 1);
          return [...range.getClientRects()].filter((rect) => rect.height > 0 && rect.width > 2)[0];
        }
        left -= length;
      }
      throw new Error("超出正文");
    };
    return Math.max(
      ...beats.map(({ title, start }) => {
        const glyph = glyphAt(start);
        const node = document.querySelector<HTMLElement>(`button[aria-label="调整节拍「${title}」的正文范围"]`)!.getBoundingClientRect();
        const glyphTop = glyph.top - scrollRect.top + scroll.scrollTop;
        const labelTop = node.top - scrollRect.top + scroll.scrollTop;
        return Math.max(Math.abs(labelTop - Math.max(6, glyphTop - gap / 2 - 6)), Math.abs(node.left - (glyph.left - 3)));
      }),
    );
  }, beats);
  const text = await page.evaluate(() => {
    const editor = document.querySelector<HTMLElement>('[role="textbox"][aria-label="章节正文"]')!;
    const range = document.createRange();
    range.selectNodeContents(editor);
    return range.toString();
  });
  return { label, caret: { at, want: target }, text };
}

/** 节拍调整里第一拍色带第一块和那一拍第一个字的字形盒差多少（上沿、左沿取大的那个，px）。 */
async function bandOffset(page: Page, beat: { start: number }): Promise<number> {
  await page.locator('button[aria-label^="调整节拍「"]').first().click();
  await expect(page.getByRole("button", { name: "退出节拍范围调整（左页边）" })).toBeVisible();
  const worst = await page.evaluate((start) => {
    const editor = document.querySelector<HTMLElement>('[role="textbox"][aria-label="章节正文"]')!;
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let left = start;
    let glyph: DOMRect | null = null;
    for (let node = walker.nextNode(); node !== null && glyph === null; node = walker.nextNode()) {
      const length = node.textContent?.length ?? 0;
      if (left < length) {
        const range = document.createRange();
        range.setStart(node, left);
        range.setEnd(node, left + 1);
        glyph = [...range.getClientRects()].filter((rect) => rect.height > 0 && rect.width > 2)[0];
      } else left -= length;
    }
    // 色带是绝对定位在正文那一层上的小块（`z-[3] rounded-[3px]`）；取离那个字最近的一块。
    const bands = [...document.querySelectorAll<HTMLElement>("div.z-\\[3\\].rounded-\\[3px\\]")].map((one) => one.getBoundingClientRect());
    if (glyph === null || bands.length === 0) return 999;
    return Math.min(...bands.map((band) => Math.max(Math.abs(band.top - glyph!.top), Math.abs(band.left - glyph!.left))));
  }, beat.start);
  await page.getByRole("button", { name: "退出节拍范围调整（左页边）" }).click();
  await expect(page.getByRole("button", { name: "退出节拍范围调整（左页边）" })).toBeHidden();
  return worst;
}

test.describe("改一项量一遍：节拍标签、色带、光标都跟着段落走（第 5 条）", () => {
  for (const change of CHANGES) {
    test(`${change.name}：标签对着那一拍第一个字（±1px）、色带贴着那个字、点字光标落在点的那个字旁边；正文的字一个不多`, async ({ page, world }) => {
      test.setTimeout(90_000);
      const { text, beats } = await singleBreakChapter(world);
      await openChapter3(page);
      const before = await probe(page, beats);
      expect(before.text).toBe(text);
      expect(before.label).toBeLessThanOrEqual(1);

      const panel = await openPanel(page);
      await change.apply(panel);
      await closePanel(page);

      const after = await probe(page, beats);
      expect(after.text, "排版改不了字").toBe(text);
      expect(after.label, "标签离那一拍第一个字的真值").toBeLessThanOrEqual(1);
      expect([after.caret.want, after.caret.want + 1], "点在第 3 个字正中，光标落在它前后").toContain(after.caret.at);
      expect(await bandOffset(page, beats[0]), "色带第一块贴着那一拍第一个字").toBeLessThanOrEqual(1);
    });
  }
});

test("「字」里改了，设置 → 正文排版当场跟着变；反过来一样；刷新还在（两处是同一份值）", async ({ page, world }) => {
  test.setTimeout(90_000);
  await singleBreakChapter(world);
  await openChapter3(page);
  const panel = await openPanel(page);
  await fill("字号", "24")(panel);
  await closePanel(page);
  await expect(editorOf(page)).toHaveCSS("font-size", "24px");

  await railItem(page, "设置").click();
  await page.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "正文排版", exact: true }).click();
  const settings = page.locator("[data-typography-panel]");
  await expect(settings.getByRole("textbox", { name: "字号", exact: true })).toHaveValue("24");
  await settings.getByRole("combobox", { name: "行距" }).selectOption("double");
  await shoot(page, "2-设置-正文排版.png");

  await railItem(page, "正文").click();
  await expect(editorOf(page)).toHaveCSS("font-size", "24px");
  const reopened = await openPanel(page);
  await expect(reopened.getByRole("combobox", { name: "行距" })).toHaveValue("double");
  await closePanel(page);
  await page.reload();
  await expect(editorOf(page)).toHaveCSS("font-size", "24px");
  const stored = await page.evaluate((key) => JSON.parse(window.localStorage.getItem(key) ?? "{}") as { lineSpacing?: string }, KEY);
  expect(stored.lineSpacing).toBe("double");
});

test("截图：面板一张；作者附图那样（首行缩进 2 字符、段前段后 0、2 倍行距）的正文一张；勾「段落间显示空行」前后各一张", async ({ page, world }) => {
  test.setTimeout(90_000);
  await singleBreakChapter(world);
  await openChapter3(page);
  // 截图开高一点，整片（连预览）一张里看得全。
  await page.setViewportSize({ width: 1440, height: 1180 });
  const panel = await openPanel(page);
  await expect.poll(async () => (await panel.evaluate((node) => node.scrollHeight - node.clientHeight))).toBeLessThanOrEqual(0);
  await shoot(page, "1-排版面板.png");
  // 整片在窗口里（放不下在这一片里头滚）：900 高、缩到 700 高都一样。
  for (const height of [900, 700]) {
    await page.setViewportSize({ width: 1440, height });
    await expect.poll(async () => {
      const box = (await panel.boundingBox())!;
      return box.y + box.height <= height && box.y >= 0;
    }).toBe(true);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await choose("特殊格式", "first")(panel);
  await fill("段前", "0")(panel);
  await fill("段后", "0")(panel);
  await choose("行距", "double")(panel);
  await closePanel(page);
  await shoot(page, "3-首行缩进2-段前段后0-2倍行距.png");

  const again = await openPanel(page);
  await fill("段后", "0.5")(again);
  await choose("行距", "onehalf")(again);
  await closePanel(page);
  const gap = () => page.evaluate(() => document.querySelector<HTMLElement>("[data-paragraph-gap]")!.getBoundingClientRect().height);
  const plain = await gap();
  await shoot(page, "4-段落间显示空行-勾之前.png");
  const third = await openPanel(page);
  await third.getByRole("checkbox", { name: "段落间显示空行" }).check();
  await closePanel(page);
  // 多出一整行（这一档行距的行盒）。
  const lineBox = await editorOf(page).evaluate((node) => parseFloat(getComputedStyle(node).lineHeight));
  expect(Math.abs((await gap()) - plain - lineBox)).toBeLessThanOrEqual(1);
  await shoot(page, "5-段落间显示空行-勾之后.png");
});

/*
  「段落间显示空行」只是显示（单子第 2 条，刀「段落间空行真往正文里写了字」）：勾上以后打一个字，存下来的是原文加这个字；刷新（勾着的时候重铺这一章，走的是
  另一条路：`renderEditorText`，不是勾那一下的 `retuneParagraphGaps`）以后再打一个字，还是只多这个字。读 `/work`，不读 DOM。
*/
test("勾「段落间显示空行」以后打字、刷新以后再打字：存下来的只多打的那两个字，一个换行都不多", async ({ page, world }) => {
  test.setTimeout(60_000);
  const { text } = await singleBreakChapter(world);
  await openChapter3(page);
  const panel = await openPanel(page);
  await panel.getByRole("checkbox", { name: "段落间显示空行" }).check();
  await closePanel(page);
  const saved = async () => (await work(world)).chapters.find((chapter) => chapter.id === "c3")!.text;

  const first = text.indexOf("沈砚");
  await caretAt(page, first);
  await page.keyboard.type("甲");
  const once = text.slice(0, first) + "甲" + text.slice(first);
  await expect.poll(saved, { timeout: 20_000 }).toBe(once);

  // 整页重新打开（`goto`），勾着的时候重铺这一章。
  await openChapter3(page);
  await expect.poll(() => page.evaluate((key) => (JSON.parse(window.localStorage.getItem(key) ?? "{}") as { blankLineBetween?: boolean }).blankLineBetween, KEY)).toBe(true);
  expect(await editorOf(page).evaluate((node) => node.textContent)).toBe(once);
  // 第二段开头（单个 `\n` 分段处后面那一个字前面）。
  const second = once.indexOf("\n", first) + 1;
  await caretAt(page, second);
  await page.keyboard.type("乙");
  await expect.poll(saved, { timeout: 20_000 }).toBe(once.slice(0, second) + "乙" + once.slice(second));
});

/*
  ⌘V（单子第 7 条）：剪贴板里写一段带空行的字，真按 ⌘V（Chromium 走 `paste` 事件，产品截住按纯文本插、去掉空行）；⌘Z 一次，整次粘贴撤回。
*/
test.describe("粘贴进正文时去掉段间空行（第 7 条）", () => {
  test.use({ permissions: ["clipboard-read", "clipboard-write"] });
  const CASES = [
    // 末尾那个换行让后半段另起一段（粘完那一行是后半段，不空），照留；段间空行去掉。
    { name: "粘在一段中间（多段、段间空行）", clip: "甲段。\n\n\n乙段。\r\n\r\n丙段。\n", inserted: "甲段。\n乙段。\n丙段。\n" },
    { name: "只粘一行", clip: "一行字", inserted: "一行字" },
    { name: "粘的全是空白（有换行）", clip: " \n\n　\n", inserted: "" },
  ];
  for (const one of CASES) {
    test(`${one.name}：插进去的是「${one.inserted.replace(/\n/g, "⏎")}」；⌘Z 一次回到粘之前`, async ({ page, world }) => {
      test.setTimeout(60_000);
      const { text } = await singleBreakChapter(world);
      await openChapter3(page);
      const editor = editorOf(page);
      // 光标放在第一段「沈砚」前面（一段中间）。
      const at = text.indexOf("沈砚");
      await caretAt(page, at);
      await page.evaluate((clip) => navigator.clipboard.writeText(clip), one.clip);
      await page.keyboard.press("ControlOrMeta+v");
      /*
        读存下来的那一份（`/work`），不读 DOM：浏览器把插进来的换行包成块 / `<br>`，`Range#toString()` 里没有那几个换行；产品取字走 `innerText` 那一套
        （`editorText`）再存。存下来的才是书里的字。
      */
      const saved = async () => (await work(world)).chapters.find((chapter) => chapter.id === "c3")!.text;
      const want = text.slice(0, at) + one.inserted + text.slice(at);
      if (one.inserted === "") {
        // 一笔都没插：等一会儿，存下来的还是原样，屏幕上也没多字。
        await page.waitForTimeout(1500);
        expect(await saved()).toBe(text);
        expect(await editor.evaluate((node) => node.textContent)).toBe(text);
        return;
      }
      await expect.poll(saved, { timeout: 20_000 }).toBe(want);
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(saved, { timeout: 20_000 }).toBe(text);
    });
  }
});
