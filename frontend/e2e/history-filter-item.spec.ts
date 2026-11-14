import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 历史版本面板两处 + 设定卡虚线框里的时间点（作者 11-14，单子 order-history-tabs-item-filter；附图 ref/history-tabs-item-1114.png）。真后端、样书。
 *
 * 1. 筛选那一行：章名很长时「全部」「删除」「手动保存」完整显示、「本章 · 章名」只省略章名（默认宽度一行摆下；窗口最窄时「本章」那一颗换到第二行）。
 *    jsdom 不排版，宽度在这里真量（`scrollWidth ≤ clientWidth`）。
 * 2. 此项历史只列有变化的版本：沈砚跨四份只改过一次 → 只剩「此版本修改」那一行和「最早的版本」那一行；一张没进过任何版本的新卡 → 那一句。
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
  if ((await page.getByRole("button", { name: "查看历史版本" }).count()) === 0) await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("button", { name: "查看历史版本" }).click();
  const history = page.getByRole("dialog", { name: "历史版本" });
  await expect(history).toBeVisible();
  return history;
}

const main = (page: Page) => page.locator("[data-world-main]");
const rail = (page: Page) => main(page).getByRole("group", { name: "版本轴" });

async function openCard(page: Page, id: string) {
  await page.getByRole("button", { name: "世界观", exact: true }).click();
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

const LONG_TITLE = "青绫纸从北衙内库一路流到巡夜司案头的那一夜";

type Tab = { text: string; title: string; scroll: number; client: number; left: number; right: number; top: number; prefix: number };

/** 量四颗：字有没有被截（`scrollWidth > clientWidth`）、在哪一行、「本章 · …」要多宽（按那一颗的字体量）。 */
async function measureTabs(group: Locator): Promise<{ tabs: Tab[]; group: { left: number; right: number; scroll: number; client: number } }> {
  return group.evaluate((element) => {
    const canvas = document.createElement("canvas").getContext("2d")!;
    const tabs = Array.from(element.querySelectorAll<HTMLButtonElement>("button")).map((button) => {
      const style = getComputedStyle(button);
      canvas.font = style.font;
      const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
      const rect = button.getBoundingClientRect();
      return {
        text: button.textContent ?? "",
        title: button.title,
        scroll: button.scrollWidth,
        client: button.clientWidth,
        left: rect.left,
        right: rect.right,
        top: Math.round(rect.top),
        prefix: canvas.measureText("本章 · …").width + padding,
      };
    });
    const rect = element.getBoundingClientRect();
    return { tabs, group: { left: rect.left, right: rect.right, scroll: element.scrollWidth, client: element.clientWidth } };
  });
}

function expectRow(measured: Awaited<ReturnType<typeof measureTabs>>, label: string) {
  const { tabs, group } = measured;
  expect(tabs.map((tab) => tab.text)).toEqual(["全部", "删除", "手动保存", `本章 · ${label}`]);
  for (const tab of tabs.slice(0, 3)) expect(tab.scroll, `「${tab.text}」被截了`).toBeLessThanOrEqual(tab.client);
  const chapter = tabs[3];
  expect(chapter.title).toBe(`本章 · ${label}`);
  // 章名长到摆不下：省略的只是尾巴——「本章 · …」那一截摆得下。
  expect(chapter.scroll).toBeGreaterThan(chapter.client);
  expect(chapter.client + 1).toBeGreaterThanOrEqual(chapter.prefix);
  // 四颗都在那块底色里，不溢出去。
  expect(group.scroll).toBeLessThanOrEqual(group.client);
  for (const tab of tabs) {
    expect(tab.left).toBeGreaterThanOrEqual(group.left - 0.5);
    expect(tab.right).toBeLessThanOrEqual(group.right + 0.5);
  }
}

test("筛选那一行：章名很长时前三颗完整、「本章」只省略章名；窗口最窄时「本章」那一颗换到第二行", async ({ page, world }) => {
  await api(world, "PATCH", "/chapters/c1", { title: LONG_TITLE });
  await page.goto("/");
  const history = await openHistory(page);
  const group = history.getByRole("group", { name: "筛选" });
  const label = ((await group.locator('[data-history-filter="chapter"]').textContent()) ?? "").replace(/^本章 · /, "");
  expect(label, "「本章」那一颗该是改过名的第 1 章").toContain(LONG_TITLE);

  const wide = await measureTabs(group);
  expectRow(wide, label);
  // 默认宽度：一行摆下，「本章」那一颗占了剩下的宽度。
  expect(new Set(wide.tabs.map((tab) => tab.top)).size).toBe(1);
  expect(wide.tabs[3].right).toBeGreaterThan(wide.group.right - 4);
  await shoot(page, history.locator('[data-history-pane="list"]'), "hf-1-filter-default.png", 260);

  // 最窄：320 宽的窗口（面板单栏、列表占满）。前三颗照旧完整，「本章」那一颗换到第二行、照旧只省略章名。
  await page.setViewportSize({ width: 320, height: 800 });
  await expect(page.getByRole("dialog", { name: "历史版本" })).toHaveAttribute("data-layout", "single");
  const narrow = await measureTabs(group);
  expectRow(narrow, label);
  expect(narrow.tabs[3].top).toBeGreaterThan(narrow.tabs[0].top);
  expect(new Set(narrow.tabs.slice(0, 3).map((tab) => tab.top)).size).toBe(1);
  await shoot(page, history.locator('[data-history-pane="list"]'), "hf-2-filter-narrow.png", 260);
});

// ---------------------------------------------------------------------------
// 2. 此项历史只列有变化的版本
// ---------------------------------------------------------------------------

async function openCardHistory(page: Page, id: string): Promise<Locator> {
  await openCard(page, id);
  await page.locator(`[data-card-history="${id}"]`).click();
  const view = page.getByRole("dialog", { name: "历史版本" }).locator(`[data-item-history-view="concept:${id}"]`);
  await expect(view).toBeVisible();
  await expect(view.locator("[data-item-current]")).toBeVisible();
  return view;
}

test("此项历史：沈砚跨四份只改过一次 → 只剩「此版本修改」那一行和「最早的版本」那一行", async ({ page, world }) => {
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
  const rows = view.locator("[data-item-version]");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("第三份");
  await expect(rows.nth(0).locator("[data-item-version-line]")).toHaveText("此版本修改");
  await expect(rows.nth(1).locator("[data-item-version-line]")).toHaveText("最早的版本");
  await expect(rows.nth(1)).toHaveAttribute("data-item-version", all[all.length - 1].versionId);
  await expect(view).not.toContainText("与上一版本相同");
  await expect(view.locator("[data-item-history-empty]")).toHaveCount(0);
  // 恢复按钮照旧：两行都有。
  await expect(view.locator("[data-item-take-back]")).toHaveCount(2);
  await shoot(page, page.getByRole("dialog", { name: "历史版本" }), "hf-3-item-history-filtered.png");
});

test("此项历史：一张没进过任何版本的新卡 → 一行都不剩，说一句「历史版本中还没有这一项。」", async ({ page, world }) => {
  await save(world, "早上");
  const id = "01M5HS0000000000000000NEW1";
  await api(world, "POST", "/concepts", { id, title: "新来的人", type: "人物", description: "刚建的卡，还没保存过版本。" });
  await page.goto("/");
  const view = await openCardHistory(page, id);
  await expect(view.locator("[data-item-history-empty]")).toHaveText("历史版本中还没有这一项。");
  await expect(view.locator("[data-item-version]")).toHaveCount(0);
  await expect(view.locator("[data-item-current]")).toHaveText("当前：新来的人");
  await shoot(page, page.getByRole("dialog", { name: "历史版本" }), "hf-4-item-history-empty.png", 420);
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
