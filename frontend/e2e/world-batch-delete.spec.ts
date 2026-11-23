import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { previewJumps } from "./lib/cardJump";
import { railItem } from "./lib/nav";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";

/*
  BATCHDELETE 第 4 步 4b（作者 11-21「正文、故事线、大纲、设定卡、参考资料等都要支持批量删除」；单子 `orders/order-batch-delete-4.md`）：设定卡、参考资料多选删除。
  真浏览器、真后端，不拦网络：
  1. 设定卡：开「多选」，勾第一张概念卡、Shift 点第三张 → 前三张勾上（中间那张事先锁上：锁只管 AI，作者自己照样删得掉），再勾一张关系卡 →「删除 4 项」→
     **一个**框，连带几张关系卡同后端影响面（`POST /deletions/impact`）那一份 → 删 → 书里都没了（连带的关系卡也没了）、设定页那一行一笔 → 撤回一下整批回来，
     卡的名字、描述、两端逐字和删之前一样。
  2. 参考资料：勾两份 → 一个框 → 删 → 底下那一行一笔「已删除 2 份资料」→ 撤回整批回来，逐字一样。
  3. 画着 AI 影子时两页的「多选」灰着、悬停说为什么。
  四张截图（两页各一张勾了几项、一张确认框）放 `.tmp/batch-delete-4b/`。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/batch-delete-4b");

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

type Concept = { id: string; title: string; description: string; type: string };
type Relation = { id: string; aId: string; bId: string; value: string; description: string; type: string };
type Material = { id: string; title: string; body: string; useWhen: string };
type Book = { concepts: Concept[]; relations: Relation[]; materials: Material[] };
type Impact = { sections: { kind: string; count: number; impact: Record<string, number> }[]; missing: unknown[] };

async function api(page: Page, world: World, method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
  const response = method === "GET" ? await page.request.get(`${world.baseURL}/api${path}`) : await page.request.post(`${world.baseURL}/api${path}`, { data: body });
  expect(response.ok(), `${method} ${path}`).toBe(true);
  return response.json();
}
const book = async (page: Page, world: World): Promise<Book> => (await api(page, world, "GET", "/work")) as Book;

/** 左栏那一列（页名、多选、搜索、清单）。 */
const rail = (page: Page): Locator => page.locator("aside:has([data-world-list])").first();
/** 一行前面那一个勾：认行上的 id（名字在竖条、卡里也出现）。 */
const boxOf = (page: Page, attr: "data-setting-row" | "data-material-row", id: string): Locator =>
  rail(page).locator(`div:has(> [${attr}="${id}"]) > [data-select-box]`);
const undoBar = (page: Page): Locator => page.locator("[data-delete-undo]");
/** 按钮旁边那一句（`liveLockedStep`，同 `live-locked-menu.spec.ts`）。 */
const lockedReason = (what: string) => `正在审阅提议，先不能${what}。退出审阅，或者把待处理的提议处理完。`;

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

async function openPage(page: Page, name: "设定卡" | "参考资料") {
  await page.goto("/");
  await railItem(page, name).click();
  await expect(rail(page)).toBeVisible();
}

test("设定卡：Shift 勾三张概念卡（中间那张锁着）+ 一张关系卡 → 一个框（连带数同后端）→ 删 → 设定页那一行一笔 → 撤回整批回来，逐字一样", async ({ page, world }) => {
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  await openPage(page, "设定卡");
  // 屏幕上概念卡那几行的先后（按标题排）：勾第一张、Shift 点第三张。
  const shown = await rail(page).locator('[data-card-kind="concept"]').evaluateAll((rows) => rows.map((row) => row.getAttribute("data-setting-row") ?? ""));
  expect(shown.length).toBeGreaterThanOrEqual(4);
  const picked = shown.slice(0, 3);
  const before = await book(page, world);
  const relation = before.relations.find((one) => !picked.includes(one.aId) && !picked.includes(one.bId)) ?? before.relations[0];
  // 中间那张锁上，重开一次页面让行上画出锁来。
  await api(page, world, "POST", "/locks/toggle", { kind: "card", id: picked[1] });
  await openPage(page, "设定卡");
  await rail(page).getByRole("button", { name: "多选", exact: true }).click();
  const items = [...picked.map((id) => ({ kind: "concept", id })), { kind: "relation", id: relation.id }];
  const expected = (await api(page, world, "POST", "/deletions/impact", { items })) as Impact;
  const cascade = expected.sections.find((one) => one.kind === "concept")?.impact.relations ?? -1;
  const doomedRelations = before.relations.filter((one) => one.id === relation.id || picked.includes(one.aId) || picked.includes(one.bId));
  // 连带的 = 一端连着这三张的关系卡，本身勾了的那一张不算。
  expect(cascade).toBe(doomedRelations.length - 1);

  await boxOf(page, "data-setting-row", picked[0]).click();
  await boxOf(page, "data-setting-row", picked[2]).click({ modifiers: ["Shift"] });
  await boxOf(page, "data-setting-row", relation.id).click();
  for (const id of [...picked, relation.id]) await expect(boxOf(page, "data-setting-row", id)).toBeChecked();
  await expect(boxOf(page, "data-setting-row", shown[3])).not.toBeChecked();
  const remove = rail(page).getByRole("button", { name: "删除 4 项" });
  await expect(remove).toBeEnabled();
  await page.mouse.move(2, 2);
  await shoot(page, "1-cards-picked.png");

  await remove.click();
  const dialog = page.getByRole("alertdialog", { name: "删除设定卡" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("删除这 4 项？");
  await expect(dialog).toContainText("概念卡（3）");
  await expect(dialog).toContainText(picked.map((id) => `「${before.concepts.find((one) => one.id === id)?.title}」`).join("、"));
  // 框里的数就是后端影响面那一份（后端去重、本身勾了的那一张不算）。
  await expect(dialog).toContainText(`${cascade} 张关系卡会跟着删掉`);
  await expect(dialog).toContainText("关系卡（1）");
  await shoot(page, "2-cards-confirm.png");

  await dialog.getByRole("button", { name: "删除", exact: true }).click();
  const line = page.locator("[data-card-undo]");
  await expect(line).toContainText(`已删除 3 张概念卡、1 张关系卡${cascade > 0 ? `（连同 ${cascade} 张关系卡）` : ""}。`);
  for (const id of [...picked, ...doomedRelations.map((one) => one.id)]) await expect(rail(page).locator(`[data-setting-row="${id}"]`)).toHaveCount(0);
  const gone = await book(page, world);
  expect(gone.concepts.filter((one) => picked.includes(one.id))).toEqual([]);
  expect(gone.relations.filter((one) => doomedRelations.some((doomed) => doomed.id === one.id))).toEqual([]);
  expect(gone.concepts).toHaveLength(before.concepts.length - 3);
  // 一个框：应用里那一个，没有一个系统确认框；底下那一行没有这一笔。
  expect(dialogs).toEqual([]);
  await expect(undoBar(page)).toHaveCount(0);

  await line.getByRole("button", { name: "撤回删除", exact: true }).click();
  await expect(line).toContainText("已撤回删除 3 张概念卡、1 张关系卡");
  for (const id of [...picked, ...doomedRelations.map((one) => one.id)]) await expect(rail(page).locator(`[data-setting-row="${id}"]`)).toHaveCount(1);
  const back = await book(page, world);
  expect(back.concepts.map((one) => one.id).sort()).toEqual(before.concepts.map((one) => one.id).sort());
  expect(back.relations.map((one) => one.id).sort()).toEqual(before.relations.map((one) => one.id).sort());
  for (const one of before.concepts.filter((card) => picked.includes(card.id))) {
    const got = back.concepts.find((card) => card.id === one.id);
    expect([got?.title, got?.description, got?.type]).toEqual([one.title, one.description, one.type]);
  }
  for (const one of doomedRelations) {
    const got = back.relations.find((card) => card.id === one.id);
    expect([got?.aId, got?.bId, got?.value, got?.description]).toEqual([one.aId, one.bId, one.value, one.description]);
  }
});

test("参考资料：勾两份 → 一个框 → 删 → 底下一笔 → 撤回整批回来，逐字一样", async ({ page, world }) => {
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  const before = await book(page, world);
  expect(before.materials.length).toBeGreaterThanOrEqual(2);
  const [first, second] = before.materials;
  await api(page, world, "POST", "/locks/toggle", { kind: "material", id: second.id });
  await openPage(page, "参考资料");
  await rail(page).getByRole("button", { name: "多选", exact: true }).click();
  await boxOf(page, "data-material-row", first.id).click();
  await boxOf(page, "data-material-row", second.id).click({ modifiers: ["Shift"] });
  const remove = rail(page).getByRole("button", { name: "删除 2 项" });
  await expect(remove).toBeEnabled();
  await page.mouse.move(2, 2);
  await shoot(page, "3-materials-picked.png");

  await remove.click();
  const dialog = page.getByRole("alertdialog", { name: "删除参考资料" });
  await expect(dialog).toContainText("删除这 2 份资料？");
  await expect(dialog).toContainText(`「${first.title}」、「${second.title}」`);
  await shoot(page, "4-materials-confirm.png");
  await dialog.getByRole("button", { name: "删除", exact: true }).click();
  await expect(undoBar(page)).toContainText("已删除 2 份资料");
  await undoBar(page).locator("[data-delete-undo-note]").hover();
  for (const one of [first, second]) await expect(rail(page).locator(`[data-material-row="${one.id}"]`)).toHaveCount(0);
  expect((await book(page, world)).materials).toHaveLength(before.materials.length - 2);
  expect(dialogs).toEqual([]);

  await undoBar(page).getByRole("button", { name: "撤回删除", exact: true }).click();
  await expect(undoBar(page)).toContainText("已撤回删除 2 份资料。");
  const back = await book(page, world);
  expect(back.materials.map((one) => one.id)).toEqual(before.materials.map((one) => one.id));
  for (const one of [first, second]) {
    const got = back.materials.find((item) => item.id === one.id);
    expect([got?.title, got?.body, got?.useWhen]).toEqual([one.title, one.body, one.useWhen]);
  }
});

test("画着 AI 影子时：设定卡、参考资料的「多选」灰着、悬停说为什么", async ({ page, world }) => {
  await proposeTextRounds(world, { threadId: "e2e-batch-delete-4b", chapterId: "c3", rounds: [[{ exact: "被潮气浸透一角", text: "被雨气浸透了半边" }]] });
  await page.goto("/");
  await railItem(page, "正文").click();
  // 进预览：点开第 3 章、侧栏那一轮的卡头 ↗（同 4a、`live-locked-menu.spec.ts`）。
  const tree = page.getByRole("complementary").first();
  await tree.locator('[data-tree-row="c3"] [data-chapter-row] > button').click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const card = previewJumps(sidebar, "第3章 青绫纸");
  await expect(card).toHaveCount(1, { timeout: 30_000 });
  await card.first().click();
  await expect(page.getByRole("group", { name: "审阅提议导航" }).locator("[data-live-count]")).toHaveText("1/1");

  for (const name of ["设定卡", "参考资料"] as const) {
    await railItem(page, name).click();
    await expect(rail(page)).toBeVisible();
    await expect(rail(page).getByRole("button", { name: "多选", exact: true })).toBeDisabled();
    await expect(rail(page).locator("[data-select-toggle]")).toHaveAttribute("title", lockedReason("删除"));
  }
});
