import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { proposeToolRounds, type World } from "./lib/world";

/**
 * live mode 里「空着时新增」（作者 2026-10-05：「那这个在live mode里显示有问题，没有正确预览，请修复。」）。
 *
 * 现场：作者的书 0 卷 0 章，AI 提了一条新添一卷（卷名 + 一大段带换行的卷纲，落在最前）。大纲页那条快速道在书里一卷一章都没有时
 * 整条不画（`buckets.length > 0 &&`），「第一卷前面」那颗绿影胶囊跟着没了；新卷自带的卷纲也没有地方画。
 *
 * 真后端、真新建的空包（`startWorld`），提议由产品路径写出来（`proposeToolRounds` 真跑 `/agent/chat`，对话钉在整本书上——空书没有章
 * 可钉）。没有 `page.route`，回包一个字没改。截图放 `.tmp/live-empty-add/`：空书 + 新卷的总览、单编各一张。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/live-empty-add");

const VOLUME_TITLE = "第一卷 · 配角不认命";
/** 长卷纲，带换行：三段。 */
const VOLUME_OUTLINE = "主角本是配角，却不肯按剧本退场。\n她在第一次放送里抢了主角的台词。\n卷末：观众第一次记住了她的名字。";
const CHAPTER_TITLE = "第一次放送";
const CHAPTER_OUTLINE = "开场就是直播事故。\n她接住了掉下来的麦克风。";

/** 一块字里几处的纵坐标（真排版量的）：按字找到它所在的那个文本节点，量那几个字的矩形。 */
async function topsOf(block: Locator, needles: readonly string[]): Promise<(number | null)[]> {
  return block.evaluate((root, words) => {
    const topOf = (needle: string): number | null => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const at = (node.textContent ?? "").indexOf(needle);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + needle.length);
        return range.getBoundingClientRect().top;
      }
      return null;
    };
    return words.map(topOf);
  }, needles);
}

/** 三段依次往下：每一段都量得到，而且一段比一段低（没塌成一行）。 */
function expectStacked(tops: readonly (number | null)[]) {
  expect(tops.every((top) => top !== null)).toBe(true);
  const [first, second, third] = tops as number[];
  expect(second).toBeGreaterThan(first);
  expect(third).toBeGreaterThan(second);
}

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 整本书那一条对话里那一轮提了这几处；打开它、进 live。 */
async function enterLive(page: Page, pending: number) {
  await page.goto("/");
  await expect(page.getByText("这个作品还没有任何卷章")).toBeVisible();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const panel = page.getByRole("region", { name: "提议列表" });
  await expect(panel.page().getByText(`${pending} 条待处理`)).toBeVisible({ timeout: 60_000 });
  await panel.page().getByRole("button", { name: "进入审阅提议" }).click();
}

async function propose(world: World, calls: readonly { tool: string; args: Record<string, unknown> }[]): Promise<void> {
  await proposeToolRounds(world, {
    threadId: "work~01M3TNMY2N3FBYJEHS6M3THR01",
    chapterId: "",
    focus: { kind: "work" },
    rounds: [calls],
  });
}

test.use({ viewport: { width: 1440, height: 900 } });

test("空书 + 新添一卷（带长卷纲）：快速道有绿色新卷、总览卷名 + 卷纲绿字分段不塌；单编也是绿字；退出 live 后一卷都没有", async ({
  page,
  world,
}) => {
  await propose(world, [
    {
      tool: "propose_volume",
      args: { action: "add", id: null, title: VOLUME_TITLE, outline: VOLUME_OUTLINE, after_id: null, rationale: "空书先立第一卷" },
    },
  ]);
  await enterLive(page, 1);

  // —— 落到故事计划 → 大纲：快速道出来了，第一处就是新卷那一组的绿影标题（~~那颗绿影胶囊~~：作者 11-14 批的左侧导航，卷胶囊那一行并进了分组标题）——
  const lane = page.getByRole("complementary", { name: "卷与章" });
  await expect(lane).toBeVisible();
  await expect(lane.locator(`[data-live-ghost="${VOLUME_TITLE}"]`).first()).toContainText("提议新增");

  // —— 总览：一块绿色新卷，卷名 + 卷纲全文绿字，三段各在各的行上 ——
  const block = page.locator('[data-live-new^="volume:"]');
  await expect(block).toHaveCount(1);
  await expect(block).toContainText(VOLUME_TITLE);
  const outline = block.locator("[data-live-outline]");
  await expect(outline.locator('[data-diff="added"]').first()).toBeVisible();
  await expect(outline.locator('[data-diff="removed"]')).toHaveCount(0);
  await expect(outline).toContainText("她在第一次放送里抢了主角的台词。");
  expect(await outline.evaluate((node) => getComputedStyle(node).whiteSpace)).toBe("pre-wrap");
  expectStacked(await topsOf(outline, ["不肯按剧本退场", "抢了主角的台词", "观众第一次记住"]));
  await expect(outline.locator('[data-newline="added"]')).toHaveCount(2);
  await expect(page.getByText("还没有卷章")).toHaveCount(0);
  await shoot(page, "1-empty-book-new-volume-overview.png");

  // —— 单编：全屏里卷纲也是绿字，没有框可打字 ——
  await page.getByRole("button", { name: `展开${VOLUME_TITLE}卷纲全屏预览` }).click();
  const doc = page.getByRole("region", { name: `${VOLUME_TITLE}卷纲文档` });
  const preview = doc.getByRole("article", { name: "正文预览" });
  await expect(preview.locator('[data-diff="added"]').first()).toBeVisible();
  await expect(preview).toContainText("卷末：观众第一次记住了她的名字。");
  await expect(doc.getByRole("textbox")).toHaveCount(0);
  expectStacked(await topsOf(preview, ["不肯按剧本退场", "抢了主角的台词", "观众第一次记住"]));
  await shoot(page, "2-empty-book-new-volume-document.png");

  // —— 退出 live：单编收起，绿影没了，空书原样，盘上一卷都没有 ——
  // ~~快速道没了~~：作者 11-14 批的左侧导航，列表栏七页一个骨架，空书的大纲左栏也画（页头「大纲 ＋新增卷」+「还没有卷和章。」）。
  await page.locator("[data-proposal-bar]").getByRole("button", { name: "退出审阅" }).first().click();
  await expect(doc).toHaveCount(0);
  await expect(page.locator("[data-live-new]")).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "卷与章" }).locator("[data-live-ghost]")).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "卷与章" })).toContainText("还没有卷和章。");
  const work = (await (await fetch(`${world.backendBase}/work`)).json()) as { volumes: unknown[]; chapters: unknown[] };
  expect(work.volumes).toEqual([]);
  expect(work.chapters).toEqual([]);
});

test("空书 + 新添一章（带章纲）：创作页章树一行绿影；大纲页「未分卷」里一张绿卡，章纲绿字分段不塌；放弃之后什么都没有", async ({
  page,
  world,
}) => {
  await propose(world, [
    {
      tool: "propose_chapter",
      args: {
        action: "add", id: null, volume_id: null, after_id: null, title: CHAPTER_TITLE,
        text: "灯一亮，她就站在那里。", outline: CHAPTER_OUTLINE, rationale: "空书先建第一章",
      },
    },
  ]);
  await enterLive(page, 1);

  // —— 创作页：左栏章树「未分卷」那一组里一行绿影 ——
  await expect(page.locator(`[data-tree-group] [data-live-ghost="${CHAPTER_TITLE}"]`).first()).toBeVisible();

  // —— 去大纲页：「未分卷」那一组里一张绿卡，章纲全文绿字、两段各在各的行上 ——
  await page.getByRole("button", { name: "大纲", exact: true }).click();
  const card = page.locator('[data-live-new^="chapter:"]');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText(CHAPTER_TITLE);
  const outline = card.locator("[data-live-outline]");
  await expect(outline.locator('[data-diff="added"]').first()).toBeVisible();
  const [first, second] = await topsOf(outline, ["直播事故", "掉下来的麦克风"]);
  expect(first).not.toBeNull();
  expect(second).toBeGreaterThan(first as number);

  // —— 放弃这一条（点一下就放弃，作者 2026-10-11；~~理由框里直接 ⌘↩~~）：绿卡没了，空书原样 ——
  await page.getByRole("button", { name: "放弃", exact: true }).first().click();
  await expect(page.locator("[data-live-new]")).toHaveCount(0);
  await expect(page.locator(`[data-live-ghost="${CHAPTER_TITLE}"]`)).toHaveCount(0);
  const work = (await (await fetch(`${world.backendBase}/work`)).json()) as { volumes: unknown[]; chapters: unknown[] };
  expect(work.chapters).toEqual([]);
});

test("空卷 + 新添一章（带章纲）：创作页那一卷底下一行绿影；大纲页那一卷里一张绿卡，章纲绿字；退出 live 后那一卷还是空的", async ({
  page,
  world,
}) => {
  // 先建一卷空卷（接口直写，同作者在左栏建一卷）。
  const made = await fetch(`${world.backendBase}/volumes`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "01M3TNMY2N3FBYJEHS6M3VQX02", position: 0, title: "空卷" }),
  });
  expect(made.ok, `POST /volumes → ${made.status}`).toBe(true);
  await propose(world, [
    {
      tool: "propose_chapter",
      args: {
        action: "add", id: null, volume_id: "01M3TNMY2N3FBYJEHS6M3VQX02", after_id: null, title: CHAPTER_TITLE,
        text: "灯一亮，她就站在那里。", outline: CHAPTER_OUTLINE, rationale: "空卷先建第一章",
      },
    },
  ]);
  await page.goto("/");
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const panel = page.getByRole("region", { name: "提议列表" });
  await expect(panel.page().locator("[data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 60_000 });
  await panel.page().getByRole("button", { name: "进入审阅提议" }).click();

  await expect(
    page.locator(`[data-tree-group="01M3TNMY2N3FBYJEHS6M3VQX02"] [data-live-ghost="${CHAPTER_TITLE}"]`),
  ).toBeVisible();

  await page.getByRole("button", { name: "大纲", exact: true }).click();
  const card = page.locator('[data-live-new^="chapter:"]');
  await expect(card).toHaveCount(1);
  // 落在那一卷里（卡片外面那一块就是「空卷」那一卷）。
  await expect(card.locator("xpath=ancestor::section[1]").locator('[data-volume-heading="01M3TNMY2N3FBYJEHS6M3VQX02"]')).toHaveCount(1);
  const outline = card.locator("[data-live-outline]");
  await expect(outline).toContainText("她接住了掉下来的麦克风。");
  const [first, second] = await topsOf(outline, ["直播事故", "掉下来的麦克风"]);
  expect(first).not.toBeNull();
  expect(second).toBeGreaterThan(first as number);

  await page.locator("[data-proposal-bar]").getByRole("button", { name: "退出审阅" }).first().click();
  await expect(page.locator("[data-live-new]")).toHaveCount(0);
  await expect(page.getByText("这一卷里还没有章。")).toBeVisible();
  const work = (await (await fetch(`${world.backendBase}/work`)).json()) as { chapters: unknown[] };
  expect(work.chapters).toEqual([]);
});

/*
  作者 10-05 看了上面那一套合进 main 之后：「侧边栏现在会显示两条一模一样的新增」——快速道上面一颗绿胶囊，下面那棵按卷分的树里
  ~~又一条胶囊样的绿影~~。改成照真卷的样子：上面一颗胶囊，树里一个分组标题（绿底、「提议新增」、章数 0、「还没有章。」），点标题 /
  胶囊进只读单编。截图放 `.tmp/rail-ghost-dup/`：空书、有卷的书各一张。
  作者 11-14 批的左侧导航（单子 order-left-rail，列表栏七页一个骨架）：大纲左栏顶上那一行卷胶囊并进了各卷的分组标题（标题带「N 章」），
  ~~上面一颗胶囊~~——新卷只剩树里那一个分组标题，一处，照样不重复。
*/
const RAIL_SHOTS = resolve(HERE, "../../.tmp/rail-ghost-dup");

async function shootRail(page: Page, name: string) {
  mkdirSync(RAIL_SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(RAIL_SHOTS, name), animations: "disabled" });
}

/** 快速道里画这一卷的那几处：恰好一处——分组标题（在 `data-live-ghost-group` 那一组里）；~~一颗胶囊（`rounded-full`）~~（胶囊那一行没了）。 */
async function expectOneHeading(page: Page, title: string) {
  const lane = page.getByRole("complementary", { name: "卷与章" });
  const marks = lane.locator(`[data-live-ghost="${title}"]`);
  await expect(marks).toHaveCount(1);
  const heading = lane.locator(`[data-live-ghost-group="${title}"] [data-live-ghost="${title}"]`);
  await expect(heading).toHaveCount(1);
  expect(await heading.evaluate((node) => node.className.includes("rounded-full"))).toBe(false);
  await expect(heading).toContainText("提议新增");
  await expect(lane.locator(`[data-live-ghost-group="${title}"]`)).toContainText("还没有章。");
  return heading;
}

test("快速道：空书上新添的那一卷是一个分组标题（~~一颗胶囊 +~~ 不重复），点标题进只读单编；退出 live 没了", async ({
  page,
  world,
}) => {
  await propose(world, [
    {
      tool: "propose_volume",
      args: { action: "add", id: null, title: VOLUME_TITLE, outline: VOLUME_OUTLINE, after_id: null, rationale: "空书先立第一卷" },
    },
  ]);
  await enterLive(page, 1);
  const heading = await expectOneHeading(page, VOLUME_TITLE);
  await shootRail(page, "1-empty-book.png");

  await heading.getByRole("button", { name: VOLUME_TITLE, exact: true }).click();
  const doc = page.getByRole("region", { name: `${VOLUME_TITLE}卷纲文档` });
  await expect(doc.getByRole("article", { name: "正文预览" })).toContainText("卷末：观众第一次记住了她的名字。");
  await expect(doc.getByRole("textbox")).toHaveCount(0);

  await page.locator("[data-proposal-bar]").getByRole("button", { name: "退出审阅" }).first().click();
  await expect(page.locator(`[data-live-ghost="${VOLUME_TITLE}"]`)).toHaveCount(0);
  await expect(page.locator("[data-live-ghost-group]")).toHaveCount(0);
});

test("快速道：有卷的书、新卷排在第二卷后面——分组标题紧跟在第二卷那一组后面，只这一处（~~胶囊一颗~~）", async ({ page, world }) => {
  const volumes = [
    { id: "01M3TNMY2N3FBYJEHS6M3VQX11", title: "第一卷 · 开播" },
    { id: "01M3TNMY2N3FBYJEHS6M3VQX12", title: "第二卷 · 收视" },
  ];
  for (const [position, volume] of volumes.entries()) {
    const made = await fetch(`${world.backendBase}/volumes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...volume, position }),
    });
    expect(made.ok, `POST /volumes → ${made.status}`).toBe(true);
  }
  await propose(world, [
    {
      tool: "propose_volume",
      args: { action: "add", id: null, title: VOLUME_TITLE, outline: VOLUME_OUTLINE, after_id: volumes[1].id, rationale: "接在第二卷后面" },
    },
  ]);
  await page.goto("/");
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const panel = page.getByRole("region", { name: "提议列表" });
  await expect(panel.page().locator("[data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 60_000 });
  await panel.page().getByRole("button", { name: "进入审阅提议" }).click();

  await expectOneHeading(page, VOLUME_TITLE);
  const lane = page.getByRole("complementary", { name: "卷与章" });
  const previous = lane.locator(`[data-live-ghost-group="${VOLUME_TITLE}"]`).locator("xpath=preceding-sibling::section[1]");
  await expect(previous).toContainText(volumes[1].title);
  await shootRail(page, "2-book-with-volumes.png");
});
