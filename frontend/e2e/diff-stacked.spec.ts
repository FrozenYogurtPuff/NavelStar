import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeTextRounds, proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/**
 * diff 预览里，一段改得太碎就整段先红后绿（作者 2026-10-06：「diff预览中，如果当前段修改交错程度较高，则之前显示为先红删一段再绿加
 * 一段的形式。」）。
 *
 * 真跑三处，各让 AI 真提一条（走 `/agent/chat` 记下，同 `live-fields-placement.spec.ts`），进 live 看：
 *
 * 1. **正文预览**：一条正文改写，原文跨两段——第 5 段只把「看见」改成「看清」，第 6 段是作者 09-14 那个反例（「北衙与南衙心照不宣的
 *    界限」→「两衙之间谁都不提的那条线」）。正文上第 6 段是上下两段：原文（红、删除线）在上、改后（绿、不划）在下、中间隔一道段距；
 *    第 5 段逐字，删的「见」和加的「清」在同一行上；整章就这一处对照。
 * 2. **全屏单编**（章纲）：第 1 章先写上三行章纲（真 `PUT /chapters/c1/outline`），再提一条改章纲——第一行改碎、第二行改一个字。
 * 3. **窄框**（参考资料正文那一框）：资料先写成两段（真 `PATCH /materials/m1`），再提一条改正文——第一段改碎、第二段改一个字。
 *
 * 不拦网络（README 第 1 条）。截图放 `.tmp/diff-stacked/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/diff-stacked");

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

/** 样例包第 3 章里那两段：第 5 段末一句、第 6 段头两句（中间是空行分段）。 */
const TEXT_EXACT = "以及纸背后那个人为什么此刻才肯让他看见。\n\n巡夜司不查文官私信。这是北衙与南衙心照不宣的界限。";
const TEXT_AFTER = "以及纸背后那个人为什么此刻才肯让他看清。\n\n巡夜司不查文官私信。这是两衙之间谁都不提的那条线。";
const SIXTH_BEFORE = "巡夜司不查文官私信。这是北衙与南衙心照不宣的界限。越过这条线，不是立功，是把脖子伸进别人的刀把里。";
const SIXTH_AFTER = "巡夜司不查文官私信。这是两衙之间谁都不提的那条线。越过这条线，不是立功，是把脖子伸进别人的刀把里。";

const OUTLINE_BEFORE = "沈砚入巡夜司，第一次摸到青绫纸。\n夜试那晚，名册上少了一行。\n他没有声张。";
const OUTLINE_AFTER = "沈砚进北衙，头回见着青绫信。\n夜试那晚，名册上少了两行。\n他没有声张。";

const MATERIAL_BEFORE = "夜漏尽，街使巡行。火起则先告左右巡，再告金吾。\n文官私第，非诏不得入。";
const MATERIAL_AFTER = "夜尽时，街使巡城。火起则先报两巡，再报金吾。\n文官私第，非诏不准入。";

async function enterLive(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const panel = page.getByRole("region", { name: "live mode 进度" });
  await expect(panel.getByText("待处理 1 条")).toBeVisible({ timeout: 60_000 });
  await panel.getByRole("button", { name: "进入 live mode" }).click();
}

type Box = { top: number; bottom: number; left: number; right: number };

/** 一块的矩形和它真画出来的删除线（计算样式）。 */
async function measure(locator: Locator): Promise<Box & { decoration: string }> {
  return locator.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return {
      top: rect.top,
      bottom: rect.bottom,
      left: rect.left,
      right: rect.right,
      decoration: getComputedStyle(node).textDecorationLine,
    };
  });
}

/**
 * 那一段上下两块：原文在上、改后在下、不叠、中间有一道真的间距；原文划掉、改后不划；读屏念得出名字；整块就只这一段是对照。
 * 回原文那一块，截图用。
 */
async function expectStackedParagraph(root: Locator, before: string, after: string): Promise<void> {
  const groups = root.getByRole("group");
  await expect(groups).toHaveCount(2);
  const original = root.getByRole("group", { name: "原文" });
  const revised = root.getByRole("group", { name: "改后" });
  await expect(original).toHaveText(before);
  await expect(revised).toHaveText(after);
  await expect(original).toBeVisible();
  await expect(revised).toBeVisible();
  const top = await measure(original);
  const bottom = await measure(revised);
  expect(bottom.top).toBeGreaterThan(top.bottom);
  expect(top.decoration).toContain("line-through");
  expect(bottom.decoration).not.toContain("line-through");
  const gap = await root.locator("[data-stacked-gap]").evaluate((node) => node.getBoundingClientRect().height);
  expect(gap).toBeGreaterThan(0);
}

/** 逐字的那一处：删的、加的各一块，在同一行上（不是上下两段），而且不在对照那两块里。 */
async function expectInlineChange(root: Locator, removed: string, added: string): Promise<void> {
  const cut = root.locator('[data-diff="removed"]:not([data-stacked])', { hasText: removed });
  const put = root.locator('[data-diff="added"]:not([data-stacked])', { hasText: added });
  await expect(cut).toHaveCount(1);
  await expect(put).toHaveCount(1);
  await expect(cut).toHaveText(removed);
  await expect(put).toHaveText(added);
  const [a, b] = [await measure(cut), await measure(put)];
  expect(Math.abs(a.top - b.top)).toBeLessThan(2);
  expect(a.decoration).toContain("line-through");
}

async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(1430, 890);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("正文预览：改碎的那一段上下两段，另一段逐字", async ({ page, world }) => {
  await proposeTextRounds(world, {
    threadId: "e2e-diff-stacked-text",
    chapterId: "c3",
    rounds: [[{ exact: TEXT_EXACT, text: TEXT_AFTER }]],
  });
  await enterLive(page);
  const preview = page.getByRole("article", { name: "正文预览" });
  await expect(preview).toBeVisible();

  await expectStackedParagraph(preview, SIXTH_BEFORE, SIXTH_AFTER);
  await expectInlineChange(preview, "见", "清");
  // 没动的段原样：第一段一个颜色都没有。
  await expect(preview).toContainText("雨落到第三更才停。");
  await expect(preview.locator("[data-diff]")).toHaveCount(4); // 「见」「清」+ 原文、改后两块

  await shoot(page, "1-manuscript-preview.png");
});

test("全屏单编（章纲）：改碎的那一行上下两段，改一个字的那一行逐字", async ({ page, world }) => {
  // 样例包的章没写章纲：先真写上三行（同作者在单编里敲进去的那一条路）。
  const put = await fetch(`${world.backendBase}/chapters/c1/outline`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: OUTLINE_BEFORE }),
  });
  expect(put.status).toBe(200);
  await proposeToolRounds(world, {
    threadId: "e2e-diff-stacked-outline",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_outline",
          args: { scope: "chapter", id: "c1", outline: OUTLINE_AFTER, rationale: "改碎的章纲" },
        },
      ],
    ],
  });
  await enterLive(page);
  // 改纲是改一篇已经在的字：live 默认开单编（作者 09-23）。
  const doc = page.getByRole("region", { name: "第1章章纲文档" });
  const preview = doc.getByRole("article", { name: "正文预览" });
  await expect(preview).toBeVisible();
  await expect(doc.getByRole("textbox")).toHaveCount(0);

  await expectStackedParagraph(preview, "沈砚入巡夜司，第一次摸到青绫纸。", "沈砚进北衙，头回见着青绫信。");
  await expectInlineChange(preview, "一", "两");
  await expect(preview).toContainText("他没有声张。");

  await shoot(page, "2-outline-fullscreen.png");
});

test("窄框（参考资料正文）：改碎的那一段上下两段，改一个字的那一段逐字", async ({ page, world }) => {
  const patch = await fetch(`${world.backendBase}/materials/m1`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ body: MATERIAL_BEFORE }),
  });
  expect(patch.status).toBe(200);
  await proposeToolRounds(world, {
    threadId: "e2e-diff-stacked-material",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_material",
          args: {
            action: "edit",
            id: "m1",
            title: null,
            body: MATERIAL_AFTER,
            use_when: null,
            after_id: null,
            rationale: "改碎的资料正文",
          },
        },
      ],
    ],
  });
  await enterLive(page);
  const box = page.locator("[data-live-material-body]");
  await expect(box).toBeVisible();

  await expectStackedParagraph(box, "夜漏尽，街使巡行。火起则先告左右巡，再告金吾。", "夜尽时，街使巡城。火起则先报两巡，再报金吾。");
  await expectInlineChange(box, "得", "准");

  await shoot(page, "3-material-box.png");
  await box.screenshot({ path: resolve(SHOTS, "3b-material-box-close.png"), animations: "disabled" });
});
