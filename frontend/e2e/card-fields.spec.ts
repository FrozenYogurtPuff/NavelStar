import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/**
 * 设定卡分类的结构化字段（作者 10-10，派单 C2 第二版 A 步）。真后端、真浏览器，不拦网络。
 *
 * 判据（spec「四、判据」卡那几条）：作者在「人物」分类里加两个字段（单选「阵营」、任意值「境界」）→ 建一张人物卡填上值 → 在后面某一刻
 * 改「境界」→ 版本轴切前后两刻看到不同的值 → 换分类再换回来值还在；删一个有值的字段先确认、数对、取消值还在；AI 提议从某一刻起改字段值，
 * live 里那一格旧的划掉、新的绿，采纳后书里是那一刻那一格。
 *
 * 每一步都问两样：屏幕上画了什么，和**书里变成了什么**（`GET /api/work`、`GET /api/card-categories`）。截图在 `.tmp/c2a-card-fields/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/c2a-card-fields");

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

type FieldDef = { id: string; name: string; type: "text" | "single" | "multi"; options: { id: string; label: string }[] };
type Category = { id: string; kind: "concept" | "relation"; name: string; description: string; fields: FieldDef[] };
type Card = { id: string; title: string; type: string; fieldValues: Record<string, Record<string, unknown>> };

async function get<T>(page: Page, world: World, route: string): Promise<T> {
  const response = await page.request.get(`${world.baseURL}/api${route}`);
  expect(response.ok(), `GET ${route} → ${response.status()}`).toBe(true);
  return (await response.json()) as T;
}

const categoryOf = async (page: Page, world: World, name: string) =>
  (await get<{ cardCategories: Category[] }>(page, world, "/card-categories")).cardCategories.find(
    (one) => one.kind === "concept" && one.name === name,
  );
const conceptNamed = async (page: Page, world: World, title: string) =>
  (await get<{ concepts: Card[] }>(page, world, "/work")).concepts.find((one) => one.title === title);

const main = (page: Page) => page.locator("[data-world-main]");
const segment = (page: Page, name: "分类" | "卡片") => page.getByRole("tab", { name, exact: true });
const categoryRow = (page: Page, name: string) => page.getByRole("button", { name: `概念分类 ${name}`, exact: true });
const cardRow = (page: Page, id: string) => page.locator(`[data-world-list] [data-setting-row="${id}"]`);
const rail = (page: Page) => main(page).getByRole("group", { name: "版本轴" });

async function openWorld(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "世界观", exact: true }).click();
  await expect(main(page)).toBeVisible();
}

async function setCategory(page: Page, name: string) {
  const field = main(page).getByLabel("分类", { exact: true });
  await field.click();
  await field.fill(name);
  await field.press("Enter");
}

/**
 * 卡片编辑里看哪一刻（版本轴上那一格；同描述那一套，字段值跟着它读写）。青绫抵司、南市火后在「青绫案发」那一组里，版本轴缺省把没有改动的
 * 组折着——先展开（已经展开就没有这颗）。
 */
async function view(page: Page, title: string) {
  const fold = rail(page).getByRole("button", { name: "展开 青绫案发" });
  if (await fold.count()) await fold.click();
  await rail(page).getByRole("button", { name: new RegExp(`^查看 ${title}( · 更新)?$`) }).click();
  await expect(rail(page).getByRole("button", { name: new RegExp(`^查看 ${title}`) })).toHaveAttribute("aria-current", "true");
}

/** 截图时先把底下浮着的对话框收起来（它压在中间那一栏的下半截上，挡住字段那一块），截完放回来。只是截图，不改状态。 */
async function withoutDock(page: Page, take: () => Promise<void>) {
  const hide = (hidden: boolean) =>
    page.evaluate((on) => {
      for (const dock of document.querySelectorAll<HTMLElement>("[data-collab-dock], [data-collab-fab]")) {
        dock.style.visibility = on ? "hidden" : "";
      }
    }, hidden);
  await hide(true);
  try {
    await take();
  } finally {
    await hide(false);
  }
}

async function shoot(page: Page, target: Locator, name: string, pad = 12, maxHeight = 900) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await target.evaluate((element) => element.scrollIntoView({ block: "start" }));
  const box = await target.boundingBox();
  if (box === null) throw new Error(`量不到 ${name}`);
  await withoutDock(page, () =>
    page.screenshot({
      path: resolve(SHOTS, name),
      animations: "disabled",
      clip: { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + pad * 2, height: Math.min(box.height + pad * 2, maxHeight) },
    }).then(() => undefined),
  );
}

/** 「人物」分类：描述 + 单选「阵营」（正派 / 反派）+ 任意值「境界」，全走分类设置的界面。 */
async function addPeopleFields(page: Page, world: World) {
  await segment(page, "分类").click();
  await categoryRow(page, "人物").click();
  const description = main(page).getByRole("textbox", { name: "分类描述" });
  await description.fill("写人：来历、性情、此刻的处境。");
  await description.blur();

  const editor = main(page).locator("[data-field-template-editor]");
  await editor.getByRole("button", { name: "＋ 加字段" }).click();
  await editor.getByRole("textbox", { name: "字段名" }).last().fill("阵营");
  await editor.getByRole("combobox", { name: "字段「阵营」的类型" }).selectOption("single");
  await editor.getByRole("button", { name: "给字段「阵营」加选项" }).click();
  await editor.getByRole("textbox", { name: "选项文字" }).last().fill("正派");
  await editor.getByRole("button", { name: "给字段「阵营」加选项" }).click();
  await editor.getByRole("textbox", { name: "选项文字" }).last().fill("反派");
  await editor.getByRole("textbox", { name: "选项文字" }).last().press("Enter");
  await editor.getByRole("button", { name: "＋ 加字段" }).click();
  await editor.getByRole("textbox", { name: "字段名" }).last().fill("境界");
  await editor.getByRole("textbox", { name: "字段名" }).last().press("Enter");

  await expect
    .poll(async () => {
      const people = await categoryOf(page, world, "人物");
      return people && { description: people.description, fields: people.fields.map((one) => [one.name, one.type, one.options.map((option) => option.label)]) };
    })
    .toEqual({
      description: "写人：来历、性情、此刻的处境。",
      fields: [
        ["阵营", "single", ["正派", "反派"]],
        ["境界", "text", []],
      ],
    });
  await shoot(page, main(page).locator("[data-field-template-editor]"), "1-category-fields.png", 24);
  return (await categoryOf(page, world, "人物"))!;
}

test("判据：分类加两个字段 → 建卡填值 → 后面某一刻改「境界」→ 前后两刻读到不同的值 → 换分类再换回来值还在", async ({ page, world }) => {
  await openWorld(page);
  const people = await addPeopleFields(page, world);
  const [faction, realm] = people.fields;
  const zheng = faction.options.find((option) => option.label === "正派")!;

  // 建卡、定分类，最初那一份填上两格。
  await segment(page, "卡片").click();
  await page.getByRole("button", { name: "新建设定" }).click();
  await page.getByRole("textbox", { name: "设定标题" }).fill("林照");
  await setCategory(page, "人物");
  await view(page, "初始");
  const fields = main(page).locator("[data-card-fields]");
  await fields.getByRole("combobox", { name: "阵营" }).selectOption({ label: "正派" });
  const realmInput = fields.getByRole("textbox", { name: "境界" });
  await realmInput.fill("炼气");
  await realmInput.blur();
  await expect
    .poll(async () => (await conceptNamed(page, world, "林照"))?.fieldValues)
    .toEqual({ [faction.id]: { "": zheng.id }, [realm.id]: { "": "炼气" } });
  const card = (await conceptNamed(page, world, "林照"))!;

  // 后面某一刻（青绫抵司）起改「境界」：写的是那一刻自己的一格，最初那一份不动。
  await view(page, "青绫抵司");
  await expect(realmInput).toHaveValue("炼气");
  await realmInput.fill("金丹");
  await realmInput.blur();
  await expect
    .poll(async () => (await conceptNamed(page, world, "林照"))?.fieldValues[realm.id])
    .toEqual({ "": "炼气", t3: "金丹" });
  await expect(fields.locator(`[data-card-field="${realm.id}"]`)).toContainText("从这一刻起改的");
  await shoot(page, fields, "2-card-field-values.png");

  // 前后两刻：入司夜读到炼气、南市火后读到金丹（接着用青绫抵司那一格）；阵营每一刻都是最初那一份。每一格各自取。
  await view(page, "入司夜");
  await expect(realmInput).toHaveValue("炼气");
  await expect(fields.getByRole("combobox", { name: "阵营" })).toHaveValue(zheng.id);
  await shoot(page, main(page).locator("[data-card-fields]"), "3a-moment-before.png");
  await view(page, "南市火后");
  await expect(realmInput).toHaveValue("金丹");
  await expect(fields.getByRole("combobox", { name: "阵营" })).toHaveValue(zheng.id);
  await expect(fields.locator(`[data-card-field="${realm.id}"]`)).toContainText("沿用「青绫抵司」");
  await shoot(page, main(page).locator("[data-card-fields]"), "3b-moment-after.png");

  // 换分类：修士没有这两格 → 说一句、值留着；换回人物 → 都在，青绫抵司起还是金丹。
  await setCategory(page, "修士");
  const hint = main(page).getByRole("status");
  await expect(hint).toContainText("换成「修士」后，这几格不在新分类里：阵营、境界（值留着，换回来还在）");
  await expect(main(page).locator("[data-card-fields]")).toHaveCount(0);
  await expect.poll(async () => (await conceptNamed(page, world, "林照"))?.type).toBe("修士");
  expect((await conceptNamed(page, world, "林照"))?.fieldValues).toEqual({ [faction.id]: { "": zheng.id }, [realm.id]: { "": "炼气", t3: "金丹" } });
  await shoot(page, main(page).getByRole("status"), "4-retype-hint.png", 24);
  await setCategory(page, "人物");
  await expect.poll(async () => (await conceptNamed(page, world, "林照"))?.type).toBe("人物");
  await view(page, "南市火后");
  await expect(main(page).locator("[data-card-fields]").getByRole("textbox", { name: "境界" })).toHaveValue("金丹");
  await view(page, "入司夜");
  await expect(main(page).locator("[data-card-fields]").getByRole("textbox", { name: "境界" })).toHaveValue("炼气");

  // 列表那一行：按此刻（世界观页停着的那一刻）的值摆。
  await expect(cardRow(page, card.id).locator("[data-card-field-values]")).toBeVisible();
});

test("删一个有值的字段：先确认、数对，取消值还在；改字段名值不丢", async ({ page, world }) => {
  await openWorld(page);
  const people = await addPeopleFields(page, world);
  const [faction, realm] = people.fields;
  // 造前提（走接口）：两张人物卡上有「境界」，一张在最初那一份、一张只在某一刻。
  for (const [id, at, value] of [["k1", null, "炼气"], ["k5", "t4", "筑基"]] as const) {
    const response = await page.request.put(`${world.baseURL}/api/cards/concept/${id}/field-values`, {
      data: { timePointId: at, values: { [realm.id]: value } },
    });
    expect(response.ok()).toBe(true);
  }
  await page.reload();
  await page.getByRole("button", { name: "世界观", exact: true }).click();
  await segment(page, "分类").click();
  await categoryRow(page, "人物").click();
  const editor = main(page).locator("[data-field-template-editor]");

  // 改字段名：值按 id 存，不动。
  const realmName = editor.locator(`[data-field-row="${realm.id}"]`).getByRole("textbox", { name: "字段名" });
  await realmName.fill("修为");
  await realmName.press("Enter");
  await expect.poll(async () => (await categoryOf(page, world, "人物"))?.fields.map((one) => one.name)).toEqual(["阵营", "修为"]);
  const k1 = await get<{ concepts: Card[] }>(page, world, "/work").then((work) => work.concepts.find((one) => one.id === "k1"));
  expect(k1?.fieldValues[realm.id]).toEqual({ "": "炼气" });

  // 删「修为」：两张卡上有值 → 确认框说 2 张；取消 → 字段和值都还在。
  await editor.getByRole("button", { name: "删掉字段「修为」" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("2 张卡上有这一格的值，删掉会一起清掉");
  await shoot(page, dialog, "5-delete-field-confirm.png");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(editor.locator(`[data-field-row="${realm.id}"]`)).toBeVisible();
  expect((await categoryOf(page, world, "人物"))?.fields.map((one) => one.id)).toEqual([faction.id, realm.id]);
  const work = await get<{ concepts: Card[] }>(page, world, "/work");
  expect(work.concepts.find((one) => one.id === "k5")?.fieldValues[realm.id]).toEqual({ t4: "筑基" });

  // 确认 → 字段没了、两张卡上的值都清掉。
  await editor.getByRole("button", { name: "删掉字段「修为」" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "删掉" }).click();
  await expect.poll(async () => (await categoryOf(page, world, "人物"))?.fields.map((one) => one.name)).toEqual(["阵营"]);
  const after = await get<{ concepts: Card[] }>(page, world, "/work");
  expect(after.concepts.filter((one) => realm.id in one.fieldValues)).toEqual([]);
});

test("AI 从某一刻起改字段值：live 里那一格旧的划掉、新的绿；采纳后书里是那一刻那一格", async ({ page, world }) => {
  await openWorld(page);
  const people = await addPeopleFields(page, world);
  const realm = people.fields[1];
  const seeded = await page.request.put(`${world.baseURL}/api/cards/concept/k1/field-values`, {
    data: { timePointId: null, values: { [realm.id]: "炼气" } },
  });
  expect(seeded.ok()).toBe(true);
  const [[itemId]] = await proposeToolRounds(world, {
    threadId: "e2e-card-fields-live",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_card",
          args: { action: "set_fields", id: "k1", at: "t3", fields: { 境界: "金丹" }, rationale: "e2e" },
        },
      ],
    ],
  });
  expect(itemId).toBeTruthy();
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const panel = sidebar.getByRole("region", { name: "提议列表" });
  await expect(panel.page().getByText("待处理 1 条", { exact: true })).toBeVisible({ timeout: 60_000 });
  await panel.page().getByRole("button", { name: "进入 live mode" }).click();
  const capsule = page.getByRole("group", { name: "live mode 导航" });

  /*
    跳到世界观那张卡、停在提议说的那一刻（青绫抵司）：「境界」那一格就地画「炼气」划掉、「金丹」绿，它的输入框不画（作者 10-15：「对应原始控件在
    diff界面中直接不显示」）。~~字段那一块另铺一块画~~（`data-live-card-fields`）。
  */
  await expect(main(page)).toBeVisible();
  const live = main(page).locator(`[data-card-field="${realm.id}"] [data-live-card-field]`);
  await expect(main(page).locator(`[data-card-field="${realm.id}"]`).getByRole("textbox", { name: "境界" })).toHaveCount(0);
  await expect(live.locator('[data-diff="removed"]')).toHaveText("炼气");
  await expect(live.locator('[data-diff="added"]')).toHaveText("金丹");
  await expect(rail(page).getByRole("button", { name: /^查看 青绫抵司/ })).toHaveAttribute("aria-current", "true");
  // 列表那一行同一格也画。
  await expect(cardRow(page, "k1").locator('[data-card-field-values] [data-diff="added"]')).toHaveText("金丹");
  await page.mouse.move(2, 2);
  await mkdir(SHOTS, { recursive: true });
  await withoutDock(page, () => page.screenshot({ path: resolve(SHOTS, "6-live-field-values.png"), animations: "disabled" }).then(() => undefined));

  await expect(capsule.getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
  await capsule.getByRole("button", { name: "应用", exact: true }).click();
  await expect
    .poll(async () => (await get<{ concepts: Card[] }>(page, world, "/work")).concepts.find((one) => one.id === "k1")?.fieldValues[realm.id])
    .toEqual({ "": "炼气", t3: "金丹" });
});
