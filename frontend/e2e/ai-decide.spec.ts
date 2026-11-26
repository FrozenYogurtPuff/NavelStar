import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startDecideWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * AI 照作者的话采纳 / 拒绝之前的提议（作者 2026-10-11：「ai交互应该可以调用工具放弃或采纳之前的proposal，比如用户如果说，可以，接着这个xx，
 * 那就可以接受。如果说你这个都太差了，你改成xxx，那就应该拒绝。」）。
 *
 * 真后端、真浏览器，不拦网络。后端是照作者的话拍板的确定模型（`startDecideWorld`，`backend/e2e_fixture.py` 的 `_decide_model`）：
 * - 作者先说一句 → 第 3 章那一处（「被潮气浸透一角」→「被雨气浸透了半边」）流过来一张卡；
 * - 「可以，就这个」→ 模型调 `decide_proposals` 采纳那一条：**前端照点「应用」那条路写进作品**、记成已采纳，后端等到 `adopted` 才回
 *   「已采纳「青绫纸」」，模型把那一句原样说出来；
 * - 「太差了，不要这个」→ 后端当场记成已拒绝，正文一个字不动。
 *
 * 截图在 `.tmp/be-ai-decide/`：「过程」里那一步、卡变已采纳 / 已拒绝。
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
const SHOTS = resolve(HERE, "../../.tmp/be-ai-decide");

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const round = (page: Page, index: number): Locator => sidebar(page).locator(`article[data-round-index="${index}"]`);
const card = (page: Page): Locator => round(page, 0).locator("[data-proposed-item-id] li[data-fold-block]").first();

/** 后端那份第 3 章的正文（不经过浏览器）。 */
async function chapterText(world: World): Promise<string> {
  const response = await fetch(`${world.backendBase}/work`);
  expect(response.ok).toBe(true);
  const work = (await response.json()) as { chapters: { id: string; text: string }[] };
  const found = work.chapters.find((chapter) => chapter.id === "c3");
  if (found === undefined) throw new Error("样书里没有第 3 章");
  return found.text;
}

/** 发一句，等模型那一句收尾出来。 */
async function say(page: Page, words: string, answer: string) {
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(words);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(sidebar(page).getByText(answer, { exact: true }).first()).toBeVisible({ timeout: 45_000 });
}

/** 开书、到第 3 章、说第一句：那一处的卡流过来、还待处理。 */
async function open(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await say(page, "把「被潮气浸透一角」那一句改一下", "提好了。");
  await expect(card(page).getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
}

async function shoot(target: Locator, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await target.page().mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 第 `index` 轮切到「过程」，那一步照工具回来的那一份写出逐条结局。 */
async function processStep(page: Page, index: number, line: string): Promise<Locator> {
  await round(page, index).getByRole("tab", { name: /^过程 · / }).click();
  const step = round(page, index).getByText(line, { exact: true });
  await expect(step).toBeVisible({ timeout: 10_000 });
  return round(page, index);
}

test("作者说「可以，就这个」→ 那张卡变已采纳、正文里有了新字；「过程」里写着照你的话采纳了「青绫纸」", async ({ page, world }) => {
  test.setTimeout(150_000);
  await open(page);
  const before = await chapterText(world);
  expect(before).toContain("被潮气浸透一角");

  // 后端那一次 decide_proposals 写进书、记成 adopted 才回「已采纳」，模型原样说出来：这一句出来就是真采纳了。~~「已采纳「青绫纸」」~~——正文第 4 批搬到了
  // 后端采纳（单子 order-adopt-b4），那一句说清改了哪一章、落在哪（`agent._text_adopted_line`）。
  await say(page, "可以，就这个", "已采纳：改了「青绫纸」的正文：换掉了「被潮气浸透一角」那一处（能撤回）");
  await expect(card(page)).toContainText("已采纳", { timeout: 15_000 });
  await expect.poll(() => chapterText(world), { timeout: 15_000 }).toContain("被雨气浸透了半边");
  expect(await chapterText(world)).not.toContain("被潮气浸透一角");
  await shoot(card(page), "adopted-card.png");

  await shoot(await processStep(page, 1, "照你的话采纳了「青绫纸」"), "adopted-process-step.png");
});

test("作者说「太差了，不要这个」→ 那张卡变已拒绝、正文逐字不变；「过程」里写着照你的话拒绝了「青绫纸」", async ({ page, world }) => {
  test.setTimeout(150_000);
  await open(page);
  const before = await chapterText(world);

  await say(page, "太差了，不要这个", "已拒绝「青绫纸」");
  await expect(card(page)).toContainText("已拒绝", { timeout: 15_000 });
  expect(await chapterText(world)).toBe(before);
  await shoot(card(page), "rejected-card.png");

  await shoot(await processStep(page, 1, "照你的话拒绝了「青绫纸」"), "rejected-process-step.png");
  expect(await chapterText(world)).toBe(before);
});
