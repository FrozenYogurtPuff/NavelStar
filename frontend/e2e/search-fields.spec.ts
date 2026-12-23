import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 全书搜索搜得到设定里的字（EXP-BATCH4 单 21 · B4；后端 be-search 5374f8a）。真后端、真界面，不拦网络。
 *
 * 样例书「人物」分类加一个单选「境界」（玄阶上品 / 地阶下品）：沈砚（k1）最初那一份「玄阶上品」，「三年前」（t0，最早的那一刻）起「地阶下品」——
 * 世界观页跟着此刻走的话那一格读到的是「地阶下品」，**只有停在「初始」才是「玄阶上品」**，点过去看到的是哪一份分得开。沈砚的别名「灯下客」，
 * 关系 rel1 的值「同门旧谊」。三个词书里别处都没有。
 *
 * 1. 搜「玄阶上品」（单选按选项文字搜）：那一条是「设定 · 沈砚 · 境界 · ◷ 初始」，不是英文 `fieldValue`；点过去世界观页停在「初始」、「境界」那一格是玄阶上品。
 * 2. 搜「灯下客」「同门旧谊」：叫「别名」「关系的值」。
 *
 * 截图在 `.tmp/search-fields/`：字段值（最初那一份）、字段值（某一刻）、别名、关系的值几种命中的样子。
 */
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/search-fields");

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

/** 「境界」：单选，id 都是合法的 ULID（后端校验）。 */
const XUAN = { id: "01M5SR00000000000000000XAN", label: "玄阶上品" };
const DI = { id: "01M5SR000000000000000000DJ", label: "地阶下品" };
const REALM = { id: "01M5SR0000000000000000REAM", name: "境界", type: "single", options: [XUAN, DI] };
const ALIAS = "灯下客";
const RELATION_VALUE = "同门旧谊";

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

async function seed(world: World) {
  const { cardCategories } = (await api(world, "GET", "/card-categories")) as { cardCategories: { id: string; kind: string; name: string }[] };
  const people = cardCategories.find((one) => one.kind === "concept" && one.name === "人物");
  if (people === undefined) throw new Error("样例书里没有「人物」分类");
  await api(world, "PATCH", `/card-categories/${people.id}`, { fields: [REALM] });
  await api(world, "PUT", "/cards/concept/k1/field-values", { timePointId: null, values: { [REALM.id]: XUAN.id } });
  await api(world, "PUT", "/cards/concept/k1/field-values", { timePointId: "t0", values: { [REALM.id]: DI.id } });
  await api(world, "PATCH", "/concepts/k1", { aliases: [ALIAS] });
  await api(world, "PATCH", "/relations/rel1", { value: RELATION_VALUE });
}

const main = (page: Page) => page.locator("[data-world-main]");
const rail = (page: Page) => main(page).getByRole("group", { name: "版本轴" });

/** 创作页左栏「搜索全书」，搜一个词，交回结果那一列。 */
async function search(page: Page, word: string): Promise<Locator> {
  if ((await page.getByRole("textbox", { name: "搜索全书", exact: true }).count()) === 0) {
    await railItem(page, "正文").click();
    await page.getByRole("button", { name: /搜索全书/ }).click();
  }
  await page.getByRole("textbox", { name: "搜索全书", exact: true }).fill(word);
  return page.getByRole("list", { name: "搜索结果" });
}

async function shoot(target: Locator, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("搜一个只在字段值里的字（单选按选项文字）：那一条叫「沈砚 · 境界」、最初那一份写「初始」，不是英文；点过去世界观页停在「初始」，看到的就是那个值", async ({
  page,
  world,
}) => {
  await seed(world);
  await page.goto("/");

  // 某一刻那一份（三年前）：写那一刻。
  let list = await search(page, DI.label);
  const later = list.getByRole("button", { name: "打开设定「沈砚」在「三年前」那一刻的境界", exact: true });
  await expect(later).toBeVisible();
  // 钟是画的（`clock`，UIPOLISH 2）。
  await expect(later).toContainText("三年前");
  await expect(later.locator('[data-icon="clock"]')).toHaveCount(1);
  await expect(list).not.toContainText("fieldValue");
  await shoot(list, "field-value-moment.png");

  // 最初那一份：写「初始」，不读着像此刻的值。
  list = await search(page, XUAN.label);
  const hits = list.getByRole("button");
  await expect(hits).toHaveCount(1);
  const initial = hits.first();
  await expect(initial).toHaveAttribute("aria-label", "打开设定「沈砚」在「初始」那一份的境界");
  await expect(initial).toContainText("境界");
  await expect(initial).toContainText("初始");
  await expect(initial.locator('[data-icon="clock"]')).toHaveCount(1);
  await expect(initial).toContainText(XUAN.label);
  await expect(list).not.toContainText("fieldValue");
  await shoot(list, "field-value-initial.png");

  // 点过去：世界观页那张卡，停在「初始」，「境界」那一格是玄阶上品（跟着此刻的话是地阶下品）。
  await initial.click();
  await expect(main(page)).toBeVisible();
  await expect(rail(page).getByRole("button", { name: /^查看 初始/ })).toHaveAttribute("aria-current", "true");
  await expect(main(page).locator("[data-card-fields]").getByRole("combobox", { name: "境界" })).toHaveValue(XUAN.id);
  await shoot(main(page), "field-value-initial-opened.png");
});

test("搜别名、关系的值：叫「别名」「关系的值」，不是英文", async ({ page, world }) => {
  await seed(world);
  await page.goto("/");

  let list = await search(page, ALIAS);
  const alias = list.getByRole("button", { name: "打开设定「沈砚」的别名", exact: true });
  await expect(alias).toBeVisible();
  await expect(alias).toContainText("别名");
  await expect(list).not.toContainText("aliases");
  await shoot(list, "alias.png");

  list = await search(page, RELATION_VALUE);
  const value = list.getByRole("button", { name: /^打开关系「.+」的关系的值$/ });
  await expect(value).toHaveCount(1);
  await expect(value).toContainText("关系的值");
  await expect(value).toContainText(RELATION_VALUE);
  await expect(list).not.toContainText(/\bvalue\b/);
  await shoot(list, "relation-value.png");
});
