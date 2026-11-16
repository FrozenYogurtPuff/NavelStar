import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem, railLabelOf } from "./lib/nav";

/**
 * 输入框上面那一条（第二期 2c，作者 11-15，单子 order-tabs 5.2「提议 + 待处理合成一条，钉在输入框上面……没有提议时这一条不出现」；5.1「删除协作对话主页的
 * 「目前无待处理」条」）。~~胶囊条空着的时候是一行淡字「目前无待处理」（作者 2026-10-16）~~——这一份原来守的三步换成新口径。真包、真后端、真浏览器，
 * AI 真提（`proposeToolRounds` 走 `/agent/chat`），不拦网络。
 *
 * 1. 一本没有对话的书打开：三页都没有那一条，也没有「目前无待处理」。
 * 2. AI 提一条、进那段对话：那一条「提议 1 条 · 1 条待处理 · 第 1 轮：……」+ 进入钮。
 * 3. 进入 → 弹出栏自己打开、胶囊在最上面一格 → 采纳 → 退出：那一条还在（「提议 1 条」），没有「待处理」那一截、没有进入钮。
 *
 * 截图 `.tmp/live-capsule-empty/`。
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
const SHOTS = resolve(HERE, "../../.tmp/live-capsule-empty");

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const bar = (page: Page) => page.locator("[data-proposal-bar]");
const capsule = (page: Page) => page.getByRole("group", { name: "live mode 导航" });

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(4, 4);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

async function itemStatus(page: Page, world: World, itemId: string): Promise<string | undefined> {
  const response = await page.request.get(`${world.baseURL}/api/change-items`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { id: string; status: string }[]).find((one) => one.id === itemId)?.status;
}

test("没有提议时那一条不出现（三页都是）→ AI 提一条：「提议 1 条 · 1 条待处理」+ 进入 → 进入后弹出栏自己打开 → 采纳完退出：只剩「提议 1 条」", async ({
  page,
  world,
}) => {
  test.setTimeout(180_000);
  await page.goto("/");

  // —— 1. 一本没有对话的书：三页都没有那一条，也没有「目前无待处理」 ——
  for (const surface of ["创作", "故事计划", "世界观"] as const) {
    await railItem(page, railLabelOf(surface)).click();
    // 变异点：没有提议照样画（「提议 0 条」）。
    await expect(bar(page)).toHaveCount(0);
    await expect(page.getByText("目前无待处理")).toHaveCount(0);
  }
  await railItem(page, "正文").click();
  await shoot(page, "1-no-conversation.png");

  // —— 2. AI 真提一条，进那段对话：「提议 1 条 · 1 条待处理 · 第 1 轮：……」+ 进入钮 ——
  const [[itemId]] = await proposeToolRounds(world, {
    threadId: "e2e-capsule-empty",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_text_change",
          args: { chapter_id: "c3", action: "replace_exact", exact_text: "被潮气浸透一角", new_text: "被雨气浸透了半边", rationale: "胶囊条" },
        },
      ],
    ],
  });
  await page.reload();
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(bar(page).locator("[data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 60_000 });
  await expect(bar(page).locator("[data-proposal-toggle]")).toContainText("提议 1 条");
  // ~~「最新：……」~~ →「第 1 轮：<那条提议的一句说明>」（作者 11-16，第二期 5.2 补 2）。
  await expect(bar(page).locator("[data-proposal-latest]")).toHaveText(/^第 1 轮：/);
  await expect(bar(page).getByRole("button", { name: "进入 live mode" })).toBeVisible();
  await shoot(page, "2-pending.png");

  // —— 3. 进入 → 弹出栏自己打开、胶囊在最上面一格 → 采纳 → 退出：只剩「提议 1 条」 ——
  await bar(page).getByRole("button", { name: "进入 live mode" }).click();
  await expect(page.locator("[data-proposal-popup]")).toBeVisible();
  await expect(page.locator("[data-proposal-popup] [data-collab-head]").getByRole("group", { name: "live mode 导航" })).toBeVisible();
  await capsule(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect.poll(() => itemStatus(page, world, itemId), { timeout: 15_000 }).toBe("adopted");
  await capsule(page).getByRole("button", { name: "退出 live mode", exact: true }).click();
  await expect(capsule(page)).toHaveCount(0);
  await expect(bar(page).locator("[data-proposal-toggle]")).toContainText("提议 1 条");
  await expect(bar(page).locator("[data-proposal-pending]")).toHaveCount(0);
  await expect(bar(page).getByRole("button", { name: "进入 live mode" })).toHaveCount(0);
  await shoot(page, "3-after-exit.png");
});
