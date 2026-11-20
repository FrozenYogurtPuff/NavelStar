import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { openFloatList } from "./lib/floatList";
import { railItem, railSwitchTo } from "./lib/nav";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";

/*
  标签页第三期（作者 11-16 定：「全部都做、设置不做」；正文拖成浮窗用现有的章卡；点在浮窗里左边列表栏不跟。单子 order-tabs 第 6 节 + 「第三期范围」，判据第 8 节）。
  真浏览器、真后端、样书。

  - 本组里拖：插在哪画金色竖线，松手排序；拖到另一组的标签栏：插进去。
  - 整页拖到中间变浮窗（同一个标签挪进去），浮窗里那一页照画、自己那一栏画在浮窗里，左边列表栏照旧跟组；~~图标栏再点那一页不另开~~（作者 11-20 起图标栏点了新开，单子 order-rail-hover）图标栏悬停那张列表里点「[浮窗]」那一行摆回眼前、不另开；拖回标签栏变回标签。
  - 正文拖到中间是那一章的章卡；章卡拖回标签栏是正文那一章。笔记拖不进标签栏；设置不能拖成浮窗。
  - 拖的过程中不丢东西：没发出去的字（协作标签跨组、进浮窗、回来）、正文光标（正文标签跨组）。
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

type Side = "left" | "right";
type Work = { chapters: { id: string; title: string }[]; concepts: { id: string; title: string }[] };

async function readWork(world: World): Promise<Work> {
  const answer = await fetch(`${world.backendBase}/work`);
  expect(answer.ok).toBe(true);
  return (await answer.json()) as Work;
}

const group = (page: Page, side: Side): Locator => page.locator(`[data-tab-group="${side}"]`);
const bar = (page: Page, side: Side): Locator => page.locator(`[data-tab-bar="${side}"]`);
const chips = (page: Page, side: Side): Locator => bar(page, side).locator('[role="tab"][data-tab-id]');
const names = (page: Page, side: Side) => chips(page, side).evaluateAll((all) => all.map((one) => one.getAttribute("aria-label") ?? ""));
const chip = (page: Page, side: Side, name: string | RegExp): Locator => bar(page, side).getByRole("tab", { name, exact: typeof name === "string" });
const listColumn = (page: Page): Locator => page.locator("[data-list-column]");
const floats = (page: Page): Locator => page.locator("[data-float-window]");
const floatTab = (page: Page, name: string | RegExp): Locator => page.locator("[data-float-tab]").filter({ has: page.getByRole("tab", { name }) });
const mark = (page: Page, side: Side): Locator => bar(page, side).locator("[data-tab-drop-mark]");
const ghost = (page: Page): Locator => page.locator("[data-tab-drag-ghost]");
const handChip = (page: Page): Locator => page.locator("[data-tab-drag-chip]");

async function center(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("量不到这个元素");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** 一个标签左边那一截（指在它中线左边 = 插在它前面）。 */
async function beforeChip(locator: Locator): Promise<{ x: number; y: number }> {
  const box = (await locator.boundingBox())!;
  return { x: box.x + 8, y: box.y + box.height / 2 };
}

/** 一条标签栏上最后一个标签右边那一截（插在最后）；一个标签都没有就是那一条栏的左头。 */
async function afterLast(page: Page, side: Side): Promise<{ x: number; y: number }> {
  if ((await chips(page, side).count()) === 0) {
    const empty = (await bar(page, side).boundingBox())!;
    return { x: empty.x + 40, y: empty.y + empty.height / 2 };
  }
  const box = (await chips(page, side).last().boundingBox())!;
  return { x: box.x + box.width + 6, y: box.y + box.height / 2 };
}

/** 按住 `from` 拖到 `to`；`hold` 在松手之前跑（量拖着时的样子）。 */
async function drag(page: Page, from: Locator, to: { x: number; y: number }, hold?: () => Promise<void>) {
  const start = await center(from);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 10, start.y + 2, { steps: 2 });
  await page.mouse.move(to.x, to.y, { steps: 10 });
  if (hold !== undefined) await hold();
  await page.mouse.up();
}

/** 一组那一块正中（不在标签栏上）：拖到这里松手是变浮窗。 */
async function middleOf(page: Page, side: Side): Promise<{ x: number; y: number }> {
  const box = (await group(page, side).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function openChapter(page: Page, title: string) {
  // 章树里那一章那一行（章名可能和某个节拍同名：样书第二章「名册」，第一章里也有一个节拍叫「名册」）。
  await listColumn(page).getByRole("button", { name: new RegExp(`^(▼ |▶ |· )?\\d+ ${title}( |$)`) }).first().click();
  await expect(page.getByRole("tab", { name: new RegExp(`^\\d+ ${title}$`), selected: true })).toBeVisible();
}

const chapterName = (title: string) => new RegExp(`^\\d+ ${title}$`);

test("本组里拖：竖线画在插的位置、松手排序；拖到另一组的标签栏：插在那里、那一组当前是它", async ({ page, world }) => {
  test.setTimeout(120_000);
  const work = await readWork(world);
  const [one, two, three] = work.chapters.map((chapter) => chapter.title);
  await page.goto("/");
  await expect(chip(page, "left", chapterName(one))).toBeVisible();
  await openChapter(page, two);
  await openChapter(page, three);
  expect((await names(page, "left")).length).toBe(3);

  // 第三章拖到第一章前面：拖着时左边那一条栏上有竖线、在第一章左边；虚线框不出来（在栏上）。
  await drag(page, chip(page, "left", chapterName(three)), await beforeChip(chip(page, "left", chapterName(one))), async () => {
    await expect(mark(page, "left")).toBeVisible();
    await expect(mark(page, "right")).toHaveCount(0);
    await expect(ghost(page)).toHaveCount(0);
    const line = (await mark(page, "left").boundingBox())!;
    const first = (await chip(page, "left", chapterName(one)).boundingBox())!;
    expect(Math.abs(line.x + line.width / 2 - first.x)).toBeLessThan(4);
    await expect(chip(page, "left", chapterName(three))).toHaveAttribute("data-dragging", "");
    // 手上跟着那个标签（原型 6）：写着它的名字、在指针底下。
    await expect(handChip(page)).toContainText(three);
    const hand = (await handChip(page).boundingBox())!;
    const at = await beforeChip(chip(page, "left", chapterName(one)));
    expect(at.x >= hand.x && at.x <= hand.x + hand.width && at.y >= hand.y && at.y <= hand.y + hand.height).toBe(true);
  });
  await expect(mark(page, "left")).toHaveCount(0);
  await expect(handChip(page)).toHaveCount(0);
  expect((await names(page, "left")).map((name) => name.replace(/^\d+ /, ""))).toEqual([three, one, two]);
  await expect(chip(page, "left", chapterName(three))).toHaveAttribute("aria-selected", "true");

  // 第二章拖到右边那一组、协作主页后面：右组 [协作, 第二章]、当前是它、右组里画着正文那一章。
  await drag(page, chip(page, "left", chapterName(two)), await afterLast(page, "right"), async () => {
    await expect(mark(page, "right")).toBeVisible();
    await expect(mark(page, "left")).toHaveCount(0);
  });
  expect(await names(page, "right")).toEqual(["协作", expect.stringMatching(chapterName(two))]);
  expect((await names(page, "left")).length).toBe(2);
  await expect(chip(page, "right", chapterName(two))).toHaveAttribute("aria-selected", "true");
  await expect(group(page, "right").getByRole("heading", { level: 1 }).first()).toHaveText(two);

  // 拖到图标栏上松手、按 Esc：都不变。
  const before = await names(page, "left");
  await drag(page, chip(page, "left", chapterName(three)), await center(railItem(page, "正文")));
  await page.mouse.move(700, 20);
  const start = await center(chip(page, "left", chapterName(three)));
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 40, start.y + 300, { steps: 6 });
  await expect(ghost(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(ghost(page)).toHaveCount(0);
  await page.mouse.up();
  expect(await names(page, "left")).toEqual(before);
  await expect(floats(page)).toHaveCount(0);
});

test("整页拖到中间变浮窗：同一页挪进浮窗、自己那一栏在浮窗里、列表栏照旧跟组；图标栏悬停那张列表点「历史 [浮窗]」摆回眼前、不另开；拖回标签栏变回标签", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await railItem(page, "历史").click();
  await expect(chip(page, "left", "历史")).toHaveAttribute("aria-selected", "true");

  await drag(page, chip(page, "left", "历史"), await middleOf(page, "left"), async () => {
    await expect(ghost(page)).toBeVisible();
    await expect(ghost(page)).toHaveAttribute("data-allowed", "");
    await expect(ghost(page)).toContainText("历史");
    await expect(ghost(page)).toContainText("松手变成浮窗");
    await expect(handChip(page)).toContainText("历史");
  });
  await expect(handChip(page)).toHaveCount(0);
  await expect(floats(page)).toHaveCount(1);
  const win = floats(page).first();
  await expect(win.locator('[data-float-page-kind="history"]')).toBeVisible();
  await expect(win.locator("[data-history-page]")).toBeVisible();
  // 历史那一栏（全书 | 单项、列表）画在浮窗里头；左边列表栏跟着左组那一章（章树），不是历史。
  await expect(win.locator("[data-float-page-list] aside[aria-label='历史']")).toBeVisible();
  await expect(listColumn(page).locator("aside[aria-label='历史']")).toHaveCount(0);
  await expect(listColumn(page).getByText("作品结构", { exact: true })).toBeVisible();
  expect(await names(page, "left")).not.toContain("历史");
  await expect(floatTab(page, "历史")).toBeVisible();

  /*
    收起最小化，~~再点图标栏「历史」~~（作者 11-20 起点了是在组里新开一个，单子 order-rail-hover 第 4 条）悬停「历史」、点列表里「历史 [浮窗]」那一行：浮窗摆回眼前，组里不另开一个。
  */
  await win.getByRole("button", { name: "最小化", exact: true }).click();
  await expect(win).toBeHidden();
  await railSwitchTo(page, "历史", /浮窗/);
  await expect(win).toBeVisible();
  expect([...(await names(page, "left")), ...(await names(page, "right"))]).not.toContain("历史");

  // 点在浮窗那一页里，再点左边列表栏里的一章：列表栏一直是章树，点的那一章开在左组。
  await win.locator("[data-history-page]").click({ position: { x: 20, y: 20 } });
  await expect(listColumn(page).getByText("作品结构", { exact: true })).toBeVisible();
  await expect(listColumn(page).locator("aside[aria-label='历史']")).toHaveCount(0);

  // 浮窗那个标签页拖到右组标签栏最后：右组多一个「历史」、是当前的；浮窗没了。
  await drag(page, floatTab(page, "历史"), await afterLast(page, "right"), async () => {
    await expect(mark(page, "right")).toBeVisible();
  });
  await expect(floats(page)).toHaveCount(0);
  expect(await names(page, "right")).toEqual(["协作", "历史"]);
  await expect(chip(page, "right", "历史")).toHaveAttribute("aria-selected", "true");
  await expect(group(page, "right").locator("[data-history-page]")).toBeVisible();
});

test("正文拖到中间是那一章的章卡、章卡拖回标签栏是正文那一章；笔记拖不进标签栏；设置不能拖成浮窗", async ({ page, world }) => {
  test.setTimeout(150_000);
  const work = await readWork(world);
  const [one, two] = work.chapters.map((chapter) => chapter.title);
  await page.goto("/");
  await openChapter(page, two);

  await drag(page, chip(page, "left", chapterName(two)), await middleOf(page, "left"), async () => {
    await expect(ghost(page)).toHaveAttribute("data-allowed", "");
  });
  await expect(floats(page)).toHaveCount(1);
  const win = floats(page).first();
  // 浮窗里是那一章的章卡（标签页上是章名、卡上那一条写着类型「章」），不是整页正文。
  await expect(floatTab(page, two)).toBeVisible();
  await expect(win.locator("[data-float-card-bar]")).toBeVisible();
  await expect(win.locator("[data-float-page]")).toHaveCount(0);
  expect((await names(page, "left")).map((name) => name.replace(/^\d+ /, ""))).toEqual([one]);

  // 章卡拖回左组标签栏最前：左组多一个「第二章」正文标签、是当前的；浮窗没了。
  await drag(page, floatTab(page, two), await beforeChip(chips(page, "left").first()), async () => {
    await expect(mark(page, "left")).toBeVisible();
  });
  await expect(floats(page)).toHaveCount(0);
  expect((await names(page, "left")).map((name) => name.replace(/^\d+ /, ""))).toEqual([two, one]);
  await expect(chip(page, "left", chapterName(two))).toHaveAttribute("aria-selected", "true");
  await expect(group(page, "left").getByRole("heading", { level: 1 }).first()).toHaveText(two);

  // 笔记：浮窗里新建一张，拖它的标签页到标签栏上——不画竖线，松手什么都不变。
  await (await openFloatList(page)).getByRole("button", { name: /新建窗口/ }).click();
  const notes = floats(page).first();
  await notes.locator("[data-float-sidebar]").getByRole("button", { name: "新建", exact: true }).click();
  await notes.locator("[data-float-sidebar]").getByRole("menu", { name: "新建", exact: true }).getByRole("menuitem", { name: "新建笔记" }).click();
  await notes.getByRole("textbox", { name: "浮窗 · 笔记 · 正文" }).fill("拖不进去的便签");
  const leftBefore = await names(page, "left");
  await drag(page, floatTab(page, "拖不进去的便签"), await afterLast(page, "left"), async () => {
    await expect(mark(page, "left")).toHaveCount(0);
  });
  expect(await names(page, "left")).toEqual(leftBefore);
  await expect(floatTab(page, "拖不进去的便签")).toBeVisible();
  await notes.getByRole("button", { name: "关闭窗口", exact: true }).click();
  await expect(floats(page)).toHaveCount(0);

  // 设置：拖到中间时虚线框是「不行」那一档、写着为什么；松手标签还在、不出浮窗。
  await railItem(page, "设置").click();
  await expect(chip(page, "left", "设置")).toHaveAttribute("aria-selected", "true");
  await drag(page, chip(page, "left", "设置"), await middleOf(page, "left"), async () => {
    await expect(ghost(page)).toBeVisible();
    await expect(ghost(page)).not.toHaveAttribute("data-allowed", "");
    await expect(ghost(page)).toContainText("「设置」不能放进浮窗");
  });
  await expect(floats(page)).toHaveCount(0);
  await expect(chip(page, "left", "设置")).toHaveAttribute("aria-selected", "true");
});

test("拖的过程中不丢东西：协作标签跨组、进浮窗、回来，没发出去的字都在；正文标签跨组，光标还在原处", async ({ page, world }) => {
  test.setTimeout(150_000);
  const work = await readWork(world);
  const [one] = work.chapters.map((chapter) => chapter.title);
  await page.goto("/");
  const composer = (scope: Locator) => scope.locator("[data-composer-box] textarea").first();
  await composer(group(page, "right")).fill("还没发出去的一句");

  await drag(page, chip(page, "right", "协作"), await afterLast(page, "left"));
  await expect(chip(page, "left", "协作")).toHaveAttribute("aria-selected", "true");
  await expect(composer(group(page, "left"))).toHaveValue("还没发出去的一句");

  await drag(page, chip(page, "left", "协作"), await middleOf(page, "left"));
  await expect(floats(page)).toHaveCount(1);
  await expect(composer(floats(page).first())).toHaveValue("还没发出去的一句");

  await drag(page, floatTab(page, "协作"), await afterLast(page, "right"));
  await expect(floats(page)).toHaveCount(0);
  await expect(composer(group(page, "right"))).toHaveValue("还没发出去的一句");

  // 正文：光标放在第一章正文第一段第 6 个字后面，标签拖到右组——右组那一页挂上，光标还在那一处（焦点也跟过去）。
  const editor = group(page, "left").getByRole("textbox", { name: "章节正文" });
  await editor.click({ position: { x: 30, y: 12 } });
  await editor.evaluate((node) => {
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text !== null; text = walker.nextNode()) {
      if ((text.textContent ?? "").length < 12) continue;
      window.getSelection()!.collapse(text, 6);
      return;
    }
  });
  await page.keyboard.press("ArrowRight");
  const caretBefore = await page.evaluate(() => {
    const selection = window.getSelection()!;
    return { text: selection.anchorNode?.textContent ?? "", offset: selection.anchorOffset };
  });
  await drag(page, chip(page, "left", chapterName(one)), await beforeChip(chips(page, "right").first()));
  await expect(chip(page, "right", chapterName(one))).toHaveAttribute("aria-selected", "true");
  const moved = group(page, "right").getByRole("textbox", { name: "章节正文" });
  await expect(moved).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const selection = window.getSelection()!;
        const editor = document.querySelector('[data-tab-group="right"] [aria-label="章节正文"]');
        return { inside: editor !== null && selection.anchorNode !== null && editor.contains(selection.anchorNode), text: selection.anchorNode?.textContent ?? "", offset: selection.anchorOffset };
      }),
    )
    .toEqual({ inside: true, ...caretBefore });
});

test("点在浮窗那一页里，会话跟它走：浮窗里的设定卡页点一张卡、再点一张，浮窗那个标签就地换过去，组里不另开；列表栏照旧是章树", async ({ page, world }) => {
  test.setTimeout(120_000);
  const work = await readWork(world);
  const [first, second] = work.concepts;
  await page.goto("/");
  /*
    设定卡那一页「分类」那一段是整页（还没落到哪一张卡上，标签叫「设定卡」）。~~图标栏点进来落在第一张卡上，那个标签先关掉（不然「卡片」那一段回到它就是切过去）~~——
    作者 11-20 起图标栏点了新开的是列表页（同标签栏 [+]，单子 order-rail-hover 第 4 条），标签本来就叫「设定卡」，没有落到第一张卡上的那一个。
  */
  await railItem(page, "设定卡").click();
  await expect(chip(page, "left", "设定卡")).toHaveAttribute("aria-selected", "true");
  await listColumn(page).getByRole("tab", { name: "分类", exact: true }).click();
  await expect(chip(page, "left", "设定卡")).toHaveAttribute("aria-selected", "true");
  await expect(chip(page, "left", first.title)).toHaveCount(0);
  await drag(page, chip(page, "left", "设定卡"), await middleOf(page, "left"));
  const win = floats(page).first();
  await expect(win.locator('[data-float-page-kind="setting"]')).toBeVisible();

  // 刚拖出来，刚操作的是浮窗那一页。点左边列表栏里第 2 章：列表栏跟的是左组（作者定的「点在浮窗里时左边列表栏不跟」），这一下开在左组，浮窗那一页不动。
  const two = work.chapters[1].title;
  await listColumn(page)
    .getByRole("button", { name: new RegExp(`^(▼ |▶ |· )?\\d+ ${two}( |$)`) })
    .first()
    .click();
  await expect(chip(page, "left", chapterName(two))).toHaveAttribute("aria-selected", "true");
  await expect(floatTab(page, "设定卡")).toBeVisible();
  await expect(win.locator('[data-float-page-kind="setting"]')).toBeVisible();
  await expect(railItem(page, "正文")).toHaveAttribute("aria-current", "page");
  const before = await names(page, "left");

  /*
    刚操作的是左组了。点浮窗里那一栏，切回「卡片」、点第一张卡：会话换到浮窗那一页，浮窗那个标签就地变成它（不是开到左组去）。~~切回「卡片」就落在第一张卡上~~：那是图标栏点进来时
    落过第一张卡、会话记着它；作者 11-20 起图标栏点「设定卡」新开的是列表页（单子 order-rail-hover 第 4 条），没落到过哪一张卡上，切回「卡片」浮窗那个标签还叫「设定卡」。
  */
  await win.locator("[data-float-page-list]").getByRole("tab", { name: "卡片", exact: true }).click();
  await win.locator(`[data-float-page-list] [data-setting-row="${first.id}"]`).click();
  await expect(floatTab(page, first.title)).toBeVisible();
  await win.locator(`[data-float-page-list] [data-setting-row="${second.id}"]`).click();
  await expect(floatTab(page, second.title)).toBeVisible();
  await expect(floatTab(page, first.title)).toHaveCount(0);
  // 浮窗那一页的主体画的就是这一张（它读的是会话那一份，不是拖出来那一刻的快照）：名字那一格写着它。
  await expect
    .poll(() =>
      win.locator("[data-float-page]").evaluate((root, title) => {
        const list = root.querySelector("[data-float-page-list]");
        const outside = (node: Element) => list === null || !list.contains(node);
        const fields = [...root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")].filter(outside).map((one) => one.value);
        const texts = [...root.querySelectorAll<HTMLElement>("h1, h2, h3, [contenteditable]")].filter(outside).map((one) => (one.textContent ?? "").trim());
        return [...fields, ...texts].includes(title);
      }, second.title),
    )
    .toBe(true);
  expect(await names(page, "left")).toEqual(before);
  expect(await names(page, "right")).toEqual(["协作"]);
  // 左组那一页还是第 2 章（浮窗里点的那几下没落到它身上）。
  await expect(chip(page, "left", chapterName(two))).toHaveAttribute("aria-selected", "true");
  await expect(group(page, "left").getByRole("heading", { level: 1 }).first()).toContainText(two);
  await expect(listColumn(page).getByText("作品结构", { exact: true })).toBeVisible();
  await expect(listColumn(page).locator("[data-world-list]")).toHaveCount(0);

  // 点回左组（浮窗摆在左组正中、盖着正文，点它的标签）：会话摆回正文那一章，图标栏「正文」那一颗亮着。
  await expect(railItem(page, "设定卡")).toHaveAttribute("aria-current", "page");
  await chips(page, "left").first().click();
  await expect(railItem(page, "正文")).toHaveAttribute("aria-current", "page");
});

test("大纲在浮窗里时从章树点 ↗：会话换到浮窗那一页，落在那一章的章纲上、光标在那一格；组里不另开大纲", async ({ page, world }) => {
  test.setTimeout(120_000);
  const work = await readWork(world);
  const three = work.chapters[2].title;
  await page.goto("/");
  await railItem(page, "大纲").click();
  await expect(chip(page, "left", "大纲")).toHaveAttribute("aria-selected", "true");
  await drag(page, chip(page, "left", "大纲"), await middleOf(page, "left"));
  const win = floats(page).first();
  await expect(win.locator('[data-float-page-kind="volumes"]')).toBeVisible();
  // 点回左组（正文那一章）：刚操作的是左组，列表栏是章树。
  await chips(page, "left").first().click();
  await expect(railItem(page, "正文")).toHaveAttribute("aria-current", "page");
  const before = await names(page, "left");

  // 章树上第 3 章那颗 ↗（指到那一行才实）：大纲那一页在浮窗里，不另开；浮窗那一页滚到第 3 章的章纲、光标进那一格（跳转那一号只给会话跟着的那一页）。
  const row = listColumn(page).getByRole("button", { name: new RegExp(`^(▼ |▶ |· )?\\d+ ${three}( |$)`) }).first();
  await row.hover();
  await listColumn(page).getByRole("button", { name: new RegExp(`^去故事计划改「.*${three}」的章纲$`) }).click();
  await expect(win.getByRole("textbox", { name: new RegExp(`^章纲 · .*${three}$`) })).toBeFocused();
  expect(await names(page, "left")).toEqual(before);
  await expect(floats(page)).toHaveCount(1);
  await expect(railItem(page, "大纲")).toHaveAttribute("aria-current", "page");
});

test("浮窗里的协作：主页拖进浮窗、在浮窗里点一条对话，浮窗那个标签就地变成它、提议条在浮窗里照画（它是正在审阅的那一条）；最小化再点开还在", async ({ page, world }) => {
  test.setTimeout(150_000);
  await proposeTextRounds(world, { threadId: "e2e-drag", chapterId: "c3", rounds: [[{ exact: "被潮气浸透一角", text: "被雨气浸透了半边" }]] });
  await page.goto("/");
  await expect(group(page, "right").locator('[data-thread-row="e2e-drag"]')).toBeVisible({ timeout: 30_000 });
  await drag(page, chip(page, "right", "协作"), await middleOf(page, "left"));
  const win = floats(page).first();
  await expect(win.locator('[data-float-page-kind="collab"]')).toBeVisible();
  await win.locator('[data-thread-row="e2e-drag"] > button').first().click();
  await expect(floatTab(page, "协作")).toHaveCount(0);
  await expect(win.locator("[data-proposal-bar] [data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 30_000 });
  expect(await names(page, "right")).toEqual([]);

  await win.getByRole("button", { name: "最小化", exact: true }).click();
  await expect(win).toBeHidden();
  // 浮窗列表（最小化以后一个看得见的协作都没有，`openFloatList` 等的探模型那一格不在：直接悬停「浮窗」开列表）。
  await railItem(page, "浮窗").hover();
  await page.locator("[data-float-list] [data-float-row-main]").first().click();
  await expect(win).toBeVisible();
  await expect(win.locator("[data-proposal-bar] [data-proposal-pending]")).toHaveText("1 条待处理");
});

test("故事线、时间轴、时序图也能整页拖成浮窗、再拖回标签栏：浮窗里那一页画得出来，来回一趟页面不报错", async ({ page }) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  for (const [label, kind] of [
    ["故事线", "tree"],
    ["时间轴", "timeline"],
    ["时序图", "chronology"],
  ] as const) {
    await railItem(page, label).click();
    await expect(chip(page, "left", label)).toHaveAttribute("aria-selected", "true");
    await drag(page, chip(page, "left", label), await middleOf(page, "left"));
    const body = floats(page).locator(`[data-float-page-kind="${kind}"]`);
    await expect(body).toBeVisible();
    await expect(chip(page, "left", label)).toHaveCount(0);
    await expect.poll(async () => (await body.innerText()).trim().length, { message: `${label}：浮窗里那一页是空的` }).toBeGreaterThan(0);
    // 拖回左组标签栏：变回标签、是那一组当前那个，浮窗没了。
    await drag(page, floatTab(page, label), await afterLast(page, "left"));
    await expect(chip(page, "left", label)).toHaveAttribute("aria-selected", "true");
    await expect(floats(page)).toHaveCount(0);
  }
  expect(errors).toEqual([]);
});
