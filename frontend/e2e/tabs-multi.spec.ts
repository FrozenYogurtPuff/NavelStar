import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/*
  同一个页面多开 + 点到已开着的直接切过去 + 标签栏 [+]（作者 11-19，单子 order-1119-layout-text D：「允许同一个页面多开，取消之前的移动策略等」「标签页栏添加 [+] 按钮……」；
  点到已开着的那一段作者 11-21 改成直接切过去，单子 order-copies-active「补 2」）。真浏览器、真后端、样书。

  - 同一章左右各一份：两边都能编辑，左边打字右边当场看到、右边打字左边当场看到，不报冲突；撤销共用一摞（在哪一份里撤都是撤这一章最近那一下）；刷新后两份都在、字都在。
  - 章树点一章、它已经开着（同一侧两个、另一侧一个）：不弹小列表，直接切到最近用过的那一份、不挪、标签数不变。~~贴着点的那一行弹小列表……× 关那一个、键盘 ↑ / ↓、Delete、回车、
    Esc~~（作者 11-21 拆了那张，行、×、键盘留在图标栏悬停那张）。
  - 本章历史已经开着：再点那一颗也直接切过去，点完当场就切好（React 后面的调度任务拖慢 150ms 也一样）。~~也弹；点那一行切过去~~。
  - [+]：下拉按图标栏的分段、段间分隔线，在窗口里（右组那一颗靠窗口右边也不出去）；点一项在这一组新开那一页。
  截图在 `.tmp/tabs-multi/`（交活时拷进 worker-out）。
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
const SHOTS = resolve(HERE, "../../.tmp/tabs-multi");

type Side = "left" | "right";
const group = (page: Page, side: Side): Locator => page.locator(`[data-tab-group="${side}"]`);
const names = (page: Page, side: Side) =>
  group(page, side)
    .locator('[data-tab-id]:not([role="menuitem"])')
    .evaluateAll((all) => all.map((one) => one.getAttribute("aria-label") ?? ""));
const activeTab = (page: Page, side: Side): Locator => group(page, side).locator('[role="tab"][aria-selected="true"]');
const listColumn = (page: Page): Locator => page.locator("[data-list-column]");
const editorIn = (page: Page, side: Side): Locator => group(page, side).getByRole("textbox", { name: "章节正文" });
const saveStatus = (page: Page): Locator => page.locator("[data-book-title-row]").getByText(/^(已保存|保存中|未保存)$/);

async function chapterText(world: World, id: string): Promise<string> {
  const answer = await fetch(`${world.backendBase}/work`);
  expect(answer.ok).toBe(true);
  const work = (await answer.json()) as { chapters: { id: string; text: string }[] };
  return work.chapters.find((chapter) => chapter.id === id)?.text ?? "";
}

async function shoot(target: Page | Locator, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** [+] 那个下拉里点一项（在那一组新开那一页）。 */
async function newTab(page: Page, side: Side, item: string): Promise<void> {
  await page.locator(`[data-tab-new="${side}"]`).click();
  await page.locator(`[data-tab-new-menu="${side}"]`).getByRole("menuitem", { name: item, exact: true }).click();
}

/** 光标放到这一份正文最后、打一串字。 */
async function typeAtEnd(page: Page, side: Side, text: string): Promise<void> {
  await editorIn(page, side).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(text);
}

test("同一章左右各一份：两边都能编辑、一边打字另一边当场跟着变、不报冲突；撤销共用一摞；刷新后两份都在、字都在", async ({ page, world }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await expect.poll(() => names(page, "left")).toEqual(["1 入司"]);
  // 右组 [+]「正文」：右组眼前是协作，开最近看过的那一章（第 1 章）。
  await newTab(page, "right", "正文");
  await expect.poll(() => names(page, "right")).toEqual(["协作", "1 入司"]);
  await expect(editorIn(page, "left")).toBeVisible();
  await expect(editorIn(page, "right")).toBeVisible();

  const LEFT = "【左边打的一句】";
  const RIGHT = "【右边打的一句】";
  await typeAtEnd(page, "left", LEFT);
  // 先认打进去了、落在末尾（点进另一组那一下没丢字、光标没被另一份清掉）；再认另一份当场跟着变。
  await expect(editorIn(page, "left")).toContainText(`没有月亮。${LEFT}`);
  await expect(editorIn(page, "right")).toContainText(LEFT);
  // 停一下再打（撤销按停顿分格）。
  await page.waitForTimeout(900);
  await typeAtEnd(page, "right", RIGHT);
  await expect(editorIn(page, "left")).toContainText(RIGHT);
  await expect(editorIn(page, "left")).toContainText(LEFT);
  await expect(page.getByText(/冲突/)).toHaveCount(0);
  await expect(saveStatus(page)).toHaveText("已保存", { timeout: 15_000 });
  await expect.poll(() => chapterText(world, "c1")).toContain(RIGHT);
  await shoot(page, "3-同一章左右各一份.png");

  // 撤销共用一摞：在左边撤，撤的是这一章最近那一下（右边打的那一句），两边一起没了；再在右边撤，接着往回撤（左边那一句）。重做两下回来。
  await editorIn(page, "left").click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editorIn(page, "left")).not.toContainText(RIGHT);
  await expect(editorIn(page, "right")).not.toContainText(RIGHT);
  await expect(editorIn(page, "right")).toContainText(LEFT);
  await editorIn(page, "right").click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editorIn(page, "right")).not.toContainText(LEFT);
  await expect(editorIn(page, "left")).not.toContainText(LEFT);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(editorIn(page, "left")).toContainText(RIGHT);
  await expect(editorIn(page, "right")).toContainText(LEFT);
  await expect(saveStatus(page)).toHaveText("已保存", { timeout: 15_000 });
  await expect.poll(() => chapterText(world, "c1")).toContain(`${LEFT}`);

  // 刷新：两份都在，字都在。
  await page.reload();
  await expect.poll(() => names(page, "left")).toEqual(["1 入司"]);
  await expect.poll(() => names(page, "right")).toEqual(["协作", "1 入司"]);
  await expect(editorIn(page, "left")).toContainText(LEFT);
  await expect(editorIn(page, "left")).toContainText(RIGHT);
  await expect(editorIn(page, "right")).toContainText(LEFT);
  await expect(editorIn(page, "right")).toContainText(RIGHT);
  const saved = await chapterText(world, "c1");
  expect(saved).toContain(LEFT);
  expect(saved).toContain(RIGHT);
});

/*
  ~~章树点一章、它已经开着：贴着那一行弹小列表（开着的每一个 +「新建页面」）；× 关那一个、列表不收；↑ / ↓、Delete、回车切过去；Esc / 点外面收起~~——作者 11-21「已经打开过的页面
  再点击的时候，应该直接切换到那个页面最前；否则新建页面。现在竟然是弹出一个tooltip让选择……点击侧边栏不应该出现」（单子 order-copies-active「补 2」）：不弹，直接切到最近用过的
  那一份、不挪、不另开。那张列表的行、×、键盘留在图标栏悬停那张（`rail-hover.spec.ts`）。
*/
test("章树点一章、它已经开着（左边两个、右边一个）：不弹小列表，直接切到最近用过的那一份、不挪、标签数不变", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await listColumn(page).getByText("青绫纸", { exact: true }).click();
  await expect(activeTab(page, "left")).toHaveAccessibleName("3 青绫纸");
  // 左组再开一份第 3 章（[+]「正文」开这一组正在看的那一章），右组也开一份（右组眼前是协作：最近看过的那一章）。
  await newTab(page, "left", "正文");
  await newTab(page, "right", "正文");
  await expect.poll(() => names(page, "left")).toEqual(["1 入司", "3 青绫纸", "3 青绫纸"]);
  await expect.poll(() => names(page, "right")).toEqual(["协作", "3 青绫纸"]);
  const leftIds = await group(page, "left").locator('[role="tab"]').evaluateAll((all) => all.map((one) => one.getAttribute("data-tab-id")));
  const rightIds = await group(page, "right").locator('[role="tab"]').evaluateAll((all) => all.map((one) => one.getAttribute("data-tab-id")));

  // 回到第 1 章，再点章树里的「青绫纸」：最近用过的那一份是右组那一个（刚在那里开的）——切过去，不弹、不挪、不另开。
  await page.getByRole("tab", { name: "1 入司", exact: true }).click();
  await listColumn(page).getByText("青绫纸", { exact: true }).click();
  // 切过去 = 右组成了刚操作的那一组、当前是那一份（右组本来就停在它上面，光看当前那个不够）；左组照旧停在第 1 章、没被切走。
  await expect(page.locator('[data-tab-group="right"][data-tab-focused]')).toHaveCount(1);
  await expect(activeTab(page, "right")).toHaveAttribute("data-tab-id", rightIds[1]!);
  await expect(page.locator("[data-open-copy]"), "点到已经开着的不该弹出开着的那几行").toHaveCount(0);
  await expect.poll(() => names(page, "left")).toEqual(["1 入司", "3 青绫纸", "3 青绫纸"]);
  await expect.poll(() => names(page, "right")).toEqual(["协作", "3 青绫纸"]);
  await expect(activeTab(page, "left")).toHaveAccessibleName("1 入司");

  // 点一下左组头一份第 3 章（它成了最近用过的），回到第 1 章，再点章树「青绫纸」：切到左组头一份那一个（不是左组后面那一份、也不是右组那一个）。
  await group(page, "left").locator(`[data-tab-id="${leftIds[1]}"]`).click();
  await page.getByRole("tab", { name: "1 入司", exact: true }).click();
  await listColumn(page).getByText("青绫纸", { exact: true }).click();
  await expect(activeTab(page, "left")).toHaveAttribute("data-tab-id", leftIds[1]!);
  await expect(page.locator('[data-tab-group="left"] h1')).toContainText("青绫纸");
  await expect.poll(() => names(page, "left")).toEqual(["1 入司", "3 青绫纸", "3 青绫纸"]);
  await expect.poll(() => names(page, "right")).toEqual(["协作", "3 青绫纸"]);
  await expect(page.locator("[data-open-copy]"), "点到已经开着的不该弹出开着的那几行").toHaveCount(0);
});

test("本章历史已经开着：再点那一颗不弹小列表，直接切过去、不再开一份", async ({ page }) => {
  await page.goto("/");
  const history = page.getByRole("button", { name: "本章历史", exact: true });
  await history.click();
  await expect(activeTab(page, "left")).toHaveAccessibleName("历史 · 1 入司");
  await page.getByRole("tab", { name: "1 入司", exact: true }).click();
  await history.click();
  await expect(activeTab(page, "left")).toHaveAccessibleName("历史 · 1 入司");
  await expect(page.locator("[data-open-copy]"), "点到已经开着的不该弹出开着的那几行").toHaveCount(0);
  await expect.poll(() => names(page, "left")).toEqual(["1 入司", "历史 · 1 入司"]);
});

/*
  本章历史 / 此卡历史走的是「记一笔请求，标签那一层收到再办」（`itemHistoryRequest.ts` → `TabsProvider`）：收到那一下在 layout effect 里（~~`useEffect`~~），点那一下里就切好，
  同章树、清单那几处入口。~~小列表那一遍画排到 React 下一个调度任务，机器忙时测试点完当场找不到——RAILCENTER 整门槛 history-take-back 第二回拿回红过一次~~：小列表作者 11-21
  拆了（单子 order-copies-active「补 2」），切过去这一下照样要在点的那一下里。这里把 React 的调度任务（`MessagePort` 发的那一声）拖慢 150ms，把那一道缝撑开：点完当场就切好了。
*/
test("本章历史已经开着：点那一下里就切过去——React 后面的调度任务拖慢 150ms，点完当场照样是它", async ({ page }) => {
  await page.goto("/");
  const history = page.getByRole("button", { name: "本章历史", exact: true });
  await history.click();
  await expect(activeTab(page, "left")).toHaveAccessibleName("历史 · 1 入司");
  await page.getByRole("tab", { name: "1 入司", exact: true }).click();
  await expect(activeTab(page, "left")).toHaveAccessibleName("1 入司");
  await expect(history).toBeVisible();
  await page.evaluate(() => {
    const send = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (this: MessagePort, ...args: unknown[]) {
      window.setTimeout(() => (send as (...rest: unknown[]) => void).apply(this, args), 150);
    } as typeof send;
  });
  await history.click();
  // 不等：点完当场就要是它（`toHaveAccessibleName` 会重试，等到了也算过——这里只认当场那一下）。
  expect(await activeTab(page, "left").getAttribute("aria-label"), "点完当场没切过去").toBe("历史 · 1 入司");
});

test("[+]：下拉按图标栏的分段、段间分隔线，在窗口里；点一项在这一组新开那一页（开着也照开）", async ({ page }) => {
  await page.goto("/");
  await page.locator('[data-tab-new="left"]').click();
  const menu = page.locator('[data-tab-new-menu="left"]');
  await expect(menu).toBeVisible();
  const sections = await menu
    .locator("[data-tab-new-section]")
    .evaluateAll((all) => all.map((one) => [...one.querySelectorAll('[role="menuitem"]')].map((item) => item.textContent ?? "")));
  expect(sections).toEqual([["正文"], ["故事线", "大纲", "时间轴", "时序图"], ["设定卡", "参考资料"], ["协作"], ["历史", "设置"]]);
  await expect(menu.locator('[role="separator"]')).toHaveCount(4);
  await shoot(page, "1-加号下拉.png");
  await menu.getByRole("menuitem", { name: "故事线", exact: true }).click();
  await expect(activeTab(page, "left")).toHaveAccessibleName("故事线");
  await expect(railItem(page, "故事线")).toHaveAttribute("aria-current", "page");
  // 右组那一颗靠窗口右边：下拉照样在窗口里。
  await page.locator('[data-tab-new="right"]').click();
  const right = page.locator('[data-tab-new-menu="right"]');
  const box = (await right.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(1440);
  expect(box.y + box.height).toBeLessThanOrEqual(900);
  await right.getByRole("menuitem", { name: "大纲", exact: true }).click();
  await expect.poll(() => names(page, "right")).toEqual(["协作", "大纲"]);
  // 故事线再开一份：开着也照开。
  await newTab(page, "left", "故事线");
  await expect.poll(() => names(page, "left")).toEqual(["1 入司", "故事线", "故事线"]);
  // Esc 收起。
  await page.locator('[data-tab-new="left"]').click();
  await page.keyboard.press("Escape");
  await expect(page.locator('[data-tab-new-menu="left"]')).toHaveCount(0);
});
