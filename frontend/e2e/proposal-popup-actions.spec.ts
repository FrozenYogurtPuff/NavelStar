import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";
import { enterFromDirectory } from "./lib/openThread";
import { railItem } from "./lib/nav";
import { allProposalSectionsOpen, openProposalPopup, proposalBar, proposalPopup } from "./lib/proposalBar";

/*
  第二期 5.2 补（作者 11-16，exp EXP-BATCH36，单子 order-tabs「5.2 补」）：输入框上面那一条往上弹出的那一栏——

  - 每一行右边「预览 / 应用 / 拒绝」（~~不要~~），处理过的「已采纳 · 撤回」「已拒绝 · 撤回」；
  - 顶上「多选」，勾上的那几条「全部应用」「全部拒绝」，只作用于勾上的；
  - **一打开就能按**：exp 在 6e1cfe5 上查到，进对话后点开弹出栏，五行的「应用」「不要」全灰（「这一条的卡还没读回来」），等 6 秒、滚对话都不亮，要先点「预览」。
    作者要在这一栏里直接应用 / 拒绝，不能要求先预览、也不能要求对话里那张卡已经画出来。

  判据（单子原话）：不在预览时打开弹出栏，第一条直接「应用」→ 正文真改了、那一行「已采纳 · 撤回」；第二条直接「拒绝」→「已拒绝 · 撤回」（真后端读回来核）。
  多选勾两条「全部拒绝」→ 只那两条被拒、其余待处理；再勾剩下的「全部应用」→ 剩下的全采纳。截图：没勾一张、勾两条一张（`.tmp/fe-proposal-popup/`）。

  夹具：同一轮五条正文改动——同一轮同类的合成一行（「正文修改 5」那一组），对话里**一张卡都不单画**，就是 exp 截图里那个样子：卡上那一份登记一条都没有，
  弹出栏的按钮只能靠自己读（`LiveDeckHost` 在弹出栏开着时挂，`liveDeckUi.listOpen`）。真浏览器、真后端，不拦网络。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-proposal-popup");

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

const EDITS = [
  { exact: "被潮气浸透一角", text: "被雨气浸透了半边" },
  { exact: "浆色也对不上", text: "浆色怎么也仿不出来" },
  { exact: "南市方向有火光", text: "南边坊里有火光" },
  { exact: "伍长应声下去", text: "伍长应了一声退下" },
  { exact: "隐约的铜铃声", text: "隐隐的铃声" },
] as const;

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const rowOf = (page: Page, itemId: string): Locator => proposalPopup(page).locator(`[data-proposal-row="${itemId}"]`);

type Item = { id: string; status: string };
async function statuses(page: Page, world: World, ids: readonly string[]): Promise<string[]> {
  const response = await page.request.get(`${world.baseURL}/api/change-items`);
  expect(response.ok()).toBe(true);
  const all = (await response.json()) as Item[];
  return ids.map((id) => all.find((one) => one.id === id)?.status ?? "missing");
}
async function chapter3(page: Page, world: World): Promise<string> {
  const response = await page.request.get(`${world.baseURL}/api/work`);
  expect(response.ok()).toBe(true);
  const book = (await response.json()) as { chapters: { id: string; text: string }[] };
  return book.chapters.find((one) => one.id === "c3")?.text ?? "";
}
async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("不在预览时打开弹出栏：一打开「应用」「拒绝」就按得下去——第一条应用（正文真改了、「已采纳 · 撤回」）、第二条拒绝（「已拒绝 · 撤回」）；多选勾两条「全部拒绝」只拒那两条，再勾剩下的「全部应用」", async ({
  page,
  world,
}) => {
  test.setTimeout(150_000);
  const [ids] = await proposeTextRounds(world, { threadId: "e2e-popup-actions", chapterId: "c3", rounds: [EDITS] });
  expect(ids).toHaveLength(5);
  const before = await chapter3(page, world);
  for (const edit of EDITS) expect(before, `样书第 3 章里没有「${edit.exact}」`).toContain(edit.exact);

  // 问的是行本身，不是分段：各段先都开着（作者 11-21 起按状态分段、缺省只开待处理，单子 order-proposal-sections；`allProposalSectionsOpen`）。
  await allProposalSectionsOpen(page);
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  await expect(proposalBar(page).locator("[data-proposal-pending]")).toHaveText("5 条待处理", { timeout: 30_000 });
  // 前提：五条合成一行，对话里一张卡都没单画（没有卡上那颗「应用」）——问的就是「不靠那张卡」。
  await expect(sidebar(page).locator('[data-collab-view="live"] [data-card-button="adopt"]')).toHaveCount(0);

  // —— 一打开就按得下去（不在预览：没有胶囊、那一条上没有「预览中」）——
  await openProposalPopup(page);
  await expect(proposalPopup(page).locator("[data-live-bar]")).toHaveCount(0);
  await expect(proposalBar(page).locator("[data-proposal-previewing]")).toHaveCount(0);
  const [first, second, third, fourth, fifth] = ids;
  const apply1 = rowOf(page, first).getByRole("button", { name: /^应用「/ });
  const reject2 = rowOf(page, second).getByRole("button", { name: /^拒绝「/ });
  // ~~全灰、等 6 秒也不亮~~：几百毫秒的读回来就亮（给 5 秒，比 exp 等的 6 秒短）。
  await expect(apply1).toBeEnabled({ timeout: 5_000 });
  await expect(reject2).toBeEnabled({ timeout: 5_000 });
  for (const id of ids) await expect(rowOf(page, id).getByRole("button", { name: /^(预览|应用|拒绝)「/ })).toHaveText(["预览", "应用", "拒绝"]);

  // —— 第一条「应用」：正文真改了，那一行「已采纳 · 撤回」——
  await apply1.click();
  await expect.poll(() => chapter3(page, world), { timeout: 15_000 }).toContain(EDITS[0].text);
  await expect(rowOf(page, first).locator("[data-proposal-done]")).toHaveText("已采纳");
  await expect(rowOf(page, first).getByRole("button", { name: /^撤回「/ })).toBeVisible();
  expect(await statuses(page, world, [first])).toEqual(["adopted"]);

  // —— 第二条「拒绝」：「已拒绝 · 撤回」，书里那一处没动 ——
  await reject2.click();
  await expect(rowOf(page, second).locator("[data-proposal-done]")).toHaveText("已拒绝", { timeout: 15_000 });
  await expect(rowOf(page, second).getByRole("button", { name: /^撤回「/ })).toBeVisible();
  await expect.poll(() => statuses(page, world, [second]), { timeout: 15_000 }).toEqual(["rejected"]);
  expect(await chapter3(page, world)).toContain(EDITS[1].exact);

  // —— 多选：一条没勾时两颗灰着（截一张），勾第三、第四条（截一张）→「全部拒绝」只拒那两条 ——
  await proposalPopup(page).getByRole("button", { name: "多选", exact: true }).click();
  const applyAll = proposalPopup(page).locator("[data-proposal-apply-all]");
  const rejectAll = proposalPopup(page).locator("[data-proposal-reject-all]");
  await expect(applyAll).toBeDisabled();
  await expect(rejectAll).toBeDisabled();
  // 处理过的两条不能勾。
  await expect(rowOf(page, first).locator("[data-proposal-pick]")).toBeDisabled();
  await expect(rowOf(page, second).locator("[data-proposal-pick]")).toBeDisabled();
  await shoot(page, "1-多选-没勾.png");
  await rowOf(page, third).locator("[data-proposal-pick]").check();
  await rowOf(page, fourth).locator("[data-proposal-pick]").check();
  await expect(rejectAll).toBeEnabled();
  await expect(applyAll).toBeEnabled();
  await shoot(page, "2-多选-勾两条.png");
  await rejectAll.click();
  await expect.poll(() => statuses(page, world, ids), { timeout: 15_000 }).toEqual(["adopted", "rejected", "rejected", "rejected", "pending"]);
  await expect(rowOf(page, third).locator("[data-proposal-done]")).toHaveText("已拒绝");
  await expect(rowOf(page, fourth).locator("[data-proposal-done]")).toHaveText("已拒绝");

  // —— 再勾剩下那一条「全部应用」：剩下的全采纳 ——
  await rowOf(page, fifth).locator("[data-proposal-pick]").check();
  await expect(applyAll).toBeEnabled();
  await applyAll.click();
  await expect.poll(() => statuses(page, world, ids), { timeout: 15_000 }).toEqual(["adopted", "rejected", "rejected", "rejected", "adopted"]);
  await expect.poll(() => chapter3(page, world), { timeout: 15_000 }).toContain(EDITS[4].text);
  const after = await chapter3(page, world);
  for (const edit of [EDITS[1], EDITS[2], EDITS[3]]) expect(after, `拒掉的那一处「${edit.exact}」不该动`).toContain(edit.exact);
  // 一路都没进预览。
  await expect(proposalPopup(page).locator("[data-live-bar]")).toHaveCount(0);
  await expect(proposalBar(page).locator("[data-proposal-pending]")).toHaveCount(0);
});
