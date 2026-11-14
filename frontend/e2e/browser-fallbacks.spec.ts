import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test as base, type Page } from "@playwright/test";
import { withIndent, withoutEachLine, withoutScrollEnd } from "./lib/browserFallbacks";
import { readChapterTextFromDisk } from "./lib/db";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/**
 * 浏览器支持按「caniuse 全球完整支持 ≥ 95%，不到就特性检测 + 兜底」补齐的那几处（作者 10-20：「验证下现在用的特性是否在 caniuse >= 95%
 * 的范围内，或对于不支持的特性是否准备了 polyfill。如果绝大多数都可以的话，就按照这个标准来。」；标准写在
 * `.trellis/spec/frontend/browser-support.md`）。
 *
 * 跑的是 Playwright 的 Chromium，它三样都认；**兜底那条路靠在页面上把那一样「变成不认」走到**（README 第 1 条不许拦网络，这里拦的是
 * 浏览器特性，不碰请求）。每一样都同时守着认的浏览器那条原路：兜底不许把原路换掉。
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

// ---------------------------------------------------------------------------
// 首行缩进：不认 `each-line`（Chrome 146、Firefox 121 之前）
// ---------------------------------------------------------------------------

const editor = (page: Page) => page.getByRole("textbox", { name: "章节正文" });

/** 第一段特意长到会自动折行；单个换行分段（作者那本书的分法）。 */
const P1 = "雨落到第三更才停，沈砚站在巡夜司的廊下，手里那封未拆的信被潮气浸透了一角，墨迹洇开成一片。";
const P2 = "信是用旧年的青绫纸封的。";
const P3 = "他把信收进袖里，没有拆。";

/** 正文里第 `at` 个字（`Range#toString()` 的偏移）画在哪，视口坐标；`contentLeft`：正文那一格内容区的左沿。 */
async function charAt(page: Page, at: number) {
  return editor(page).evaluate((root, at) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let rest = at;
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const length = node.textContent?.length ?? 0;
      if (rest < length) {
        const range = document.createRange();
        range.setStart(node, rest);
        range.setEnd(node, rest + 1);
        const rect = [...range.getClientRects()].find((one) => one.width > 0)!;
        const box = root.getBoundingClientRect();
        return { left: rect.left, right: rect.right, top: rect.top, height: rect.height, contentLeft: box.left + parseFloat(getComputedStyle(root).paddingLeft) };
      }
      rest -= length;
    }
    throw new Error(`正文里没有第 ${at} 个字`);
  }, at);
}

/** 正文里每一行（按行顶分组）最左那个字的左沿：折行那一行该贴着内容区左沿。 */
async function lineLefts(page: Page): Promise<number[]> {
  return editor(page).evaluate((root) => {
    const range = document.createRange();
    range.selectNodeContents(root);
    const lines = new Map<number, number>();
    for (const rect of range.getClientRects()) {
      // 占位（缩进的高 0、段距的宽 0）不算字。
      if (rect.width <= 0 || rect.height <= 0) continue;
      const top = Math.round(rect.top);
      lines.set(top, Math.min(lines.get(top) ?? Infinity, rect.left));
    }
    return [...lines.entries()].sort((a, b) => a[0] - b[0]).map(([, left]) => left);
  });
}

/** 含 `needle` 的那个文本节点里，`needle` 第一个字画在哪（回车刚分出来、还没重铺的那一段按字找：浏览器包的 `<div>` 不进 `Range#toString()`）。 */
async function charOf(page: Page, needle: string) {
  return editor(page).evaluate((root, needle) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(needle);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      const rect = [...range.getClientRects()].find((one) => one.width > 0)!;
      const box = root.getBoundingClientRect();
      return { left: rect.left, top: rect.top, height: rect.height, contentLeft: box.left + parseFloat(getComputedStyle(root).paddingLeft) };
    }
    throw new Error(`正文里没有「${needle}」`);
  }, needle);
}

/** 光标此刻在正文里第几个字前面（`Range#toString()`，AI 定位、选区走的就是它）。 */
async function caretOffset(page: Page): Promise<number> {
  return editor(page).evaluate((root) => {
    const selection = window.getSelection()!;
    const range = document.createRange();
    range.selectNodeContents(root);
    range.setEnd(selection.anchorNode!, selection.anchorOffset);
    return range.toString().length;
  });
}

/** 按在第 `at` 个字的左半边：光标落在它前面。 */
async function clickBefore(page: Page, at: number) {
  const box = await charAt(page, at);
  await page.mouse.click(box.left + 2, box.top + box.height / 2);
}

/** 回到行首：mac 上是 ⌘←（Home 在 mac 的 Chromium 里不保证挪光标），别处是 Home。Firefox 109 停错地方的就是这一下。 */
const LINE_START = process.platform === "darwin" ? "Meta+ArrowLeft" : "Home";

const saveStatus = (page: Page) => page.getByRole("banner").getByText(/^(已保存|保存中|未保存)$/);

async function openChapter(page: Page, title: string) {
  await page.getByRole("complementary").first().getByText(title, { exact: true }).first().click();
  await expect(editor(page)).toBeVisible();
}

for (const fallback of [false, true]) {
  test(`首行缩进 2 字${fallback ? "、不认 each-line（兜底）" : "（认 each-line，原路）"}：每段首字缩 2 字、折行不缩；段中打字、退格、回车分段，回到行首打字、段首退格合段、段首组字，光标和字落在缩进后面、书里的字一字不差；节拍标签跟着首字`, async ({
    page,
    world,
  }) => {
    test.setTimeout(120_000);
    await withIndent(page, 2);
    if (fallback) await withoutEachLine(page);
    await page.goto("/");
    await page.getByRole("button", { name: "创作", exact: true }).click();

    // 空章「南市」里敲三段（真按回车），换走再换回来：走「重新铺一遍」那条路，单个换行分段。
    await openChapter(page, "南市");
    await editor(page).click();
    await editor(page).pressSequentially(P1);
    await page.keyboard.press("Enter");
    await editor(page).pressSequentially(P2);
    await page.keyboard.press("Enter");
    await editor(page).pressSequentially(P3);
    await expect(saveStatus(page)).toHaveText("已保存");
    await expect.poll(() => readChapterTextFromDisk(world.packagePath, "南市")).toBe([P1, P2, P3].join("\n"));
    await openChapter(page, "火班");
    await openChapter(page, "南市");
    await expect(editor(page)).toContainText(P3);

    // 走的是哪一条路：认的浏览器 each-line、一个占位没有；兜底只写 2em、每段开头一个占位。
    const look = await editor(page).evaluate((root) => ({
      textIndent: getComputedStyle(root).textIndent,
      placeholders: root.querySelectorAll("[data-paragraph-indent]").length,
    }));
    expect(look).toEqual(fallback ? { textIndent: "40px", placeholders: 2 } : { textIndent: "40px each-line", placeholders: 0 });

    // 每段首字左沿 = 内容区左沿 + 2 字（字号 20 → 40px）；第一段折了行，折的那一行贴着左沿。
    const starts = [0, P1.length + 1, P1.length + 1 + P2.length + 1];
    for (const at of starts) {
      const box = await charAt(page, at);
      expect(Math.abs(box.left - (box.contentLeft + 40)), `第 ${at} 个字`).toBeLessThanOrEqual(1);
    }
    const contentLeft = (await charAt(page, 0)).contentLeft;
    const lefts = await lineLefts(page);
    expect(lefts.length).toBe(4);
    expect(lefts.map((left) => Math.round(left - contentLeft))).toEqual([40, 0, 40, 40]);

    // 段中打字、退格、回车分段：在第二段第 5 个字前面打「甲乙」、退一格、回车。新分出来的那一段首字照样缩 2 字（浏览器把它包进一个
    // `<div>`，缩进是继承下去的 text-indent；按字找它）。
    let expected = [P1, P2, P3].join("\n");
    const split = P1.length + 1 + 4;
    await clickBefore(page, split);
    expect(await caretOffset(page)).toBe(split);
    await page.keyboard.type("甲乙");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Enter");
    expected = `${expected.slice(0, split)}甲\n${expected.slice(split)}`;
    const rest = P2.slice(4, 7);
    let box = await charOf(page, rest);
    expect(Math.abs(box.left - (box.contentLeft + 40)), "回车分出来的那一段").toBeLessThanOrEqual(1);

    // 段首组字（输入法）：组字中的字、上屏的字都落在缩进后面。
    await page.mouse.click(box.left + 2, box.top + box.height / 2);
    // 光标在「甲」后面那一段的开头（浏览器包的 `<div>` 不进 `Range#toString()`，那一处是第 split + 1 个字）。
    expect(await caretOffset(page)).toBe(split + 1);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", { text: "あ", selectionStart: 1, selectionEnd: 1 });
    box = await charOf(page, "あ");
    expect(Math.abs(box.left - (box.contentLeft + 40)), "组字中").toBeLessThanOrEqual(1);
    await cdp.send("Input.insertText", { text: "あ" });
    expected = `${expected.slice(0, split + 2)}あ${expected.slice(split + 2)}`;
    box = await charOf(page, "あ");
    expect(Math.abs(box.left - (box.contentLeft + 40)), "上屏后").toBeLessThanOrEqual(1);
    await expect.poll(() => editor(page).evaluate((root) => (root as HTMLElement).innerText.replace(/\n+$/, ""))).toBe(expected);
    await expect(saveStatus(page)).toHaveText("已保存");
    await expect.poll(() => readChapterTextFromDisk(world.packagePath, "南市")).toBe(expected);

    // 换走再换回来（重新铺：回车包的 `<div>` 归一成「字 + 占位」），下面按偏移走。
    await openChapter(page, "火班");
    await openChapter(page, "南市");
    await expect(editor(page)).toContainText(P3);

    // 回到第三段行首（Home / ⌘←）打字：字落在缩进后面，不是缩进外面。
    const third = expected.lastIndexOf(P3);
    await clickBefore(page, third + 3);
    await page.keyboard.press(LINE_START);
    expect(await caretOffset(page)).toBe(third);
    await page.keyboard.type("丙");
    expected = `${expected.slice(0, third)}丙${expected.slice(third)}`;
    box = await charAt(page, third);
    expect(Math.abs(box.left - (box.contentLeft + 40))).toBeLessThanOrEqual(1);

    // 段首退格：一下就并到上一段末尾，紧挨着上一段的末字，中间不留缩进那一截空白。
    await page.keyboard.press(LINE_START);
    expect(await caretOffset(page)).toBe(third);
    await page.keyboard.press("Backspace");
    expected = `${expected.slice(0, third - 1)}${expected.slice(third)}`;
    await expect.poll(() => editor(page).evaluate((root) => (root as HTMLElement).innerText.replace(/\n+$/, ""))).toBe(expected);
    const joined = await charAt(page, third - 1);
    const last = await charAt(page, third - 2);
    expect(Math.abs(joined.top - last.top)).toBeLessThanOrEqual(1);
    expect(Math.abs(joined.left - last.right)).toBeLessThanOrEqual(1);

    // 书里存的：和算出来的那一串一字不差（两条路各跑一遍，比的是同一串）。
    await expect(saveStatus(page)).toHaveText("已保存");
    await expect.poll(() => readChapterTextFromDisk(world.packagePath, "南市")).toBe(expected);
    expect(expected).toBe(`${P1}\n${P2.slice(0, 4)}甲\nあ${P2.slice(4)}丙${P3}`);

    // 换走再换回来（重新铺）：每段首字照样缩 2 字。
    await openChapter(page, "火班");
    await openChapter(page, "南市");
    await expect(editor(page)).toContainText(P3);
    for (const at of [0, P1.length + 1, expected.indexOf("あ")]) {
      box = await charAt(page, at);
      expect(Math.abs(box.left - (box.contentLeft + 40)), `重铺后第 ${at} 个字`).toBeLessThanOrEqual(1);
    }

    // 节拍标签：青绫纸三拍都从段首起（空行分段），标签贴着那一拍的首字（左移 3px），首字缩了 2 字。
    await openChapter(page, "青绫纸");
    await expect(editor(page)).toContainText("青绫纸");
    for (const [title, at] of [["雨停", 0], ["未拆的信", 39], ["南市火光", 105]] as const) {
      const label = await page.getByRole("button", { name: `调整节拍「${title}」的正文范围` }).boundingBox();
      box = await charAt(page, at);
      expect(Math.abs(box.left - (box.contentLeft + 40)), title).toBeLessThanOrEqual(1);
      expect(Math.abs(label!.x - (box.left - 3)), title).toBeLessThanOrEqual(1.5);
    }
  });
}

// ---------------------------------------------------------------------------
// 大纲节点标题：不认 `field-sizing`（Firefox 152、Safari 26.2 之前）
// ---------------------------------------------------------------------------

const tree = (page: Page) => page.getByRole("tree", { name: "故事线大纲" });
const titleField = (page: Page, number: string) =>
  tree(page).getByRole("region", { name: "主线", exact: true }).getByRole("textbox", { name: `${number} 标题`, exact: true });

async function openOutline(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "故事线", exact: true }).click();
  await expect(tree(page)).toBeVisible();
  await expect(titleField(page, "2")).toHaveValue("青绫私信");
}

/** 标题那一格此刻：算出来的 `field-sizing`、行内写没写高度、框多高、字多高（`scrollHeight`）、一行多高。 */
async function titleBox(page: Page, number: string) {
  return titleField(page, number).evaluate((node) => {
    const field = node as HTMLTextAreaElement;
    const style = getComputedStyle(field);
    return {
      fieldSizing: style.getPropertyValue("field-sizing"),
      inlineHeight: field.style.height,
      clientHeight: field.clientHeight,
      scrollHeight: field.scrollHeight,
      lineHeight: parseFloat(style.lineHeight),
    };
  });
}

/** 书里有几个节点的标题是 `title`。只读要等锁（后端关连接那一瞬会锁一下）。 */
function titledOnDisk(world: World, title: string): number {
  const db = new DatabaseSync(join(world.packagePath, "work.sqlite3"), { readOnly: true, timeout: 5000 });
  try {
    return (db.prepare("SELECT count(*) AS n FROM plan_node WHERE title = ?").get(title) as { n: number }).n;
  } finally {
    db.close();
  }
}

/** 一条长到在大纲那一列里要折好几行的标题。 */
const LONG = "沈砚夜里翻出青绫私信，发现信封上的火漆印和北衙旧档里那一枚对不上，于是连夜去南市找当年替巡夜司刻印的老匠人，一路上被人跟着".repeat(2);

/*
  ~~不认 `field-sizing` 的浏览器里长标题只露第一行~~——是 CONTROL 读样式推的（`rows={1}` + `overflow-hidden`），这里先在浏览器里把那一格压成
  `field-sizing: fixed` 核实：兜底拆掉时（刀）这一条红在「框比字矮」那一句上，就是推的那个样子。
*/
test("大纲节点标题：不认 field-sizing 时（注入样式压成 fixed）长标题照样整条看得见，跟着字、跟着栏宽长高；认的浏览器里一笔高度都不写", async ({
  page,
  world,
}) => {
  // 认的浏览器：照旧靠 field-sizing 长，兜底不写行内高度。
  await openOutline(page);
  await titleField(page, "2").fill(LONG);
  let now = await titleBox(page, "2");
  expect(now.fieldSizing).toBe("content");
  expect(now.inlineHeight).toBe("");
  expect(now.clientHeight).toBeGreaterThan(now.lineHeight * 2);
  expect(now.scrollHeight).toBeLessThanOrEqual(now.clientHeight);
  await expect.poll(() => titledOnDisk(world, LONG)).toBe(1);

  // 不认：把那一格压成 fixed（页面脚本跑之前就挂上，同不认的浏览器一挂上就是这个样子）。
  await page.addInitScript(() => {
    // 脚本跑的时候文档还是空的（没有 <html>），等它解析完再挂；大纲是点进去才画的，那时早挂上了。
    document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = 'textarea[aria-label$=" 标题"] { field-sizing: fixed !important; }';
      document.head.append(style);
    });
  });
  await page.reload();
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "故事线", exact: true }).click();
  await expect(titleField(page, "2")).toHaveValue(LONG);
  now = await titleBox(page, "2");
  expect(now.fieldSizing).toBe("fixed");
  // 整条看得见：框不比字矮，而且不止一行高。
  expect(now.scrollHeight).toBeLessThanOrEqual(now.clientHeight);
  expect(now.clientHeight).toBeGreaterThan(now.lineHeight * 2);
  const tall = now.clientHeight;

  // 接着打字：框跟着字长。
  await titleField(page, "2").click();
  await page.keyboard.press("End");
  await titleField(page, "2").pressSequentially("，直到天亮才在老匠人家门口停下来，又从袖里摸出那枚火漆印比了比");
  await expect.poll(async () => (await titleBox(page, "2")).clientHeight).toBeGreaterThan(tall);
  now = await titleBox(page, "2");
  expect(now.scrollHeight).toBeLessThanOrEqual(now.clientHeight);

  // 那一格变窄（窗口缩到 760，大纲那一格跟着窄；长标题占满编号后面一整行，作者 10-21「标题先占满第一行」——~~标题那一格从 250 来宽
  // 窄到 117，宽一点的窗口里它不跟着变，两枚小签占着位置~~）：折的行多了，框跟着长、照样整条看得见（字没变，靠 `ResizeObserver` 看着宽度重写）。
  const before = now.clientHeight;
  const wide = await titleField(page, "2").evaluate((node) => node.clientWidth);
  // ~~760~~ 844：右栏缺省 11-14 起宽了 84（316 → 400，作者，单子 order-collab-layout-abcf · A），窗口跟着宽 84，大纲那一格和原来 760 时一样宽。
  await page.setViewportSize({ width: 844, height: 900 });
  await expect.poll(() => titleField(page, "2").evaluate((node) => node.clientWidth)).toBeLessThan(wide);
  await expect.poll(async () => (await titleBox(page, "2")).clientHeight).toBeGreaterThan(before);
  now = await titleBox(page, "2");
  expect(now.scrollHeight).toBeLessThanOrEqual(now.clientHeight);

  // 短标题照旧一行高。
  now = await titleBox(page, "3");
  expect(now.clientHeight).toBeLessThanOrEqual(Math.ceil(now.lineHeight) + 1);
  expect(now.scrollHeight).toBeLessThanOrEqual(now.clientHeight);
});

// ---------------------------------------------------------------------------
// 对话里跳轮次之后的落点：不认 `scrollend`（Safari 26.2 之前）
// ---------------------------------------------------------------------------

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });

/*
  半路上面的内容长高：跳去第 8 轮、平滑滚到一半，第 2 轮那张卡里长出 400px（截图在屏外上方）。真 Chromium 量过（10-20）：滚动锚定当场把
  scrollTop 推开 400，平滑滚动却照旧停在跳的那一刻算的那个数上——不校正的话第 8 张卡离顶 410 而不是 10。停下时按那张卡此刻的位置重算、
  写到位（`roundTracking.ts` 抬头）。认 `scrollend` 的浏览器在它来的时候校正；不认的，滚动停了 `SCROLL_IDLE_MS` 当停下。
*/
for (const fallback of [false, true]) {
  test(`对话里跳到第 8 轮、半路上面的内容长高 400px：停下后落点照样校正到位（第 8 张卡离顶 10px）${fallback ? "——不认 scrollend（兜底）" : "——认 scrollend（原路）"}`, async ({
    page,
    world,
  }) => {
    const material = (title: string) => ({
      tool: "propose_material",
      args: { action: "add", id: null, title, body: "他随身带着的手札。".repeat(6), use_when: "写到沈砚时", after_id: "m2", rationale: "e2e" },
    });
    await proposeToolRounds(world, { threadId: "e2e-jump-settle", chapterId: "c3", rounds: Array.from({ length: 10 }, (_, i) => [material(`手札 ${i}`)]) });
    if (fallback) await withoutScrollEnd(page);
    await page.goto("/");
    await page.getByRole("button", { name: "创作", exact: true }).click();
    await openChapter(page, "青绫纸");
    await sidebar(page).locator('[data-thread-row="e2e-jump-settle"] button').first().click();
    await expect(sidebar(page).locator("[data-round-index]")).toHaveCount(10, { timeout: 30_000 });
    const rail = sidebar(page).getByRole("listbox", { name: "快速跳转" });
    await expect(rail).toBeVisible();

    // 对话那一片滚停了再点（刚打开时会滚到最底下）；记下那一片、认不认 scrollend。
    const hasScrollEnd = await page.evaluate(
      () =>
        new Promise<boolean>((done) => {
          let pane = document.querySelector<HTMLElement>('[data-round-index="7"]')!.parentElement;
          while (pane !== null && !["auto", "scroll"].includes(getComputedStyle(pane).overflowY)) pane = pane.parentElement;
          (window as unknown as { __pane: HTMLElement }).__pane = pane!;
          let last = -1;
          let still = 0;
          const tick = () => {
            still = pane!.scrollTop === last ? still + 1 : 0;
            last = pane!.scrollTop;
            if (still >= 30) done("onscrollend" in pane!);
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }),
    );
    expect(hasScrollEnd).toBe(!fallback);

    // 点下去之后第 4 帧（平滑滚动半路），第 2 轮那张卡里长出 400px。
    await page.evaluate(() => {
      document.addEventListener(
        "click",
        () => {
          let frames = 0;
          const grow = () => {
            frames += 1;
            if (frames < 4) return void requestAnimationFrame(grow);
            const block = document.createElement("div");
            block.style.height = "400px";
            document.querySelector('[data-round-index="1"]')!.append(block);
          };
          requestAnimationFrame(grow);
        },
        { capture: true, once: true },
      );
    });
    await rail.getByRole("option", { name: /^第 8 轮/ }).click();

    const cardOffset = () =>
      page.evaluate(() => {
        const pane = (window as unknown as { __pane: HTMLElement }).__pane;
        const card = document.querySelector<HTMLElement>('[data-round-index="7"]')!;
        return Math.round(card.getBoundingClientRect().top - pane.getBoundingClientRect().top);
      });
    await expect.poll(cardOffset, { timeout: 5_000 }).toBe(10);
    // 落稳了：再等一会儿也不动；导航条上深的是第 8 根。
    await page.waitForTimeout(400);
    expect(await cardOffset()).toBe(10);
    await expect(rail.getByRole("option", { name: /^第 8 轮/ })).toHaveAttribute("aria-current", "location");
  });
}
