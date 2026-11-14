import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Page } from "@playwright/test";
import { proposeStackedRound, proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 类名统一 + 另 14 类进合成一行 + 同一处合并 / 连同依赖一起采纳搬到「回复」（CONTROL 2026-09-23）的真浏览器那一段：真后端、
 * 真 `/agent/chat` 记下的提议，截图放 `.tmp/names-merges/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/names-merges");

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

// 高一点：「上下文」那张卡钉在侧栏顶上，900 高的屏幕留给回复的只有四百来像素，展开之后的第二张卡落在屏幕外。
test.use({ viewport: { width: 1440, height: 1400 } });

const THREAD = "e2e-names-merges";

const rewrite = (exact: string, text: string, why: string) => ({
  tool: "propose_text_change",
  args: { chapter_id: "c3", action: "replace_exact", exact_text: exact, new_text: text, rationale: why },
});

async function openConversation(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  return sidebar;
}

/** 把这一处滚到侧栏最上面再截：「上下文」那张卡占着侧栏上半截，只滚进视野的话，展开之后的卡落在屏幕外。 */
async function toTop(target: ReturnType<Page["locator"]>) {
  await target.evaluate((element) => element.scrollIntoView({ block: "start" }));
}

async function shot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, name), fullPage: false });
}

async function statusOf(world: World, itemId: string): Promise<string | null> {
  const response = await fetch(`${world.baseURL}/api/change-items?threadId=${encodeURIComponent(THREAD)}`);
  const items = (await response.json()) as { id: string; status: string }[];
  return items.find((one) => one.id === itemId)?.status ?? null;
}

async function chapterText(world: World, chapterId: string): Promise<string> {
  const response = await fetch(`${world.baseURL}/api/work`);
  const work = (await response.json()) as { chapters: { id: string; text: string }[] };
  return work.chapters.find((one) => one.id === chapterId)?.text ?? "";
}

test("一轮三处正文修改（不同的三处）→ 合成一行，抬头「正文修改」+ 圈 3", async ({ page, world }) => {
  const created = await proposeToolRounds(world, {
    threadId: THREAD,
    chapterId: "c3",
    rounds: [
      [
        rewrite("被潮气浸透一角", "被雨气浸透了半边", "雨下了一夜"),
        rewrite("浆色也对不上", "浆色怎么也仿不出来", "上一段说纸是旧的"),
        rewrite("南市方向有火光", "南边坊里有火光", "坊名前后要一致"),
      ],
    ],
  });
  expect(created.map((round) => round.length)).toEqual([3]);

  const sidebar = await openConversation(page);
  const row = sidebar.locator('[data-proposal-group="正文修改"]');
  // 合成卡的抬头只有类名 + 圈数（作者 2026-09-23 晚 P2，~~「正文修改：第3章 青绫纸 ×3」~~）；名字在下面一条一行里。
  await expect(row.locator("[data-collection-name]")).toHaveText("正文修改", { timeout: 30_000 });
  await expect(row.locator("[data-collection-count]")).toHaveText("3");
  await expect(row.locator("[data-proposal-group-line]")).toHaveText([
    "第3章 青绫纸 — 雨下了一夜",
    "第3章 青绫纸 — 上一段说纸是旧的",
    "第3章 青绫纸 — 坊名前后要一致",
  ]);
  await expect(row.locator("[data-proposal-group-status]")).toHaveText("3 条待处理");
  await expect(sidebar.locator("[data-proposal-same-spot]")).toHaveCount(0);
  await row.scrollIntoViewIfNeeded();
  await shot(page, "prose-x3-collapsed.png");
});

/*
  紧挨着的三句，一句一条：三条的原文都在正文里（产品工具只收这样的），叠起来一条接一条落在上一条末尾，叠加算作同一处。
*/
const OPENING = ["雨落到第三更才停。", "沈砚站在巡夜司廊下，", "手里那封未拆的信已经被潮气浸透一角。"];

test("同一处连改三次 → 「回复」里一行「最初 → 最后」；展开是三步，每一步一张卡", async ({ page, world }) => {
  const created = await proposeToolRounds(world, {
    threadId: THREAD,
    chapterId: "c3",
    rounds: [
      [
        rewrite(OPENING[0], "三更过后，雨才歇了。", "开头要慢一点"),
        rewrite(OPENING[1], "巡夜司的廊檐下，沈砚还站着，", "先落地点，再落人"),
        rewrite(OPENING[2], "袖中那封没拆的信，一角早叫潮气浸透。", "信在袖里，下一段才掏出来"),
      ],
    ],
  });
  expect(created.map((round) => round.length)).toEqual([3]);

  const sidebar = await openConversation(page);
  const row = sidebar.locator("[data-proposal-same-spot]");
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  await expect(row.getByText("这一处被连着改了 3 次", { exact: true })).toBeVisible({ timeout: 15_000 });
  // 同一处那一行照同一个合成卡样子：类名 + 圈数（~~「正文修改：第3章 青绫纸」~~）。
  await expect(row.locator("[data-collection-name]")).toHaveText("正文修改");
  await expect(row.locator("[data-collection-count]")).toHaveText("3");
  await expect(row.locator("[data-proposal-group-status]")).toHaveText("3 条待处理");
  // 同一处赢过同类：三条都是正文修改，没有另成一行「正文修改」；折着时一张卡都不在。
  await expect(sidebar.locator("[data-proposal-group]")).toHaveCount(0);
  await expect(sidebar.locator("[data-proposed-item-id]")).toHaveCount(0);
  await row.scrollIntoViewIfNeeded();
  await shot(page, "same-spot-collapsed.png");

  await row.getByRole("button", { name: "展开这 3 条" }).click();
  await expect(row.locator("[data-proposed-item-id]")).toHaveCount(3);
  for (const why of ["开头要慢一点", "先落地点，再落人", "信在袖里，下一段才掏出来"]) {
    await expect(row.getByText(why, { exact: true })).toBeVisible();
  }
  // 滚到第一步：截图里要看得见展开之后的卡，而不只是那一行的抬头。
  await toTop(row.locator("[data-proposed-item-id]").first());
  await shot(page, "same-spot-expanded.png");
});

test("连同它依赖的那几条一起采纳：第二步单独判找不到，点了两条按次序都落盘、都已采纳", async ({ page, world }) => {
  const first = "三更过后，雨才歇了。";
  const second = "三更过后，雨才歇了，檐下还在滴水。";
  const created = await proposeStackedRound(world, {
    threadId: THREAD,
    chapterId: "c3",
    calls: [rewrite(OPENING[0], first, "开头要慢一点"), rewrite(first, second, "补一个声音")],
    landed: first,
  });
  expect(created).toHaveLength(2);
  const before = await chapterText(world, "c3");
  expect(before.startsWith(OPENING[0])).toBe(true);
  expect(before).not.toContain(first);

  const sidebar = await openConversation(page);
  const row = sidebar.locator("[data-proposal-same-spot]");
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  await row.getByRole("button", { name: "展开这 2 条" }).click();
  const cards = row.locator("[data-proposed-item-id]");
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(1).getByText("接在上一步后面")).toBeVisible();
  await expect(cards.nth(0).getByRole("button", { name: "连同它依赖的那几条一起采纳" })).toHaveCount(0);

  await cards.nth(1).getByRole("button", { name: "连同它依赖的那几条一起采纳" }).click();
  await expect(cards.nth(1).locator("[data-settled-tag]")).toHaveText("已采纳", { timeout: 30_000 });
  await expect(cards.nth(0).locator("[data-settled-tag]")).toHaveText("已采纳");
  expect(await statusOf(world, created[0])).toBe("adopted");
  expect(await statusOf(world, created[1])).toBe("adopted");
  const after = await chapterText(world, "c3");
  expect(after.startsWith(second)).toBe(true);
  await toTop(row);
  await shot(page, "adopt-together-both-adopted.png");
  // 展开着只画表头（作者 2026-09-24）；收起来，状态句是「2 条已采纳」。
  await expect(row.locator("[data-proposal-group-status]")).toHaveCount(0);
  await row.getByRole("button", { name: "收起", exact: true }).click();
  await expect(row.locator("[data-proposal-group-status]")).toHaveText("2 条已采纳");
});
