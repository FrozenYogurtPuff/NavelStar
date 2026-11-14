import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { enterFromDirectory } from "./lib/openThread";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 协作对话管理里，已删除的轮次（单删的一轮、整条删掉的对话）里**待处理的卡只读**（DELETEDRO，CONTROL 11-11 看 MANAGELIST 截图发现，单 35 留下的；
 * 单子 `orders/order-fe-deleted-cards-readonly.md`）：不摆「应用」「放弃」「继续抽卡」，卡上一行「撤回删除后可以处理」。从作者删掉的对话里往书里写、
 * 往已删除的对话里再开一轮（后端 409 `thread_deleted`），都不是作者删它时想要的。已采纳的照旧能「撤回」（单 35 原样）；显示中的轮次一切照旧。
 *
 * 真后端、样书（第 1 章就一句「沈砚入司的那个晚上没有月亮。」）：两处互不相干的改动——「没有月亮」那一处先在协作栏里「应用」掉（已采纳），「那个晚上」那一处留着待处理。
 * 截图在仓库的 `.tmp/collab-manage-deleted-readonly/`：整条删掉那一条点进去那一屏。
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
test.use({ viewport: { width: 1440, height: 1000 } });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/collab-manage-deleted-readonly");
const READONLY_NOTE = "撤回删除后可以处理";

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const manage = (page: Page): Locator => page.getByRole("dialog", { name: "协作对话管理" });
const cardIn = (scope: Locator, itemId: string): Locator => scope.locator(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`).first();
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

async function openChapter(page: Page): Promise<void> {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("入司", { exact: true }).click();
  await expect(composer(page)).toBeVisible();
}

async function openManage(page: Page): Promise<Locator> {
  const live = sidebar(page).locator('[data-collab-view="live"]');
  if (await live.isVisible()) await sidebar(page).getByRole("button", { name: "历史", exact: true }).click();
  await sidebar(page).getByRole("button", { name: "打开协作对话管理" }).click();
  await expect(manage(page)).toBeVisible();
  return manage(page);
}

async function shoot(target: Locator, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await target.page().mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 两轮：第 1 轮改「没有月亮」（等下应用掉），第 2 轮改「那个晚上」（留着待处理）。 */
async function twoRounds(world: World, threadId: string): Promise<{ adoptId: string; pendingId: string }> {
  const [[adoptId], [pendingId]] = await proposeToolRounds(world, {
    threadId,
    chapterId: "c1",
    rounds: [
      [{ tool: "propose_text_change", args: { chapter_id: "c1", action: "replace_exact", exact_text: "没有月亮", new_text: "一点月光都没有", rationale: "夜色写重一点" } }],
      [{ tool: "propose_text_change", args: { chapter_id: "c1", action: "replace_exact", exact_text: "那个晚上", new_text: "那天夜里", rationale: "时间说得近一点" } }],
    ],
  });
  if (adoptId === undefined || pendingId === undefined) throw new Error("提议没记进清单");
  return { adoptId, pendingId };
}

/**
 * 待处理那张卡只读：动手的那几颗一颗都没有（照原样能替换时是「应用」；原文后来变了是「覆盖应用」「使用新版重做」；同一处有几处是「就用这一处」），
 * 那一行小字在。
 */
const HANDS = ["应用", "覆盖应用", "使用新版重做", "就用这一处", "放弃", "继续抽卡"];
async function expectReadonly(card: Locator): Promise<void> {
  await expect(card).toContainText("待处理");
  for (const name of HANDS) await expect(card.getByRole("button", { name, exact: true }), `已删除那一轮的卡上还有「${name}」`).toHaveCount(0);
  await expect(card.locator('[data-card-note="deleted-readonly"]')).toHaveText(READONLY_NOTE);
}

test.describe("协作对话管理 · 已删除那几轮里待处理的卡只读（DELETEDRO）", () => {
  test.beforeEach(async ({ page }) => {
    page.on("dialog", (dialog) => void dialog.accept());
  });

  test("整条删掉的对话：待处理的卡没有「应用 / 放弃 / 继续抽卡」、写「撤回删除后可以处理」；已采纳的照旧能「撤回」；撤回删除之后待处理那张又能处理", async ({ page, world }) => {
    const thread = "e2e-deletedro-whole";
    const { adoptId, pendingId } = await twoRounds(world, thread);
    await openChapter(page);
    await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
    await cardIn(sidebar(page), adoptId).getByRole("button", { name: "应用", exact: true }).click();
    await expect(cardIn(sidebar(page), adoptId)).toContainText("已采纳");
    await api(world, "DELETE", `/agent/threads/${thread}`);

    const dialog = await openManage(page);
    await dialog.getByRole("button", { name: "已删除", exact: true }).click();
    await dialog.locator(`[data-manage-thread="${thread}"]`).click();
    await expect(dialog.locator("[data-manage-thread-status]")).toHaveText("已删除");
    await expectReadonly(cardIn(dialog, pendingId));
    // 已采纳那张：「撤回」照旧能按（单 35 原样）。
    await expect(cardIn(dialog, adoptId)).toContainText("已采纳");
    await expect(cardIn(dialog, adoptId).getByRole("button", { name: "撤回", exact: true })).toBeEnabled();
    await shoot(dialog, "1-deleted-thread-cards.png");

    // 撤回删除：回到显示中，待处理那张又能处理，那一行小字不在了。「没有月亮」那一处已经应用掉，「那个晚上」那一句原文跟着变了：这张卡此刻是「原文已变」，
    // 动手的是「覆盖应用」（~~「应用」~~，夹具里两处同在一句话里）。
    await dialog.locator('[data-manage-action="restore"]').click();
    await expect(dialog.locator("[data-manage-thread-status]")).toHaveText("显示中");
    await expect(cardIn(dialog, pendingId).getByRole("button", { name: "覆盖应用", exact: true })).toBeEnabled();
    await expect(cardIn(dialog, pendingId).getByRole("button", { name: "放弃", exact: true })).toBeEnabled();
    await expect(cardIn(dialog, pendingId).locator('[data-card-note="deleted-readonly"]')).toHaveCount(0);
  });

  test("单删的一轮：那一轮里待处理的卡只读；同一条里没删的那一轮照旧能「应用」", async ({ page, world }) => {
    const thread = "e2e-deletedro-round";
    const { adoptId, pendingId } = await twoRounds(world, thread);
    const stored = (await api(world, "GET", `/agent/manage/threads/${thread}`)) as { rounds: { id: string }[] };
    // 删第 2 轮（「那个晚上」那一处，待处理）；第 1 轮（「没有月亮」那一处）没删、也还待处理。
    await api(world, "DELETE", `/agent/threads/${thread}/rounds/${stored.rounds[1].id}`);
    await openChapter(page);

    const dialog = await openManage(page);
    await dialog.locator(`[data-manage-thread="${thread}"]`).click();
    await expect(dialog.locator("[data-manage-thread-status]")).toHaveText("显示中");
    await expectReadonly(cardIn(dialog, pendingId));
    await expect(cardIn(dialog, adoptId).getByRole("button", { name: "应用", exact: true })).toBeEnabled();
    await expect(cardIn(dialog, adoptId).locator('[data-card-note="deleted-readonly"]')).toHaveCount(0);
  });
});
