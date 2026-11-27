import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page, type Request, type Response } from "@playwright/test";
import { openBookHistory, railItem } from "./lib/nav";
import { enterFromDirectory } from "./lib/openThread";
import { openProposalPopup, proposalBar, proposalPopup } from "./lib/proposalBar";
import { proposeToolRounds, startDecideWorld, type World } from "./lib/world";

/**
 * 采纳搬到后端 · 第 5 批（挪动 11 类 / 设置 2 类 / 8 类删除转墓碑，单子 order-adopt-b5，CONTROL 11-27 定 ①②③），真浏览器 + 真后端（`startDecideWorld`）：
 *
 * 1. AI 挪章（`chapter.move`）：后端采纳后章树顺序变化（拍图 1）→ 点「撤回」回到原样（拍图 2）；AI 那一路前端一笔都不写。
 * 2. AI 删资料（`material.remove`，转墓碑，CONTROL 11-27 定 ①）：后端采纳后资料消失 → 打开历史页「删除」栏看得到这条删除 → 点「撤回删除」拿回，
 *    资料正文与提示复原、提议卡回到待处理。
 * 3. 换分类设置（`card_category.settings` 带清值，CONTROL 11-27 定 ②③）：AI 不替作者清值（后端直回 `needs_author`）；作者点「应用」先弹确认框（拍图 3），
 *    点「取消」零 `adopt`、零写、零打点；点「删掉」带 `dropValues: true` 交给后端清值落地；点「撤回」连字段与各时间点卡值一并写回。
 * 4. AI 删卷（`volume.remove`，转墓碑）：后端采纳后空卷消失 → 点「撤回」复原原 id 与卷纲。
 * 5. 第 3 批附带发现（单子第 5 条）：同卷「删章 + 挪章」一起采纳不再 422，两笔带同一个批号全走后端落地。
 *
 * 截图在 `.tmp/adopt-b5/`（1440×900，`VITE_AGENTATION=off`）。
 */

const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startDecideWorld();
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
const SHOTS = resolve(HERE, "../../.tmp/adopt-b5");
const UNDO_CONFIRM = "撤回这一条？作品会改回采纳之前的样子。";
const IDENTITY = "01M5B500000000000000000001";

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const tree = (page: Page): Locator => page.getByRole("complementary").first();
const round = (page: Page, index: number): Locator => sidebar(page).locator(`article[data-round-index="${index}"]`);
const cards = (page: Page, index: number): Locator => round(page, index).locator("[data-proposed-item-id] li[data-fold-block]");
const cardOf = (page: Page, itemId: string): Locator => sidebar(page).locator(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`).first();
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });

type WorkShape = {
  volumes: { id: string; position: number; title: string; outline: string }[];
  chapters: { id: string; volumeId: string | null; position: number; title: string }[];
  materials: { id: string; position: number; title: string; useWhen: string; body: string }[];
  concepts: { id: string; title: string; fieldValues?: Record<string, Record<string, unknown>> }[];
  cardCategories: { id: string; kind: string; name: string; fields: { id: string; name: string }[] }[];
};

async function api<T = unknown>(world: World, method: string, route: string, body?: unknown): Promise<T> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status} ${await response.clone().text()}`).toBe(true);
  return (await response.json()) as T;
}

const readWork = (world: World) => api<WorkShape>(world, "GET", "/work");

const v1Order = async (world: World): Promise<string[]> =>
  (await readWork(world)).chapters
    .filter((one) => one.volumeId === "v1")
    .sort((a, b) => a.position - b.position)
    .map((one) => one.id);

async function historyCount(world: World): Promise<number> {
  const body = await api<unknown[] | { versions?: unknown[] }>(world, "GET", "/history");
  return Array.isArray(body) ? body.length : (body.versions ?? []).length;
}

type SeenReq = { method: string; path: string; body: string | null };

function watchRequests(page: Page): SeenReq[] {
  const seen: SeenReq[] = [];
  page.on("request", (request: Request) => {
    const url = new URL(request.url());
    seen.push({ method: request.method(), path: url.pathname.replace(/^\/api/, ""), body: request.postData() });
  });
  return seen;
}

function watchDialogs(page: Page): { seen: string[]; undo: () => void; acceptNext: () => void } {
  const seen: string[] = [];
  let undoing = false;
  let acceptOnce = false;
  page.on("dialog", (dialog) => {
    seen.push(dialog.message());
    if (acceptOnce) {
      acceptOnce = false;
      void dialog.accept();
    } else if (undoing && dialog.message() === UNDO_CONFIRM) {
      void dialog.accept();
    } else {
      void dialog.dismiss();
    }
  });
  return {
    seen,
    undo: () => {
      undoing = true;
    },
    acceptNext: () => {
      acceptOnce = true;
    },
  };
}

async function openChapter(page: Page, title: string) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await tree(page).getByText(title, { exact: true }).click();
  await expect(composer(page)).toBeVisible();
}

async function leaveReview(page: Page) {
  const exit = page.locator("[data-proposal-bar]").getByRole("button", { name: "退出审阅" });
  await exit.waitFor({ state: "visible", timeout: 10_000 }).catch(() => undefined);
  if (await exit.isVisible()) await exit.click();
  await expect(exit).toHaveCount(0, { timeout: 10_000 });
}

async function say(page: Page, words: string, answer: string | RegExp) {
  await composer(page).fill(words);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(sidebar(page).getByText(answer).first()).toBeVisible({ timeout: 45_000 });
}

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

async function openCapsule(page: Page): Promise<Locator> {
  const capsule = proposalPopup(page).getByRole("group", { name: "审阅提议导航" });
  await expect(proposalBar(page)).toBeVisible({ timeout: 30_000 });
  if (!(await capsule.isVisible())) await openProposalPopup(page);
  await expect(capsule).toBeVisible({ timeout: 15_000 });
  return capsule;
}

// ---------------------------------------------------------------------------
// 1. AI 挪章 → 章树顺序变化（拍图 1）→ 撤回回去（拍图 2）
// ---------------------------------------------------------------------------

test("AI 挪章（chapter.move）：后端采纳后章树顺序变化（拍图）→ 点「撤回」回到原样（拍图）；前端一笔都不写", async ({ page, world }) => {
  test.setTimeout(180_000);
  const dialogs = watchDialogs(page);
  const sent = watchRequests(page);
  const before = await v1Order(world);
  expect(before.slice(0, 2)).toEqual(["c1", "c2"]);

  await openChapter(page, "对质");
  await say(page, "把「入司」挪到「名册」后面", "提好了。");
  const card = cards(page, 0).first();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await leaveReview(page);

  await say(page, "可以，就这个", /已采纳：把章节「入司」挪到了「卷一 · 青绫」，排在「名册」后面（能撤回）/);
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  await expect.poll(async () => (await v1Order(world)).slice(0, 2), { timeout: 15_000 }).toEqual(["c2", "c1"]);
  const treeIds = () => tree(page).locator("[data-chapter-block]").evaluateAll((rows) => rows.map((one) => one.getAttribute("data-chapter-block")));
  await expect.poll(async () => (await treeIds()).slice(0, 2), { timeout: 15_000 }).toEqual(["c2", "c1"]);
  expect(dialogs.seen).toEqual([]);
  expect(sent.filter((one) => one.method === "PUT" && one.path.includes("/location"))).toEqual([]);
  expect(sent.filter((one) => one.method === "PATCH" && one.path.endsWith("/status"))).toEqual([]);
  expect(sent.filter((one) => one.path === "/change-items/adopt")).toEqual([]);
  await shoot(page, "1-ai-chapter-move-adopted.png");

  dialogs.undo();
  await card.getByRole("button", { name: "撤回" }).click();
  await expect.poll(() => v1Order(world), { timeout: 15_000 }).toEqual(before);
  await expect.poll(async () => (await treeIds()).slice(0, 2), { timeout: 15_000 }).toEqual(["c1", "c2"]);
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  expect(sent.filter((one) => one.method === "POST" && /\/change-items\/[^/]+\/undo$/.test(one.path))).toHaveLength(1);
  expect(sent.filter((one) => one.method === "PUT" && one.path.includes("/location"))).toEqual([]);
  expect(sent.filter((one) => one.path.endsWith("/revert"))).toEqual([]);
  await shoot(page, "2-ai-chapter-move-undone.png");
});

// ---------------------------------------------------------------------------
// 2. AI 删资料（转墓碑）→ 历史页「删除」栏出现 → 拿回复原（CONTROL 11-27 定 ①）
// ---------------------------------------------------------------------------

test("AI 删资料（material.remove，转墓碑）：后端采纳后消失 → 历史页「删除」栏出现 → 拿回后资料复原且提议回到待处理", async ({ page, world }) => {
  test.setTimeout(180_000);
  const dialogs = watchDialogs(page);
  const sent = watchRequests(page);
  const materialId = "01M5B5000000000000000000M2";
  await api(world, "POST", "/materials", {
    id: materialId,
    position: 2,
    title: "青绫抄件笔记",
    useWhen: "第 5 批删资料转墓碑验收时",
    body: "删掉后进历史页墓碑，拿回后正文与提示原样复原。",
  });
  const original = (await readWork(world)).materials.find((one) => one.id === materialId)!;
  expect(original.title).toBe("青绫抄件笔记");

  const [[itemId]] = await proposeToolRounds(world, {
    threadId: "e2e-b5-material-remove",
    chapterId: "c3",
    rounds: [[{
      tool: "propose_material",
      args: { action: "remove", id: materialId, after_id: null, title: null, use_when: null, body: null, rationale: "先删掉这份测试资料" },
    }]],
  });

  await openChapter(page, "青绫纸");
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  const card = cardOf(page, itemId);
  await expect(card.getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 30_000 });

  await say(page, "可以，就这个", /已采纳：删掉了参考资料「青绫抄件笔记」（能撤回）/);
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  await expect.poll(async () => (await readWork(world)).materials.some((one) => one.id === materialId), { timeout: 15_000 }).toBe(false);
  expect(sent.filter((one) => one.method === "DELETE" && one.path.includes("/materials/"))).toEqual([]);
  expect(sent.filter((one) => one.path === "/change-items/adopt")).toEqual([]);

  const history = await openBookHistory(page);
  await history.getByRole("button", { name: "删除", exact: true }).click();
  const row = history.locator("[data-deletion-id]").filter({ hasText: "青绫抄件笔记" });
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.click();
  const detail = history.locator("[data-deletion-detail]");
  await expect(detail).toContainText("青绫抄件笔记");
  dialogs.undo();
  await detail.locator("[data-deletion-restore]").click();
  await expect(history.getByRole("status").first()).toContainText("已撤回删除", { timeout: 15_000 });

  const back = (await readWork(world)).materials.find((one) => one.id === materialId);
  expect(back).toMatchObject({ id: original.id, title: original.title, useWhen: original.useWhen, body: original.body });
  const items = await api<{ kind: string; status: string }[]>(world, "GET", "/change-items");
  expect(items.find((one) => one.kind === "material.remove")?.status).toBe("pending");
});

// ---------------------------------------------------------------------------
// 3. 换分类设置（带清值）：AI 拒 → 作者点应用弹框（拍图 3）→ 取消零请求零打点 → 确认清值 → 撤回连值一起复原
// ---------------------------------------------------------------------------

test("换分类设置带清值（card_category.settings）：AI 不替作者清值；作者点「应用」先弹框（拍图）→ 取消不发不打点 → 确认清值 → 撤回复原值", async ({
  page,
  world,
}) => {
  test.setTimeout(180_000);
  const dialogs = watchDialogs(page);
  const sent = watchRequests(page);
  const people = (await readWork(world)).cardCategories.find((one) => one.kind === "concept" && one.name === "人物")!;
  await api(world, "PATCH", `/card-categories/${people.id}`, { fields: [{ id: IDENTITY, name: "身份", type: "text", options: [] }] });
  await api(world, "PUT", "/cards/concept/k1/field-values", { timePointId: null, values: { [IDENTITY]: "捕快" } });
  await api(world, "PUT", "/cards/concept/k1/field-values", { timePointId: "t1", values: { [IDENTITY]: "捕头" } });

  const [[itemId]] = await proposeToolRounds(world, {
    threadId: "e2e-b5-category-settings",
    chapterId: "c3",
    rounds: [[{
      tool: "propose_card_category",
      args: { action: "set_fields", kind: null, id: people.id, name: null, after_id: null, description: null, template: null, fields: [], rationale: "精简人物字段" },
    }]],
  });

  await openChapter(page, "青绫纸");
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  const card = cardOf(page, itemId);
  await expect(card.getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 30_000 });
  await expect(card).toContainText("会清掉 1 张卡上的值：「身份」1 张卡");

  // AI 不替作者清值：后端在 decide_proposals 里直接回 needs_author，不弹框、不清值。
  await say(page, "可以，就这个", /没采纳：/);
  await expect(page.getByRole("alertdialog", { name: "删掉有值的字段" })).toHaveCount(0);
  expect((await readWork(world)).concepts.find((one) => one.id === "k1")?.fieldValues?.[IDENTITY]).toEqual({ "": "捕快", t1: "捕头" });

  // 作者点「应用」→ 调后端之前先弹确认框（拍图 3）→ 点「取消」零 adopt、零 PATCH、零打点。
  const historyBeforeCancel = await historyCount(world);
  const reqCountBeforeClick = sent.length;
  await card.getByRole("button", { name: "应用", exact: true }).click();
  const asked = page.getByRole("alertdialog", { name: "删掉有值的字段" });
  await expect(asked).toContainText("1 张卡上有这一格的值，删掉会一起清掉：「身份」1 张");
  await shoot(page, "3-category-settings-drop.png");

  await asked.getByRole("button", { name: "取消", exact: true }).click();
  await expect(asked).toBeHidden();
  await page.waitForTimeout(500);
  const duringCancel = sent.slice(reqCountBeforeClick);
  expect(duringCancel.filter((one) => one.path === "/change-items/adopt")).toEqual([]);
  expect(duringCancel.filter((one) => one.method === "PATCH" && one.path.includes("/card-categories/"))).toEqual([]);
  expect(duringCancel.filter((one) => one.method === "POST" && one.path === "/history")).toEqual([]);
  expect(await historyCount(world)).toBe(historyBeforeCancel);
  expect((await readWork(world)).concepts.find((one) => one.id === "k1")?.fieldValues?.[IDENTITY]).toEqual({ "": "捕快", t1: "捕头" });

  // 再点「应用」→ 点「删掉」→ 带 dropValues: true 交给后端，字段与值清掉，前端不发 PATCH /card-categories。
  await card.getByRole("button", { name: "应用", exact: true }).click();
  await page.getByRole("alertdialog", { name: "删掉有值的字段" }).getByRole("button", { name: "删掉", exact: true }).click();
  await expect(card).toContainText("已采纳", { timeout: 30_000 });
  const adoptReqs = sent.filter((one) => one.method === "POST" && one.path === "/change-items/adopt");
  expect(adoptReqs).toHaveLength(1);
  expect(JSON.parse(adoptReqs[0].body ?? "{}").seen?.[itemId]?.dropValues).toBe(true);
  expect(sent.filter((one) => one.method === "PATCH" && one.path.includes("/card-categories/"))).toEqual([]);
  expect((await readWork(world)).cardCategories.find((one) => one.id === people.id)?.fields).toEqual([]);
  expect((await readWork(world)).concepts.find((one) => one.id === "k1")?.fieldValues?.[IDENTITY] ?? null).toBeNull();

  // 撤回：走 POST …/undo，字段表与 k1 两个时间点的值一并回来。
  dialogs.undo();
  await card.getByRole("button", { name: "撤回", exact: true }).click();
  await expect(card.getByRole("button", { name: "应用", exact: true })).toBeVisible({ timeout: 30_000 });
  expect((await readWork(world)).cardCategories.find((one) => one.id === people.id)?.fields.map((one) => one.id)).toEqual([IDENTITY]);
  expect((await readWork(world)).concepts.find((one) => one.id === "k1")?.fieldValues?.[IDENTITY]).toEqual({ "": "捕快", t1: "捕头" });
});

// ---------------------------------------------------------------------------
// 4. AI 删卷（volume.remove，转墓碑）→ 消失 → 撤回复原卷与卷纲
// ---------------------------------------------------------------------------

test("AI 删卷（volume.remove，转墓碑）：后端采纳后空卷消失 → 点「撤回」复原原 id 与卷纲", async ({ page, world }) => {
  test.setTimeout(180_000);
  const dialogs = watchDialogs(page);
  const sent = watchRequests(page);
  const volId = "01M5B5000000000000000000V3";
  await api(world, "POST", "/volumes", { id: volId, position: 2, title: "卷三 · 番外" });
  await api(world, "PUT", `/volumes/${volId}/outline`, { text: "留给番外的卷纲。" });

  const [[itemId]] = await proposeToolRounds(world, {
    threadId: "e2e-b5-volume-remove",
    chapterId: "c3",
    rounds: [[{ tool: "propose_volume", args: { action: "remove", id: volId, title: null, outline: null, after_id: null, rationale: "先去掉空卷" } }]],
  });

  await openChapter(page, "青绫纸");
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  const card = cardOf(page, itemId);
  await expect(card.getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 30_000 });

  await say(page, "可以，就这个", /已采纳：删掉了卷「卷三 · 番外」（能撤回）/);
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  await expect.poll(async () => (await readWork(world)).volumes.some((one) => one.id === volId), { timeout: 15_000 }).toBe(false);
  expect(sent.filter((one) => one.method === "DELETE" && one.path.includes("/volumes/"))).toEqual([]);
  expect(sent.filter((one) => one.path === "/change-items/adopt")).toEqual([]);

  dialogs.undo();
  await card.getByRole("button", { name: "撤回", exact: true }).click();
  await expect(card.getByRole("button", { name: "应用", exact: true })).toBeVisible({ timeout: 30_000 });
  const restored = (await readWork(world)).volumes.find((one) => one.id === volId);
  expect(restored).toMatchObject({ id: volId, title: "卷三 · 番外", outline: "留给番外的卷纲。" });
});

// ---------------------------------------------------------------------------
// 5. 第 3 批附带发现：同卷「删章 + 挪章」一起采纳不再 422
// ---------------------------------------------------------------------------

test("同卷「删章 + 挪章」一起采纳（第 3 批附带发现）：两笔全走后端、同批号落库，零 422", async ({ page, world }) => {
  test.setTimeout(180_000);
  const dialogs = watchDialogs(page);
  const sent = watchRequests(page);
  const statuses: { path: string; status: number }[] = [];
  page.on("response", (response: Response) => {
    const path = new URL(response.url()).pathname.replace(/^\/api/, "");
    if (response.status() >= 400) statuses.push({ path, status: response.status() });
  });

  await openChapter(page, "对质");
  // c4「南市」、c1「入司」、c2「名册」都在卷一 v1；第 3 批时挪章走老路拿旧整组先后会撞 422，第 5 批挪章进后端在写事务里现拼整组不再 422。
  await say(page, "把「南市」这一章删掉，再把「入司」挪到「名册」后面", "提好了。");
  await expect(cards(page, 0)).toHaveCount(2, { timeout: 15_000 });

  const capsule = await openCapsule(page);
  await expect(capsule.locator("[data-live-count]")).toHaveText("1/2", { timeout: 30_000 });
  await capsule.getByRole("button", { name: "下一处", exact: true }).click();
  await expect(capsule.locator("[data-live-count]")).toHaveText("2/2");
  dialogs.acceptNext();
  await capsule.getByRole("button", { name: "连同前面的一起同意", exact: true }).click();

  await expect.poll(() => v1Order(world), { timeout: 30_000 }).toEqual(["c2", "c1", "c3", "c5", "c6"]);
  await expect(tree(page).getByText("南市", { exact: true })).toHaveCount(0, { timeout: 15_000 });

  expect(statuses.filter((one) => one.status === 422)).toEqual([]);
  const adopts = sent.filter((one) => one.method === "POST" && one.path === "/change-items/adopt");
  expect(adopts).toHaveLength(2);
  const batchIds = adopts.map((one) => JSON.parse(one.body ?? "{}").batchId);
  expect(batchIds[0]).toBeTruthy();
  expect(batchIds[1]).toBe(batchIds[0]);
  expect(sent.filter((one) => one.method === "DELETE")).toEqual([]);
  expect(sent.filter((one) => one.method === "PUT" && one.path.includes("/location"))).toEqual([]);
});
