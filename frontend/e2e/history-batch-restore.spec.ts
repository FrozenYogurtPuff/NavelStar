import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { historyPage, openBookHistory, railItem } from "./lib/nav";
import { enterFromDirectory } from "./lib/openThread";
import { openProposalPopup, proposalBar, proposalPopup } from "./lib/proposalBar";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/*
  历史页里删除那一条的「撤回」，两种来源（BATCHDELETE 4b，CONTROL 11-24）。真浏览器、真后端，不拦网络。
  1. 章树多选删的一批（`POST /deletions`，墓碑上记批号）：时间线上合成一条「3 章」→ 按钮「撤回这一批」、旁边「这一批删的 3 章一起回来」→ 点了整批拿回
     （`POST /deletions/{batchId}/restore`，不碰 `/tombstones/…`——单拿其中一块后端回 409 `in_batch`，一样都拿不回）→ 三章逐字和删之前一样；
     那一条变「已撤回删除」；底下那一行不再挂「撤回删除」。
  2. 「全部应用」一起采纳删的（批号记在采纳记录上、墓碑上没有）：时间线上一条一条「AI 提议」，按钮照旧「撤回删除」（同提议卡上的「撤回」）→ 点一条，
     只那一章回来、那一张卡回到待处理，另一章照旧删着。
  截图放 `.tmp/history-batch-restore/`。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/history-batch-restore");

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

type Chapter = { id: string; title: string; text: string; outline: string; volumeId: string; position: number };

async function chapters(page: Page, world: World): Promise<Chapter[]> {
  const response = await page.request.get(`${world.baseURL}/api/work`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { chapters: Chapter[] }).chapters;
}
async function statuses(page: Page, world: World, ids: readonly string[]): Promise<string[]> {
  const response = await page.request.get(`${world.baseURL}/api/change-items`);
  expect(response.ok()).toBe(true);
  const all = (await response.json()) as { id: string; status: string }[];
  return ids.map((id) => all.find((one) => one.id === id)?.status ?? "missing");
}
const shape = (one: Chapter) => ({ id: one.id, title: one.title, text: one.text, outline: one.outline, volumeId: one.volumeId, position: one.position });

const tree = (page: Page): Locator => page.getByRole("complementary").first();
const box = (page: Page, name: string): Locator => tree(page).getByRole("checkbox", { name: `选中「${name}」` });
const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const undoBar = (page: Page): Locator => page.locator("[data-delete-undo]");

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("章树多选删的一批：历史页那一条「撤回这一批」整批拿回，三章逐字一样；那一条变已撤回、底下那一行不再挂撤回", async ({ page, world }) => {
  const dialogs: string[] = [];
  page.on("dialog", (native) => {
    dialogs.push(native.message());
    void native.dismiss();
  });
  const before = await chapters(page, world);
  await page.goto("/");
  await railItem(page, "正文").click();
  await tree(page).getByRole("button", { name: "多选" }).click();
  await box(page, "第3章 青绫纸").click();
  await box(page, "第5章 火班").click({ modifiers: ["Shift"] });
  await tree(page).getByRole("button", { name: "删除 3 项" }).click();
  await page.getByRole("alertdialog", { name: "删除章" }).getByRole("button", { name: "删除", exact: true }).click();
  await expect(undoBar(page)).toContainText("已删除 3 章");
  await expect.poll(async () => (await chapters(page, world)).length).toBe(before.length - 3);

  const posts: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") posts.push(new URL(request.url()).pathname);
  });
  const history = await openBookHistory(page);
  await expect(historyPage(page)).toBeVisible();
  const row = history.locator("[data-deletion-id]").filter({ hasText: "3 章" });
  await expect(row).toHaveCount(1);
  await expect(row).not.toContainText("内容「");
  await row.click();
  const detail = history.locator("[data-deletion-detail]");
  const restore = detail.getByRole("button", { name: "撤回这一批", exact: true });
  await expect(restore).toBeVisible();
  await expect(detail.locator("[data-deletion-batch-hint]")).toHaveText("这一批删的 3 章一起回来");
  await shoot(page, "1-batch-entry.png");

  await restore.click();
  await expect(history.getByRole("status").first()).toContainText("已撤回删除 3 章。");
  await expect(detail.locator("[data-deletion-restored]")).toBeVisible();
  await expect(row).toContainText("已撤回删除");
  expect(posts.filter((path) => path.startsWith("/api/deletions/") && path.endsWith("/restore"))).toHaveLength(1);
  expect(posts.filter((path) => path.startsWith("/api/tombstones/"))).toEqual([]);
  // 底下那一行（它 5 秒自己收，这时候多半已经收了）：挂着的话也不再是「撤回删除」。
  await expect(undoBar(page).getByRole("button", { name: "撤回删除", exact: true })).toHaveCount(0);
  await shoot(page, "2-batch-restored.png");

  const back = await chapters(page, world);
  expect(back.map(shape)).toEqual(before.map(shape));
  expect(dialogs).toEqual([]);
});

test("「全部应用」一起采纳删的两章：历史页一条一条，按钮照旧「撤回删除」（同提议卡上的「撤回」）；点一条只回来那一章", async ({ page, world }) => {
  test.setTimeout(240_000);
  const [ids] = await proposeToolRounds(world, {
    threadId: "e2e-history-batch-restore-adopt",
    chapterId: "c3",
    rounds: [
      [
        { tool: "propose_chapter", args: { action: "remove", id: "c4", rationale: "删南市" } },
        { tool: "propose_chapter", args: { action: "remove", id: "c7", rationale: "删旧档重启" } },
      ],
    ],
  });
  expect(ids).toHaveLength(2);
  const before = await chapters(page, world);
  page.on("dialog", (native) => void native.accept());
  await page.goto("/");
  await railItem(page, "正文").click();
  await tree(page).getByText("青绫纸", { exact: true }).click();
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  await expect(proposalBar(page).locator("[data-proposal-pending]")).toHaveText("2 条待处理", { timeout: 60_000 });
  await openProposalPopup(page);
  await proposalPopup(page).getByRole("button", { name: "多选", exact: true }).click();
  await proposalPopup(page).getByRole("button", { name: "全选", exact: true }).click();
  await proposalPopup(page).locator("[data-proposal-apply-all]").click();
  await page.locator("[data-confirm-delete]").getByRole("alertdialog", { name: "一起删除" }).getByRole("button", { name: "删除", exact: true }).click({ timeout: 30_000 });
  await expect.poll(() => statuses(page, world, ids), { timeout: 60_000 }).toEqual(["adopted", "adopted"]);

  const history = await openBookHistory(page);
  await expect(historyPage(page)).toBeVisible();
  const rows = history.locator("[data-deletion-id]");
  await expect(rows).toHaveCount(2);
  for (const title of ["南市", "旧档重启"]) await expect(rows.filter({ hasText: `章「${title}」` })).toContainText("AI 提议");
  await rows.filter({ hasText: "章「南市」" }).click();
  const detail = history.locator("[data-deletion-detail]");
  await expect(detail.getByRole("button", { name: "撤回这一批" })).toHaveCount(0);
  await expect(detail.locator("[data-deletion-batch-hint]")).toHaveCount(0);
  await expect(detail).toContainText("与提议卡上的「撤回」相同");
  await detail.getByRole("button", { name: "撤回删除", exact: true }).click();
  await expect(history.getByRole("status").first()).toContainText("已撤回删除章「南市」。");
  expect(await statuses(page, world, ids)).toEqual(["pending", "adopted"]);
  const after = await chapters(page, world);
  expect(after.find((one) => one.id === "c4")).toEqual(before.find((one) => one.id === "c4"));
  expect(after.some((one) => one.id === "c7")).toBe(false);
});
