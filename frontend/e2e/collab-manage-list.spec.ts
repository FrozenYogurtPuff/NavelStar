import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { enterFromDirectory } from "./lib/openThread";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 协作对话管理的外层列表（EXP-BATCH19 单 37，作者 11-11：「最外层应是对话列表，包括标题是什么（默认可能是第一轮用户输入的截断）、小字是什么
 * （可能是最新一轮用户输入的截断），然后侧边显示有多少轮次。点进去可以浏览所有历史，包括已经删除的对话，撤回删除在这里发生。」）。
 *
 * 判据（`orders/order-collab-manage-list.md` fe 那一节），真后端、样例书：
 * - 一条三轮（第一句很长、最后一句很长）→ 外层标题是第一句、小字是最后一句、右边「3 轮」；标题、小字各只占一行（量行高）。
 * - 单删第 3 轮 → 小字变成第 2 句、右边「2 轮」和「已删除 1 轮」。
 * - 只有一轮的没有小字。
 * - 整条删掉的点进去有「撤回删除」，点了回到列表；页面上找不到叫「恢复」的按钮。
 *
 * 三轮那一条走产品那条路：在协作栏里真发三句（本机的假服务商答话，`lib/fakeChatProvider.ts`）——夹具造的轮次作者那句话写死成「第 N 轮：请改这几处」，
 * 分不出第一句和最后一句。截图在仓库的 `.tmp/collab-manage-list/`：外层列表（三种状态各一条、一条带「已删除 1 轮」）、整条删掉点进去那一屏。
 */

const MODELS = ["model-a"];
const Q1 = "第一句：雨夜里砚在司里翻名册，看见青绫的名字被人用朱笔圈了两道，旁边还有一行小字写着入司那年的月份，她想不起来是谁写的";
const Q2 = "第二句：入司那一场再紧一点";
const Q3 = "最后一句：把青绫抵司那一段收紧，名册被点的那一下要让读的人心里一沉，别写成交代流程，也别让砚在那里想太多";

const test = base.extend<{ world: World; provider: FakeChatProvider }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
    try {
      await use(world);
    } finally {
      await world.dispose();
    }
  },
  provider: async ({}, use) => {
    const provider = await startFakeChatProvider(MODELS);
    try {
      await use(provider);
    } finally {
      await provider.close();
    }
  },
  baseURL: async ({ world }, use) => {
    await use(world.baseURL);
  },
});
test.use({ viewport: { width: 1440, height: 1000 } });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/collab-manage-list");

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');
const manage = (page: Page): Locator => page.getByRole("dialog", { name: "协作对话管理" });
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

async function shoot(target: Locator, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await target.page().mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 发一句，等它答完。 */
async function say(page: Page, text: string): Promise<void> {
  await composer(page).fill(text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.getByRole("button", { name: "停止回复" })).toHaveCount(0, { timeout: 30_000 });
}

async function openManage(page: Page): Promise<Locator> {
  if (await sidebar(page).locator('[data-collab-view="live"]').isVisible()) await sidebar(page).getByRole("button", { name: "历史", exact: true }).click();
  await sidebar(page).getByRole("button", { name: "打开协作对话管理" }).click();
  await expect(manage(page)).toBeVisible();
  return manage(page);
}

const close = (dialog: Locator) => dialog.getByRole("button", { name: "关闭协作对话管理" }).click();

/** 管理列表里标题以 `start` 开头的那一行。 */
const rowStarting = (dialog: Locator, start: string): Locator =>
  dialog.locator("[data-manage-thread]").filter({ has: dialog.page().locator("[data-manage-title]", { hasText: start }) });

/** 一个元素占几行：高度 ÷ 行高（四舍五入）。 */
const linesOf = (target: Locator): Promise<number> =>
  target.evaluate((element) => Math.round(element.getBoundingClientRect().height / parseFloat(getComputedStyle(element).lineHeight)));

test("外层列表：标题是第一句、小字是最新一句、右边轮数；单删最后一轮小字退到上一句、右边多「已删除 1 轮」；只有一轮的没有小字；长句各一行；整条删掉的点进去「撤回删除」", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  // 别的三种：一轮的（显示中）、已归档、整条删掉的（夹具造，作者那句话无所谓）。
  await proposeToolRounds(world, { threadId: "e2e-list-one", chapterId: "c1", rounds: [[{ tool: "propose_text_change", args: { chapter_id: "c1", action: "replace_exact", exact_text: "没有月亮", new_text: "一点月光都没有", rationale: "夜色" } }]] });
  await proposeToolRounds(world, { threadId: "e2e-list-archived", chapterId: "c1", rounds: [[{ tool: "propose_text_change", args: { chapter_id: "c1", action: "replace_exact", exact_text: "没有月亮", new_text: "月亮躲着", rationale: "夜色" } }]] });
  await proposeToolRounds(world, {
    threadId: "e2e-list-gone",
    chapterId: "c1",
    rounds: [
      [{ tool: "propose_text_change", args: { chapter_id: "c1", action: "replace_exact", exact_text: "没有月亮", new_text: "月亮没出来", rationale: "夜色" } }],
      [{ tool: "propose_text_change", args: { chapter_id: "c1", action: "replace_exact", exact_text: "没有月亮", new_text: "天上没有月亮", rationale: "夜色" } }],
    ],
  });
  await api(world, "POST", "/agent/manage/threads/e2e-list-archived/archive");
  await api(world, "DELETE", "/agent/threads/e2e-list-gone");
  await api(world, "PUT", "/settings/provider", { profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });

  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("入司", { exact: true }).click();
  await expect(composer(page)).toBeVisible();

  // 三轮那一条：在目录上发第一句开一条新的，接着说两句。
  await say(page, Q1);
  await expect(rounds(page)).toHaveCount(1);
  await say(page, Q2);
  await say(page, Q3);
  await expect(rounds(page)).toHaveCount(3);

  let dialog = await openManage(page);
  let row = rowStarting(dialog, "第一句：");
  await expect(row.locator("[data-manage-title]")).toHaveText(Q1);
  await expect(row.locator("[data-manage-subtitle]")).toHaveText(Q3);
  await expect(row.locator("[data-manage-side] [data-manage-rounds]")).toHaveText("3 轮");
  await expect(row.locator("[data-manage-deleted-rounds]")).toHaveCount(0);
  // 很长的第一句、最后一句各只占一行。
  expect.soft(await linesOf(row.locator("[data-manage-title]")), "标题只占一行").toBe(1);
  expect.soft(await linesOf(row.locator("[data-manage-subtitle]")), "小字只占一行").toBe(1);
  // 只有一轮的：没有小字。
  await expect(dialog.locator('[data-manage-thread="e2e-list-one"] [data-manage-subtitle]')).toHaveCount(0);
  // 状态只标已归档 / 已删除，显示中不标。
  await expect(dialog.locator('[data-manage-thread="e2e-list-archived"]')).toContainText("已归档");
  await expect(dialog.locator('[data-manage-thread="e2e-list-gone"]')).toContainText("已删除");
  await expect(row).not.toContainText("显示中");
  await close(dialog);

  // 单删第 3 轮：小字退到第 2 句，右边「2 轮」+「已删除 1 轮」。
  await enterFromDirectory(page, sidebar(page), sidebar(page).locator("[data-thread-row]").filter({ hasText: "第一句：" }));
  await expect(rounds(page)).toHaveCount(3);
  await rounds(page).nth(2).hover();
  await rounds(page).nth(2).getByRole("button", { name: "删除这一轮" }).click();
  await page.getByRole("alertdialog", { name: "删除这一轮" }).getByRole("button", { name: "删除", exact: true }).click();
  await expect(rounds(page)).toHaveCount(2);

  dialog = await openManage(page);
  row = rowStarting(dialog, "第一句：");
  await expect.soft(row.locator("[data-manage-subtitle]"), "单删最后一轮后小字是上一句").toHaveText(Q2);
  await expect.soft(row.locator("[data-manage-side] [data-manage-rounds]")).toHaveText("2 轮");
  await expect.soft(row.locator("[data-manage-side] [data-manage-deleted-rounds]")).toHaveText("已删除 1 轮");
  await shoot(dialog, "1-manage-list.png");

  // 整条删掉的：点进去「撤回删除」（不叫「恢复」），点了回到显示中；回列表那一行不再标已删除。
  await dialog.locator('[data-manage-thread="e2e-list-gone"]').click();
  await expect(dialog.locator("[data-manage-thread-status]")).toHaveText("已删除");
  const restore = dialog.locator('[data-manage-action="restore"]');
  await expect(restore).toHaveText("撤回删除");
  await expect(page.getByRole("button", { name: "恢复", exact: true })).toHaveCount(0);
  await expect(dialog).toContainText("已删除的对话不在协作栏中显示，也不会发送给 AI。撤回删除后恢复显示（单独删除的轮次仍保持删除）。");
  await expect(dialog).toContainText("撤回整条删除时一并恢复");
  await shoot(dialog, "2-deleted-thread.png");
  await restore.click();
  await expect(dialog.locator("[data-manage-thread-status]")).toHaveText("显示中");
  await expect(dialog.getByRole("status")).toHaveText("已撤回删除");
  await dialog.getByRole("button", { name: "全部对话" }).click();
  await expect(dialog.locator('[data-manage-thread="e2e-list-gone"]')).toHaveAttribute("data-manage-status", "shown");
  await expect(dialog.locator('[data-manage-thread="e2e-list-gone"]')).not.toContainText("已删除");
  // 弹窗里没有那几句旧话。
  await expect(dialog).not.toContainText(/另删掉|正在读|没能读到|还没说过话|按第一句搜|恢复了|撤回删除了|整条恢复时一起回来/);
});
