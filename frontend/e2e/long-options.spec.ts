import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 选项多的单选 / 多选改成能搜的下拉框（作者 10-21：「前端把选项多的单选、多选改成能搜的下拉框，这对所有字段都生效，不只这两种卡」），和期待卡、
 * 故事卡在技能里的现成字段表（作者 10-21：「能不能直接在skill里给个现成模板，指导ai在建立故事线的时候，通过字段之类的方式直接加进去直接选」）。
 * 真后端、真浏览器，不拦网络。
 *
 * - 模板里放期待卡那份字段表（`期待卡/refs/期待账字段表.md`，期待卡 85 个选项的单选）：节点详情里那一格是能搜的下拉框 → 打「冲突」→ 选
 *   「1.5 冲突必爆」→ 书里存下 → 刷新还在 → 清掉。选项少的那几格（类型、阶段、尺度）照旧一排按钮。
 * - 故事卡那份字段表（`故事卡/refs/单元故事字段表.md`，故事卡 91 个选项的多选；~~一百多个~~，取向卡落人物卡、不进，CONTROL 10-21）：加两张、
 *   去掉一张。
 * - 设定卡的分类字段放 15 个选项：也是下拉框；选项少的照旧原生下拉。
 * - 假服务商当 AI（`fakeChatProvider`）：照技能那份字段表建一条「期待账」线，应用之后书里那条线的期待卡是 85 个选项的单选。
 *
 * 字段表从仓库里那两份 refs 原样读（同 AI 读到的那一份），不在这里另抄一份。截图在 `.tmp/long-options/`。
 */

const test = base.extend<{ world: World; provider: FakeChatProvider }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
    try {
      await use(world);
    } finally {
      await world.dispose();
    }
  },
  provider: async ({}, use) => {
    const provider = await startFakeChatProvider(["model-a"]);
    try {
      await use(provider);
    } finally {
      await provider.close();
    }
  },
  baseURL: async ({ world }, use) => {
    await use(world.baseURL);
  },
});

test.use({ viewport: { width: 1440, height: 900 } });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/long-options");
const SKILLS = resolve(HERE, "../../backend/builtin_skills");

type TableField = { name: string; type: "single" | "multi" | "text"; options: string[] };
type StoredField = { id: string; name: string; type: string; options: { id: string; label: string }[] };
type Book = {
  lines: { id: string; title: string; fields: StoredField[] }[];
  nodes: { id: string; lineId: string; fieldValues: Record<string, unknown> }[];
  concepts: { id: string; type: string; fieldValues: Record<string, Record<string, unknown>> }[];
  cardCategories: { id: string; kind: string; name: string; fields: StoredField[] }[];
};

/** 技能里那一份字段表：文件里的 ```json 那一块，就是建线工具 `template` 收的那个形状。 */
function fieldTable(skill: string, file: string): TableField[] {
  const text = readFileSync(resolve(SKILLS, skill, "refs", file), "utf8");
  const block = /```json\n([\s\S]*?)\n```/.exec(text);
  if (block === null) throw new Error(`${skill}/refs/${file} 里没有 json 那一块`);
  return JSON.parse(block[1]) as TableField[];
}
const EXPECTATION = () => fieldTable("期待卡", "期待账字段表.md");
const STORY = () => fieldTable("故事卡", "单元故事字段表.md");

/** 前端铸 id 的那种（ULID，26 位）：数字补齐就是合法的 Crockford base32。 */
let minted = 0;
const ulid = () => `01JD4A${String((minted += 1)).padStart(20, "0")}`;
/** 字段表 → 接口收的那一份（字段、选项都带 id）。 */
const withIds = (table: TableField[]): StoredField[] =>
  table.map((field) => ({ id: ulid(), name: field.name, type: field.type, options: field.options.map((label) => ({ id: ulid(), label })) }));

async function book(page: Page, world: World): Promise<Book> {
  const response = await page.request.get(`${world.baseURL}/api/work`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as Book;
}

async function patch(page: Page, world: World, path: string, data: unknown) {
  const response = await page.request.patch(`${world.baseURL}/api${path}`, { data });
  expect(response.ok(), `PATCH ${path} → ${response.status()} ${await response.text()}`).toBe(true);
}

const details = (page: Page) => page.getByRole("complementary", { name: "节点详情" });
const fieldGroup = (page: Page, name: string) => details(page).getByRole("group", { name: `字段 ${name}`, exact: true });
const list = (page: Page) => page.locator("[data-option-list]");
const search = (page: Page) => list(page).getByRole("combobox");

async function openOutline(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "故事线", exact: true }).click();
  await expect(page.getByRole("tree", { name: "故事线大纲" })).toBeVisible();
}

/** 点大纲里那个节点的标题，详情栏跟过来。 */
async function selectNode(page: Page, number: string, line = "主线") {
  await page.getByRole("tree", { name: "故事线大纲" }).getByRole("region", { name: line, exact: true }).getByRole("textbox", { name: `${number} 标题`, exact: true }).click();
}

async function shoot(page: Page, name: string, target: Locator) {
  mkdirSync(SHOTS, { recursive: true });
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("期待卡那份字段表（85 个选项的单选）：节点详情里是能搜的下拉框——打「冲突」选「1.5 冲突必爆」、存下、刷新还在、清掉；选项少的那几格照旧按钮", async ({ page, world }) => {
  const table = EXPECTATION();
  const card = table.find((field) => field.name === "期待卡");
  expect(card?.type).toBe("single");
  expect(card?.options).toHaveLength(85);
  const fields = withIds(table);
  await patch(page, world, "/story-lines/l1", { fields });
  const cardField = fields.find((field) => field.name === "期待卡")!;
  const target = cardField.options.find((option) => option.label === "1.5 冲突必爆");
  expect(target, "字段表里有「1.5 冲突必爆」").toBeDefined();

  await openOutline(page);
  await selectNode(page, "1");
  // 选项少的（类型 2、阶段 3、尺度 2）：照旧一排按钮。
  for (const name of ["类型", "阶段", "尺度"]) {
    await expect(fieldGroup(page, name).getByRole("radio").first()).toBeVisible();
  }
  // 期待卡：一颗按钮（写着「未填」），不是 85 颗。
  const group = fieldGroup(page, "期待卡");
  await expect(group.getByRole("radio")).toHaveCount(0);
  const trigger = group.getByRole("button", { name: "期待卡", exact: true });
  await expect(trigger).toHaveText(/未填/);
  await trigger.click();
  await expect(search(page)).toBeFocused();
  await expect(list(page).getByRole("option")).toHaveCount(86);
  await page.keyboard.type("冲突");
  await expect(list(page).getByRole("option", { name: "1.5 冲突必爆", exact: true })).toBeVisible();
  for (const label of await list(page).getByRole("option").allTextContents()) expect(label).toContain("冲突");
  // 列表在框里滚、不撑开页面：那一层有上限。
  const tall = await list(page).evaluate((node) => node.getBoundingClientRect().height);
  expect(tall).toBeLessThanOrEqual(321);
  await shoot(page, "1-expectation-search.png", page.locator("body"));
  await list(page).getByRole("option", { name: "1.5 冲突必爆", exact: true }).click();
  await expect(list(page)).toHaveCount(0);
  await expect(trigger).toHaveText(/1\.5 冲突必爆/);
  await expect.poll(async () => (await book(page, world)).nodes.find((node) => node.id === "n1")?.fieldValues[cardField.id]).toBe(target!.id);

  // 刷新还在。
  await page.reload();
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "故事线", exact: true }).click();
  await selectNode(page, "1");
  await expect(fieldGroup(page, "期待卡").getByRole("button", { name: "期待卡", exact: true })).toHaveText(/1\.5 冲突必爆/);

  // 清掉：点开，最上面一项「未填」。键盘走：↑ 到「未填」（当前那一项落在选着的那一个上），回车。
  await fieldGroup(page, "期待卡").getByRole("button", { name: "期待卡", exact: true }).click();
  await expect(list(page).getByRole("option", { name: "1.5 冲突必爆", exact: true })).toHaveAttribute("aria-selected", "true");
  await list(page).getByRole("option", { name: "未填", exact: true }).click();
  await expect.poll(async () => (await book(page, world)).nodes.find((node) => node.id === "n1")?.fieldValues[cardField.id]).toBeUndefined();
  await expect(fieldGroup(page, "期待卡").getByRole("button", { name: "期待卡", exact: true })).toHaveText(/未填/);
});

test("故事卡那份字段表（91 个选项的多选）：加两张、去掉一张，书里跟着", async ({ page, world }) => {
  const table = STORY();
  const story = table.find((field) => field.name === "故事卡");
  expect(story?.type).toBe("multi");
  expect(story?.options).toHaveLength(91);
  const fields = withIds(table);
  await patch(page, world, "/story-lines/l1", { fields });
  const storyField = fields.find((field) => field.name === "故事卡")!;
  const [first, second] = [storyField.options[13], storyField.options[45]];

  await openOutline(page);
  await selectNode(page, "1");
  const group = fieldGroup(page, "故事卡");
  await expect(group.getByRole("checkbox")).toHaveCount(0);
  await group.getByRole("button", { name: "给「故事卡」添加" }).click();
  // 搜卡名中间那一截（去掉「层·」前缀之后的后两个字）。
  const tail = (label: string) => label.slice(-2);
  await page.keyboard.type(tail(first.label));
  await list(page).getByRole("option", { name: first.label, exact: true }).click();
  // 多选：列表不关，选着的打勾；再搜第二张。
  await expect(list(page).getByRole("option", { name: first.label, exact: true })).toHaveAttribute("aria-selected", "true");
  await search(page).fill(tail(second.label));
  await list(page).getByRole("option", { name: second.label, exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(list(page)).toHaveCount(0);
  await expect.poll(async () => (await book(page, world)).nodes.find((node) => node.id === "n1")?.fieldValues[storyField.id]).toEqual([first.id, second.id]);
  await shoot(page, "2-story-cards-picked.png", details(page));

  // 去掉一张：小签上的 ×。
  await group.getByRole("button", { name: `去掉「${first.label}」` }).click();
  await expect.poll(async () => (await book(page, world)).nodes.find((node) => node.id === "n1")?.fieldValues[storyField.id]).toEqual([second.id]);
  // 小签上的字连着 × 那颗按钮，按小签自己记的那一项认。
  await expect(group.locator("[data-picked-option]")).toHaveCount(1);
  await expect(group.locator("[data-picked-option]")).toHaveAttribute("data-picked-option", second.label);
});

test("设定卡的分类字段放 15 个选项：也是能搜的下拉框；选项少的那一格照旧原生下拉", async ({ page, world }) => {
  const people = (await book(page, world)).cardCategories.find((one) => one.kind === "concept" && one.name === "人物")!;
  const many = Array.from({ length: 15 }, (_, at) => `境界${at + 1} · ${["炼气", "筑基", "金丹", "元婴", "化神"][at % 5]}`);
  const fields = withIds([
    { name: "境界", type: "single", options: many },
    { name: "阵营", type: "single", options: ["正派", "反派", "中立"] },
  ]);
  await patch(page, world, `/card-categories/${people.id}`, { fields });
  await page.goto("/");
  await page.getByRole("button", { name: "世界观", exact: true }).click();
  await page.locator('[data-world-list] [data-setting-row="k1"]').click();
  const main = page.locator("[data-world-main]");
  await expect(main.getByRole("combobox", { name: "阵营", exact: true })).toHaveJSProperty("tagName", "SELECT");
  const trigger = main.getByRole("button", { name: "境界", exact: true });
  await expect(trigger).toHaveText(/未填/);
  await trigger.click();
  await page.keyboard.type("金丹");
  await expect(list(page).getByRole("option")).toHaveCount(3);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(trigger).toHaveText(/境界8 · 金丹/);
  const realm = fields[0];
  await expect
    .poll(async () => {
      const k1 = (await book(page, world)).concepts.find((one) => one.id === "k1");
      return Object.values(k1?.fieldValues[realm.id] ?? {});
    })
    .toContain(realm.options[7].id);
  await shoot(page, "3-concept-picker.png", main);
});

test("AI 照技能那份字段表建一条「期待账」线（假服务商）：应用之后，书里那条线的期待卡是 85 个选项的单选", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  const table = EXPECTATION();
  // 照技能写的：先读那份字段表，再把整份传给 template（不传预设名）。
  provider.parallelTools(
    [
      { id: "call_read_table_0001", name: "read_skill", args: { skill: "期待卡", path: "refs/期待账字段表.md" } },
      {
        id: "call_add_line_0002",
        name: "propose_story_line",
        args: { action: "add", title: "期待账", description: "期待账：记每个期待的埋和兑现", template: table, rationale: "照期待卡技能的字段表建" },
      },
    ],
    1,
  );
  const api = async (method: string, route: string, body: unknown) => {
    const response = await fetch(`${world.backendBase}${route}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  };
  await api("PUT", "/settings/provider", { profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: ["model-a"] });
  await api("PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("建一条期待账线");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  const card = sidebar.locator('li[data-card-kind="story_line.add"]');
  await expect(card).toBeVisible({ timeout: 60_000 });
  await card.getByRole("button", { name: "应用", exact: true }).click();
  await expect(card.locator("[data-settled-tag]")).toHaveText("已采纳", { timeout: 30_000 });
  await expect
    .poll(async () => (await book(page, world)).lines.find((one) => one.title === "期待账")?.fields.find((field) => field.name === "期待卡")?.options.length)
    .toBe(85);
  const stored = (await book(page, world)).lines.find((one) => one.title === "期待账")!;
  expect(stored.fields.map((field) => [field.name, field.type])).toEqual(table.map((field) => [field.name, field.type]));
  expect(stored.fields.find((field) => field.name === "期待卡")?.options.map((option) => option.label)).toEqual(table.find((field) => field.name === "期待卡")?.options);
});
