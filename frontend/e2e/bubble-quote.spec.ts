import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleEchoWorld, type World } from "./lib/world";
import { enterFromDirectory } from "./lib/openThread";
import { railItem } from "./lib/nav";

/**
 * 对话气泡顶上的引用块（作者 10-11：「在卡片上附理由重新修改后……UI上没有显示是针对哪一个卡片的修改……请在输入中可以加上引用回复之类的
 * Blockquotes，类似：｜ 卡片：星见 巡 / 还是个二次元社恐笨蛋宅女……点击引用块时可以跳转到上文内容」；选方向同样标明引用的是哪一块）。
 * 真后端（样例书 + 回声模型，`startSampleEchoWorld`）、真浏览器，不拦网络。
 *
 * 库里先由产品路径造一条对话（`proposeToolRounds`）：第 1 轮提一张卡（改「沈砚」的描述）、第 2 轮给两个方向、后面几轮空话垫高。
 * - 卡上「继续抽卡」（~~「在此基础上修改」~~，作者 10-11 改名）写「还是个二次元社恐笨蛋宅女」发出去 → 新那一轮气泡顶上「卡片：沈砚」、下面那句话 → 滚到底、那张卡不在视野里 →
 *   点引用块 → 那张卡回到视野里；
 * - 点第 2 轮的「收在动作上」→ 新那一轮气泡顶上「方向：收在动作上 / 保留心理」、下面「按『收在动作上』这个方向写」→ 同样滚开再点 →
 *   那一块方向回到视野里；
 * - 刷新、从目录点回来：两条引用块还在（后端存下、读对话那一路带回来），方向块上「已按这个方向」还标在「收在动作上」上。
 *
 * 截图在仓库根的 `.tmp/be-bubble-quote/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/be-bubble-quote");

const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startSampleEchoWorld();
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

const SAID = "还是个二次元社恐笨蛋宅女";

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page) => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');
const pane = (page: Page) => sidebar(page).locator('[data-collab-scroll="live"]');
const quoteOf = (round: Locator) => round.locator("[data-round-quote]");

async function openConversation(page: Page) {
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  // 刷新以后可能回到了原来开着的那一条（单 32）：等开页那一下落定，眼前不是目录就先点「历史」再点那一行（`lib/openThread.ts`）。
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  await expect(rounds(page).first()).toBeVisible({ timeout: 30_000 });
}

/** 对话那一栏滚到底（作者往下翻开了）。 */
async function scrollToBottom(page: Page) {
  await pane(page).evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
}

async function shoot(page: Page, target: Locator, name: string, pad = 12) {
  await mkdir(SHOTS, { recursive: true });
  const box = await target.boundingBox();
  if (box === null) throw new Error(`量不到 ${name}`);
  await page.screenshot({
    path: resolve(SHOTS, name),
    clip: { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + pad * 2, height: box.height + pad * 2 },
  });
}

test("继续抽卡、选方向发出去的那一轮：气泡顶上引用块；点了跳回上文那一处；刷新之后还在", async ({ page, world }) => {
  const filler = Array.from({ length: 8 }, () => [] as { tool: string; args: Record<string, unknown> }[]);
  const [[cardId]] = await proposeToolRounds(world, {
    threadId: "e2e-bubble-quote",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_card",
          args: {
            action: "set_description", id: "k1", at: "origin", description: "巡夜司里最年轻的司吏，话少。",
            exists_from: "unchanged", exists_until: "unchanged", rationale: "e2e",
          },
        },
      ],
      [
        {
          tool: "offer_directions",
          args: {
            directions: [
              { id: "d1", title: "收在动作上", note: "不写心理，只留动作和对话。" },
              { id: "d2", title: "保留心理", note: "" },
            ],
          },
        },
      ],
      ...filler,
    ],
  });
  expect(cardId).toBeTruthy();

  await page.goto("/");
  await openConversation(page);
  await expect(rounds(page)).toHaveCount(10);
  const card = rounds(page).nth(0).locator(`[data-proposed-item-id="${cardId}"]`);
  await expect(card.locator("[data-card-title]")).toHaveText("沈砚", { timeout: 30_000 });

  // —— 卡那一路：卡上「继续抽卡」（~~「在此基础上修改」~~）写一句发出去 ——
  await card.getByRole("button", { name: "继续抽卡" }).click();
  await card.getByLabel("继续抽卡").fill(SAID);
  await card.getByRole("button", { name: "继续抽卡" }).click();
  const cardRound = rounds(page).nth(10);
  await expect(cardRound.getByText(`收到：${SAID}`, { exact: false })).toBeVisible({ timeout: 30_000 });
  await expect(quoteOf(cardRound)).toHaveText("卡片：沈砚");
  // 引用块在作者那句话上面，同一个气泡里。
  await expect(quoteOf(cardRound).locator("xpath=..")).toHaveText(`卡片：沈砚${SAID}`);
  await page.mouse.move(2, 2);
  await shoot(page, quoteOf(cardRound).locator("xpath=../.."), "1-card-quote-bubble.png");

  await scrollToBottom(page);
  await expect(card).not.toBeInViewport();
  await quoteOf(cardRound).click();
  await expect(card).toBeInViewport();
  // 闪着的那一刻（光晕 1.2 秒，开头 0.36 秒是满的）。
  await shoot(page, card, "3-card-flash-after-click.png", 16);

  // —— 方向那一路：点第 2 轮的「收在动作上」 ——
  const directions = rounds(page).nth(1).locator("[data-directions-call]");
  await directions.getByRole("button", { name: /^收在动作上/ }).click();
  const directionRound = rounds(page).nth(11);
  await expect(directionRound.getByText("收到：按「收在动作上」这个方向写", { exact: false })).toBeVisible({ timeout: 30_000 });
  await expect(quoteOf(directionRound)).toHaveText("方向：收在动作上 / 保留心理");
  await expect(quoteOf(directionRound).locator("xpath=..")).toHaveText("方向：收在动作上 / 保留心理按「收在动作上」这个方向写");
  await page.mouse.move(2, 2);
  await shoot(page, quoteOf(directionRound).locator("xpath=../.."), "2-direction-quote-bubble.png");

  await scrollToBottom(page);
  await expect(directions).not.toBeInViewport();
  await quoteOf(directionRound).click();
  await expect(directions).toBeInViewport();
  await shoot(page, directions, "4-directions-flash-after-click.png", 16);

  // —— 刷新：两条引用块还在（库里存下的），方向块的记号照存的标 ——
  await page.reload();
  await openConversation(page);
  await expect(rounds(page)).toHaveCount(12);
  await expect(quoteOf(rounds(page).nth(10))).toHaveText("卡片：沈砚");
  await expect(quoteOf(rounds(page).nth(11))).toHaveText("方向：收在动作上 / 保留心理");
  for (const index of [0, 1, 2, 9]) await expect(quoteOf(rounds(page).nth(index))).toHaveCount(0);
  const reloaded = rounds(page).nth(1).locator("[data-directions-call]");
  await expect(reloaded.getByRole("button", { name: /^收在动作上/ })).toHaveAttribute("aria-pressed", "true");
  await expect(reloaded.getByRole("button", { name: /^收在动作上/ })).toContainText("已按这个方向");
  await expect(reloaded.getByRole("button", { name: /^保留心理/ })).toHaveAttribute("aria-pressed", "false");

  // 刷新之后照样点得动：卡回到视野里。
  await scrollToBottom(page);
  const cardAgain = rounds(page).nth(0).locator(`[data-proposed-item-id="${cardId}"]`);
  await expect(cardAgain).not.toBeInViewport();
  await quoteOf(rounds(page).nth(10)).click();
  await expect(cardAgain).toBeInViewport();
});
