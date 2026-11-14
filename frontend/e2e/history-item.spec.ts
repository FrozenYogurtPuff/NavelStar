import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startSampleWorld, type World } from "./lib/world";
import { historyPage, openBookHistory, railItem } from "./lib/nav";

/**
 * 每样单独拿回、按样东西查（EXP-BATCH12 单 31 第二步；单子 `orders/order-fe-history-tm.md` 第二步，合同 `contracts/history-item.json`）。真后端、样书。
 *
 * 1. 探针 A：早上存过一份（c5 有字）；之后改了 c1、删了 c5 →「早上」那一份「和当前比」里点开 c5「只恢复当前项」→ 确认框说会放回原来的位置
 *    → 拿回：c5 回来、字在；今天 c1 那一笔还在；多了一份「还原前」（拿回本身能从历史退回去）。
 * 2. 沈砚的历史：早上、中午各存一份，说明各不同 → 设定卡那一栏「此卡历史」→ 列出各份里的样子 → 从早上那一份「恢复到此版本」→ 说明回到早上那样。
 * 3. 比对里搜和筛：下午那一份相比早上删了一章（第 5 章「火班」）、改了沈砚、加了一章 → 搜「沈砚」只剩沈砚那一条；只看「删掉」只剩删掉的那一章。
 * 4. 拿回时有一笔刚打的字没存上（那一笔存档压在半路）：先等它存上才拿回，那几个字还在。
 * 5. 时间点、计划节点也从自己身上看历史：时间轴详情「此时间点历史」、节点详情抬头「此节点历史」（~~章走面板原来的「本章」那一档~~：章走正文按钮条「本章历史」）。
 *
 * 作者 11-15（单子 order-history-settings-pages）：历史是图标栏里的一页；「此…历史」落到历史页「单项」那一半、选中那一样，中间是它各个版本的卡片
 * （`[data-item-timeline]` / `[data-item-card]`；~~面板右边那一栏 `[data-item-history-view]` / `[data-item-version]`~~）。本事一样不少。
 *
 * 截图在仓库的 `.tmp/history-item/`：拿回一样的确认、一样东西的历史、搜和筛；时间点、计划节点那两个入口的位置。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/history-item");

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
test.use({ viewport: { width: 1440, height: 1000 } });

type Book = {
  chapters: { id: string; title: string; text: string }[];
  concepts: { id: string; title: string; description: string }[];
};
type Version = { id: string; label: string; source: string; createdAt: string };

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status} ${await response.clone().text()}`).toBe(true);
  return response.json();
}
const book = async (world: World): Promise<Book> => (await api(world, "GET", "/work")) as Book;
const versions = async (world: World): Promise<Version[]> => {
  const got = (await api(world, "GET", "/history")) as Version[] | { versions: Version[] };
  return Array.isArray(got) ? got : got.versions;
};
const save = (world: World, label: string) => api(world, "POST", "/history", { label });
const setText = (world: World, id: string, text: string) => api(world, "PUT", `/chapters/${id}/text`, { text });
const setDescription = (world: World, text: string) => api(world, "PUT", "/cards/concept/k1/text", { timePointId: null, text });

const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });

async function openHistory(page: Page): Promise<Locator> {
  // ~~正文按钮条 ▤「查看历史版本」开面板~~：▤ 换成「本章历史」（落到单项 · 这一章，作者 11-15）；看版本列表从图标栏「历史」进「全书」。
  const history = await openBookHistory(page);
  await expect(historyPage(page)).toBeVisible();
  return history;
}

/** 点存下的那一份。「当前」那一行不算：它底下那句会写「与「下午」相同」，按字找会先找到它。 */
async function pickVersion(history: Locator, label: string) {
  await history.locator("[data-version-id]:not([data-version-id='current'])").filter({ hasText: label }).first().click();
}

async function shoot(target: Locator, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await target.page().mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

const C5_TEXT = "南市的火是从米铺后头烧起来的。";
const TODAY = "（今天补的一句）";

/** 早上那一份：c5 有字。之后改 c1、删 c5。 */
async function morningThenDeleteC5(world: World): Promise<{ c1: string }> {
  await setText(world, "c5", C5_TEXT);
  await save(world, "早上");
  const c1 = (await book(world)).chapters.find((one) => one.id === "c1")!.text + TODAY;
  await setText(world, "c1", c1);
  await api(world, "DELETE", "/chapters/c5");
  return { c1 };
}

async function takeBackC5FromMorning(page: Page, history: Locator) {
  await pickVersion(history, "早上");
  await history.getByRole("button", { name: "和当前比", exact: true }).click();
  await history.locator('[data-change-row="chapter:c5"]').click();
  await history.locator('[data-take-back-item="chapter:c5"]').click();
  const dialog = page.getByRole("dialog", { name: "只恢复当前项" });
  await expect(dialog.locator("[data-take-back-action]")).toContainText("放回原位置");
  return dialog;
}

test("探针 A：早上那一份里「只拿回」被删的 c5 → 回来、字在；今天 c1 那一笔还在；多一份「还原前」", async ({ page, world }) => {
  const { c1 } = await morningThenDeleteC5(world);
  const before = (await versions(world)).filter((one) => one.source === "before-restore").length;
  await page.goto("/");
  const history = await openHistory(page);
  const dialog = await takeBackC5FromMorning(page, history);
  await shoot(dialog, "1-take-back-confirm.png");
  await dialog.locator("[data-take-back-run]").click();
  await expect(dialog).toHaveCount(0);
  await expect(history.getByRole("status").first()).toContainText("已恢复");
  const now = await book(world);
  expect(now.chapters.find((one) => one.id === "c5")?.text).toBe(C5_TEXT);
  expect(now.chapters.find((one) => one.id === "c1")?.text).toBe(c1);
  expect((await versions(world)).filter((one) => one.source === "before-restore").length).toBe(before + 1);
});

test("沈砚的历史：设定卡那一栏「此卡历史」→ 历史页单项、列出各个版本里的样子，从早上那一份「恢复到此版本」", async ({ page, world }) => {
  await setDescription(world, "早上的说明。");
  await save(world, "早上");
  await setDescription(world, "中午的说明。");
  await save(world, "中午");
  await setDescription(world, "现在的说明。");
  await page.goto("/");
  await page.getByRole("button", { name: "设定卡", exact: true }).click();
  await page.locator('[data-world-list] [data-setting-row="k1"]').click();
  await page.locator('[data-card-history="k1"]').click();
  // 换到历史页「单项」、选中沈砚（~~开「历史版本」面板、右边那一栏~~）。
  await expect(page.getByRole("tab", { name: "单项", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator("[data-history-item='concept:k1']")).toHaveAttribute("aria-selected", "true");
  const view = historyPage(page).locator('[data-item-timeline="concept:k1"]');
  await expect(view).toBeVisible();
  await expect(view).toContainText("沈砚");
  // 按卡片抬头那一行里的标题全等认（版本名就是标题）：最新那一张缺省展开，逐字对照里「早上」是单独一截划掉的字，在整张卡里按字找会撞上它（h5、h6 都红过）。
  const card = (title: string) => view.locator("[data-item-card]").filter({ has: page.locator("button[aria-expanded]").getByText(title, { exact: true }) });
  const morning = card("早上");
  const noon = card("中午");
  await expect(morning).toBeVisible();
  // ~~「此版本修改」~~：卡片上那一行写改了哪几格（「改了 描述」，`itemChangeLine`）。
  await expect(noon.locator("[data-item-version-line]")).toContainText("改了");
  await shoot(page.locator("[data-workbench]"), "2-item-history.png");
  await morning.locator("[data-item-take-back]").click();
  const dialog = page.getByRole("dialog", { name: "只恢复当前项" });
  await expect(dialog.locator("[data-take-back-action]")).toContainText("将恢复为此版本中的内容");
  await dialog.locator("[data-take-back-run]").click();
  await expect(dialog).toHaveCount(0);
  expect((await book(world)).concepts.find((one) => one.id === "k1")?.description).toBe("早上的说明。");
});

test("比对里搜和筛：搜「沈砚」只剩沈砚那一条；只看「删掉」只剩删掉的那一章", async ({ page, world }) => {
  await save(world, "早上");
  await api(world, "DELETE", "/chapters/c5");
  await setDescription(world, "下午改过的说明。");
  await api(world, "POST", "/chapters", { id: "01M5HS0000000000000000CHA2", volumeId: "v2", position: 0, title: "雨夜追查", text: "新加的一章。" });
  await save(world, "下午");
  await page.goto("/");
  const history = await openHistory(page);
  await pickVersion(history, "下午");
  const rows = history.locator("[data-change-row]");
  await expect(rows.filter({ hasText: "火班" })).toBeVisible();
  await expect(rows.filter({ hasText: "沈砚" })).toBeVisible();
  await expect(rows.filter({ hasText: "雨夜追查" }).first()).toBeVisible();

  await history.locator("[data-compare-search]").fill("沈砚");
  await expect(rows.filter({ hasText: "火班" })).toHaveCount(0);
  await expect(rows.filter({ hasText: "沈砚" })).toBeVisible();
  await shoot(page.locator("[data-workbench]"), "3-search-filter.png");

  await history.locator("[data-compare-search]").fill("");
  await history.getByRole("group", { name: "只看" }).getByRole("button", { name: "删除", exact: true }).click();
  await expect(rows.filter({ hasText: "火班" })).toBeVisible();
  await expect(rows.filter({ hasText: "沈砚" })).toHaveCount(0);
  await expect(rows.filter({ hasText: "雨夜追查" })).toHaveCount(0);
});

test("拿回时有一笔刚打的字没存上：先等它存上才拿回，那几个字还在", async ({ page, world }) => {
  await morningThenDeleteC5(world);
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(editor(page)).toBeVisible();
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let saves = 0;
  await page.route("**/api/chapters/c3/text", async (route) => {
    if (route.request().method() === "PUT") {
      saves += 1;
      await held;
    }
    await route.fallback();
  });
  const words = "又添一句。";
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.insertText(words);
  await expect.poll(() => saves, { timeout: 15_000 }).toBe(1);

  const history = await openHistory(page);
  const dialog = await takeBackC5FromMorning(page, history);
  await dialog.locator("[data-take-back-run]").click();
  // 那一笔还压着：不许先拿回。
  await page.waitForTimeout(1500);
  expect((await book(world)).chapters.some((one) => one.id === "c5")).toBe(false);
  release();
  await expect(dialog).toHaveCount(0, { timeout: 15_000 });
  const now = await book(world);
  expect(now.chapters.some((one) => one.id === "c5")).toBe(true);
  expect(now.chapters.find((one) => one.id === "c3")?.text).toContain(words);
});

test("时间点从自己身上看历史：时间轴详情「此时间点历史」→ 历史页单项、中间是 t3 在各个版本里的样子", async ({ page, world }) => {
  await save(world, "早上");
  await page.goto("/");
  await page.getByRole("button", { name: "时间轴", exact: true }).click();
  const row = page.locator('[data-row-id="t3"]').first();
  if (!(await row.isVisible())) await page.locator('[data-row-id="sf3"] button').first().click();
  await row.click();
  const entry = page.locator('[data-item-history-entry="timeNode:t3"]');
  await expect(entry).toHaveText("此时间点历史");
  await shoot(entry.locator("xpath=ancestor::div[contains(@class,'rounded-2xl')][1]"), "4-time-point-entry.png");
  await entry.click();
  // 历史页「单项」、选中 t3（~~面板右边那一栏~~）。
  await expect(page.locator("[data-history-item='timeNode:t3']")).toHaveAttribute("aria-selected", "true");
  const view = historyPage(page).locator('[data-item-timeline="timeNode:t3"]');
  await expect(view).toContainText("青绫抵司");
  await expect(view.locator("[data-item-card]").filter({ has: page.locator("button[aria-expanded]").getByText("早上", { exact: true }) })).toBeVisible();
});

test("计划节点从自己身上看历史：节点详情抬头「此节点历史」→ 历史页单项、中间是这个节点在各个版本里的样子", async ({ page, world }) => {
  await save(world, "早上");
  await page.goto("/");
  await page.getByRole("button", { name: "故事线", exact: true }).click();
  const outline = page.getByRole("tree", { name: "故事线大纲" });
  await outline.getByRole("region", { name: "主线", exact: true }).getByRole("textbox", { name: "1 标题", exact: true }).click();
  const details = page.getByRole("complementary", { name: "节点详情" });
  const entry = details.locator('[data-item-history-entry^="planNode:"]');
  await expect(entry).toHaveText("此节点历史");
  await shoot(details, "5-plan-node-entry.png");
  await entry.click();
  // 历史页「单项」、选中那个节点（~~面板右边那一栏~~）。
  await expect(page.locator("[data-history-item^='planNode:'][aria-selected='true']")).toHaveCount(1);
  const view = historyPage(page).locator('[data-item-timeline^="planNode:"]');
  await expect(view).toContainText("沈砚入巡夜司");
  await expect(view.locator("[data-item-card]").filter({ has: page.locator("button[aria-expanded]").getByText("早上", { exact: true }) })).toBeVisible();
});
