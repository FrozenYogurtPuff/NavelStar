import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Page } from "@playwright/test";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/group-redo");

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

const THREAD = "e2e-proposal-groups";

const material = (title: string, why: string) => ({
  tool: "propose_material",
  args: {
    action: "add",
    id: null,
    title,
    body: `${title}的正文。`,
    use_when: `写到${title}时`,
    after_id: "m2",
    rationale: why,
  },
});

/**
 * 同一段对话两轮：第 1 轮三张新资料卡、一处正文改写、一张新设定卡（改写夹在第二、三张资料卡之间）；
 * 第 2 轮再一张新资料卡（跨轮不合）。全由产品路径写出来（`create_tool_rounds_fixture`）。
 */
function roundsWithThreeMaterials(world: World) {
  return proposeToolRounds(world, {
    threadId: THREAD,
    chapterId: "c3",
    rounds: [
      [
        material("沈砚手札", "他随身带着，第三章要翻出来"),
        material("程录事日记", "名册那条线要有人记下来"),
        {
          tool: "propose_text_change",
          args: {
            chapter_id: "c3",
            action: "replace_exact",
            exact_text: "浆色也对不上",
            new_text: "浆色怎么也仿不出来",
            rationale: "上一段说纸是旧的",
          },
        },
        material("青绫纸样", "北衙内库的纸要有实物可查"),
        {
          tool: "propose_card",
          args: {
            action: "add",
            id: null,
            at: null,
            title: "巡夜司主簿",
            card_type: "人物",
            description: "管名册的人。",
            exists_from: null,
            exists_until: null,
            rationale: "名册要有人管",
          },
        },
      ],
      [material("北衙旧档", "另一轮提的，不和上一轮合")],
    ],
  });
}

async function openConversation(page: Page) {
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  return sidebar;
}

async function shot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, name), fullPage: false });
}

test("一轮三张新资料卡合成一行：折着看得到名字、依据、状态句；展开是那三张卡；另一轮那一张单独在", async ({
  page,
  world,
}) => {
  const created = roundsWithThreeMaterials(world);
  expect(created.map((round) => round.length)).toEqual([5, 1]);

  await page.goto("/");
  const sidebar = await openConversation(page);
  const row = sidebar.locator('[data-proposal-group="参考资料新增"]');
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  // 合成卡（作者 2026-09-23 晚 P2）：抬头只有类名 + 圈数，~~「资料新增：沈砚手札；程录事日记；青绫纸样」~~。
  await expect(row.locator("[data-collection-name]")).toHaveText("参考资料新增", { timeout: 15_000 });
  await expect(row.locator("[data-collection-count]")).toHaveText("3");
  await expect(row.locator("[data-proposal-group-line]")).toHaveText([
    "沈砚手札 — 他随身带着，第三章要翻出来",
    "程录事日记 — 名册那条线要有人记下来",
    "青绫纸样 — 北衙内库的纸要有实物可查",
  ]);
  await expect(row.locator("[data-proposal-group-status]")).toHaveText("3 条待处理");
  // 折着：那三张卡不在；改写、新设定卡、另一轮那一张资料卡照旧单独画着。
  await expect(row.locator("[data-proposed-item-id]")).toHaveCount(0);
  // 卡上标题单独一行、不带「类名：」（作者 2026-09-23：类名挪到首行的 badge 上）。
  await expect(sidebar.getByRole("button", { name: "第3章 青绫纸", exact: true })).toBeVisible();
  await expect(sidebar.locator("[data-card-title]", { hasText: /^巡夜司主簿$/ })).toBeVisible();
  await expect(sidebar.locator("[data-card-title]", { hasText: /^北衙旧档$/ })).toBeVisible();
  await row.scrollIntoViewIfNeeded();
  await shot(page, "group-collapsed.png");

  await row.getByRole("button", { name: "展开这 3 条" }).click();
  await expect(row.locator("[data-proposed-item-id]")).toHaveCount(3);
  await expect(row.locator("[data-card-title]", { hasText: /^沈砚手札$/ })).toBeVisible();
  await expect(row.locator("[data-card-title]", { hasText: /^程录事日记$/ })).toBeVisible();
  await expect(row.locator("[data-card-title]", { hasText: /^青绫纸样$/ })).toBeVisible();
  await row.scrollIntoViewIfNeeded();
  await shot(page, "group-expanded.png");

  // 展开里逐条批阅照旧；应用一张（真后端）。展开着只画表头（作者 2026-09-24），状态句收起来再看。
  const first = row.locator("[data-proposed-item-id]").first();
  await first.getByRole("button", { name: "应用" }).click();
  await expect(first.locator("[data-settled-tag]")).toHaveText("已采纳", { timeout: 15_000 });
  await expect(row.locator("[data-proposal-group-status]")).toHaveCount(0);

  /*
    点合成卡上的一行（作者 2026-09-23 晚：「点击汇总卡片中的某个item也能展开并跳转到该item所在的卡片位置」）：收起来——状态句跟着变了
    ——点第三行 → 这一叠展开、那张卡滚进侧栏的可视范围。再收起、点刚采纳的那一行：只跳，不进 live（胶囊不出现）。
  */
  await row.getByRole("button", { name: "收起", exact: true }).click();
  await expect(row.locator("[data-proposed-item-id]")).toHaveCount(0);
  await expect(row.locator("[data-proposal-group-status]")).toHaveText("2 条待处理 · 1 条已采纳");
  await row.locator('[data-collection-line]').nth(2).click();
  await expect(row.locator("[data-proposed-item-id]")).toHaveCount(3);
  const third = row.locator("[data-proposed-item-id]").nth(2);
  await expect(third.locator("[data-card-title]")).toHaveText("青绫纸样");
  await expect(third).toBeInViewport();
  await row.getByRole("button", { name: "收起", exact: true }).click();
  await expect(row.locator("[data-proposed-item-id]")).toHaveCount(0);
  await row.locator("[data-collection-line]").first().click();
  await expect(row.locator("[data-proposed-item-id]").first()).toBeInViewport();
  await expect(page.getByRole("group", { name: "live mode 导航" })).toHaveCount(0);
});
