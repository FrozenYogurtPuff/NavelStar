import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startDecideWorld, type World } from "./lib/world";
import { enterFromDirectory } from "./lib/openThread";

/**
 * 设定字段清值那几处——前端那一半（EXP-BATCH3 单 11 · T8 / T9 + EXP-BATCH4 P2，单子 order-fe-field-values；后端 be-fields 427b45e，合同 `contracts/field-drop.json`）。
 *
 * 真后端、真浏览器、不拦网络。前提（字段表、卡上 / 节点上的值）照后端的路由直接写（同 `card-category-tool.spec.ts`）；AI 那几条走产品那一条提议路进库
 * （`proposeToolRounds`），「可以，采纳吧」由照作者的话拍板的确定模型调 `decide_proposals`（`startDecideWorld`，同 `structure-ops.spec.ts`）。
 *
 * 1. T8：「人物」的单选「境界」（金丹 / 元婴），沈砚最初金丹、青绫抵司起元婴 → 删掉「元婴」、确认清掉 → 青绫抵司起读到的是空（~~读回更早的金丹~~），入司夜照旧金丹；
 *    书里那一格：最初那一行留着、青绫抵司那一行写空值。
 * 2. T9：删一个有值的分类 → 确认框说出几张卡的几格、逐个字段（后端给的数）；取消一笔不发；没值的分类照旧那一句。
 * 3. P2（exp `impact_stale.probe.test.ts` 那个场景）：AI 提「主线」的节点模板去掉「方向」的「支线」时没人填过；之后作者在 n1、n2 上填了「支线」→ 卡上说得出会清掉
 *    2 个节点；点「应用」先问（同作者自己删有值的字段那一个框），取消就不清、卡还待处理；作者把那两格清了再点「应用」→ 不问、直接采纳。
 * 4. P2：同一个场景，作者说「可以，采纳吧」→ AI 不替作者确认：不弹框、不清、卡还在，报回去带 `needs_author`。
 *
 * 截图在 `.tmp/field-drop/`：T9 的确认框（有值的）、P2 卡上那一句、P2 采纳前问的那个框。
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/field-drop");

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

type FieldDef = { id: string; name: string; type: "text" | "single" | "multi"; options: { id: string; label: string }[] };
type Category = { id: string; kind: "concept" | "relation"; name: string; fields: FieldDef[] };
type Card = { id: string; type: string; fieldValues: Record<string, Record<string, unknown>> };
type Line = { id: string; fields: FieldDef[] };
type Node = { id: string; fieldValues?: Record<string, unknown> };

// 字段、选项的 id 后端要 ULID（Crockford 那一套字母，没有 I L O U）。
const REALM: FieldDef = {
  id: "01M4FD0000000000000000REAM",
  name: "境界",
  type: "single",
  options: [
    { id: "01M4P0000000000000000000JN", label: "金丹" },
    { id: "01M4P000000000000000000YAN", label: "元婴" },
  ],
};
const [JIN, YUAN] = REALM.options;
const IDENTITY: FieldDef = { id: "01M4FD0000000000000000DENT", name: "身份", type: "text", options: [] };
const DIRECTION: FieldDef = {
  id: "01M4FD00000000000000000DRC",
  name: "方向",
  type: "single",
  options: [
    { id: "01M4P0000000000000000000MN", label: "主线" },
    { id: "01M4P000000000000000000SDE", label: "支线" },
  ],
};
const SIDE = DIRECTION.options[1];

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

const categoryNamed = async (world: World, name: string) =>
  ((await api(world, "GET", "/card-categories")) as { cardCategories: Category[] }).cardCategories.find(
    (one) => one.kind === "concept" && one.name === name,
  );
const work = async (world: World) => (await api(world, "GET", "/work")) as { concepts: Card[]; lines: Line[]; nodes: Node[] };
const concept = async (world: World, id: string) => (await work(world)).concepts.find((one) => one.id === id);
const itemStatus = async (world: World, itemId: string) => ((await api(world, "GET", `/change-items/${itemId}`)) as { status: string }).status;

const main = (page: Page) => page.locator("[data-world-main]");
const segment = (page: Page, name: "分类" | "卡片") => page.getByRole("tab", { name, exact: true });
const categoryRow = (page: Page, name: string) => page.getByRole("button", { name: `概念分类 ${name}`, exact: true });
const cardRow = (page: Page, id: string) => page.locator(`[data-world-list] [data-setting-row="${id}"]`);
const rail = (page: Page) => main(page).getByRole("group", { name: "版本轴" });
const asked = (page: Page, name: string) => page.getByRole("alertdialog", { name });
const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const cardOf = (page: Page, itemId: string): Locator => sidebar(page).locator(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`).first();

async function openWorld(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "世界观", exact: true }).click();
  await expect(main(page)).toBeVisible();
}

/** 卡片编辑里看哪一刻（同 `card-fields.spec.ts`：「青绫案发」那一组缺省折着，先展开）。 */
async function view(page: Page, title: string) {
  const fold = rail(page).getByRole("button", { name: "展开 青绫案发" });
  if (await fold.count()) await fold.click();
  await rail(page).getByRole("button", { name: new RegExp(`^查看 ${title}( · 更新)?$`) }).click();
  await expect(rail(page).getByRole("button", { name: new RegExp(`^查看 ${title}`) })).toHaveAttribute("aria-current", "true");
}

/** 进创作页那一章、从历史目录进这段对话，等那张卡的「应用」能按（同 `structure-ops.spec.ts`）。 */
async function openRound(page: Page, chapter: string, itemId: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText(chapter, { exact: true }).click();
  // 重开页面以后可能回到了原来开着的那一条（单 32）：等开页那一下落定，眼前不是目录就先点「历史」再点那一行（`lib/openThread.ts`）。
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  await expect(cardOf(page, itemId).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 30_000 });
}

async function shoot(target: Locator, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/**
 * P2 那个场景：「主线」（l1）的节点模板是「方向」（主线 / 支线）、谁都没填；AI 提「去掉「支线」」（提议那一刻 `base.impact` 是 0 个节点）；之后作者在 n1、n2 上
 * 填了「支线」。回那一条的 id。
 */
async function staleProposal(world: World, thread: string): Promise<string> {
  await api(world, "PATCH", "/story-lines/l1", { fields: [DIRECTION] });
  const [[itemId]] = await proposeToolRounds(world, {
    threadId: thread,
    chapterId: "c1",
    rounds: [[{
      tool: "propose_story_line",
      args: {
        action: "set_template", id: "l1", title: null, color: null, after_id: null, rationale: "「支线」不用了", description: null,
        template: [{ name: "方向", type: "single", options: ["主线"] }],
      },
    }]],
  });
  if (itemId === undefined) throw new Error("「改故事线的设置」没记进清单");
  const proposed = (await api(world, "GET", `/change-items/${itemId}`)) as { base: { impact?: { nodes: number } } };
  expect(proposed.base.impact?.nodes).toBe(0);
  for (const nodeId of ["n1", "n2"]) await api(world, "PATCH", `/plan-nodes/${nodeId}`, { fieldValues: { [DIRECTION.id]: SIDE.id } });
  return itemId;
}

const sideValues = async (world: World) =>
  (await work(world)).nodes.filter((node) => node.fieldValues?.[DIRECTION.id] === SIDE.id).map((node) => node.id).sort();
const lineOptions = async (world: World) =>
  (await work(world)).lines.find((line) => line.id === "l1")?.fields.find((field) => field.id === DIRECTION.id)?.options.map((option) => option.label);

test("T8：删选项、确认清掉 → 那个时间点起卡上读到的是空，不是更早的值；书里最初那一行留着、那个时间点那一行写空", async ({ page, world }) => {
  test.setTimeout(120_000);
  const people = (await categoryNamed(world, "人物"))!;
  await api(world, "PATCH", `/card-categories/${people.id}`, { fields: [REALM] });
  await api(world, "PUT", "/cards/concept/k1/field-values", { timePointId: null, values: { [REALM.id]: JIN.id } });
  await api(world, "PUT", "/cards/concept/k1/field-values", { timePointId: "t3", values: { [REALM.id]: YUAN.id } });

  await openWorld(page);
  await segment(page, "分类").click();
  await categoryRow(page, "人物").click();
  await main(page).locator("[data-field-template-editor]").getByRole("button", { name: "删掉选项「元婴」" }).click();
  const dialog = asked(page, "删掉有值的字段");
  await expect(dialog).toContainText("1 张卡上有这一格的值，删掉会一起清掉：「境界」的选项「元婴」1 张");
  await dialog.getByRole("button", { name: "删掉", exact: true }).click();
  await expect.poll(async () => (await concept(world, "k1"))?.fieldValues[REALM.id]).toEqual({ "": JIN.id, t3: null });

  // 屏幕上（本地跟着清的那一份，`fieldTemplates.ts` 的 `droppedFieldValues`）：青绫抵司起是空，再往后也是空；更早照旧金丹。
  await segment(page, "卡片").click();
  await cardRow(page, "k1").click();
  const realm = main(page).locator("[data-card-fields]").getByRole("combobox", { name: "境界" });
  await view(page, "青绫抵司");
  await expect(realm).toHaveValue("");
  await view(page, "南市火后");
  await expect(realm).toHaveValue("");
  await view(page, "入司夜");
  await expect(realm).toHaveValue(JIN.id);
});

test("T9：删一个有值的分类 → 确认框说出几张卡的几格、逐个字段；取消一笔不发；没值的分类照旧那一句", async ({ page, world }) => {
  test.setTimeout(120_000);
  const people = (await categoryNamed(world, "人物"))!;
  await api(world, "PATCH", `/card-categories/${people.id}`, { fields: [REALM, IDENTITY] });
  await api(world, "PUT", "/cards/concept/k1/field-values", { timePointId: null, values: { [REALM.id]: JIN.id } });
  await api(world, "PUT", "/cards/concept/k5/field-values", { timePointId: "t3", values: { [REALM.id]: YUAN.id, [IDENTITY.id]: "录事" } });
  const deletes: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "DELETE" && request.url().includes("/card-categories/")) deletes.push(request.url());
  });

  await openWorld(page);
  await segment(page, "分类").click();
  await categoryRow(page, "人物").click();
  await main(page).getByRole("button", { name: "删除这个分类" }).click();
  const dialog = asked(page, "删除分类");
  await expect(dialog).toContainText("删除分类「人物」？2 张卡会变成未分类，其中 2 张卡上的 3 格字段值会一起清掉：「境界」2 张、「身份」1 张。");
  await shoot(dialog, "t9-category-delete-confirm.png");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(dialog).toHaveCount(0);
  await page.waitForTimeout(1_000);
  expect(deletes).toEqual([]);
  expect((await categoryNamed(world, "人物"))?.id).toBe(people.id);
  expect((await concept(world, "k5"))?.type).toBe("人物");

  // 没值的分类（势力：巡夜司一张，字段表空着）照旧那一句。
  await categoryRow(page, "势力").click();
  await main(page).getByRole("button", { name: "删除这个分类" }).click();
  await expect(dialog).toHaveText(/删除分类「势力」？1 张卡会变成未分类。/);
  await expect(dialog).not.toContainText("字段值");
  await dialog.getByRole("button", { name: "删除", exact: true }).click();
  await expect.poll(async () => (await categoryNamed(world, "势力")) === undefined).toBe(true);
});

test("P2：提议之后作者在 n1、n2 上填了值 → 卡上说得出会清掉 2 个节点；点「应用」先问，取消就不清、卡还待处理；那两格清了再点 → 不问、直接采纳", async ({
  page,
  world,
}) => {
  test.setTimeout(150_000);
  const itemId = await staleProposal(world, "e2e-field-drop-author");
  await openRound(page, "入司", itemId);
  const card = cardOf(page, itemId);
  // 按现在的书现算（~~提议那一刻的 0 个节点，卡上什么都不说~~）。
  await expect(card).toContainText("会清掉 2 个节点上的值：「方向」的选项「支线」2 个节点", { timeout: 15_000 });
  // 卡缺省折着，那一句截成「会清掉…」：截图前展开，整句看得见。
  const expand = card.getByRole("button", { name: "展开" });
  if (await expand.count()) await expand.click();
  await shoot(card, "p2-card-live-impact.png");

  await card.getByRole("button", { name: "应用", exact: true }).click();
  const dialog = asked(page, "删掉有值的字段");
  await expect(dialog).toContainText("2 个节点上有这一格的值，删掉会一起清掉：「方向」的选项「支线」2 个节点");
  await shoot(dialog, "p2-adopt-ask.png");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(dialog).toHaveCount(0);
  await page.waitForTimeout(1_000);
  expect(await sideValues(world)).toEqual(["n1", "n2"]);
  expect(await lineOptions(world)).toEqual(["主线", "支线"]);
  expect(await itemStatus(world, itemId)).toBe("pending");
  await expect(card.getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });

  // 作者把那两格清了：没有要清的值，照旧直接采纳（不问）。
  for (const nodeId of ["n1", "n2"]) await api(world, "PATCH", `/plan-nodes/${nodeId}`, { fieldValues: { [DIRECTION.id]: null } });
  await openRound(page, "入司", itemId);
  await expect(cardOf(page, itemId)).not.toContainText("会清掉", { timeout: 15_000 });
  await cardOf(page, itemId).getByRole("button", { name: "应用", exact: true }).click();
  await expect(cardOf(page, itemId).locator("[data-settled-tag]")).toHaveText("已采纳", { timeout: 30_000 });
  await expect(dialog).toHaveCount(0);
  expect(await lineOptions(world)).toEqual(["主线"]);
});

test("P2：同一个场景，作者说「可以，采纳吧」→ AI 不替作者确认：不弹框、不清、卡还在，报回去带 needs_author", async ({ page, world }) => {
  test.setTimeout(150_000);
  const itemId = await staleProposal(world, "e2e-field-drop-ai");
  await openRound(page, "入司", itemId);
  // 报没成那一笔只记下来、最后再断（同 `structure-ops.spec.ts`）。
  const misses: { code?: unknown }[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/decisions/")) misses.push(JSON.parse(request.postData() ?? "{}") as { code?: unknown });
  });
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("可以，采纳吧");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const reply = sidebar(page).locator('article[data-round-index="1"]');
  await expect(reply).toContainText(/已采纳「|没采纳/, { timeout: 45_000 });
  await page.waitForTimeout(1_000);
  await expect(asked(page, "删掉有值的字段")).toHaveCount(0);
  expect(await sideValues(world)).toEqual(["n1", "n2"]);
  expect(await lineOptions(world)).toEqual(["主线", "支线"]);
  expect(await itemStatus(world, itemId)).toBe("pending");
  await expect(cardOf(page, itemId).getByRole("button", { name: "应用", exact: true })).toBeEnabled();
  // 那只手按下去了、由写的那一步挡（`aiDropRefusal`，CONTROL 11-07：不在按之前就报）：卡上挂那一句。
  await expect.soft(cardOf(page, itemId)).toContainText("要作者自己确认；这一条没有写进作品，留给作者，这一条没有写进作品、也没有记成已采纳。");
  // 记账放最后：报回去那一笔带 needs_author（合同 `aiHand`）。
  expect(misses.map((one) => one.code)).toEqual(["needs_author"]);
});
