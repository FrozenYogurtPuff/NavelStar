import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { clickRailPage, rail, railItem, sidebarToggle } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 标签页第一期（作者 11-15 批，单子 order-tabs 第 1–4 节；判据是第 8 节「第一期」那几条）。真后端、样书，不读 ./data。截图另由探针拍
 * （`worker-out/tabs-fe/shots/`）。新书默认那一条在 `tabs-default.spec.ts`；每本书各记一份（换一本书再换回来）在 vitest `tabs/TabsWorkbench.test.tsx`
 * （这一套世界里只有一本书）；EXP-BATCH28 那个例子（第 3 章滚到中间 → 本章历史 → 回正文）在 `history-settings-pages.spec.ts`。
 *
 * - 眼前这一章点两次一个标签；在另一组开着的章，从这一组打开先弹小列表（作者 11-19 多开，~~同一个页面只有一份、挪过来~~；多开那一整套在 `tabs-multi.spec.ts`）。
 * - 两个正文标签各记各的滚动位置和光标。
 * - 图标栏开在刚操作的那一组、亮的那一颗对；操作协作时开在另一组。
 * - 开 20 个标签：变窄、放不下的挪进「⌄ N」（~~横滚~~，作者 11-22，单子 order-tab-overflow；那一套细的在 `tabs-overflow.spec.ts`）、「⌄」、右键三项、中键关。
 * - 两边各最小化一次。
 * - 侧栏收起 / 展开并记住；列表栏跟随（左组、右组、操作协作时 / 另一组最小化时空着）。
 * - 互换按钮常驻；宽度记住；按住互换钮拖也是拖线；键盘回车互换。
 * - 1440×900、1280×800：每种页面放在左组、右组都不糊。
 * - 重开恢复（刷新、关掉浏览器再开）；书里删掉的章重开时跳过。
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
type Work = { chapters: { id: string; title: string }[]; concepts: { id: string }[]; materials: { id: string }[] };

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const answer = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(answer.ok, `${method} ${route} → ${answer.status}`).toBe(true);
  return answer.json();
}

const readWork = async (world: World) => (await api(world, "GET", "/work")) as Work;
const group = (page: Page, side: Side): Locator => page.locator(`[data-tab-group="${side}"]`);
/** 一组里的标签（展开着是标签栏里那一排，最小化着是竖条里那一列），按先后，写的是全名（`aria-label`）。 */
const names = (page: Page, side: Side) =>
  group(page, side)
    .locator('[data-tab-id]:not([role="menuitem"])')
    .evaluateAll((all) => all.map((one) => one.getAttribute("aria-label") ?? ""));
const activeTab = (page: Page, side: Side): Locator => group(page, side).locator('[role="tab"][aria-selected="true"]');
const tab = (page: Page, name: string): Locator => page.getByRole("tab", { name, exact: true });
const listColumn = (page: Page): Locator => page.locator("[data-list-column]");
const swapButton = (page: Page): Locator => page.locator("[data-tab-swap]");
const width = async (page: Page, side: Side) => (await group(page, side).boundingBox())?.width ?? 0;
const scroller = (page: Page): Locator =>
  page.getByRole("textbox", { name: "章节正文" }).locator("xpath=ancestor::div[contains(@class,'overflow-y-auto')][1]");

async function openChapter(page: Page, title: string) {
  await listColumn(page).getByText(title, { exact: true }).click();
  await expect(page.getByRole("tab", { name: new RegExp(`^\\d+ ${title}$`), selected: true })).toBeVisible();
}

/** 在正文里选中某一串字（程序里放选区，同作者拖选；正文听 `selectionchange` 记光标）。 */
async function selectText(page: Page, text: string) {
  await page.getByRole("textbox", { name: "章节正文" }).evaluate((editor, wanted) => {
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
    throw new Error(`正文里没有「${wanted}」`);
  }, text);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toBe(text);
  await page.waitForTimeout(150);
}

/** 拖一条线（或一颗按住能拖的按钮）横着挪 `dx`。 */
async function dragBy(page: Page, target: Locator, dx: number) {
  const box = await target.boundingBox();
  if (box === null) throw new Error("量不到");
  const x = box.x + box.width / 2;
  const y = box.y + Math.min(box.height / 2, 300);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y, { steps: 6 });
  await page.mouse.up();
}

const LONG = (tag: string) => Array.from({ length: 48 }, (_, at) => `第${at + 1}段：${tag}夜雨把青绫纸的边角泡软了，沈砚把它摊在灯下一寸一寸地看。`).join("\n");

test("眼前这一章点两次只有一个标签（章号 + 章名）；在另一组开着的章，从这一组打开直接切过去（不挪、不弹小列表、这一组不另开）（作者 11-19 多开、11-21「补 2」；~~先弹小列表~~、~~挪过来~~）", async ({ page }) => {
  await page.goto("/");
  await expect.poll(() => names(page, "left")).toEqual(["1 入司"]);
  await expect.poll(() => names(page, "right")).toEqual(["协作"]);
  await openChapter(page, "青绫纸");
  await openChapter(page, "青绫纸");
  await expect.poll(() => names(page, "left")).toEqual(["1 入司", "3 青绫纸"]);
  await expect(page.locator("[data-open-copy]"), "点到已经开着的不该弹出开着的那几行").toHaveCount(0);
  // 互换：两组整组对换，刚操作的那一组跟着内容走（右组）。
  await swapButton(page).click();
  await expect.poll(() => names(page, "left")).toEqual(["协作"]);
  await expect.poll(() => names(page, "right")).toEqual(["1 入司", "3 青绫纸"]);
  /*
    左组的协作关掉 → 空状态 → 「打开正文」开的是此刻那一章（第 3 章），它在右组开着：直接切到右组那一个（不挪），左组照旧空着。~~贴着那颗按钮弹小列表：点那一行切过去，
    「新建页面」在这一组开第二份~~——作者 11-21「已经打开过的页面再点击的时候，应该直接切换到那个页面最前」（单子 order-copies-active「补 2」）。
  */
  await page.getByRole("button", { name: "关闭「协作」", exact: true }).click();
  await expect(group(page, "left").getByText("这一栏没有打开的页面。")).toBeVisible();
  const openButton = group(page, "left").getByRole("button", { name: "打开正文", exact: true });
  await openButton.click();
  await expect(page.locator("[data-open-copy]"), "点到已经开着的不该弹出开着的那几行").toHaveCount(0);
  await expect(activeTab(page, "right")).toHaveAccessibleName("3 青绫纸");
  await expect(group(page, "left").getByText("这一栏没有打开的页面。")).toBeVisible();
  await expect.poll(() => names(page, "left")).toEqual([]);
  await expect.poll(() => names(page, "right")).toEqual(["1 入司", "3 青绫纸"]);
  // 再点一次：照旧，不另开。
  await openButton.click();
  await expect.poll(() => names(page, "left")).toEqual([]);
  await expect(tab(page, "3 青绫纸")).toHaveCount(1);
});

test("两个正文标签各记各的滚动位置和光标：来回切都在", async ({ page, world }) => {
  await api(world, "PUT", "/chapters/c1/text", { text: LONG("一") });
  await api(world, "PUT", "/chapters/c3/text", { text: LONG("三") });
  await page.goto("/");
  await expect.poll(() => scroller(page).evaluate((el) => el.scrollHeight - el.clientHeight), { message: "第 1 章不够长" }).toBeGreaterThan(400);
  await selectText(page, "第12段：一");
  const first = await scroller(page).evaluate((el) => {
    el.scrollTop = 300;
    return el.scrollTop;
  });
  await page.waitForTimeout(200);

  await openChapter(page, "青绫纸");
  await expect.poll(() => scroller(page).evaluate((el) => el.scrollHeight - el.clientHeight), { message: "第 3 章不够长" }).toBeGreaterThan(400);
  await selectText(page, "第30段：三");
  const third = await scroller(page).evaluate((el) => {
    el.scrollTop = Math.round((el.scrollHeight - el.clientHeight) / 2);
    return el.scrollTop;
  });
  expect(Math.abs(third - first)).toBeGreaterThan(100);
  await page.waitForTimeout(200);

  for (const [name, top, picked] of [
    ["1 入司", first, "第12段：一"],
    ["3 青绫纸", third, "第30段：三"],
    ["1 入司", first, "第12段：一"],
  ] as const) {
    await tab(page, name).click();
    await expect(activeTab(page, "left")).toHaveAccessibleName(name);
    await expect.poll(() => scroller(page).evaluate((el) => el.scrollTop), { message: `${name}没回到原来的位置` }).toBeGreaterThan(top - 3);
    expect(Math.abs((await scroller(page).evaluate((el) => el.scrollTop)) - top)).toBeLessThanOrEqual(3);
    await expect.poll(() => page.evaluate(() => window.getSelection()?.toString()), { message: `${name}的光标没摆回来` }).toBe(picked);
  }
});

test("图标栏开在刚操作的那一组、亮的是那一组当前标签那一种；操作协作时开在另一组（不盖掉对话）", async ({ page }) => {
  await page.goto("/");
  await swapButton(page).click();
  // 左组协作、右组正文，刚操作的是右组。
  await railItem(page, "故事线").click();
  await expect.poll(() => names(page, "right")).toEqual(["1 入司", "故事线"]);
  await expect(railItem(page, "故事线")).toHaveAttribute("aria-current", "page");
  // 点左组（协作）：刚操作的换成左组，亮「协作」。
  await tab(page, "协作").click();
  await expect(railItem(page, "协作")).toHaveAttribute("aria-current", "page");
  await expect(railItem(page, "故事线")).not.toHaveAttribute("aria-current", "page");
  await railItem(page, "时间轴").click();
  await expect.poll(() => names(page, "right")).toEqual(["1 入司", "故事线", "时间轴"]);
  await expect.poll(() => names(page, "left")).toEqual(["协作"]);
  await expect(railItem(page, "时间轴")).toHaveAttribute("aria-current", "page");
  // 浮窗、更多永远不亮。
  await expect(railItem(page, "浮窗")).not.toHaveAttribute("aria-current", "page");
  await expect(railItem(page, "更多")).not.toHaveAttribute("aria-current", "page");
});

test("开 20 个标签：变窄到最窄、放不下的挪进「⌄ N」（不横滚）、当前那个在栏里；「⌄」列出全部、点了切过去；右键「关闭 / 关闭其他 / 关闭右侧」；中键关", async ({ page, world }) => {
  test.setTimeout(180_000);
  const work = await readWork(world);
  await page.goto("/");
  for (const chapter of work.chapters) await openChapter(page, chapter.title);
  for (const label of ["故事线", "大纲", "时间轴", "时序图", "设定卡"] as const) await railItem(page, label).click();
  for (const concept of work.concepts.slice(1, 4)) await page.locator(`[data-world-list] [data-setting-row="${concept.id}"]`).click();
  await railItem(page, "参考资料").click();
  for (const material of work.materials.slice(1, 3)) await page.locator(`[data-world-list] [data-material-row="${material.id}"]`).click();
  await railItem(page, "历史").click();
  await railItem(page, "设置").click();
  /*
    图标栏点「设定卡」「参考资料」没开着时新开的是列表页（同标签栏 [+]，作者 11-20 起），清单里点头一张卡 / 头一份是那个标签就地落上去、不另开，比原来少两个；整书视图用标签栏 [+]
    再开两份补上（~~图标栏再点两下~~：作者 11-21 起开着就切过去、不新开，单子 order-copies-active「补」）。
  */
  for (const label of ["故事线", "大纲"] as const) {
    await page.locator('[data-tab-new="left"]').click();
    await page.locator('[data-tab-new-menu="left"]').getByRole("menuitem", { name: label, exact: true }).click();
  }
  const chips = group(page, "left").getByRole("tab");
  // 栏里画着的 + 「⌄」上写着没画的 = 开着的全部（~~栏里一个个数，横着滚~~：作者 11-22 起放不下的不画、挪进「⌄ N」）。
  const hidden = Number(await group(page, "left").locator("[data-tab-list]").getAttribute("data-tab-hidden-count"));
  const count = (await chips.count()) + hidden;
  expect(count).toBeGreaterThanOrEqual(20);
  expect(hidden).toBeGreaterThan(0);
  await expect(group(page, "left").locator("[data-tab-list]")).toHaveText(String(hidden));

  const list = group(page, "left").getByRole("tablist");
  const widths = await chips.evaluateAll((all) => all.map((one) => one.getBoundingClientRect().width));
  /*
    缩到了最窄（100，~~112~~）：栏里画着的都不比 100 窄、有缩到 100 的；没画的挪走以后栏里还剩一点空，名字长的可以不缩到底（11-23 量过栏里一个 111）。
    不横着溢出（~~`scrollWidth > clientWidth + 10`，横着滚~~）。
  */
  expect(Math.min(...widths), `标签宽：${widths.join(" / ")}`).toBeGreaterThanOrEqual(99.5);
  expect(widths.some((one) => one < 100.5), `标签宽：${widths.join(" / ")}`).toBe(true);
  expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const activeInView = () =>
    list.evaluate((el) => {
      const chip = el.querySelector('[aria-selected="true"]')!.getBoundingClientRect();
      const frame = el.getBoundingClientRect();
      return chip.left >= frame.left - 0.5 && chip.right <= frame.right + 0.5;
    });
  expect(await activeInView()).toBe(true);

  await group(page, "left").getByRole("button", { name: "列出这一栏全部标签" }).click();
  const all = page.getByRole("menu", { name: "这一栏全部标签" });
  await expect(all.getByRole("menuitem")).toHaveCount(count);
  await all.getByRole("menuitem").filter({ hasText: "青绫纸" }).click();
  await expect(activeTab(page, "left")).toHaveAccessibleName("3 青绫纸");
  await expect.poll(activeInView).toBe(true);

  const menu = page.getByRole("menu", { name: "标签菜单" });
  await tab(page, "3 青绫纸").click({ button: "right" });
  await expect(menu.getByRole("menuitem")).toHaveText(["关闭", "关闭其他", "关闭右侧"]);
  await menu.getByRole("menuitem", { name: "关闭右侧", exact: true }).click();
  await expect.poll(() => names(page, "left")).toEqual(["1 入司", "2 名册", "3 青绫纸"]);
  await tab(page, "2 名册").click({ button: "middle" });
  await expect.poll(() => names(page, "left")).toEqual(["1 入司", "3 青绫纸"]);
  await tab(page, "3 青绫纸").click({ button: "right" });
  await menu.getByRole("menuitem", { name: "关闭其他", exact: true }).click();
  await expect.poll(() => names(page, "left")).toEqual(["3 青绫纸"]);
  await tab(page, "3 青绫纸").click({ button: "right" });
  await menu.getByRole("menuitem", { name: "关闭", exact: true }).click();
  await expect.poll(() => names(page, "left")).toEqual([]);
  await expect(group(page, "left").getByText("这一栏没有打开的页面。")).toBeVisible();
});

test("两边各最小化一次：竖条里是「图标 + 首字」（正文是章号）、当前那个高亮；另一组那颗按不了；点还原 / 点竖条里某个标签都回原样", async ({ page }) => {
  await page.goto("/");
  await openChapter(page, "青绫纸");
  await railItem(page, "故事线").click();
  await expect.poll(() => names(page, "left")).toEqual(["1 入司", "3 青绫纸", "故事线"]);

  await page.getByRole("button", { name: "最小化左边标签栏" }).click();
  const leftStrip = group(page, "left");
  await expect(leftStrip).toHaveAttribute("data-tab-minimized", "");
  expect(await width(page, "left")).toBeLessThanOrEqual(45);
  await expect(leftStrip.locator("[data-tab-id] > span.tabular-nums")).toHaveText(["1", "3", "故"]);
  await expect(leftStrip.locator('[data-tab-id][aria-current="true"]')).toHaveAccessibleName("故事线");
  await expect(page.getByRole("button", { name: "最小化右边标签栏" })).toBeDisabled();
  expect(await width(page, "right")).toBeGreaterThan(900);
  await page.getByRole("button", { name: "还原左边标签栏" }).click();
  await expect.poll(() => names(page, "left")).toEqual(["1 入司", "3 青绫纸", "故事线"]);
  await expect(activeTab(page, "left")).toHaveAccessibleName("故事线");
  await expect(railItem(page, "故事线")).toHaveAttribute("aria-current", "page");

  await page.getByRole("button", { name: "最小化左边标签栏" }).click();
  await leftStrip.locator('[data-tab-id][aria-label="3 青绫纸"]').click();
  await expect(activeTab(page, "left")).toHaveAccessibleName("3 青绫纸");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("青绫纸");

  await page.getByRole("button", { name: "最小化右边标签栏" }).click();
  const rightStrip = group(page, "right");
  await expect(rightStrip.locator("[data-tab-id] > span.tabular-nums")).toHaveText(["协"]);
  await expect(page.getByRole("button", { name: "最小化左边标签栏" })).toBeDisabled();
  expect(await width(page, "left")).toBeGreaterThan(900);
  await rightStrip.locator('[data-tab-id][aria-label="协作"]').click();
  await expect.poll(() => names(page, "right")).toEqual(["协作"]);
  await expect(page.getByRole("complementary", { name: "统一侧边栏" })).toBeVisible();
});

test("侧栏收起 / 展开并记住；列表栏跟刚操作的那一组：正文是章树、设定卡是卡片清单；操作协作时是另一组那一页的；另一组最小化时空着", async ({ page }) => {
  await page.goto("/");
  // 「侧栏」那一颗：~~图标栏里一颗、`aria-expanded` 认开没开~~——作者 11-20 挪到书名左边（单子 F 第 2 条）、收起后在那一条竖条最上面（作者 11-21）：开着是「收起侧栏」、收着是「展开侧栏」，同一时间只有一颗。
  await expect(sidebarToggle(page, "collapse")).toBeVisible();
  await expect(sidebarToggle(page, "expand")).toHaveCount(0);
  await expect(listColumn(page).getByText("作品结构", { exact: true })).toBeVisible();
  await sidebarToggle(page, "collapse").click();
  await expect(sidebarToggle(page, "expand")).toBeVisible();
  await expect(sidebarToggle(page, "collapse")).toHaveCount(0);
  await expect(listColumn(page)).toHaveCount(0);
  await page.waitForTimeout(800);
  await page.reload();
  await expect(sidebarToggle(page, "expand")).toBeVisible();
  await expect(sidebarToggle(page, "collapse")).toHaveCount(0);
  await expect(listColumn(page)).toHaveCount(0);
  await sidebarToggle(page, "expand").click();
  await expect(listColumn(page).getByText("作品结构", { exact: true })).toBeVisible();

  // 右组放设定卡：互换（协作到左、正文到右，刚操作的是右组），图标栏「设定卡」开在右组。
  await swapButton(page).click();
  await railItem(page, "设定卡").click();
  await expect(activeTab(page, "right")).toHaveAttribute("data-tab-kind", "setting");
  await expect(listColumn(page).locator("[data-world-list]")).toBeVisible();
  // 操作协作：列表栏是另一组（右组）当前那一页的。
  await tab(page, "协作").click();
  await expect(listColumn(page).locator("[data-world-list]")).toBeVisible();
  await tab(page, "1 入司").click();
  await expect(listColumn(page).getByText("作品结构", { exact: true })).toBeVisible();
  // 操作协作、另一组最小化：列表栏空着。
  await page.getByRole("button", { name: "最小化右边标签栏" }).click();
  await expect(railItem(page, "协作")).toHaveAttribute("aria-current", "page");
  await expect(listColumn(page).locator("[data-list-column-slot] > *")).toHaveCount(0);
});

test("互换按钮常驻（不用悬停）；拖分隔线调协作那一格的宽、重开还在；互换以后协作在左组还是那个宽、往右拖变宽；按住互换钮拖是拖线不互换；键盘回车互换、焦点不丢", async ({ page }) => {
  await page.goto("/");
  await page.mouse.move(2, 2);
  await expect(swapButton(page)).toBeVisible();
  expect(await swapButton(page).evaluate((el) => getComputedStyle(el).opacity)).toBe("1");

  const before = await width(page, "right");
  await dragBy(page, page.getByRole("separator", { name: "调整右侧栏宽度" }), -100);
  await expect.poll(() => width(page, "right")).toBeGreaterThan(before + 95);
  const wide = await width(page, "right");
  await page.waitForTimeout(800);
  await page.reload();
  await expect.poll(async () => Math.abs((await width(page, "right")) - wide)).toBeLessThanOrEqual(1);

  await swapButton(page).click();
  await expect.poll(() => names(page, "left")).toEqual(["协作"]);
  await expect.poll(async () => Math.abs((await width(page, "left")) - wide)).toBeLessThanOrEqual(1);
  await dragBy(page, page.getByRole("separator", { name: "调整右侧栏宽度" }), 50);
  await expect.poll(() => width(page, "left")).toBeGreaterThan(wide + 45);
  const wider = await width(page, "left");
  // 按住互换钮往左拖 60：拖的是线（协作那一格变窄），不互换。
  await dragBy(page, swapButton(page), -60);
  await expect.poll(() => width(page, "left")).toBeLessThan(wider - 55);
  await expect.poll(() => names(page, "left")).toEqual(["协作"]);

  await swapButton(page).focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => names(page, "right")).toEqual(["协作"]);
  await expect(swapButton(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => names(page, "left")).toEqual(["协作"]);
});

for (const [viewportWidth, viewportHeight] of [
  [1440, 900],
  [1280, 800],
] as const) {
  test(`${viewportWidth}×${viewportHeight}：每种页面放在左组、右组都不糊（「拓宽本栏宽度以完整显示」一次都不出）`, async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: viewportWidth, height: viewportHeight });
    await page.goto("/");
    const pages = ["正文", "故事线", "大纲", "时间轴", "时序图", "设定卡", "参考资料", "历史", "设置"] as const;
    const clean = async (what: string) => {
      await page.waitForTimeout(400);
      await expect(page.locator("[data-squeeze-notice]"), `${what}糊了`).toHaveCount(0);
      await expect(page.locator("[data-squeezed]"), `${what}糊了`).toHaveCount(0);
    };
    // 1280×800 放不下，历史、设置挪进了「更多」（作者 11-17，单子 order-rail-overflow）：从「更多」里点；亮的是「更多」上那个小点（图标栏里没有亮的那一颗）。
    const open = async (label: (typeof pages)[number]) => {
      if (label === "历史" || label === "设置") await clickRailPage(page, label);
      else await railItem(page, label).click();
      if ((await railItem(page, label).count()) > 0) {
        await expect(railItem(page, label)).toHaveAttribute("aria-current", "page");
      } else {
        await expect(railItem(page, "更多").locator("[data-rail-more-current]")).toBeVisible();
        await expect(rail(page).locator('[aria-current="page"]')).toHaveCount(0);
      }
    };
    for (const label of pages) {
      await open(label);
      await clean(`${label}（左组）`);
    }
    // 互换：页面都到右组、协作到左组（刚操作的跟着到右组），再一页一页切过去。
    await swapButton(page).click();
    await expect.poll(() => names(page, "left")).toEqual(["协作"]);
    for (const label of pages) {
      await open(label);
      await clean(`${label}（右组）`);
    }
  });
}

test("重开恢复：标签、先后、各组当前、左右、宽度、哪一组最小化、侧栏收没收；关掉浏览器再开也一样；书里删掉的章重开时跳过", async ({ page, world, browser }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await openChapter(page, "青绫纸");
  await openChapter(page, "火班");
  await railItem(page, "时间轴").click();
  await tab(page, "3 青绫纸").click();
  await swapButton(page).click();
  await dragBy(page, page.getByRole("separator", { name: "调整右侧栏宽度" }), 40);
  await page.getByRole("button", { name: "最小化左边标签栏" }).click();
  await sidebarToggle(page, "collapse").click();
  await page.waitForTimeout(800);

  const look = async (on: Page) => ({
    left: await names(on, "left"),
    right: await names(on, "right"),
    rightActive: await activeTab(on, "right").getAttribute("aria-label"),
    leftMinimized: await group(on, "left").getAttribute("data-tab-minimized"),
    // 收着：只有「展开侧栏」那一颗（在侧栏收起后那一条竖条最上面，左组最小化那一条里没有，作者 11-21）；~~图标栏「侧栏」`aria-expanded="false"`~~。
    sidebar: await on.locator("[data-sidebar-toggle]").getAttribute("data-sidebar-toggle"),
    heading: await on.getByRole("heading", { level: 1 }).textContent(),
  });
  const wanted = {
    left: ["协作"],
    right: ["1 入司", "3 青绫纸", "5 火班", "时间轴"],
    rightActive: "3 青绫纸",
    leftMinimized: "",
    sidebar: "expand",
    heading: "青绫纸",
  };
  expect(await look(page)).toEqual(wanted);
  await page.reload();
  await expect.poll(() => look(page)).toEqual(wanted);
  // 两组宽度：左组最小化着，看不出协作那一格多宽——还原一下量，再最小化回去。
  await page.getByRole("button", { name: "还原左边标签栏" }).click();
  const collabWidth = await width(page, "left");
  await page.getByRole("button", { name: "最小化左边标签栏" }).click();
  await page.waitForTimeout(800);

  // 关掉浏览器再开：同一台电脑上的存储，换一个新开的浏览器环境。
  const other = await browser.newContext({ storageState: await page.context().storageState(), viewport: { width: 1440, height: 900 }, baseURL: world.baseURL });
  const again = await other.newPage();
  await again.goto("/");
  await expect.poll(() => look(again)).toEqual(wanted);
  await again.getByRole("button", { name: "还原左边标签栏" }).click();
  await expect.poll(async () => Math.abs((await width(again, "left")) - collabWidth)).toBeLessThanOrEqual(1);
  await again.getByRole("button", { name: "最小化左边标签栏" }).click();
  await again.waitForTimeout(800);
  await other.close();

  // 页面关着时书里删了第 5 章：重开时那个标签跳过，别的照旧。
  const context = page.context();
  await page.close();
  await api(world, "DELETE", "/chapters/c5");
  const fresh = await context.newPage();
  await fresh.goto("/");
  await expect.poll(() => look(fresh)).toEqual({ ...wanted, right: ["1 入司", "3 青绫纸", "时间轴"] });
});
