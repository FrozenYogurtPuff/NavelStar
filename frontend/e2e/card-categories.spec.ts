import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 设定卡分类（作者 10-06：分类清单与正文模板、关系的值写在箭头上；order-fe-card-categories 接真接口那一节）。真后端、真浏览器，不拦网络。
 *
 * 每一步都问两样：屏幕上画了什么，和**书里变成了什么**（`GET /api/card-categories`、`GET /api/work`）——乐观更新让屏幕先变，书没变的那种
 * 对不上只有问书才看得出来。造前提（给某个分类写模板、清空一张卡的正文）走接口，测的那一步走界面。
 *
 * 截图在仓库根的 `.tmp/card-categories/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/card-categories");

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
// 四条互不相干：`world` 每条自己起（上面 `base.extend`，缺省按用例），模块顶上不存东西。
test.describe.configure({ mode: "parallel" });

type Category = { id: string; kind: "concept" | "relation"; name: string; template: string; position: number };
type Card = { id: string; title?: string; type: string; value?: string; description: string; aId?: string; bId?: string };

/** 势力那一类的正文模板（造前提时写进去）。 */
const FACTION = "宗旨：\n人手：";

async function get<T>(page: Page, world: World, route: string): Promise<T> {
  const response = await page.request.get(`${world.baseURL}/api${route}`);
  expect(response.ok(), `GET ${route} → ${response.status()}`).toBe(true);
  return (await response.json()) as T;
}

const categoriesOf = async (page: Page, world: World) =>
  (await get<{ cardCategories: Category[] }>(page, world, "/card-categories")).cardCategories;

/** 书里这一类分类的名字，按作者排的先后。 */
async function names(page: Page, world: World, kind: Category["kind"]): Promise<string[]> {
  return (await categoriesOf(page, world))
    .filter((one) => one.kind === kind)
    .sort((a, b) => a.position - b.position)
    .map((one) => one.name);
}

const bookOf = (page: Page, world: World) => get<{ concepts: Card[]; relations: Card[] }>(page, world, "/work");
const conceptOf = async (page: Page, world: World, id: string) => (await bookOf(page, world)).concepts.find((one) => one.id === id);
const relationOf = async (page: Page, world: World, id: string) => (await bookOf(page, world)).relations.find((one) => one.id === id);

/** 造前提：给某一类里叫这个名字的分类写模板（作者在「分类」那一段写的那一步另有一条测）。 */
async function setTemplate(page: Page, world: World, kind: Category["kind"], name: string, template: string) {
  const one = (await categoriesOf(page, world)).find((row) => row.kind === kind && row.name === name);
  if (one === undefined) throw new Error(`没有${kind}分类「${name}」`);
  const response = await page.request.patch(`${world.baseURL}/api/card-categories/${one.id}`, { data: { template } });
  expect(response.ok()).toBe(true);
}

/** 造前提：清空 / 改写一张卡「最初那一份」正文。 */
async function setDescription(page: Page, world: World, kind: "concept" | "relation", id: string, text: string) {
  const response = await page.request.put(`${world.baseURL}/api/cards/${kind}/${id}/text`, { data: { timePointId: null, text } });
  expect(response.ok()).toBe(true);
}

/** 弹出来的确认框一律点「确定」，说了什么记下来。 */
function acceptDialogs(page: Page): string[] {
  const said: string[] = [];
  page.on("dialog", async (dialog) => {
    said.push(dialog.message());
    await dialog.accept();
  });
  return said;
}

const main = (page: Page) => page.locator("[data-world-main]");
const segment = (page: Page, name: "分类" | "卡片") => page.getByRole("tab", { name, exact: true });
const categoryRow = (page: Page, kind: "概念" | "关系", name: string) =>
  page.getByRole("button", { name: `${kind}分类 ${name}`, exact: true });
const cardRow = (page: Page, id: string) => page.locator(`[data-world-list] [data-setting-row="${id}"]`);

async function openWorld(page: Page) {
  await page.goto("/");
  await railItem(page, "设定卡").click();
  await expect(main(page)).toBeVisible();
}

/** 卡片编辑里的分类那一格：打一个名字，回车定下来（`CategoryField`：回车、挑一项、离开这一格才算定）。 */
async function setCategory(page: Page, name: string) {
  const field = main(page).getByLabel("分类", { exact: true });
  await field.click();
  await field.fill(name);
  await field.press("Enter");
}

/** 截 `target` 那一块；`maxHeight` 截掉下面浮着的对话输入框（它压在中间那一栏的下半截上，挡住要看的东西）。 */
async function shoot(page: Page, target: Locator, name: string, pad = 12, maxHeight = 900) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  const box = await target.boundingBox();
  if (box === null) throw new Error(`量不到 ${name}`);
  await page.screenshot({
    path: resolve(SHOTS, name),
    animations: "disabled",
    clip: { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + pad * 2, height: Math.min(box.height + pad * 2, maxHeight) },
  });
}

test("分类那一段：新建、写模板、改名（卡一起改名）、挪先后、删除（卡变未分类）——每一步书里都核", async ({ page, world }) => {
  const said = acceptDialogs(page);
  await openWorld(page);
  await segment(page, "分类").click();
  await expect(page.getByRole("region", { name: "概念分类" })).toBeVisible();

  // 新建：排在这一类最后、建完就打开它；没卡没模板，手动建的照样留着。
  await page.getByRole("button", { name: "新建概念分类" }).click();
  const input = page.getByLabel("新概念分类的名字");
  await input.fill("法器");
  await input.press("Enter");
  await expect.poll(() => names(page, world, "concept")).toEqual(["人物", "势力", "物件", "地点", "法器"]);
  await expect(main(page).getByLabel("分类名")).toHaveValue("法器");
  await expect(categoryRow(page, "概念", "法器").locator("[data-no-template]")).toHaveText("还没有模板");

  // 写模板：多行；失焦就存，「还没有模板」那一行跟着没了。
  const template = main(page).getByLabel("正文模板");
  await template.fill("来历：\n用法：\n禁忌：");
  await template.blur();
  await expect
    .poll(async () => (await categoriesOf(page, world)).find((one) => one.name === "法器")?.template)
    .toBe("来历：\n用法：\n禁忌：");
  await expect(categoryRow(page, "概念", "法器").locator("[data-no-template]")).toHaveCount(0);
  await shoot(page, page.locator("body"), "6-template-editor.png", 0, 660);

  // 改名：先问「N 张卡会一起改名」（人物有沈砚、程录事两张）；确认了书里那两张一起改。
  await categoryRow(page, "概念", "人物").click();
  const name = main(page).getByLabel("分类名");
  await name.fill("角色");
  await name.press("Enter");
  await expect.poll(() => said.join("\n")).toContain("2 张卡会一起改名");
  await expect.poll(() => names(page, world, "concept")).toEqual(["角色", "势力", "物件", "地点", "法器"]);
  const renamed = await bookOf(page, world);
  expect(renamed.concepts.filter((one) => one.type === "角色").map((one) => one.id).sort()).toEqual(["k1", "k5"]);
  expect(renamed.concepts.some((one) => one.type === "人物")).toBe(false);

  // 挪：聚焦「角色」的手柄按 ↓ 一格，书里这一类的先后跟着变（~~悬停出来的「下移」~~，作者 10-07 换成六点手柄；拖法见 `category-drag.spec.ts`）。
  const grip = page.getByRole("button", { name: "拖动调整「角色」的位置", exact: true });
  await grip.focus();
  await grip.press("ArrowDown");
  await expect.poll(() => names(page, world, "concept")).toEqual(["势力", "角色", "物件", "地点", "法器"]);

  // 删除：先问「N 张卡会变成未分类」（物件只有青绫纸一张）；确认了分类没了、青绫纸未分类。EXP-BATCH3 单 11 · T9 起先问后端（`delete-impact`）、问在应用里那个框上
  // （~~原生确认框~~：等不了那一问，也截不了图）；青绫纸上没填字段值，照旧那一句（有值的那一句在 `field-drop.spec.ts`）。
  await categoryRow(page, "概念", "物件").click();
  await main(page).getByRole("button", { name: "删除这个分类" }).click();
  const asked = page.getByRole("alertdialog", { name: "删除分类" });
  await expect(asked).toContainText("删除分类「物件」？1 张卡会变成未分类。");
  await asked.getByRole("button", { name: "删除", exact: true }).click();
  await expect.poll(() => names(page, world, "concept")).toEqual(["势力", "角色", "地点", "法器"]);
  expect((await conceptOf(page, world, "k3"))?.type).toBe("");
  await expect(page.locator('[data-uncategorized="concept"] [data-category-count]')).toHaveText("1 张");
});

test("清单跟着卡走 + 套模板：新建套、换分类套（说一句、能撤回）、改过的正文不动；删最后一张：模板空的分类没了，有模板的留着", async ({
  page,
  world,
}) => {
  const said = acceptDialogs(page);
  await setTemplate(page, world, "concept", "势力", FACTION);
  // 北衙（k4）是「地点」唯一的一张，正文清空：换成势力时正文该换成势力的模板。
  await setDescription(page, world, "concept", "k4", "");
  await openWorld(page);

  // 新建一张「势力」卡：正文就是模板（作者 10-06：「此后添加的设定卡……基于该预填模板进行编辑修改」）。
  await segment(page, "分类").click();
  await categoryRow(page, "概念", "势力").click();
  await main(page).getByRole("button", { name: "＋ 新建一张「势力」卡" }).click();
  await expect
    .poll(async () => (await bookOf(page, world)).concepts.filter((one) => !/^k\d$/.test(one.id)).map((one) => [one.type, one.description]))
    .toEqual([["势力", FACTION]]);

  // 换分类：北衙 地点 → 势力。正文空着 → 换成势力的模板，说一句；地点最后一张卡没了、模板空 → 清单里跟着没了。
  await segment(page, "卡片").click();
  await cardRow(page, "k4").click();
  await setCategory(page, "势力");
  const note = main(page).getByRole("status").filter({ hasText: "正文换成了『势力』的模板" });
  await expect(note).toBeVisible();
  await expect.poll(() => conceptOf(page, world, "k4")).toMatchObject({ type: "势力", description: FACTION });
  await expect.poll(() => names(page, world, "concept")).toEqual(["人物", "势力", "物件"]);

  // 撤回：分类、正文都回去，地点回到清单。
  await note.getByRole("button", { name: "撤回" }).click();
  await expect.poll(() => conceptOf(page, world, "k4")).toMatchObject({ type: "地点", description: "" });
  await expect.poll(() => names(page, world, "concept")).toEqual(["人物", "势力", "物件", "地点"]);
  await expect(note).toHaveCount(0);

  // 正文作者写过（不空、也不是旧分类的模板原样）：换分类正文一个字不动，不说那一句。
  const before = (await conceptOf(page, world, "k1"))?.description;
  await cardRow(page, "k1").click();
  await setCategory(page, "势力");
  await expect.poll(() => conceptOf(page, world, "k1")).toMatchObject({ type: "势力", description: before });
  await expect(main(page).getByRole("status").filter({ hasText: "正文换成了" })).toHaveCount(0);
  // 换成一个清单里没有的名字：清单多一个（模板空，排在最后）。
  await cardRow(page, "k5").click();
  await setCategory(page, "嫌疑人");
  await expect.poll(() => names(page, world, "concept")).toEqual(["势力", "物件", "地点", "嫌疑人"]);

  // 删最后一张：物件（青绫纸）有了模板 → 留着；地点（北衙）模板空 → 跟着没了。
  await setTemplate(page, world, "concept", "物件", "出处：");
  for (const [id, title] of [["k3", "青绫纸"], ["k4", "北衙"]] as const) {
    // 删除那颗 × 是那一行的兄弟（不在行按钮里面），指到那一行才出来。
    await cardRow(page, id).hover();
    await page.getByRole("button", { name: `删除 ${title}`, exact: true }).click();
  }
  await expect.poll(async () => (await bookOf(page, world)).concepts.map((one) => one.id).filter((one) => one === "k3" || one === "k4")).toEqual([]);
  await expect.poll(() => names(page, world, "concept")).toEqual(["势力", "物件", "嫌疑人"]);
  expect(said.filter((one) => one.includes("删除")).length).toBeGreaterThanOrEqual(2);
  await segment(page, "分类").click();
  await expect(categoryRow(page, "概念", "物件").locator("[data-category-count]")).toHaveText("0 张");
});

test("关系：分类、值两格分开写，值写在箭头上方；AI 提议删掉一条带分类的关系→采纳，分类跟着没了→撤回（墓碑复原），分类回来", async ({
  page,
  world,
}) => {
  acceptDialogs(page);
  // 墓碑那一半的前提：rel1（沈砚 →怀疑→ 程录事）归到「人物关系」（关系那一类唯一的一张、模板空），再让 AI 提议删它。
  expect((await page.request.patch(`${world.baseURL}/api/relations/rel1`, { data: { type: "人物关系" } })).ok()).toBe(true);
  await proposeToolRounds(world, {
    threadId: "e2e-card-categories-remove",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_relation",
          args: { action: "remove", id: "rel1", a_id: null, b_id: null, value: null, card_type: null, description: null, directed: null, rationale: "e2e" },
        },
      ],
    ],
  });
  await openWorld(page);

  // rel2（沈砚 →隶属→ 巡夜司）：分类、值各写各的。
  await cardRow(page, "rel2").click();
  await setCategory(page, "上下级");
  // 值在抬头那张图的箭头上就地改（作者 10-07；~~「值」那一格~~）：点那个字、改、失焦定下来。
  await main(page).getByRole("button", { name: "关系的值：隶属，点击修改" }).click();
  const value = main(page).getByRole("textbox", { name: "关系的值" });
  await value.fill("受制于");
  await value.blur();
  await expect.poll(() => relationOf(page, world, "rel2")).toMatchObject({ type: "上下级", value: "受制于" });
  await expect.poll(() => names(page, world, "relation")).toEqual(["人物关系", "上下级"]);

  // 值写在箭头上：那一行和关系卡那张图上，字在线的上方、左右在箭头的范围里。
  for (const arrow of [
    cardRow(page, "rel2").locator("[data-relation-arrow]"),
    main(page).locator("h2 [data-relation-arrow]"),
  ]) {
    await expect(arrow.locator("[data-relation-value]")).toHaveText("受制于");
    const geometry = await arrow.evaluate((node) => {
      const text = node.querySelector("[data-relation-value]")!.getBoundingClientRect();
      const line = node.querySelector('[aria-hidden="true"]')!.getBoundingClientRect();
      const box = node.getBoundingClientRect();
      return { textBottom: text.bottom, lineTop: line.top, left: text.left - box.left, right: box.right - text.right };
    });
    expect(geometry.textBottom, JSON.stringify(geometry)).toBeLessThanOrEqual(geometry.lineTop + 1);
    expect(geometry.left).toBeGreaterThanOrEqual(-1);
    expect(geometry.right).toBeGreaterThanOrEqual(-1);
  }
  await shoot(page, main(page), "4-relation-detail.png", 0, 400);

  // 墓碑：AI 提议删 rel1 → 采纳 → 人物关系最后一张没了、模板空 → 清单里没了。先记下它这时的 id，撤回后要是同一个。
  const relationCategoryId = (await categoriesOf(page, world)).find((one) => one.kind === "relation" && one.name === "人物关系")?.id;
  expect(relationCategoryId).toBeTruthy();
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const card = sidebar.locator('li[data-card-kind="relation.remove"]');
  await card.getByRole("button", { name: "应用", exact: true }).click();
  await expect(sidebar.getByText("已采纳", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await relationOf(page, world, "rel1")) === undefined).toBe(true);
  await expect.poll(() => names(page, world, "relation")).toEqual(["上下级"]);

  // 撤回：墓碑原样放回，被拿掉的分类照删之前那一行放回——同一个 id、回到原来的第 1（单子 order-be-category-restore）。~~分类不在清单里
  // 就加回去~~：那样回来的是新 id、排到最后（「上下级」「人物关系」），不是原样。
  await sidebar.getByRole("button", { name: "撤回", exact: true }).click();
  await expect(card.getByRole("button", { name: "应用", exact: true })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => relationOf(page, world, "rel1")).toMatchObject({ type: "人物关系", value: "怀疑" });
  await expect.poll(() => names(page, world, "relation")).toEqual(["人物关系", "上下级"]);
  expect((await categoriesOf(page, world)).find((one) => one.kind === "relation" && one.name === "人物关系")?.id).toBe(relationCategoryId);
});

test("AI 换分类（带模板正文）、改关系的值：live 里分类标签整格换（~~逐字~~）、模板正文按段、箭头上的值逐字；采纳后书里都对，撤回回去", async ({
  page,
  world,
}) => {
  acceptDialogs(page);
  await setTemplate(page, world, "concept", "势力", FACTION);
  await setDescription(page, world, "concept", "k4", "");
  await proposeToolRounds(world, {
    threadId: "e2e-card-categories-fields",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_card",
          args: { action: "set_type", id: "k4", at: null, description: null, exists_from: null, exists_until: null, card_type: "势力", rationale: "e2e" },
        },
        {
          tool: "propose_relation",
          args: { action: "set_value", id: "rel1", a_id: null, b_id: null, value: "猜忌", card_type: null, description: null, directed: null, rationale: "e2e" },
        },
      ],
    ],
  });
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const panel = sidebar.getByRole("region", { name: "提议列表" });
  await expect(panel.page().locator("[data-proposal-pending]")).toHaveText("2 条待处理", { timeout: 60_000 });
  await panel.page().getByRole("button", { name: "进入 live mode" }).click();
  const capsule = page.getByRole("group", { name: "live mode 导航" });
  await expect(capsule.locator("[data-live-count]")).toHaveText("1/2");

  // 第 1 处：北衙 地点 → 势力，带势力的模板。跳到世界观那张卡；卡片那一列那颗标签整格换（~~逐字~~：D 收 fe 留下的尾巴，「地点」整个划掉、「势力」整个绿），描述那一块按正文的规矩画模板正文。
  await expect(main(page)).toBeVisible();
  const tag = cardRow(page, "k4").locator("[data-category-tag]");
  await expect(tag.locator('[data-diff="added"]')).toHaveText("势力");
  await expect(tag.locator('[data-diff="removed"]')).toHaveText("地点");
  const text = page.locator("[data-live-card-text]");
  await expect(text).toContainText("宗旨");
  await expect(main(page).locator("[data-live-category]").locator('[data-diff="added"]')).toHaveText("势力");
  await page.mouse.move(2, 2);
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, "7-live-category.png"), animations: "disabled" });

  // 采纳：书里分类、正文都是提议那一份（照原样写，不再套一遍模板）；地点最后一张没了 → 清单里没了。
  await expect(capsule.getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
  await capsule.getByRole("button", { name: "应用", exact: true }).click();
  await expect.poll(() => conceptOf(page, world, "k4")).toMatchObject({ type: "势力", description: FACTION });
  await expect.poll(() => names(page, world, "concept")).toEqual(["人物", "势力", "物件"]);

  // 第 2 处：rel1 线上的字 怀疑 → 猜忌。箭头上的字逐字（卡片那一行、关系卡那张图）。采纳之后胶囊可能自己往后走（到点叫我那一下），
  // 所以按「停在 2/2」等，不数按了几下。
  const count = capsule.locator("[data-live-count]");
  await expect(async () => {
    if ((await count.textContent()) !== "2/2") await capsule.getByRole("button", { name: "下一处", exact: true }).click();
    await expect(count).toHaveText("2/2", { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  const onRow = cardRow(page, "rel1").locator("[data-relation-arrow] [data-relation-value]");
  await expect(onRow.locator('[data-diff="removed"]')).toHaveText("怀疑");
  await expect(onRow.locator('[data-diff="added"]')).toHaveText("猜忌");
  await expect(main(page).locator("h2 [data-relation-arrow] [data-relation-value] [data-diff=\"added\"]")).toHaveText("猜忌");
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, "8-live-value.png"), animations: "disabled" });

  await expect(capsule.getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
  await capsule.getByRole("button", { name: "应用", exact: true }).click();
  await expect.poll(() => relationOf(page, world, "rel1")).toMatchObject({ type: "", value: "猜忌" });

  // 撤回：出 live，侧栏那两张卡各点「撤回」——分类、正文、值都回到采纳之前，地点回到清单。
  await page.getByRole("button", { name: "退出 live mode" }).click();
  /*
    退出以后等胶囊格从弹出栏里撤掉、版面停下再点卡上那几颗（第二期 2c：胶囊在输入框上面那一栏里，撤掉那一下那一栏变矮、对话那一片跟着挪；挪之前算好的落点点空了，
    探针 probe-p2 核过：「撤回」点下去 `decideCard` 一次都没叫到）。
  */
  await expect(page.getByRole("group", { name: "live mode 导航" })).toHaveCount(0);
  await expect(page.locator("[data-collab-head]")).toHaveCount(0);
  const fields = sidebar.locator('li[data-card-kind="card.fields"]');
  await expect(fields).toHaveCount(2);
  for (const title of ["北衙", "沈砚 → 程录事"]) {
    const one = fields.filter({ has: page.locator("[data-card-title]").getByText(title, { exact: true }) });
    await one.getByRole("button", { name: "撤回", exact: true }).click();
    await expect(one.getByRole("button", { name: "应用", exact: true })).toBeVisible({ timeout: 30_000 });
  }
  await expect.poll(() => conceptOf(page, world, "k4")).toMatchObject({ type: "地点", description: "" });
  await expect.poll(() => names(page, world, "concept")).toEqual(["人物", "势力", "物件", "地点"]);
  await expect.poll(() => relationOf(page, world, "rel1")).toMatchObject({ type: "", value: "怀疑" });
});
