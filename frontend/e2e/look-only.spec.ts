import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test as base, type Locator, type Page, type Request } from "@playwright/test";
import { clickRailPage, railItem } from "./lib/nav";
import { makeSamplePackage, makeSamplePackageTitled, startSampleWorld, type World } from "./lib/world";

/**
 * 只看不改，一份历史都不多（NOWRITE，作者 12-25：「那你改吧，为什么每次都改一点点？你都改掉。」）。
 *
 * 真后端、样书、今天没写过字，不拦网络。每做完一组就问后端：历史版本 0 条、`/today-words` 的起点是 null、屏幕上没有「今日」；页面发出的每一个写请求
 * （POST / PUT / PATCH / DELETE）逐条记下，和这一组本来就该发的那几样比——**什么都没改却发了写请求的**（哪怕后端不打点）这里红。
 * 最后打一句字：有且只有一份「当天第一次改动前」，「今日 +N」对。
 *
 * 这一条是页面那一组：各页打开一遍、打开编辑一个字不改就离开。锁、换档、设置、跟 AI 说一轮这些在 `look-only-ai.spec.ts`。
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

type Sent = { method: string; path: string };
const WRITE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** 页面发出的请求（写的那几种 + 用来当「后到的信号」的那一次读）。 */
function watch(page: Page) {
  const sent: Sent[] = [];
  page.on("request", (request: Request) => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) return;
    if (WRITE.has(request.method()) || url.searchParams.has("look-only-mark")) sent.push({ method: request.method(), path: url.pathname + url.search });
  });
  let mark = 0;
  let from = 0;
  return {
    /**
     * 这一组页面发了哪些写请求。「一笔都没发」不能拿 poll 等（等不来的东西 poll 一下就过），先等一个更晚的信号：写入链合并打字那一段过去之后，让页面自己读一次、
     * 带个记号，请求事件按发出的先后到——看见这一次读了，在它之前发的写都已经到了。
     */
    async drain(): Promise<Sent[]> {
      await page.waitForTimeout(2500);
      mark += 1;
      const tag = `look-only-mark=${mark}`;
      await page.evaluate((query) => fetch(`/api/today-words?${query}`).then(() => undefined), tag);
      await expect.poll(() => sent.some((one) => one.path.endsWith(tag))).toBe(true);
      const mine = sent.slice(from).filter((one) => WRITE.has(one.method));
      from = sent.length;
      return mine;
    },
  };
}

type Version = { source: string; label: string };
async function versions(world: World): Promise<Version[]> {
  return (await (await fetch(`${world.backendBase}/history`)).json()) as Version[];
}
async function baseline(world: World): Promise<number | null> {
  return ((await (await fetch(`${world.backendBase}/today-words`)).json()) as { baseline: number | null }).baseline;
}

/** 这一组做完：写请求只有 `allowed` 那几样，历史一份都没多，起点空，屏幕上没有「今日」。 */
async function nothingWritten(page: Page, world: World, watcher: ReturnType<typeof watch>, group: string, allowed: readonly string[] = []) {
  const sent = await watcher.drain();
  expect(sent.map((one) => `${one.method} ${one.path.replace(/\?.*$/, "")}`), `${group}：什么都没改却发了写请求`).toEqual([...allowed]);
  expect(await versions(world), `${group}：多了历史版本`).toEqual([]);
  expect(await baseline(world), `${group}：记了今日起点`).toBeNull();
  await expect(page.locator("[data-today-words]"), `${group}：屏幕上有「今日」`).toHaveCount(0);
}

const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const tree = (page: Page): Locator => page.getByRole("complementary").first();

async function openChapter(page: Page, title: string) {
  await railItem(page, "正文").click();
  await tree(page).getByText(title, { exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 }).first()).toHaveText(title);
  await expect(editor(page)).toBeVisible();
}

/**
 * 这一块看得见的每一个输入框：点进去，一个字不改（`retype` 时打一个字再删掉），失焦离开。~~按 Tab 离开~~：故事线里 Tab 是把节点往里缩一级，那是真改了。
 */
async function touchEveryBox(page: Page, retype = false, skip: RegExp = /对这一章说点什么|搜索|筛选/) {
  // 一开始就把这一块看得见的框逐个抓住（点了一格，别的格可能出来、收起，按序号找会落空）；点的时候已经不在页面上的跳过。
  const handles = await page.locator('textarea:visible, input[type="text"]:visible, input:not([type]):visible, [contenteditable="true"]:visible').elementHandles();
  let touched = 0;
  for (const handle of handles) {
    const label = await handle.evaluate((node) => {
      const element = node as HTMLElement;
      return element.isConnected ? (element.getAttribute("aria-label") ?? element.getAttribute("placeholder") ?? "") : null;
    });
    if (label === null || skip.test(label)) continue;
    if (!(await handle.isVisible()) || !(await handle.isEditable())) continue;
    await handle.click();
    if (retype) {
      await page.keyboard.press("End");
      await page.keyboard.type("啊");
      await page.keyboard.press("Backspace");
    }
    await handle.evaluate((element) => (element as HTMLElement).blur());
    touched += 1;
  }
  return touched;
}

/** 光标放到正文里 `needle` 那几个字后面（同 `today-words.spec.ts`）。 */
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

test("各页打开一遍、打开编辑不改就离开：一个写请求都不发、一份历史都不多；最后打一句字只多一份「当天第一次改动前」", async ({ page, world }) => {
  test.setTimeout(300_000);
  page.setDefaultTimeout(15_000);
  const watcher = watch(page);
  // 作品文件夹里两本示例内容的书（同 `today-words.spec.ts` 切书那一条）：从书架打开「巡夜录」，整条都在这一本上做；「青灯」是切走再切回时去的那一本。
  const data = join(world.runFolder, "data");
  await makeSamplePackage(world, join(data, "巡夜录.navelstar"));
  // 样书里没有写作守则：书还关着的时候直接往库里放一条（不经接口：接口那一下是改书，会打点、记起点），写作守则那一页才有格子可点。
  {
    const db = new DatabaseSync(join(data, "巡夜录.navelstar", "work.sqlite3"));
    try {
      db.prepare("INSERT INTO writing_rule (id, text, enabled, created_at, updated_at, scope) VALUES (?, ?, 1, ?, ?, '[]')").run(
        "rule-look-only",
        "对话用直角引号。",
        "2026-01-01T00:00:00Z",
        "2026-01-01T00:00:00Z",
      );
    } finally {
      db.close();
    }
  }
  await makeSamplePackageTitled(world, join(data, "青灯.navelstar"), "青灯");
  const shelf = page.getByRole("list", { name: "这台机器上的作品" });
  async function openFromShelf(title: string) {
    await page.getByRole("button", { name: "回到书架", exact: true }).click();
    await expect(page.getByRole("heading", { name: "选择作品" })).toBeVisible();
    await shelf.getByRole("button", { name: new RegExp(`^${title}`) }).click();
    await expect(page.getByRole("heading", { name: "选择作品" })).toHaveCount(0);
  }
  await page.goto("/");
  await openFromShelf("巡夜录");
  await nothingWritten(page, world, watcher, "从书架打开", ["POST /api/packages/select"]);

  // 1. 各页都打开一遍。
  for (const title of ["入司", "名册", "青绫纸"]) await openChapter(page, title);
  for (const label of ["大纲", "故事线", "时间轴", "时序图"] as const) await railItem(page, label).click();
  await railItem(page, "设定卡").click();
  for (const name of ["程录事", "北衙"]) await tree(page).getByRole("button", { name, exact: true }).click();
  await railItem(page, "参考资料").click();
  await tree(page).getByText("唐代巡夜职掌摘录", { exact: true }).first().click();
  await railItem(page, "浮窗").click();
  await railItem(page, "浮窗").click();
  await clickRailPage(page, "历史");
  for (const tab of ["单项", "全书"]) await page.getByRole("tablist", { name: "全书或单项" }).getByRole("tab", { name: tab, exact: true }).click();
  await clickRailPage(page, "设置");
  const categories = page.getByRole("navigation", { name: "设置分类" }).getByRole("button");
  const categoryCount = await categories.count();
  expect(categoryCount).toBeGreaterThan(5);
  for (let index = 0; index < categoryCount; index += 1) await categories.nth(index).click();
  await openChapter(page, "青绫纸");
  await page.getByRole("button", { name: /搜索全书/ }).click();
  await page.locator("[data-search-input]").fill("沈砚");
  await page.keyboard.press("Escape");
  await nothingWritten(page, world, watcher, "各页打开一遍");

  // 刷新：照这本书的标签记录摆回来，一笔都不发。~~每刷新一次发一笔 `PUT /agent/open-thread`、写回同一处~~（NOWRITE 勘察）。
  await page.reload();
  await expect(editor(page)).toBeVisible();
  await expect(page.locator("[data-open-thread]").first()).not.toHaveAttribute("data-open-thread", "pending");
  await nothingWritten(page, world, watcher, "刷新");

  // 书架切走再切回：切书那一笔照发（换的是开着哪一本，不是改书；后端 SWITCHPOINT 起不打点），别的不发。
  await openFromShelf("青灯");
  await openFromShelf("巡夜录");
  await nothingWritten(page, world, watcher, "书架切走再切回", ["POST /api/packages/select", "POST /api/packages/select"]);

  // 2. 打开编辑、一个字不改就离开：正文点进去再点出来，每一块看得见的输入框点进去、失焦。
  await openChapter(page, "青绫纸");
  await editor(page).click();
  await page.getByRole("heading", { level: 1 }).first().click();
  expect(await touchEveryBox(page)).toBeGreaterThan(0);
  // 书名、章标题：点开、不改，回车一次、点去别处一次、Esc 一次。
  for (const leave of ["Enter", "Tab", "Escape"]) {
    await page.getByRole("button", { name: "给作品起名" }).click();
    await page.getByRole("textbox", { name: "作品名" }).press(leave);
    await expect(page.getByRole("textbox", { name: "作品名" })).toHaveCount(0);
    await page.getByRole("heading", { level: 1 }).first().getByRole("button").click();
    await page.getByRole("textbox", { name: "章标题" }).press(leave);
    await expect(page.getByRole("textbox", { name: "章标题" })).toHaveCount(0);
  }
  await nothingWritten(page, world, watcher, "正文、书名、章标题点开不改");

  for (const label of ["大纲", "故事线", "时间轴", "设定卡", "参考资料"] as const) {
    await railItem(page, label).click();
    if (label === "参考资料") await tree(page).getByText("唐代巡夜职掌摘录", { exact: true }).first().click();
    expect(await touchEveryBox(page), `${label}：一个输入框都没点到`).toBeGreaterThan(0);
    await nothingWritten(page, world, watcher, `${label}点开不改`);
  }
  await clickRailPage(page, "设置");
  await page.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "写作守则", exact: true }).click();
  expect(await touchEveryBox(page), "写作守则：一个输入框都没点到").toBeGreaterThan(0);
  await nothingWritten(page, world, watcher, "写作守则点开不改");

  // 打一个字再删掉（离开时和打开时一模一样）：同样一笔都不发。~~发一笔和书里一模一样的~~——章纲、计划节点、时间点、参考资料、正文都发过（NOWRITE 勘察）。
  // 设定卡不在这一组：卡标题每打一下就立刻存一笔（不经合并器），打「啊」那一下是真改了书、删掉那一下又改回来，两笔都是真改（报告里另列）。
  for (const label of ["大纲", "故事线", "时间轴", "参考资料"] as const) {
    await railItem(page, label).click();
    if (label === "参考资料") await tree(page).getByText("唐代巡夜职掌摘录", { exact: true }).first().click();
    expect(await touchEveryBox(page, true), `${label}：一个输入框都没点到`).toBeGreaterThan(0);
    await nothingWritten(page, world, watcher, `${label}打一个字再删掉`);
  }
  // 正文在第 2 章打：样书第 3 章末拍存的范围（到第 242 个字）比正文短（303 字），页面一动笔就把末拍延到正文末尾——那一笔真改了节拍范围，照发是对的
  // （`backend/seed/sample_work.json` 一个字不许动）。第 2 章的范围和正文对得上。
  await openChapter(page, "名册");
  await clickAfter(page, "被墨点过。");
  await page.keyboard.type("啊");
  await page.keyboard.press("Backspace");
  await editor(page).evaluate((element) => (element as HTMLElement).blur());
  await nothingWritten(page, world, watcher, "正文打一个字再删掉");

  // 3. 打一句字：有且只有一份「当天第一次改动前」，「今日 +4」。
  await openChapter(page, "青绫纸");
  await clickAfter(page, "可火光已经亮了。");
  await page.keyboard.type("夜深了。");
  await expect(page.locator("[data-today-words]")).toHaveText("今日 +4", { timeout: 15_000 });
  await expect.poll(async () => (await versions(world)).map((one) => `${one.source}:${one.label}`)).toEqual(["session:当天第一次改动前"]);
  await expect.poll(() => baseline(world)).not.toBeNull();
});
