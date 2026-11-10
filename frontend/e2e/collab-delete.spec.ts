import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { readChapterTextFromDisk } from "./lib/db";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { enterFromDirectory } from "./lib/openThread";

/**
 * 删协作记录（作者 10-07：「历史协作可以删除单轮，或删除整个thread。在最外部thread list中可以删除 thread，删除x在右上角，hover可见；
 * thread里可以删除某一轮，也是删除x在右上角hover可见。」；order-fe-collab-delete）。真后端、真浏览器，不拦网络。
 *
 * 一条两轮的对话（产品路径真跑出来的：`proposeToolRounds`）：第 1 轮一条待处理；第 2 轮两条——采纳那条正文改写、新资料卡留着待处理
 * （两条不同类：同类的会叠成一组，「应用」得先摊开）。
 * 删第 2 轮 → 刷新：只剩第 1 轮、第 2 轮那条待处理的提议没了、采纳进书里的那一句还在书里 → 删整条 → 刷新：目录里没了。
 * × 平时看不见、指到才出来（量的是算出来的不透明度）。截图在仓库根的 `.tmp/collab-delete/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/collab-delete");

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

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page) => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');
const opacity = (target: Locator) => target.evaluate((node) => getComputedStyle(node).opacity);

async function openConversation(page: Page) {
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  // 刷新以后可能回到了原来开着的那一条（单 32）：等开页那一下落定，眼前不是目录就先点「历史」再点那一行（`lib/openThread.ts`）。
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  await expect(rounds(page).first()).toBeVisible({ timeout: 30_000 });
}

async function shoot(page: Page, target: Locator, name: string, pad = 12) {
  await mkdir(SHOTS, { recursive: true });
  const box = await target.boundingBox();
  if (box === null) throw new Error(`量不到 ${name}`);
  await page.screenshot({
    path: resolve(SHOTS, name),
    animations: "disabled",
    clip: { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + pad * 2, height: box.height + pad * 2 },
  });
}

async function itemIds(page: Page, world: World): Promise<string[]> {
  const items = (await (await page.request.get(`${world.baseURL}/api/change-items`)).json()) as { id: string }[];
  return items.map((one) => one.id);
}

test("删第二轮：刷新只剩第一轮、它那条待处理的没了、采纳进书里的还在；再删整条：刷新目录里没了", async ({ page, world }) => {
  const prose = (exact: string, next: string) => ({
    tool: "propose_text_change",
    args: { chapter_id: "c3", action: "replace_exact", exact_text: exact, new_text: next, rationale: "e2e" },
  });
  const [first, second] = await proposeToolRounds(world, {
    threadId: "e2e-collab-delete",
    chapterId: "c3",
    rounds: [
      [prose("南市方向有火光", "南边坊里有火光")],
      [
        prose("被潮气浸透一角", "被雨气浸透了半边"),
        {
          tool: "propose_material",
          args: { action: "add", id: null, title: "沈砚手札", body: "他随身带着的手札。", use_when: "写到沈砚时", after_id: "m2", rationale: "e2e" },
        },
      ],
    ],
  });
  expect(first).toHaveLength(1);
  expect(second).toHaveLength(2);

  await page.goto("/");
  await openConversation(page);
  await expect(rounds(page)).toHaveCount(2);

  // 第 2 轮：采纳第一条（真写进书里），第二条留着待处理。
  const secondRound = rounds(page).nth(1);
  const adopted = secondRound.locator(`[data-proposed-item-id="${second[0]}"]`);
  await expect(adopted.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 30_000 });
  await adopted.getByRole("button", { name: "应用" }).click();
  await expect(adopted.locator("[data-settled-tag]")).toHaveText("已采纳", { timeout: 15_000 });
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, "青绫纸")).toContain("被雨气浸透了半边");

  // × 平时看不见；指到这一轮才出来。键盘落到第 1 轮里面时，第 1 轮的 × 也出来。
  await page.mouse.move(2, 2);
  const roundX = secondRound.getByRole("button", { name: "删除这一轮" });
  await expect.poll(() => opacity(roundX)).toBe("0");
  // 这一轮的抬头挪到协作栏中间（顶上那张「上下文」卡浮着、会盖住它），再指上去。
  await secondRound.evaluate((node) => {
    const pane = node.closest<HTMLElement>('[data-collab-scroll="live"]');
    if (pane === null) return;
    pane.scrollTop += node.getBoundingClientRect().top - pane.getBoundingClientRect().top - pane.clientHeight / 2;
  });
  await secondRound.hover({ position: { x: 40, y: 20 } });
  await expect.poll(() => opacity(roundX)).toBe("1");
  {
    await mkdir(SHOTS, { recursive: true });
    const box = await secondRound.boundingBox();
    if (box === null) throw new Error("量不到第 2 轮");
    await page.screenshot({
      path: resolve(SHOTS, "2-round-hover-x.png"),
      animations: "disabled",
      clip: { x: box.x - 12, y: box.y - 12, width: box.width + 24, height: 150 },
    });
  }
  await rounds(page).nth(0).getByRole("button", { name: "删除这一轮" }).focus();
  await expect.poll(() => opacity(rounds(page).nth(0).getByRole("button", { name: "删除这一轮" }))).toBe("1");

  // 删第 2 轮：确认框说清会一起没的。
  await secondRound.hover();
  await roundX.click();
  const dialog = page.getByRole("alertdialog", { name: "删除这一轮" });
  await expect(dialog).toContainText(
    "删除这一轮？这一轮的对话和它提的 2 条改动提议会一起删掉。其中 1 条还没处理。已经采纳进书里的改动不会撤回。",
  );
  await expect(dialog.getByRole("button", { name: "取消" })).toBeFocused();
  await page.mouse.move(2, 2);
  await shoot(page, dialog, "3-confirm-round.png");
  await dialog.getByRole("button", { name: "删除" }).click();
  await expect(rounds(page)).toHaveCount(1);

  // 刷新：只剩第 1 轮；第 2 轮那两条提议的记录都没了；采纳进书里的那一句还在书里。
  await page.reload();
  await openConversation(page);
  await expect(rounds(page)).toHaveCount(1);
  await expect(rounds(page).first()).toContainText("第 1 轮：请改这几处");
  const left = await itemIds(page, world);
  expect(left).toEqual(expect.arrayContaining(first));
  expect(left).not.toContain(second[0]);
  expect(left).not.toContain(second[1]);
  expect(readChapterTextFromDisk(world.packagePath, "青绫纸")).toContain("被雨气浸透了半边");

  // 删整条：目录里那一行右上角的 ×，指到才出来。
  await sidebar(page).getByRole("button", { name: "历史", exact: true }).click();
  const row = sidebar(page).locator('[data-thread-row="e2e-collab-delete"]');
  await expect(row).toBeVisible();
  const threadX = row.getByRole("button", { name: "删除这条对话" });
  await page.mouse.move(2, 2);
  await expect.poll(() => opacity(threadX)).toBe("0");
  await row.hover();
  await expect.poll(() => opacity(threadX)).toBe("1");
  await shoot(page, row, "1-list-hover-x.png", 24);
  await threadX.click();
  const threadDialog = page.getByRole("alertdialog", { name: "删除这条对话" });
  await expect(threadDialog).toContainText("删除这条对话？里面 1 轮对话和 1 条改动提议会一起删掉。其中 1 条还没处理。");
  await page.mouse.move(2, 2);
  await shoot(page, threadDialog, "4-confirm-thread.png");
  await threadDialog.getByRole("button", { name: "删除" }).click();
  await expect(row).toHaveCount(0);

  await page.reload();
  await page.getByRole("button", { name: "创作", exact: true }).click();
  // 目录读回来了才问（三个筛选是读回来之后才画的那一层）。
  await expect(sidebar(page).getByRole("group", { name: "筛选" })).toBeVisible();
  await expect(sidebar(page).locator('[data-thread-row="e2e-collab-delete"]')).toHaveCount(0);
  expect(await itemIds(page, world)).toEqual([]);
  // 书里照旧是采纳过的那一句：删协作记录不撤回作品。
  expect(readChapterTextFromDisk(world.packagePath, "青绫纸")).toContain("被雨气浸透了半边");
});
