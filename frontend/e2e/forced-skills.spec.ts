import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";

import { startEchoWorld, type World } from "./lib/world";

/**
 * 协作栏「上下文」里「技能（本轮直接带上）」（作者 10-10：「在上下文中加一个可以选择本轮强制注入某个技能的入口……」）。
 *
 * 真后端、真空包，模型换成回声模型（`backend/e2e_fixture.py` 的 `echo-server`）：它读后端真拼给模型的那一段，点名的技能正文到了，
 * 答话里就多一句「（读到技能正文：卷纲规划、审稿）」——浏览器里看见这一句，说明选的、发的、后端拼进去的是同一条链。没有 `page.route`。
 *
 * 选两项内置技能 → 发 → 回答里读到了这两项、「过程」第一步「带上技能「卷纲规划」、「审稿」」、选中的清空、后端记录里有这两项；再发一轮
 * 不选 → 回答里没有那一句、记录里是空的。截图 `.tmp/forced-skills/`。
 *
 * 内置技能放在本次的临时目录里（`world.builtinSkills`，`NAVELSTAR_BUILTIN_SKILLS`），不碰仓库的 `backend/builtin_skills`。
 */
const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startEchoWorld();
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

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/forced-skills");

const Q1 = "帮我排一下第一卷。";
const Q2 = "接着说说第二幕。";

function putBuiltin(world: World, folder: string, name: string, description: string, body: string) {
  const dir = join(world.builtinSkills, folder);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`, "utf-8");
}

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const row = (page: Page): Locator => sidebar(page).locator("[data-forced-skills]");

async function shoot(target: Locator, page: Page, name: string): Promise<void> {
  await page.mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

type StoredRound = { userMessage: string; forcedSkills: { id: string; name: string }[] };

async function storedRounds(world: World): Promise<StoredRound[]> {
  const threads = (await (await fetch(`${world.backendBase}/agent/threads`)).json()) as { threadId: string }[];
  expect(threads).toHaveLength(1);
  const thread = (await (await fetch(`${world.backendBase}/agent/threads/${encodeURIComponent(threads[0].threadId)}`)).json()) as {
    rounds: StoredRound[];
  };
  return thread.rounds;
}

test("选两项内置技能发一轮：模型读到正文、「过程」第一步写出来、选中的清空、记录里有；再发一轮不选就没有", async ({ page, world }) => {
  await mkdir(SHOTS, { recursive: true });
  putBuiltin(world, "卷纲规划", "卷纲规划", "规划一卷的主线、分幕和节奏时用。", "先定这一卷的主线冲突，再排三幕。");
  putBuiltin(world, "审稿", "审稿", "审读一章的节奏、人设和伏笔时用。", "逐段看节奏和人设有没有走样。");
  await page.goto("/");
  await expect(page.getByText("这个作品还没有任何卷章")).toBeVisible();
  await sidebar(page).getByRole("button", { name: "＋ 新对话" }).click();
  const box = page.getByRole("textbox", { name: "对这本书说点什么" });
  await expect(box).toBeVisible();

  // —— 上下文里那一行，空着 ——
  await expect(row(page)).toContainText("技能（本轮直接带上）：");
  await expect(row(page).locator("[data-forced-skill]")).toHaveCount(0);
  await shoot(sidebar(page).locator("[data-next-round]"), page, "1-row-empty.png");

  // —— 下拉：两项内置技能，名字 + 说明 ——
  await row(page).getByRole("button", { name: "＋ 选技能" }).click();
  const picker = row(page).locator("[data-forced-skill-picker]");
  await expect(picker.locator("[data-forced-skill-option]")).toHaveCount(2);
  await expect(picker.locator('[data-forced-skill-option="卷纲规划"]')).toContainText("规划一卷的主线、分幕和节奏时用。");
  await shoot(sidebar(page).locator("[data-next-round]"), page, "2-picker.png");
  await picker.locator('[data-forced-skill-option="卷纲规划"]').click();
  await picker.locator('[data-forced-skill-option="审稿"]').click();
  await page.keyboard.press("Escape");
  await expect(picker).toHaveCount(0);
  await expect(row(page).locator("[data-forced-skill]")).toHaveText(["卷纲规划×", "审稿×"]);
  await shoot(sidebar(page).locator("[data-next-round]"), page, "3-row-two-picked.png");

  // —— 发：模型读到了这两项正文；选中的清空 ——
  const sent = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/agent/chat"));
  await box.fill(Q1);
  await page.getByRole("button", { name: "发送" }).click();
  expect((await sent).postDataJSON().forwardedProps.forcedSkillIds).toEqual(["卷纲规划", "审稿"]);
  await expect(sidebar(page).getByText(`收到：${Q1}（这一轮钉在整本书上）（读到技能正文：卷纲规划、审稿）`)).toBeVisible();
  await expect(row(page).locator("[data-forced-skill]")).toHaveCount(0);

  // —— 「过程」第一步 ——
  const first = sidebar(page).locator("article[data-round-index]").filter({ hasText: Q1 });
  await first.getByRole("tab", { name: /^过程 · / }).click();
  await expect(first.locator("li[data-step-kind]").first()).toHaveAttribute("data-step-kind", "skills");
  await expect(first.locator("[data-step-forced-skills]")).toHaveText("带上技能「卷纲规划」、「审稿」");
  await shoot(first, page, "4-process-step.png");
  expect((await storedRounds(world)).map((one) => one.forcedSkills)).toEqual([
    [
      { id: "卷纲规划", name: "卷纲规划" },
      { id: "审稿", name: "审稿" },
    ],
  ]);

  // —— 再发一轮，不选：没有那一句，记录里是空的，「过程」里没有那一步 ——
  await box.fill(Q2);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(sidebar(page).getByText(`收到：${Q2}（这一轮钉在整本书上）`, { exact: true })).toBeVisible();
  const second = sidebar(page).locator("article[data-round-index]").filter({ hasText: Q2 });
  await expect(second.locator("[data-step-forced-skills]")).toHaveCount(0);
  expect((await storedRounds(world)).map((one) => one.forcedSkills)).toEqual([
    [
      { id: "卷纲规划", name: "卷纲规划" },
      { id: "审稿", name: "审稿" },
    ],
    [],
  ]);

  // —— 刷新、从目录点回这一条：从库里读回来，第一轮的「过程」第一步照样在 ——
  await page.reload();
  const entry = sidebar(page).getByRole("button", { name: new RegExp(Q1) });
  await expect(entry).toBeVisible();
  await entry.click();
  await expect(sidebar(page).getByText(`收到：${Q2}（这一轮钉在整本书上）`, { exact: true })).toBeVisible();
  const reread = sidebar(page).locator("article[data-round-index]").filter({ hasText: Q1 });
  await reread.getByRole("tab", { name: /^过程 · / }).click();
  await expect(reread.locator("[data-step-forced-skills]")).toHaveText("带上技能「卷纲规划」、「审稿」");
});
