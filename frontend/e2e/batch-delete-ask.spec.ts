import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { enterFromDirectory } from "./lib/openThread";
import { railItem } from "./lib/nav";
import { openProposalPopup, proposalBar, proposalPopup } from "./lib/proposalBar";

/*
  BATCHDELETE 第 0 步「先止痛」（单子 `orders/order-batch-delete.md` 的「PLAN 回复」，CONTROL 11-21）：作者勾了一大串删章按「全部应用」，
  ~~一条一个框、108 条点 108 下~~，只弹一个框；点了「删除」照旧逐条采纳。按取消一条都不采纳。

  判据：
  1. 样书后面加一卷 108 章、同一轮提 108 条删章 → 弹出栏多选、全选、「全部应用」→ **一个**应用里的确认框（`[data-confirm-delete]`），写着
     「删除这 108 章？」「第 9–116 章」和去重的数；浏览器原生的确认框一次都没弹 → 截图 → 「删除」→ 108 条都是已采纳、书里那 108 章没了。
  2. 两章 + 一个时间点 → 「全部应用」→ 一个框，分「章（2）」「时间点（1）」两段 → 「取消」→ 三条都还是待处理、书一个字没动、停下那一句「已取消」。

  真浏览器、真后端，不拦网络。截图放 `.tmp/fe-batch-0/`。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-batch-0");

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

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const dialog = (page: Page): Locator => page.locator("[data-confirm-delete]");

/** 后端认的 id 形状（26 位、Crockford 那一套字）：一个字母 + 25 位数字。 */
const ulid = (kind: string, n: number): string => `${kind}${String(n).padStart(25, "0")}`;

type Book = { chapters: { id: string }[]; timeNodes: { id: string }[] };
async function book(page: Page, world: World): Promise<Book> {
  const response = await page.request.get(`${world.baseURL}/api/work`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as Book;
}
async function statuses(page: Page, world: World, ids: readonly string[]): Promise<string[]> {
  const response = await page.request.get(`${world.baseURL}/api/change-items`);
  expect(response.ok()).toBe(true);
  const all = (await response.json()) as { id: string; status: string }[];
  return ids.map((id) => all.find((one) => one.id === id)?.status ?? "missing");
}
/** 浏览器原生的确认框（`window.confirm`）弹了几次：弹了就按取消，记一次。 */
function countNativeDialogs(page: Page): () => number {
  let count = 0;
  page.on("dialog", (native) => {
    count += 1;
    void native.dismiss();
  });
  return () => count;
}
async function openThreadAndPickAll(page: Page, pending: string): Promise<void> {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  await expect(proposalBar(page).locator("[data-proposal-pending]")).toHaveText(pending, { timeout: 60_000 });
  await openProposalPopup(page);
  await proposalPopup(page).getByRole("button", { name: "多选", exact: true }).click();
  await proposalPopup(page).getByRole("button", { name: "全选", exact: true }).click();
  const applyAll = proposalPopup(page).locator("[data-proposal-apply-all]");
  await expect(applyAll).toBeEnabled({ timeout: 15_000 });
  await applyAll.click();
}

test("「全部应用」108 条删章：只弹一个框（应用里的确认框，不是浏览器的），写着 108 章、第 9–116 章和去重的数；点「删除」108 条都采纳、那一卷的章都没了", async ({
  page,
  world,
}) => {
  test.setTimeout(420_000);
  // 样书卷一六章、卷二两章；后面加一卷 108 章（第 9–116 章）。
  const volume = ulid("V", 3);
  const made = await page.request.post(`${world.baseURL}/api/volumes`, { data: { id: volume, position: 2, title: "卷三 · 试删" } });
  expect(made.ok(), await made.text()).toBe(true);
  const chapters = Array.from({ length: 108 }, (_, index) => ulid("C", index + 1));
  for (const [index, id] of chapters.entries()) {
    const response = await page.request.post(`${world.baseURL}/api/chapters`, {
      data: { id, volumeId: volume, position: index, title: `试删${index + 1}`, text: `第 ${index + 1} 章的正文。` },
    });
    expect(response.ok(), await response.text()).toBe(true);
  }
  expect((await book(page, world)).chapters).toHaveLength(116);
  // 分三轮、每轮 36 条：假模型一轮最多调 50 次（pydantic-ai 的 `request_limit`），一轮提不下 108 条。弹出栏列的是这条对话全部的提议，「全选」照样勾上 108 条。
  const calls = chapters.map((id, index) => ({ tool: "propose_chapter", args: { action: "remove", id, rationale: `试删第 ${index + 9} 章` } }));
  const ids = (
    await proposeToolRounds(world, {
      threadId: "e2e-batch-delete-108",
      chapterId: "c3",
      rounds: [calls.slice(0, 36), calls.slice(36, 72), calls.slice(72)],
    })
  ).flat();
  expect(ids).toHaveLength(108);

  const native = countNativeDialogs(page);
  await openThreadAndPickAll(page, "108 条待处理");

  // —— 一个框：应用里的确认框，写着几章、哪几章、去重的数 ——
  await expect(dialog(page)).toHaveCount(1, { timeout: 30_000 });
  const message = dialog(page).getByRole("alertdialog", { name: "一起删除" });
  await expect(message).toContainText("删除这 108 章？");
  await expect(message).toContainText("第 9–116 章");
  await expect(message).toContainText("0 处对应正文会消失");
  await expect(message).toContainText("0 个节拍会跟着删掉");
  await expect(message).toContainText("0 条协作脉络会失去它钉着的章");
  await expect(message).toContainText("这些章的正文会一起删掉。协作脉络本身不删，还能读。");
  expect(native()).toBe(0);
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, "1-全部应用-108条删章-一个框.png"), animations: "disabled" });

  // —— 「删除」：照旧逐条采纳，108 条都成，书里那一卷的章都没了；再没有别的框 ——
  await message.getByRole("button", { name: "删除", exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect.poll(async () => (await statuses(page, world, ids)).filter((one) => one === "adopted").length, { timeout: 300_000, intervals: [2_000] }).toBe(108);
  const after = await book(page, world);
  expect(after.chapters).toHaveLength(8);
  expect(after.chapters.some((one) => chapters.includes(one.id))).toBe(false);
  expect(native()).toBe(0);
  await expect(dialog(page)).toHaveCount(0);
});

test("两章 + 一个时间点「全部应用」：一个框分「章（2）」「时间点（1）」两段；按「取消」三条都还是待处理、书一个字没动、停在第 1 条「已取消」", async ({
  page,
  world,
}) => {
  test.setTimeout(180_000);
  const [ids] = await proposeToolRounds(world, {
    threadId: "e2e-batch-delete-cancel",
    chapterId: "c3",
    rounds: [
      [
        { tool: "propose_chapter", args: { action: "remove", id: "c7", rationale: "删旧档重启" } },
        { tool: "propose_chapter", args: { action: "remove", id: "c8", rationale: "删认纸" } },
        {
          tool: "propose_time_point",
          args: { action: "remove", id: "t0", parent_id: null, after_id: null, title: null, description: null, rationale: "三年前那一刻不要了" },
        },
      ],
    ],
  });
  expect(ids).toHaveLength(3);
  const before = await book(page, world);

  const native = countNativeDialogs(page);
  await openThreadAndPickAll(page, "3 条待处理");

  await expect(dialog(page)).toHaveCount(1, { timeout: 30_000 });
  const message = dialog(page).getByRole("alertdialog", { name: "一起删除" });
  await expect(message).toContainText("删除这 3 项？");
  await expect(message).toContainText("章（2）");
  await expect(message).toContainText("「第7章 旧档重启」、「第8章 认纸」");
  await expect(message).toContainText("时间点（1）");
  await expect(message).toContainText("「三年前」");
  expect(native()).toBe(0);
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, "2-两章加一个时间点-一个框.png"), animations: "disabled" });

  await message.getByRole("button", { name: "取消", exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(proposalPopup(page).locator("[data-proposal-note]")).toContainText("已取消");
  expect(await statuses(page, world, ids)).toEqual(["pending", "pending", "pending"]);
  const after = await book(page, world);
  expect(after.chapters.map((one) => one.id)).toEqual(before.chapters.map((one) => one.id));
  expect(after.timeNodes.map((one) => one.id)).toEqual(before.timeNodes.map((one) => one.id));
  expect(native()).toBe(0);
});
