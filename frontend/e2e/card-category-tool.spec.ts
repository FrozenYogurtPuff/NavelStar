import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/**
 * AI 提议增删改设定卡的分类（作者 10-14：「现在工具能增删改查分类卡的分类包括模板吗，不能的话加对应工具」）：`propose_card_category`。
 *
 * 真浏览器、真后端，不拦网络（README 第 1 条）。每一条：AI 提一条（`proposeToolRounds`，真跑 `/agent/chat`）→ 协作栏那张卡上「应用」→
 * 世界观左栏「分类」那一段看得到变了（书里也核）→ 卡上「撤回」→ 回到采纳之前。另一条：live mode 落到世界观左栏那个分类上，画出正文模板的
 * diff。
 *
 * 截图在仓库根的 `.tmp/card-category-tool/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/card-category-tool");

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
test.describe.configure({ mode: "parallel" });

test.beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
});

type Field = { id: string; name: string; type: "text" | "single" | "multi"; options: { id: string; label: string }[] };
type Category = { id: string; kind: "concept" | "relation"; name: string; template: string; description: string; position: number; fields: Field[] };
type Card = { id: string; type: string; fieldValues?: Record<string, Record<string, unknown>> };

async function get<T>(page: Page, world: World, route: string): Promise<T> {
  const response = await page.request.get(`${world.baseURL}/api${route}`);
  expect(response.ok(), `GET ${route} → ${response.status()}`).toBe(true);
  return (await response.json()) as T;
}

const categoriesOf = async (page: Page, world: World) =>
  (await get<{ cardCategories: Category[] }>(page, world, "/card-categories")).cardCategories
    .filter((one) => one.kind === "concept")
    .sort((a, b) => a.position - b.position);

async function category(page: Page, world: World, name: string): Promise<Category | undefined> {
  return (await categoriesOf(page, world)).find((one) => one.name === name);
}

const names = async (page: Page, world: World) => (await categoriesOf(page, world)).map((one) => one.name);
const conceptOf = async (page: Page, world: World, id: string) =>
  (await get<{ concepts: Card[] }>(page, world, "/work")).concepts.find((one) => one.id === id);

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const main = (page: Page) => page.locator("[data-world-main]");
const categoryRow = (page: Page, name: string) => page.getByRole("button", { name: `概念分类 ${name}`, exact: true });

/** 弹出来的确认框一律点「确定」，说了什么记下来。 */
function acceptDialogs(page: Page): string[] {
  const said: string[] = [];
  page.on("dialog", async (dialog) => {
    said.push(dialog.message());
    await dialog.accept();
  });
  return said;
}

/** AI 提一条 `propose_card_category`（第 3 章那条对话，第 1 轮）。 */
async function propose(world: World, thread: string, args: Record<string, unknown>) {
  await proposeToolRounds(world, {
    threadId: thread,
    chapterId: "c3",
    rounds: [[{
      tool: "propose_card_category",
      args: { kind: null, id: null, name: null, after_id: null, description: null, template: null, fields: null, rationale: "e2e", ...args },
    }]],
  });
}

/** 进创作页第 3 章、从历史目录进这段对话，回那张提议卡。 */
async function openCard(page: Page, kind: string): Promise<Locator> {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const card = sidebar(page).locator(`li[data-card-kind="${kind}"]`);
  await expect(card).toBeVisible({ timeout: 30_000 });
  return card;
}

async function adopt(card: Locator) {
  await card.getByRole("button", { name: "应用", exact: true }).click();
  await expect(card.locator("[data-settled-tag]")).toHaveText("已采纳", { timeout: 30_000 });
}

async function undo(card: Locator) {
  await card.getByRole("button", { name: "撤回", exact: true }).click();
  await expect(card.getByRole("button", { name: "应用", exact: true })).toBeVisible({ timeout: 30_000 });
}

/** 去世界观「分类」那一段（协作栏那条对话照旧开着）。 */
async function openCategories(page: Page) {
  await page.getByRole("button", { name: "世界观", exact: true }).click();
  await page.getByRole("tab", { name: "分类", exact: true }).click();
  await expect(page.getByRole("region", { name: "概念分类" })).toBeVisible();
}

async function backToWriting(page: Page) {
  await page.getByRole("button", { name: "创作", exact: true }).click();
}

test("新建分类（带描述、正文模板）：应用 → 左栏「分类」里多了它、编辑区是提议的模板 → 撤回 → 没了", async ({ page, world }) => {
  test.setTimeout(120_000);
  acceptDialogs(page);
  await propose(world, "e2e-category-add", {
    action: "add", kind: "concept", name: "门派", description: "江湖上的门派", template: "开山祖师：\n镇派绝学：",
  });
  const before = await names(page, world);
  const card = await openCard(page, "card_category.add");
  await card.screenshot({ path: resolve(SHOTS, "1-add-card.png"), animations: "disabled" });
  await adopt(card);
  await expect.poll(() => names(page, world)).toEqual(["门派", ...before]);
  await expect.poll(async () => (await category(page, world, "门派"))?.template).toBe("开山祖师：\n镇派绝学：");

  await openCategories(page);
  await categoryRow(page, "门派").click();
  await expect(main(page).getByLabel("分类名")).toHaveValue("门派");
  await expect(main(page).getByLabel("正文模板")).toHaveValue("开山祖师：\n镇派绝学：");
  await backToWriting(page);

  await undo(card);
  await expect.poll(() => names(page, world)).toEqual(before);
  await openCategories(page);
  await expect(categoryRow(page, "门派")).toHaveCount(0);
});

test("改正文模板：应用 → 左栏编辑区是新模板 → 撤回 → 回到原来的", async ({ page, world }) => {
  test.setTimeout(120_000);
  acceptDialogs(page);
  const people = (await category(page, world, "人物"))!;
  await propose(world, "e2e-category-template", { action: "set_template", id: people.id, template: "籍贯：\n师承：" });
  const card = await openCard(page, "card_category.settings");
  await adopt(card);
  await expect.poll(async () => (await category(page, world, "人物"))?.template).toBe("籍贯：\n师承：");
  await openCategories(page);
  await categoryRow(page, "人物").click();
  await expect(main(page).getByLabel("正文模板")).toHaveValue("籍贯：\n师承：");
  await backToWriting(page);
  await undo(card);
  await expect.poll(async () => (await category(page, world, "人物"))?.template).toBe(people.template);
});

const IDENTITY = "01M4CAT0000000000000000001";

test("改字段表（删掉一个有值的字段）：卡上说清会清掉的值 → 应用 → 左栏字段没了、卡上的值清了 → 撤回 → 字段和各时间点的值都回来", async ({
  page,
  world,
}) => {
  test.setTimeout(120_000);
  acceptDialogs(page);
  // 造前提：「人物」有一个任意值字段「身份」，沈砚（k1）在最初那一份和 t1 各填了一个值。
  const people = (await category(page, world, "人物"))!;
  const fields = [{ id: IDENTITY, name: "身份", type: "text", options: [] }];
  expect((await page.request.patch(`${world.baseURL}/api/card-categories/${people.id}`, { data: { fields } })).ok()).toBe(true);
  for (const [timePointId, value] of [[null, "捕快"], ["t1", "捕头"]] as const) {
    const put = await page.request.put(`${world.baseURL}/api/cards/concept/k1/field-values`, { data: { timePointId, values: { [IDENTITY]: value } } });
    expect(put.ok()).toBe(true);
  }
  await propose(world, "e2e-category-fields", { action: "set_fields", id: people.id, fields: [] });

  const card = await openCard(page, "card_category.settings");
  await expect(card).toContainText("清掉");
  await card.screenshot({ path: resolve(SHOTS, "3-fields-card.png"), animations: "disabled" });
  // ~~卡上说清了会清掉的值，点「应用」就是确认（前端自己带 `dropValues: true`）~~（EXP-BATCH4 P2）：不带发，后端说会清掉值就先问（同作者自己在分类编辑里删有值的字段
  // 那一个框），点「删掉」才清。提议之后才填的值在 `field-drop.spec.ts`。
  await card.getByRole("button", { name: "应用", exact: true }).click();
  const asked = page.getByRole("alertdialog", { name: "删掉有值的字段" });
  await expect(asked).toContainText("1 张卡上有这一格的值，删掉会一起清掉：「身份」1 张");

  // 先点「取消」：书一个字不动、卡还待处理；页面上那份分类清单（点「应用」时先乐观换成了新字段表）照书里读回来、「身份」还在（分类那一路失败都靠读回来回滚，
  // `refreshCardCategories`；假后端那一层答不了这一读，只守得住「读了」，所以这一段放在真后端这里）。
  await asked.getByRole("button", { name: "取消", exact: true }).click();
  await expect(asked).toBeHidden();
  await expect(card).toContainText("这一条没有写进作品、也没有记成已采纳。");
  expect((await category(page, world, "人物"))?.fields.map((one) => one.id)).toEqual([IDENTITY]);
  expect((await conceptOf(page, world, "k1"))?.fieldValues?.[IDENTITY]).toEqual({ "": "捕快", t1: "捕头" });
  // 字段名在输入框里（`toContainText` 读不到输入框的值），认那一格的分组名（`FieldTemplateEditor` 的 `字段「…」`）。
  await openCategories(page);
  await categoryRow(page, "人物").click();
  await expect(main(page).locator("[data-category-editor]").getByRole("group", { name: "字段「身份」", exact: true })).toBeVisible();
  await backToWriting(page);

  await card.getByRole("button", { name: "应用", exact: true }).click();
  await expect(asked).toContainText("1 张卡上有这一格的值，删掉会一起清掉：「身份」1 张");
  await asked.getByRole("button", { name: "删掉", exact: true }).click();
  await expect(card.locator("[data-settled-tag]")).toHaveText("已采纳", { timeout: 30_000 });
  await expect.poll(async () => (await category(page, world, "人物"))?.fields).toEqual([]);
  await expect.poll(async () => (await conceptOf(page, world, "k1"))?.fieldValues?.[IDENTITY] ?? null).toBeNull();

  await openCategories(page);
  await categoryRow(page, "人物").click();
  // ~~`not.toContainText("身份")`~~：字段名在输入框里，那一句怎么都是绿的。认分组名：
  await expect(main(page).locator("[data-category-editor]")).toBeVisible();
  await expect(main(page).locator("[data-category-editor]").getByRole("group", { name: "字段「身份」", exact: true })).toHaveCount(0);
  await backToWriting(page);

  // 撤回：字段回来，k1 两个时间点的值都回来（变异点：撤回不放回值，这里是 null）。
  await undo(card);
  await expect.poll(async () => (await category(page, world, "人物"))?.fields.map((one) => one.id)).toEqual([IDENTITY]);
  await expect.poll(async () => (await conceptOf(page, world, "k1"))?.fieldValues?.[IDENTITY]).toEqual({ "": "捕快", t1: "捕头" });
});

test("删除没卡在用的分类：应用 → 左栏没了 → 撤回 → 照原 id、原位回来", async ({ page, world }) => {
  test.setTimeout(120_000);
  acceptDialogs(page);
  const created = await page.request.post(`${world.baseURL}/api/card-categories`, {
    data: { kind: "concept", name: "空分类", template: "空模板", description: "没卡" },
  });
  expect(created.ok()).toBe(true);
  const emptyId = ((await created.json()) as { id: string }).id;
  const before = await names(page, world);
  await propose(world, "e2e-category-remove", { action: "remove", id: emptyId });
  const card = await openCard(page, "card_category.remove");
  await adopt(card);
  await expect.poll(() => names(page, world)).toEqual(before.filter((one) => one !== "空分类"));
  await openCategories(page);
  await expect(categoryRow(page, "空分类")).toHaveCount(0);
  await backToWriting(page);
  await undo(card);
  await expect.poll(() => names(page, world)).toEqual(before);
  const back = await category(page, world, "空分类");
  expect([back?.id, back?.template, back?.description]).toEqual([emptyId, "空模板", "没卡"]);
});

test("live mode：落到世界观左栏「分类」、打开那个分类，正文模板画出 diff，左栏那一行标着改动", async ({ page, world }) => {
  test.setTimeout(120_000);
  const people = (await category(page, world, "人物"))!;
  await propose(world, "e2e-category-live", { action: "set_template", id: people.id, template: "籍贯：\n师承：" });
  await openCard(page, "card_category.settings");
  await page.getByRole("button", { name: "进入 live mode" }).click();

  // 落点：世界观「分类」那一段、打开「人物」（变异点：live 不画，这里找不到画着的模板那一格）。
  const template = main(page).locator('[data-live-category-text="template"]');
  await expect(template).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("tab", { name: "分类", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect.poll(async () => (await template.locator('[data-diff="added"]').allTextContents()).join("")).toContain("师承");
  await expect(categoryRow(page, "人物")).toHaveAttribute("data-live-mark", /.+/);
  await page.screenshot({ path: resolve(SHOTS, "5-live-template.png"), animations: "disabled" });
  // live 里只是画出来，书里还没改。
  expect((await category(page, world, "人物"))?.template).toBe(people.template);
});
