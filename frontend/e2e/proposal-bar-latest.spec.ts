import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { enterFromDirectory } from "./lib/openThread";
import { railItem } from "./lib/nav";
import { allProposalSectionsOpen, openProposalPopup, proposalBar, proposalPopup } from "./lib/proposalBar";

/*
  第二期 5.2 补 2（作者 11-16，exp EXP-BATCH38，单子 order-tabs「5.2 补 2」）：输入框上面那一条「提议 5 条 · 5 条待处理 · 第 2 轮：和下一句「这条线」接上」，~~最新：第3章 青绫纸~~。

  - 冒号后面 = 最新那条提议的一句说明，和弹出栏那一行第二行同一处取；放不下截短加省略号，「提议 N 条 · M 条待处理」那一截永远完整。
  - 「第 N 轮」= 最新那条提议是第几轮提的，和对话里每一轮头上「第 2 轮」同一个数；最新一轮只讨论没提议时照样是那条提议自己的轮号。
  - 第 2 轮的都处理掉：fe 定——「最新那条」照弹出栏的次序（处理过的照算），还是「第 2 轮：……」。

  真浏览器、真后端（`proposeToolRounds` 走 `/agent/chat`）。截图在 `.tmp/fe-proposal-bar-latest/`。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-proposal-bar-latest");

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

const edit = (exact: string, next: string, rationale: string) => ({
  tool: "propose_text_change",
  args: { chapter_id: "c3", action: "replace_exact", exact_text: exact, new_text: next, rationale },
});
const LAST = "和下一句「这条线」接上";

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const latest = (page: Page): Locator => proposalBar(page).locator("[data-proposal-latest]");

async function openThread(page: Page, threadQuestion: RegExp, pending: number): Promise<void> {
  // 问的是行本身，不是分段：各段先都开着（作者 11-21 起按状态分段、缺省只开待处理，单子 order-proposal-sections；`allProposalSectionsOpen`）。
  await allProposalSectionsOpen(page);
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: threadQuestion }).first());
  await expect(proposalBar(page).locator("[data-proposal-pending]")).toHaveText(`${pending} 条待处理`, { timeout: 30_000 });
}

async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  const box = await proposalBar(page).boundingBox();
  if (box === null) throw new Error("量不到那一条");
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled", clip: { x: box.x - 16, y: box.y - 120, width: box.width + 32, height: box.height + 200 } });
}

test("两轮各提几条 →「第 2 轮：<第 2 轮最后那条的说明>」，和弹出栏最后一行第二行同一句、没有「最新：」；再来一轮只讨论 → 还是第 2 轮；第 2 轮的都拒掉 → 照弹出栏次序还是那一条", async ({
  page,
  world,
}) => {
  test.setTimeout(150_000);
  const [first, second] = await proposeToolRounds(world, {
    threadId: "e2e-bar-latest",
    chapterId: "c3",
    rounds: [
      [edit("被潮气浸透一角", "被雨气浸透了半边", "潮气写得更具体"), edit("浆色也对不上", "浆色怎么也仿不出来", "第一轮第二条")],
      [edit("南市方向有火光", "南边坊里有火光", "地名换成坊"), edit("伍长应声下去", "伍长应了一声退下", LAST)],
    ],
  });
  expect(first).toHaveLength(2);
  expect(second).toHaveLength(2);
  await openThread(page, /第 1 轮：请改这几处/, 4);
  await expect(latest(page)).toHaveText(`第 2 轮：${LAST}`);
  await expect(proposalBar(page)).not.toContainText("最新：");
  // 轮号和对话里那一轮头上的数是同一个：第 2 轮那一轮里有这一条的卡。
  await expect(sidebar(page).locator("article[data-round-index='1'] [data-round-ordinal]")).toHaveText("第 2 轮");
  // 说明和弹出栏最后一行第二行同一句。
  await openProposalPopup(page);
  await expect(proposalPopup(page).locator("[data-proposal-row]").last()).toContainText(LAST);
  await proposalBar(page).locator("[data-proposal-toggle]").click();
  await expect(proposalPopup(page)).toHaveCount(0);
  await shoot(page, "1-第2轮.png");

  // —— 再来一轮只讨论（这一轮一条都没提）：还是「第 2 轮：……」——
  await proposeToolRounds(world, { threadId: "e2e-bar-latest", chapterId: "c3", rounds: [[]] });
  await openThread(page, /第 1 轮：请改这几处/, 4);
  await expect(sidebar(page).locator("article[data-round-index]")).toHaveCount(3);
  await expect(latest(page)).toHaveText(`第 2 轮：${LAST}`);

  // —— 第 2 轮那两条都拒掉：照弹出栏的次序（处理过的照算），最新那条还是它 ——
  await openProposalPopup(page);
  for (const id of second) {
    const reject = proposalPopup(page).locator(`[data-proposal-row="${id}"]`).getByRole("button", { name: /^拒绝「/ });
    await expect(reject).toBeEnabled({ timeout: 5_000 });
    await reject.click();
    await expect(proposalPopup(page).locator(`[data-proposal-row="${id}"] [data-proposal-done]`)).toHaveText("已拒绝", { timeout: 15_000 });
  }
  await expect(proposalBar(page).locator("[data-proposal-pending]")).toHaveText("2 条待处理");
  await expect(latest(page)).toHaveText(`第 2 轮：${LAST}`);
});

test("说明太长：那一句截短加省略号、悬停看得到全句；「提议 N 条 · M 条待处理」那一截完整", async ({ page, world }) => {
  test.setTimeout(120_000);
  const long = "把这一句的语气收一收，和上一段沈砚拆信之前那一下的犹豫接上，再把「青绫纸」三个字挪到句尾，读起来像他自己在心里念出来的那样";
  await proposeToolRounds(world, {
    threadId: "e2e-bar-latest-long",
    chapterId: "c3",
    rounds: [[edit("被潮气浸透一角", "被雨气浸透了半边", "第一轮"), edit("浆色也对不上", "浆色怎么也仿不出来", long)]],
  });
  await openThread(page, /第 1 轮：请改这几处/, 2);
  await expect(latest(page)).toHaveText(`第 1 轮：${long}`);
  await expect(latest(page)).toHaveAttribute("title", `第 1 轮：${long}`);
  const measured = await proposalBar(page)
    .locator("[data-proposal-toggle]")
    .evaluate((toggle) => {
      const fits = (node: Element | null) => node !== null && (node as HTMLElement).scrollWidth <= (node as HTMLElement).clientWidth + 0.5;
      const latestNode = toggle.querySelector<HTMLElement>("[data-proposal-latest]")!;
      const box = toggle.getBoundingClientRect();
      const pending = toggle.querySelector<HTMLElement>("[data-proposal-pending]")!.getBoundingClientRect();
      return {
        latestCut: latestNode.scrollWidth > latestNode.clientWidth + 0.5,
        ellipsis: getComputedStyle(latestNode).textOverflow,
        countWhole: fits(toggle.firstElementChild),
        pendingWhole: fits(toggle.querySelector("[data-proposal-pending]")),
        pendingInside: pending.left >= box.left - 0.5 && pending.right <= box.right + 0.5,
      };
    });
  expect(measured, JSON.stringify(measured)).toEqual({ latestCut: true, ellipsis: "ellipsis", countWhole: true, pendingWhole: true, pendingInside: true });
  await shoot(page, "2-说明太长截短.png");
});
