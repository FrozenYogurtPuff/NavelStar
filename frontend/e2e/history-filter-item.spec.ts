import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startSampleWorld, type World } from "./lib/world";
import { historyPage, openBookHistory, railItem } from "./lib/nav";

/**
 * 历史版本面板两处 + 设定卡虚线框里的时间点（作者 11-14，单子 order-history-tabs-item-filter；附图 ref/history-tabs-item-1114.png）。真后端、样书。
 *
 * 1. 筛选那一行：「全部」「手动保存」「删除」完整显示、一行摆下（~~「本章 · 章名」只省略章名、最窄时换到第二行~~：作者 11-15 拿掉了「本章」那一档）。
 *    jsdom 不排版，宽度在这里真量（`scrollWidth ≤ clientWidth`）。
 * 2. 此项历史只列有变化的版本：沈砚跨四份只改过一次 → 只剩「改了…」那一张和「最早的版本」那一张（11-15 起在历史页单项那一半）；一张没进过任何版本的新卡 → 那一句。
 * 3. 补：卡此刻不在场时虚线框里的时间点能点——尚未登场点登场时间、已经退场点退场时间，正在看的那一刻移过去，虚线框换成那一刻的描述。
 *
 * 截图在仓库的 `.tmp/history-filter-item/`（`VITE_AGENTATION=off` 由 `lib/world.ts` 起 vite 时带上）。不读 ./data。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/history-filter-item");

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

type ItemVersion = { versionId: string; label: string; change: string | null; presence: string | null };

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status} ${await response.clone().text()}`).toBe(true);
  return response.json();
}
const save = (world: World, label: string) => api(world, "POST", "/history", { label });
const chapterText = async (world: World, id: string) =>
  ((await api(world, "GET", "/work")) as { chapters: { id: string; text: string }[] }).chapters.find((one) => one.id === id)!.text;
const setText = (world: World, id: string, text: string) => api(world, "PUT", `/chapters/${id}/text`, { text });
const setDescription = (world: World, text: string) => api(world, "PUT", "/cards/concept/k1/text", { timePointId: null, text });

async function openHistory(page: Page): Promise<Locator> {
  // ~~正文按钮条 ▤「查看历史版本」开面板~~：▤ 换成「本章历史」（落到单项 · 这一章，作者 11-15）；看版本列表从图标栏「历史」进「全书」。
  const history = await openBookHistory(page);
  await expect(historyPage(page)).toBeVisible();
  return history;
}

const main = (page: Page) => page.locator("[data-world-main]");
const rail = (page: Page) => main(page).getByRole("group", { name: "版本轴" });

async function openCard(page: Page, id: string) {
  await page.getByRole("button", { name: "设定卡", exact: true }).click();
  await page.locator(`[data-world-list] [data-setting-row="${id}"]`).click();
  await expect(rail(page)).toBeVisible();
}

/** 版本轴上点一刻：没改动的组缺省折着，先全展开。 */
async function view(page: Page, title: string) {
  for (let round = 0; round < 6; round += 1) {
    const folded = rail(page).getByRole("button", { name: /^展开 / });
    if ((await folded.count()) === 0) break;
    await folded.first().click();
  }
  await rail(page).getByRole("button", { name: new RegExp(`^查看 ${title}( · 更新)?$`) }).click();
  await expectViewing(page, title);
}
const expectViewing = (page: Page, title: string) =>
  expect(rail(page).getByRole("button", { name: new RegExp(`^查看 ${title}`) })).toHaveAttribute("aria-current", "true");

/** 截一块：先把底下浮着的对话框藏起来（它压在中间那一栏的下半截上），截完放回来。 */
async function shoot(page: Page, target: Locator, name: string, maxHeight = 900) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  const hide = (on: boolean) =>
    page.evaluate((hidden) => {
      for (const dock of document.querySelectorAll<HTMLElement>("[data-collab-dock], [data-collab-fab]")) dock.style.visibility = hidden ? "hidden" : "";
    }, on);
  await target.evaluate((element) => element.scrollIntoView({ block: "start" }));
  const box = await target.boundingBox();
  if (box === null) throw new Error(`量不到 ${name}`);
  await hide(true);
  try {
    await page.screenshot({
      path: resolve(SHOTS, name),
      animations: "disabled",
      clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: box.width + 16, height: Math.min(box.height + 16, maxHeight) },
    });
  } finally {
    await hide(false);
  }
}

// ---------------------------------------------------------------------------
// 1. 筛选那一行
// ---------------------------------------------------------------------------

type Tab = { text: string; title: string; scroll: number; client: number; left: number; right: number; top: number };

/** 量那几颗：字有没有被截（`scrollWidth > clientWidth`）、在哪一行。 */
async function measureTabs(group: Locator): Promise<{ tabs: Tab[]; group: { left: number; right: number; scroll: number; client: number } }> {
  return group.evaluate((element) => {
    const tabs = Array.from(element.querySelectorAll<HTMLButtonElement>("button")).map((button) => {
      const rect = button.getBoundingClientRect();
      return {
        text: button.textContent ?? "",
        title: button.title,
        scroll: button.scrollWidth,
        client: button.clientWidth,
        left: rect.left,
        right: rect.right,
        top: Math.round(rect.top),
      };
    });
    const rect = element.getBoundingClientRect();
    return { tabs, group: { left: rect.left, right: rect.right, scroll: element.scrollWidth, client: element.clientWidth } };
  });
}

/*
  ~~章名很长时前三颗完整、「本章 · 章名」只省略章名；窗口最窄时「本章」那一颗换到第二行~~——作者 11-15（单子 order-history-settings-pages）：「本章」那一档拿掉了
  （并进单项 · 章），面板也不再有单栏。剩下那三颗还是作者 11-14 要的那件事：「上面四个选项卡显示不全」——三颗都完整、一行摆下、不溢出那块底色。
*/
test("筛选那一行：「全部」「手动保存」「删除」三颗完整显示、一行摆下，不溢出", async ({ page }) => {
  await page.goto("/");
  const history = await openHistory(page);
  const group = history.getByRole("group", { name: "筛选" });
  const { tabs, group: box } = await measureTabs(group);
  expect(tabs.map((tab) => tab.text)).toEqual(["全部", "手动保存", "删除"]);
  for (const tab of tabs) expect(tab.scroll, `「${tab.text}」被截了`).toBeLessThanOrEqual(tab.client);
  expect(new Set(tabs.map((tab) => tab.top)).size).toBe(1);
  expect(box.scroll).toBeLessThanOrEqual(box.client);
  for (const tab of tabs) {
    expect(tab.left).toBeGreaterThanOrEqual(box.left - 0.5);
    expect(tab.right).toBeLessThanOrEqual(box.right + 0.5);
  }
  await shoot(page, page.locator('[data-history-pane="list"]'), "hf-1-filter-default.png", 260);
});

// ---------------------------------------------------------------------------
// 2. 此项历史只列有变化的版本
// ---------------------------------------------------------------------------

async function openCardHistory(page: Page, id: string): Promise<Locator> {
  await openCard(page, id);
  await page.locator(`[data-card-history="${id}"]`).click();
  // 换到历史页「单项」、选中那张卡，中间是它各个版本的卡片（~~面板右边那一栏 `[data-item-history-view]`~~，作者 11-15）。
  const view = historyPage(page).locator(`[data-item-timeline="concept:${id}"]`);
  await expect(view).toBeVisible();
  await expect(view.locator("h1")).toBeVisible();
  return view;
}

test("此项历史：沈砚跨四个版本只改过一次 → 只剩「改了…」那一张和「最早的版本」那一张", async ({ page, world }) => {
  const c1 = await chapterText(world, "c1");
  await save(world, "第一份");
  await setText(world, "c1", `${c1}（一）`);
  await save(world, "第二份");
  await setDescription(world, "第三份时改过的说明。");
  await save(world, "第三份");
  await setText(world, "c1", `${c1}（二）`);
  await save(world, "第四份");
  // 后端照旧回全部版本，筛在前端。
  const all = ((await api(world, "GET", "/history/item?kind=concept&id=k1")) as { versions: ItemVersion[] }).versions;
  expect(all.length).toBeGreaterThanOrEqual(4);
  expect(all.filter((one) => one.change === "unchanged").length).toBeGreaterThanOrEqual(2);

  await page.goto("/");
  const view = await openCardHistory(page, "k1");
  // 版本卡片（「当前 · 未保存」那一张不算：第四份之后没再改，它本来也不该在）。
  const rows = view.locator("[data-item-card]:not([data-item-card='current'])");
  await expect(view.locator("[data-item-card='current']")).toHaveCount(0);
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("第三份");
  // ~~「此版本修改」~~：卡片上那一行写改了哪几格（`itemChangeLine`）。
  await expect(rows.nth(0).locator("[data-item-version-line]")).toHaveText(/^改了 /);
  await expect(rows.nth(1).locator("[data-item-version-line]")).toHaveText("最早的版本");
  await expect(rows.nth(1)).toHaveAttribute("data-item-card", all[all.length - 1].versionId);
  await expect(view).not.toContainText("与上一版本相同");
  await expect(view.locator("[data-item-history-empty]")).toHaveCount(0);
  // 恢复按钮照旧：两行都有。
  await expect(view.locator("[data-item-take-back]")).toHaveCount(2);
  await shoot(page, page.locator("[data-workbench]"), "hf-3-item-history-filtered.png");
});

test("此项历史：一张没进过任何版本的新卡 → 一行都不剩，说一句「历史版本中还没有这一项。」", async ({ page, world }) => {
  await save(world, "早上");
  const id = "01M5HS0000000000000000NEW1";
  await api(world, "POST", "/concepts", { id, title: "新来的人", type: "人物", description: "刚建的卡，还没保存过版本。" });
  await page.goto("/");
  const view = await openCardHistory(page, id);
  await expect(view.locator("[data-item-history-empty]")).toHaveText("历史版本中还没有这一项。");
  // 版本卡片一张没有；「当前 · 未保存」那一张在、说「新增」（它和最新那个版本比是新加的）。
  await expect(view.locator("[data-item-card]:not([data-item-card='current'])")).toHaveCount(0);
  await expect(view.locator("[data-item-card='current'] [data-item-version-line]")).toHaveText("新增");
  // ~~「当前：新来的人」那一行~~：抬头就是它的名字。
  await expect(view.locator("h1")).toHaveText("新来的人");
  await shoot(page, page.locator("[data-workbench]"), "hf-4-item-history-empty.png", 420);
});

// ---------------------------------------------------------------------------
// 3. 补：虚线框里的时间点能点
// ---------------------------------------------------------------------------

const description = (page: Page) => main(page).getByLabel("描述", { exact: true });
const shutBox = (page: Page, headline: string) => main(page).getByText(headline, { exact: true }).locator("xpath=..");
/** 卡那一块：抬头到描述（截图用）。 */
const cardArea = (page: Page) => main(page).locator("xpath=.//div[contains(@class,'max-w-[760px]')]").first();

test("尚未登场：点「」里的登场时间 → 正在看登场那一刻，虚线框没了，出那一刻的描述", async ({ page, world }) => {
  // 程录事（k5）在青绫抵司（t3）登场，没有别的版本。
  const k5 = ((await api(world, "GET", "/work")) as { concepts: { id: string; description: string; existsFrom: string | null }[] }).concepts.find(
    (one) => one.id === "k5",
  )!;
  expect(k5.existsFrom).toBe("t3");
  await page.goto("/");
  await openCard(page, "k5");
  await view(page, "入司夜");
  const box = shutBox(page, "此刻这个设定尚未登场");
  await expect(box).toContainText("登场时间是「青绫抵司」");
  await expect(description(page)).toHaveCount(0);
  const jump = box.getByRole("button", { name: "青绫抵司", exact: true });
  await expect(jump).toHaveAttribute("data-existence-jump", "from");
  await shoot(page, cardArea(page), "hf-5-not-yet-before.png", 760);

  await jump.click();
  await expectViewing(page, "青绫抵司");
  await expect(main(page).getByText("此刻这个设定尚未登场", { exact: true })).toHaveCount(0);
  await expect(description(page)).toHaveValue(k5.description);
  await expect(main(page).getByLabel("设定标题")).toHaveValue("程录事");
  await shoot(page, cardArea(page), "hf-6-not-yet-after.png", 760);
});

test("已经退场：点「」里的退场时间 → 正在看退场那一刻，出这张卡最后一版的描述", async ({ page, world }) => {
  // 沈砚（k1）：初始一版、青绫抵司（t3）一版；退场定在青绫抵司 → 最后一版就是 t3 那一版。
  await api(world, "PATCH", "/cards/concept/k1/existence", { existsUntil: "t3" });
  const k1 = ((await api(world, "GET", "/work")) as { concepts: { id: string; description: string; snapshots: Record<string, string> }[] }).concepts.find(
    (one) => one.id === "k1",
  )!;
  const last = k1.snapshots.t3;
  expect(last).toBeTruthy();
  expect(last).not.toBe(k1.description);
  await page.goto("/");
  await openCard(page, "k1");
  await view(page, "南市火后");
  const box = shutBox(page, "此刻这个设定已经退场");
  await expect(box).toContainText("退场时间是「青绫抵司」");
  const jump = box.getByRole("button", { name: "青绫抵司", exact: true });
  await expect(jump).toHaveAttribute("data-existence-jump", "until");
  await shoot(page, cardArea(page), "hf-7-ended-before.png", 760);

  await jump.click();
  // 先比「最后一版」（K5 移到退场之前那一刻要红在这里），再比正在看哪一刻。
  await expect(main(page).getByText("此刻这个设定已经退场", { exact: true })).toHaveCount(0);
  await expect(description(page)).toHaveValue(last);
  await expectViewing(page, "青绫抵司");
  await expect(main(page).getByLabel("设定标题")).toHaveValue("沈砚");
  await shoot(page, cardArea(page), "hf-8-ended-after.png", 760);
});
