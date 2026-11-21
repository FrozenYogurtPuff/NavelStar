import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { railItem, sidebarToggle } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/*
  互换两栏时宽度跟着页面走、每个标签的状态都留着（作者 11-19：「交换左右栏位置的时候，左右栏的当前尺寸比例也应该交换，保留状态和显示位置，导致原页面观感不变。注意交换时
  忽略侧边栏宽度、不要算错。」单子 order-1119-layout-text A 第 6 条）。真浏览器、真后端、样书。

  - 两组都放正文（左第 3 章、右第 1 章，都写长），拖分隔线调成明显不等，两边各滚到不同的地方、左边放一个选区 → 互换 → 宽度对调（±1px）、两边各自滚到哪（scrollTop、
    同一段字离那一格顶上多远）不变、选区还在、正文还是原来那两个节点（没重挂）→ 再换回去 → 回到原样。图标栏在上 / 在左 × 侧栏开着 / 收着各一遍（侧栏宽度不算进去）。
  - 一组协作、一组正文（新书的样子）：宽度跟着协作那一组换过去、对调（±1px）；输入框里没发出去的字还在；正文滚到哪、选区不变。
  - ~~互换后碰到上限：两组都是页面、左组拉到窗口 70% 以上（侧栏收着、图标栏在上时才拉得到），换到右边那一组夹在 70%，照实断言夹到的数~~。两组同一套上下限以后
    （单子 B 第 0 条）：侧栏开着 / 收着各把右组拖到最宽、最窄，互换后宽度对调不夹、换回去回到原样（±1px）。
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
const SHOTS = resolve(HERE, "../../.tmp/tabs-swap-keep");
const KEY = "navelstar.appearance.v1";

type Side = "left" | "right";
const group = (page: Page, side: Side): Locator => page.locator(`[data-tab-group="${side}"]`);
const swapButton = (page: Page): Locator => page.locator("[data-tab-swap]");
const listColumn = (page: Page): Locator => page.locator("[data-list-column]");
const names = (page: Page, side: Side) =>
  group(page, side)
    .locator('[data-tab-id]:not([role="menuitem"])')
    .evaluateAll((all) => all.map((one) => one.getAttribute("aria-label") ?? ""));
const width = async (page: Page, side: Side) => (await group(page, side).boundingBox())?.width ?? 0;

async function api(world: World, method: string, route: string, body?: unknown): Promise<void> {
  const answer = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(answer.ok, `${method} ${route} → ${answer.status}`).toBe(true);
}

const LONG = (tag: string) => Array.from({ length: 60 }, (_, at) => `第${at + 1}段：${tag}夜雨把青绫纸的边角泡软了，沈砚把它摊在灯下一寸一寸地看。`).join("\n");

async function putRail(page: Page, position: "top" | "left"): Promise<void> {
  await page.evaluate(
    ({ key, value }) => {
      const raw = window.localStorage.getItem(key);
      const stored = raw === null ? {} : (JSON.parse(raw) as Record<string, unknown>);
      window.localStorage.setItem(key, JSON.stringify({ ...stored, railPosition: value }));
    },
    { key: KEY, value: position },
  );
}

/** 拖一条线（或一颗按住能拖的按钮）横着挪 `dx`。 */
async function dragBy(page: Page, target: Locator, dx: number) {
  const box = await target.boundingBox();
  if (box === null) throw new Error("量不到");
  const x = box.x + box.width / 2;
  const y = box.y + Math.min(box.height / 2, 300);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 8 });
  await page.mouse.up();
}

/** 某一章那个正文那一列会滚的那一层（按章认，不按组认：互换以后它在另一组）。 */
function scrollerOf(page: Page, chapter: string): Locator {
  return page
    .locator(`[data-probe-chapter="${chapter}"]`)
    .locator("xpath=ancestor::div[contains(@class,'overflow-y-auto')][1]");
}

/** 给两组里的正文各打一个记号（在哪一组、哪一章）：换完认的是同一个节点。 */
async function markEditors(page: Page): Promise<void> {
  for (const side of ["left", "right"] as const) {
    const editor = group(page, side).getByRole("textbox", { name: "章节正文" });
    const chapter = side === "left" ? "c3" : "c1";
    await editor.evaluate((node, value) => node.setAttribute("data-probe-chapter", value), chapter);
  }
}

/** 一章此刻的样子：滚到哪、「第 N 段」那一行离那一格顶上多远、那一列多宽。 */
async function lookOf(page: Page, chapter: string, paragraph: string): Promise<{ top: number; offset: number; width: number }> {
  return scrollerOf(page, chapter).evaluate((box, wanted) => {
    const editor = box.querySelector("[data-probe-chapter]")!;
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(wanted) ?? -1;
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      return { top: box.scrollTop, offset: range.getBoundingClientRect().top - box.getBoundingClientRect().top, width: box.getBoundingClientRect().width };
    }
    throw new Error(`没有「${wanted}」`);
  }, paragraph);
}

/**
 * 那一章抬头右边三行（故事线节点 / 时间点 / 本章总览）的样子：折没折、多宽多高。按章找它在哪一组（互换以后在另一组）。作者要「原页面观感不变」：同一页换到另一边、
 * 宽度跟着走，抬头不该因为换了一边就变样（`VariantAWrite.tsx` 的 `useHeaderFold`：~~在右组就折~~，按那一行多宽折）。
 */
async function headerOf(page: Page, chapter: string): Promise<{ folded: boolean; width: number; height: number }> {
  const meta = page.locator("[data-tab-group]").filter({ has: page.locator(`[data-probe-chapter="${chapter}"]`) }).locator("[data-chapter-header-meta]");
  return meta.evaluate((node) => {
    const r = node.getBoundingClientRect();
    return { folded: node.hasAttribute("data-chapter-header-folded"), width: Math.round(r.width), height: Math.round(r.height) };
  });
}

/** 在某一章的正文里选中一串字（程序里放选区，同作者拖选）。 */
async function selectIn(page: Page, chapter: string, text: string): Promise<void> {
  await page.locator(`[data-probe-chapter="${chapter}"]`).evaluate((editor, wanted) => {
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(wanted) ?? -1;
      if (at < 0) continue;
      (editor as HTMLElement).focus();
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + wanted.length);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      return;
    }
    throw new Error(`没有「${wanted}」`);
  }, text);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(text);
  await page.waitForTimeout(150);
}

/** 选区此刻在哪一章、选的什么字。 */
async function selectionNow(page: Page): Promise<{ chapter: string | null; text: string }> {
  return page.evaluate(() => {
    const selection = window.getSelection();
    const anchor = selection?.anchorNode ?? null;
    const editor = anchor === null ? null : (anchor instanceof Element ? anchor : anchor.parentElement)?.closest("[data-probe-chapter]") ?? null;
    return { chapter: editor?.getAttribute("data-probe-chapter") ?? null, text: selection?.toString() ?? "" };
  });
}

/**
 * 左组第 3 章、右组第 1 章（两组都是正文）：左组开第 3 章 → 互换（协作到左组）→ 关协作 → 空着那一组 [+]「正文」（开最近看过的那一章：第 3 章）→ 关掉右组那一份第 3 章。
 * ~~空着那一组「打开正文」：第 3 章在右组开着，弹小列表 → × 关掉右组那一个 →「新建页面」开在左组~~——作者 11-21 起点到已经开着的直接切过去、不弹（单子 order-copies-active
 * 「补 2」），「打开正文」开不出第二份了。~~第 3 章照「只有一份」挪过来~~。
 */
async function twoChapters(page: Page): Promise<void> {
  await listColumn(page).getByText("青绫纸", { exact: true }).click();
  await expect(page.getByRole("tab", { name: "3 青绫纸", selected: true })).toBeVisible();
  await swapButton(page).click();
  await page.getByRole("button", { name: "关闭「协作」", exact: true }).click();
  await page.locator('[data-tab-new="left"]').click();
  await page.locator('[data-tab-new-menu="left"]').getByRole("menuitem", { name: "正文", exact: true }).click();
  await expect.poll(() => names(page, "left")).toEqual(["3 青绫纸"]);
  await group(page, "right").getByRole("button", { name: "关闭「3 青绫纸」", exact: true }).click();
  await expect.poll(() => names(page, "left")).toEqual(["3 青绫纸"]);
  await expect.poll(() => names(page, "right")).toEqual(["1 入司"]);
}

/** 把两组拖成「左大约 `share`、右是剩下的」（拖分隔线：右组定宽，往右拖右组变窄）。 */
async function splitAt(page: Page, share: number): Promise<void> {
  const left = await width(page, "left");
  const right = await width(page, "right");
  const wantedRight = Math.round((left + right) * (1 - share));
  await dragBy(page, page.getByRole("separator", { name: "调整右侧栏宽度" }), right - wantedRight);
  await expect.poll(async () => Math.abs((await width(page, "right")) - wantedRight)).toBeLessThanOrEqual(2);
}

async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

const CASES = [
  { rail: "top", sidebar: "open" },
  // 截图拍侧栏收着这一种：两组都宽过 520，正文都不糊（侧栏开着时右边那一组窄过 520、盖着模糊，照规矩）。
  { rail: "top", sidebar: "collapsed", shot: "1" },
  { rail: "left", sidebar: "open" },
  { rail: "left", sidebar: "collapsed" },
] as const;

for (const one of CASES) {
  test(`两组都是正文、图标栏在${one.rail === "top" ? "上" : "左"}、侧栏${one.sidebar === "open" ? "开着" : "收着"}：互换以后宽度对调（±1px）、各自滚到哪和选区不变、正文没重挂；换回去回到原样`, async ({
    page,
    world,
  }) => {
    test.setTimeout(150_000);
    await api(world, "PUT", "/chapters/c1/text", { text: LONG("一") });
    await api(world, "PUT", "/chapters/c3/text", { text: LONG("三") });
    await page.goto("/");
    await putRail(page, one.rail);
    await page.reload();
    await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
    await twoChapters(page);
    if (one.sidebar === "collapsed") {
      // ~~图标栏「侧栏」~~：书名左边那一颗「收起侧栏」（作者 11-20，单子 F 第 2 条）。
      await sidebarToggle(page, "collapse").click();
      await expect(listColumn(page)).toHaveCount(0);
    }
    // 拉成明显不等：左大约 62%、右 38%。
    await splitAt(page, 0.62);
    await markEditors(page);
    const a = await width(page, "left");
    const b = await width(page, "right");
    expect(a - b, "两组拖得不够不等").toBeGreaterThan(250);
    // 两组那一块 = 窗口 − 图标栏（在左时 68）− 列表栏（开着时）/ 收起后那一条竖条（收着时 44，作者 11-21；~~收着时 0~~）：侧栏不算进两组里。
    const rail = one.rail === "left" ? 68 : 0;
    const list = Math.round((await page.locator(one.sidebar === "open" ? "[data-list-column]" : "[data-list-strip]").boundingBox())!.width);
    if (one.sidebar === "collapsed") expect(list, "收起后那一条竖条不是 44 宽").toBe(44);
    expect(Math.abs(a + b - (1440 - rail - list)), "两组加起来不是窗口减图标栏、列表栏").toBeLessThanOrEqual(1);

    // 两边各滚到不同的地方，左边（第 3 章）放一个选区。
    for (const [chapter, top] of [
      ["c3", 420],
      ["c1", 900],
    ] as const) {
      await expect.poll(() => scrollerOf(page, chapter).evaluate((el) => el.scrollHeight - el.clientHeight), { message: `${chapter} 不够长` }).toBeGreaterThan(top + 50);
      await scrollerOf(page, chapter).evaluate((el, value) => {
        el.scrollTop = value;
      }, top);
    }
    await selectIn(page, "c3", "第14段：三");
    await scrollerOf(page, "c3").evaluate((el) => {
      el.scrollTop = 420;
    });
    await page.waitForTimeout(250);
    const before = { c3: await lookOf(page, "c3", "第20段"), c1: await lookOf(page, "c1", "第40段") };
    const heads = { c3: await headerOf(page, "c3"), c1: await headerOf(page, "c1") };
    const picked = await selectionNow(page);
    expect(picked).toEqual({ chapter: "c3", text: "第14段：三" });
    if ("shot" in one) await shoot(page, "1-互换前-两组都是正文.png");

    await swapButton(page).click();
    await expect.poll(() => names(page, "right")).toEqual(["3 青绫纸"]);
    await expect.poll(() => names(page, "left")).toEqual(["1 入司"]);
    // 宽度对调（±1px）。
    await expect.poll(async () => Math.abs((await width(page, "left")) - b), { message: "互换以后左组不是原来右组的宽" }).toBeLessThanOrEqual(1);
    expect(Math.abs((await width(page, "right")) - a), "互换以后右组不是原来左组的宽").toBeLessThanOrEqual(1);
    // 还是原来那两个节点：第 3 章那一个在右组、第 1 章那一个在左组。
    await expect(group(page, "right").locator('[data-probe-chapter="c3"]')).toHaveCount(1);
    await expect(group(page, "left").locator('[data-probe-chapter="c1"]')).toHaveCount(1);
    // 各自滚到哪、同一段字离顶上多远、那一列多宽：一样（±1px）。
    await page.waitForTimeout(250);
    for (const [chapter, paragraph] of [
      ["c3", "第20段"],
      ["c1", "第40段"],
    ] as const) {
      const now = await lookOf(page, chapter, paragraph);
      const was = before[chapter];
      expect(Math.abs(now.top - was.top), `${chapter} 换完滚动位置变了：${was.top} → ${now.top}`).toBeLessThanOrEqual(1);
      expect(Math.abs(now.offset - was.offset), `${chapter}「${paragraph}」换完离顶上的距离变了`).toBeLessThanOrEqual(1);
      expect(Math.abs(now.width - was.width), `${chapter} 那一列换完宽度变了`).toBeLessThanOrEqual(1);
    }
    expect(await selectionNow(page), "换完选区丢了").toEqual(picked);
    // 抬头右边三行：换到另一边样子不变（折没折一样、宽高 ±1）。
    for (const chapter of ["c3", "c1"] as const) {
      const now = await headerOf(page, chapter);
      expect(now.folded, `${chapter} 抬头换完${heads[chapter].folded ? "不折了" : "折了"}`).toBe(heads[chapter].folded);
      expect(Math.abs(now.width - heads[chapter].width) <= 1 && Math.abs(now.height - heads[chapter].height) <= 1, `${chapter} 抬头换完变了样 ${JSON.stringify(heads[chapter])} → ${JSON.stringify(now)}`).toBe(true);
    }
    if ("shot" in one) await shoot(page, "2-互换后-两组都是正文.png");

    // 再换回去：回到原样。
    await swapButton(page).click();
    await expect.poll(() => names(page, "left")).toEqual(["3 青绫纸"]);
    await expect.poll(async () => Math.abs((await width(page, "left")) - a)).toBeLessThanOrEqual(1);
    expect(Math.abs((await width(page, "right")) - b)).toBeLessThanOrEqual(1);
    await expect(group(page, "left").locator('[data-probe-chapter="c3"]')).toHaveCount(1);
    await page.waitForTimeout(250);
    expect(Math.abs((await lookOf(page, "c3", "第20段")).top - before.c3.top)).toBeLessThanOrEqual(1);
    expect(Math.abs((await lookOf(page, "c1", "第40段")).top - before.c1.top)).toBeLessThanOrEqual(1);
    expect(await selectionNow(page)).toEqual(picked);
  });
}

test("一组协作、一组正文（新书的样子）：宽度跟着协作那一组换过去、对调（±1px）；输入框里没发出去的字还在；正文滚到哪、选区不变", async ({ page, world }) => {
  test.setTimeout(120_000);
  await api(world, "PUT", "/chapters/c1/text", { text: LONG("一") });
  await page.goto("/");
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
  // 正文那一组 55%（1440、图标栏在上、侧栏开着：660 宽，抬头那一行 580，宽过 480 不折）：换到右组还是 660，抬头照旧竖着摞——~~在右组就折~~ 那一版换过去就变成一行。
  await splitAt(page, 0.55);
  await group(page, "left").getByRole("textbox", { name: "章节正文" }).evaluate((node) => node.setAttribute("data-probe-chapter", "c1"));
  // 协作主页那个输入框（读屏名是「对这一章说点什么」，`chat-drafts.spec.ts` 同一个认法）。
  const composer = page.getByRole("textbox", { name: "对这一章说点什么" });
  await expect(group(page, "right")).toContainText("待你处理");
  await composer.click();
  await page.keyboard.type("还没发出去的一句");
  await scrollerOf(page, "c1").evaluate((el) => {
    el.scrollTop = 600;
  });
  await selectIn(page, "c1", "第22段：一");
  await scrollerOf(page, "c1").evaluate((el) => {
    el.scrollTop = 600;
  });
  await page.waitForTimeout(250);
  const a = await width(page, "left");
  const b = await width(page, "right");
  const before = await lookOf(page, "c1", "第30段");
  const head = await headerOf(page, "c1");

  await swapButton(page).click();
  await expect.poll(() => names(page, "left")).toEqual(["协作"]);
  await expect.poll(async () => Math.abs((await width(page, "left")) - b)).toBeLessThanOrEqual(1);
  expect(Math.abs((await width(page, "right")) - a)).toBeLessThanOrEqual(1);
  await expect(group(page, "right").locator('[data-probe-chapter="c1"]')).toHaveCount(1);
  await expect(group(page, "left").getByRole("textbox", { name: "对这一章说点什么" })).toHaveValue("还没发出去的一句");
  await page.waitForTimeout(250);
  const now = await lookOf(page, "c1", "第30段");
  expect(Math.abs(now.top - before.top)).toBeLessThanOrEqual(1);
  expect(Math.abs(now.offset - before.offset)).toBeLessThanOrEqual(1);
  expect(await selectionNow(page)).toEqual({ chapter: "c1", text: "第22段：一" });
  // 正文换到右组、宽度没变：抬头右边三行还是竖着摞（~~在右组就折成一行~~），宽高不变。
  expect(await headerOf(page, "c1")).toEqual(head);
  expect(head.folded).toBe(false);
});

/*
  拖到头再互换（单子 order-1119-layout-text B 第 0 条，CONTROL 定「两组的最窄 / 最宽两边一样、取较严的那个」）：~~互换后碰到上限：右组拖到最窄 260、左组 1180，
  互换后右组夹在 1008、左组 432~~，~~RAILPOS 报的下限那一种：右组拖到最宽 1008、左组 192，互换后右组夹到 260、换回去回不到原样~~。两组同一套上下限以后，
  拖到哪一头互换都不夹：宽度对调（±1px）、换回去回到原样。1440、图标栏在上：侧栏开着两组共 1200，各在 [260, 940]；侧栏收着共 1396（收起后留一条 44 宽的竖条，
  作者 11-21；~~共 1440、各在 [432, 1008]~~），各在 [388, 1008]（`rightMaxWidth` 照旧减着列表栏那 240，最宽 1008；另一组最窄就是 1396 − 1008）。分隔线报的上下限
  （aria-valuemin / max）也是这一套。
*/
const LIMITS = [
  { sidebar: "open", dx: -600, right: 940, left: 260, end: "最宽" },
  { sidebar: "open", dx: 500, right: 260, left: 940, end: "最窄" },
  { sidebar: "collapsed", dx: -600, right: 1008, left: 388, end: "最宽" },
  { sidebar: "collapsed", dx: 600, right: 388, left: 1008, end: "最窄" },
] as const;

for (const one of LIMITS) {
  test(`两组都是正文、图标栏在上、侧栏${one.sidebar === "open" ? "开着" : "收着"}：右组拖到${one.end}（${one.right}，左组 ${one.left}），互换后宽度对调不夹、换回去回到原样`, async ({
    page,
    world,
  }) => {
    test.setTimeout(120_000);
    await api(world, "PUT", "/chapters/c3/text", { text: LONG("三") });
    await page.goto("/");
    await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();
    await twoChapters(page);
    if (one.sidebar === "collapsed") {
      // ~~图标栏「侧栏」~~：书名左边那一颗「收起侧栏」（作者 11-20，单子 F 第 2 条）。
      await sidebarToggle(page, "collapse").click();
      await expect(listColumn(page)).toHaveCount(0);
    }
    const line = page.getByRole("separator", { name: "调整右侧栏宽度" });
    const [low, high] = one.sidebar === "open" ? [260, 940] : [388, 1008];
    await expect(line).toHaveAttribute("aria-valuemin", String(low));
    await expect(line).toHaveAttribute("aria-valuemax", String(high));
    await dragBy(page, line, one.dx);
    await expect.poll(() => width(page, "right")).toBe(one.right);
    expect(await width(page, "left")).toBe(one.left);

    await swapButton(page).click();
    await expect.poll(() => names(page, "right")).toEqual(["3 青绫纸"]);
    await expect.poll(async () => Math.abs((await width(page, "right")) - one.left)).toBeLessThanOrEqual(1);
    expect(Math.abs((await width(page, "left")) - one.right)).toBeLessThanOrEqual(1);

    await swapButton(page).click();
    await expect.poll(() => names(page, "right")).toEqual(["1 入司"]);
    await expect.poll(async () => Math.abs((await width(page, "right")) - one.right)).toBeLessThanOrEqual(1);
    expect(Math.abs((await width(page, "left")) - one.left)).toBeLessThanOrEqual(1);
  });
}
