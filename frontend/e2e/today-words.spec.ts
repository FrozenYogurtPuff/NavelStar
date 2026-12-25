import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { railItem } from "./lib/nav";
import { makeSamplePackage, makeSamplePackageTitled, startSampleWorld, type World } from "./lib/world";

/**
 * 写作页章字数旁边的「今日 +N」（CHAPTERSTATE 第 2 节；CONTROL 12-23 要一条真浏览器的）。真后端、样书，不拦网络。
 *
 * 1. 开书：今天没动过这本书，不显示。
 * 2. 在正文末尾打「夜深了。」（不数空白，4 个字）：显示「今日 +4」，后端那一份起点也记下了。
 * 3. 刷新页面：数还是 +4（起点存在书的文件夹里，不只在页面里）。
 * 4. 全书替换「沈砚」→「霍临渊」（三处，全书多 3 个字）：数不变，还是 +4——替换不算写的字，只把起点跟着挪。
 *
 * 切书那一条（SWITCHPOINT，`routes/transfer.py`）：作品文件夹里两本示例内容的书，在书架上切来切去。
 * ~~切书那一笔替开着的那本记下今天的起点~~：没写过的书切走再切回，章字数旁显示「今日 0」；现在切书不算改书，不显示。写过的那本切走切回，数照旧对。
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
async function today(world: World, packagePath?: string): Promise<Today> {
  const query = packagePath === undefined ? "" : `?package=${encodeURIComponent(packagePath)}`;
  const response = await fetch(`${world.backendBase}/today-words${query}`);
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

test("写过的书切走再切回「今日 +N」还对；没写过的书切走切回不显示「今日」", async ({ page, world }) => {
  test.setTimeout(90_000);
  const data = join(world.runFolder, "data");
  const written = join(data, "巡夜录.navelstar");
  const untouched = join(data, "青灯.navelstar");
  await makeSamplePackage(world, written);
  await makeSamplePackageTitled(world, untouched, "青灯");
  const shelf = page.getByRole("list", { name: "这台机器上的作品" });
  async function open(title: string) {
    await page.getByRole("button", { name: "回到书架", exact: true }).click();
    await expect(page.getByRole("heading", { name: "选择作品" })).toBeVisible();
    await shelf.getByRole("button", { name: new RegExp(`^${title}`) }).click();
    await expect(page.getByRole("heading", { name: "选择作品" })).toHaveCount(0);
    await openChapter(page, "青绫纸");
    await expect(page.getByText(/^\d+ 字$/).first()).toBeVisible();
  }

  await page.goto("/");
  // 写过的那本：打「夜深了。」，今日 +4。
  await open("巡夜录");
  await expect(badge(page)).toHaveCount(0);
  await clickAfter(page, "可火光已经亮了。");
  await page.keyboard.type(" 夜深了。");
  await expect(badge(page)).toHaveText("今日 +4", { timeout: 15_000 });
  await expect.poll(async () => (await chapterText(world, "c3")).endsWith("夜深了。")).toBe(true);

  // 切到没写过的那本：不显示，它也没有起点。
  await open("青灯");
  await expect(badge(page)).toHaveCount(0);
  expect((await today(world, untouched)).baseline).toBeNull();

  // 切回写过的那本：还是 +4。
  await open("巡夜录");
  await expect(badge(page)).toHaveText("今日 +4", { timeout: 15_000 });
  const back = await today(world, written);
  expect(back.total - (back.baseline ?? 0)).toBe(4);

  // 再切回没写过的那本（它已经被切走过一次）：照旧不显示、没有起点。
  await open("青灯");
  await expect(page.getByText(/^\d+ 字$/).first()).toBeVisible();
  await expect(badge(page)).toHaveCount(0);
  expect((await today(world, untouched)).baseline).toBeNull();
});

/** 截图落在仓库的 `.tmp/today-words/`（同 `auto-mode.spec.ts` 那一种）：抬头那一行有「今日」、没「今日」、窄了折行各一张。 */
const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp/today-words");
async function shootHeader(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  const box = await page.locator("[data-chapter-header-row]").boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.move(2, 2);
  // 刚改过窗口宽时页面还在过渡（截出来是糊的）：停一会儿再截。
  await page.waitForTimeout(1000);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled", clip: { x: box!.x - 40, y: box!.y - 16, width: box!.width + 80, height: box!.height + 32 } });
}

type Box = { x: number; y: number; width: number; height: number };
const countOf = (page: Page): Locator => page.locator("[data-chapter-header-row]").getByText(/^\d+ 字$/);
async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  expect(box, "量不到").not.toBeNull();
  return box!;
}
/** 「N 字」左右两边在屏幕上的位置（四舍五入到像素）。 */
async function countEdges(page: Page) {
  const box = await boxOf(countOf(page));
  return { left: Math.round(box.x), right: Math.round(box.x + box.width) };
}
/** 打完字正文会滚下去、抬头收起来：滚回顶上再量。 */
async function scrollToTop(page: Page) {
  await editor(page).evaluate((root) => {
    let scroller = (root as HTMLElement).parentElement;
    while (scroller !== null && scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement;
    if (scroller !== null) scroller.scrollTop = 0;
  });
  await page.waitForTimeout(300);
}

/**
 * 净增是 0 不显示（NOWRITE，作者 12-25）：打字出现「今日 +2」，删回原样（全书一个字没多没少）整格消失——~~「今日 0」~~；再删一个字是「今日 -1」，再打回来又消失。
 * 默认宽、普通章名：这一格出现、消失、跨过 0 时「N 字」左右两边不挪（CONTROL 12-25 定的 A：「今日」是左边那一块单独的一列，字数那一组留在原来的右边缘）。
 * 有「今日」、没有「今日」各截一张抬头。
 */
test("写了又删回原样不显示「今日 0」；出现、消失、跨过 0 时「N 字」不挪", async ({ page, world }) => {
  test.setTimeout(90_000);
  await page.goto("/");
  await openChapter(page, "青绫纸");
  await expect(countOf(page)).toBeVisible();
  await expect(badge(page)).toHaveCount(0);
  const still = await countEdges(page);
  await shootHeader(page, "1-默认宽-没有今日.png");

  await clickAfter(page, "可火光已经亮了。");
  await page.keyboard.type("夜深");
  await expect(badge(page)).toHaveText("今日 +2", { timeout: 15_000 });
  await scrollToTop(page);
  expect(await countEdges(page), "「今日」出现").toEqual(still);
  await shootHeader(page, "2-默认宽-有今日.png");
  // 等后端记下起点、刷新一次：页面手上有了今天的起点，下面删回去才真是「净增 0」（`todayWordsLabel(0)` 那一支）。~~打完就删~~：页面还没问回起点时删回原样，
  // 全书字数等于问的那一刻，页面当今天还没动笔、本来就不画，0 那一支走不到（刀 K1b 打上「今日 0」照样绿）。
  await expect.poll(async () => (await chapterText(world, "c3")).endsWith("夜深")).toBe(true);
  await expect.poll(async () => (await today(world)).baseline).not.toBeNull();
  await page.reload();
  await openChapter(page, "青绫纸");
  await expect(badge(page)).toHaveText("今日 +2", { timeout: 15_000 });
  expect(await countEdges(page), "刷新以后").toEqual(still);

  // 删回原样：正文和打开时一样，净增 0，整格不画。
  await clickAfter(page, "可火光已经亮了。夜深");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await expect.poll(async () => (await chapterText(world, "c3")).endsWith("可火光已经亮了。")).toBe(true);
  const back = await today(world);
  expect(back.total - (back.baseline ?? 0)).toBe(0);
  await expect(badge(page)).toHaveCount(0);
  await expect(page.getByText(/^今日/)).toHaveCount(0);
  await scrollToTop(page);
  expect(await countEdges(page), "删回 0、「今日」消失").toEqual(still);

  // 跨过 0：再删一个字是「今日 -1」，「N 字」那个数变了，位数没变，两边照旧不挪。
  await clickAfter(page, "可火光已经亮了。");
  await page.keyboard.press("Backspace");
  await expect(badge(page)).toHaveText("今日 -1", { timeout: 15_000 });
  await scrollToTop(page);
  expect(await countEdges(page), "跨过 0 成负数").toEqual(still);
  await clickAfter(page, "可火光已经亮了");
  await page.keyboard.type("。");
  await expect(badge(page)).toHaveCount(0, { timeout: 15_000 });
  await scrollToTop(page);
  expect(await countEdges(page), "打回 0").toEqual(still);
});

/** 抬头那一行（`[data-chapter-header-row]`）量到落在 `[low, high]` 之间：按差值调窗口宽，几次就够（中间那一栏跟着窗口一起伸缩）。 */
async function fitHeaderRow(page: Page, low: number, high: number): Promise<number> {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const width = Math.round((await boxOf(page.locator("[data-chapter-header-row]"))).width);
    if (width >= low && width <= high) return width;
    const viewport = page.viewportSize()!;
    await page.setViewportSize({ width: viewport.width + Math.round((low + high) / 2 - width), height: viewport.height });
    await page.waitForTimeout(400);
  }
  throw new Error(`抬头那一行调不到 ${low}–${high}`);
}

/**
 * 长章名 + 长时间点名，三种宽（CONTROL 12-25）：1440 默认、刚过 480 不折的那一档、折行的那一档（约 316：那一档正文页已经盖着「拓宽本栏宽度以完整显示」那一层模糊；另加一档折了又看得见的 440–480）。每一档：「今日」的框和右边那几行里每一个能点的框两两不相交、
 * 「今日」整个在抬头那一行里。折行的那一档截一张。
 */
test("长章名 + 长时间点名、三种宽：「今日」不盖住右边那几行、不出抬头", async ({ page, world }) => {
  test.setTimeout(120_000);
  const work = (await (await fetch(`${world.backendBase}/work`)).json()) as { chapters: { id: string; timePointId: string | null }[] };
  const timeId = work.chapters.find((one) => one.id === "c3")?.timePointId;
  expect(timeId, "第 3 章没挂时间点").toBeTruthy();
  for (const [route, body] of [
    ["/chapters/c3", { title: "青绫纸封口起毛那一夜沈砚在廊下站到第三更才把信收进袖里" }],
    [`/time-nodes/${timeId}`, { title: "南市起火前一夜三更天北衙内库还亮着灯的那一刻" }],
  ] as const) {
    const response = await fetch(`${world.backendBase}${route}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(response.ok, `PATCH ${route} → ${response.status}`).toBe(true);
  }
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText(/^青绫纸封口起毛/).click();
  await expect(editor(page)).toBeVisible();
  // 打两个字，「今日 +2」出来。
  await clickAfter(page, "可火光已经亮了。");
  await page.keyboard.type("夜深");
  await expect(badge(page)).toHaveText("今日 +2", { timeout: 15_000 });
  await scrollToTop(page);

  const check = async (where: string) => {
    const shown = await boxOf(badge(page));
    const row = await boxOf(page.locator("[data-chapter-header-row]"));
    expect(shown.x >= row.x - 0.5 && shown.y >= row.y - 0.5 && shown.x + shown.width <= row.x + row.width + 0.5 && shown.y + shown.height <= row.y + row.height + 0.5, `${where}：「今日」出了抬头`).toBe(true);
    const clickable = page.locator("[data-chapter-header-meta]").locator("button:visible, a:visible, select:visible, [role='button']:visible");
    const count = await clickable.count();
    expect(count, `${where}：右边那几行一个能点的都没量到`).toBeGreaterThan(0);
    for (let index = 0; index < count; index += 1) {
      const other = await boxOf(clickable.nth(index));
      const apart =
        shown.x + shown.width <= other.x + 0.5 || other.x + other.width <= shown.x + 0.5 || shown.y + shown.height <= other.y + 0.5 || other.y + other.height <= shown.y + 0.5;
      expect(apart, `${where}：「今日」和右边第 ${index + 1} 个能点的（${await clickable.nth(index).textContent()}）叠在一起`).toBe(true);
    }
  };
  const folded = () => page.locator("[data-chapter-header-meta]").getAttribute("data-chapter-header-folded");

  await check("1440 默认");
  // 刚过 480 不折：缩窗口。这一档中间那一栏还没窄到盖上「拓宽本栏宽度以完整显示」那一层（`centerSqueeze`）。
  await fitHeaderRow(page, 482, 520);
  expect(await folded(), "刚过 480 不该折").toBeNull();
  await expect(page.locator("[data-squeezed]")).toHaveCount(0);
  await check("刚过 480");
  // 折行、看得见：正文页窄过 520（`MIN_VISIBLE_CENTER_WIDTH`）就整页盖一层模糊（`centerSqueeze`，「拓宽本栏宽度以完整显示」），抬头左右各留 40，看得见的抬头最窄 440；
  // 折行门槛是 480（`HEADER_FOLD_WIDTH`）。折了又看得见的只有 440–480 这一段：截这一档。
  await fitHeaderRow(page, 446, 474);
  expect(await folded(), "窄过 480 该折").not.toBeNull();
  await expect(page.locator("[data-squeezed]")).toHaveCount(0);
  await check("折行（440–480）");
  await shootHeader(page, "3-折行-长章名长时间点.png");
  // 约 316：这一档正文页已经盖着那一层模糊（作者看到的是「拓宽本栏宽度以完整显示」），照样量：「今日」不出抬头、不盖右边那几行。
  await fitHeaderRow(page, 300, 330);
  expect(await folded(), "约 316 该折").not.toBeNull();
  await expect(page.locator("[data-squeezed]")).not.toHaveCount(0);
  await check("折行（约 316，盖着模糊）");
});
