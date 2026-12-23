import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page, type Request } from "@playwright/test";
import { railItem } from "./lib/nav";
import { startDecideWorld, type World } from "./lib/world";

/**
 * 「让 AI 收尾这一章」（单子 WRAPUP，作者 12-22「全部修改。」清单第 22 条：「AI 一次提出章纲回填、设定卡更新、该新建的卡，仍由你逐条点。」）。
 * 真浏览器 + 真后端 + 离线桩模型（`startDecideWorld`：`backend/e2e_fixture.py` 的 `_decide_model`，收尾那一句只在技能「本章收尾」的正文真到了模型手上时才提）。
 *
 * 1. 章树里右键一章 → 菜单「让 AI 收尾这一章」→ 协作栏输入框里备好：「@第3章 青绫纸 写完了，帮我收尾这一章。」、技能「本章收尾」选中；**一笔对话请求都没发**。
 *    正文是空的章（第 4 章「南市」），那一项灰着、悬停「这一章还没有正文」。
 * 2. 点发送 → 四类提议各一条进清单（章纲、设定卡这一刻的描述、新建设定卡、计划节点对应正文）→ 逐条应用（书里真变了）→ 逐条撤回 → 书回到原样。
 *
 * 技能用仓库里那一份（`backend/builtin_skills/本章收尾/SKILL.md` 拷进本次的内置技能临时目录，`world.builtinSkills`）。
 * 截图在 `.tmp/wrapup/`（1440×900，`VITE_AGENTATION=off`）：右键菜单、备好的输入框、一轮收尾出来的提议清单。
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
const REPO = resolve(HERE, "../..");
const SHOTS = resolve(REPO, ".tmp/wrapup");
const SKILL = "本章收尾";
const SENTENCE = "@第3章 青绫纸 写完了，帮我收尾这一章。";
const UNDO_CONFIRM = "撤回这一条？作品会改回采纳之前的样子。";

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const tree = (page: Page): Locator => page.getByRole("complementary").first();
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
const round = (page: Page, index: number): Locator => sidebar(page).locator(`article[data-round-index="${index}"]`);
const cards = (page: Page, index: number): Locator => round(page, index).locator("[data-proposed-item-id] li[data-fold-block]");
const menu = (page: Page): Locator => page.locator("[data-row-menu]");
const skillChip = (page: Page): Locator => page.locator('[data-context-chip="skills"]');

type WorkShape = {
  chapters: { id: string; outline: string }[];
  concepts: { id: string; title: string }[];
  nodes: { id: string; textRefs: unknown[] }[];
};

async function readWork(world: World): Promise<WorkShape> {
  const response = await fetch(`${world.backendBase}/work`);
  expect(response.ok).toBe(true);
  return (await response.json()) as WorkShape;
}

/** 收尾动到的那几样此刻在书里的样子（章纲、设定卡全部、计划节点的对应正文）：应用前后、撤回以后比它。 */
async function touched(world: World): Promise<string> {
  const work = await readWork(world);
  return JSON.stringify({
    outline: work.chapters.find((one) => one.id === "c3")?.outline,
    concepts: work.concepts,
    refs: work.nodes.map((one) => [one.id, one.textRefs]),
  });
}

function watchRequests(page: Page): { method: string; path: string }[] {
  const seen: { method: string; path: string }[] = [];
  page.on("request", (request: Request) => {
    const url = new URL(request.url());
    seen.push({ method: request.method(), path: url.pathname.replace(/^\/api/, "") });
  });
  return seen;
}

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 章树里那一章那一行，右键。 */
async function rightClickChapter(page: Page, title: string) {
  await tree(page).getByText(title, { exact: true }).click({ button: "right" });
  await expect(menu(page)).toBeVisible();
}

test("右键一章 → 输入框备好（技能、@ 这一章、一句话）不发 → 发送 → 四类提议各一条 → 逐条应用、逐条撤回，书回到原样", async ({ page, world }) => {
  test.setTimeout(180_000);
  mkdirSync(join(world.builtinSkills, SKILL), { recursive: true });
  copyFileSync(resolve(REPO, "backend/builtin_skills", SKILL, "SKILL.md"), join(world.builtinSkills, SKILL, "SKILL.md"));
  const sent = watchRequests(page);
  page.on("dialog", (dialog) => {
    if (dialog.message() === UNDO_CONFIRM) void dialog.accept();
    else void dialog.dismiss();
  });
  const before = await touched(world);

  await page.goto("/");
  await railItem(page, "正文").click();
  await tree(page).getByText("青绫纸", { exact: true }).click();
  await expect(composer(page)).toBeVisible();

  // —— 正文是空的章：那一项灰着，悬停说为什么 ——
  await rightClickChapter(page, "南市");
  const empty = menu(page).getByRole("menuitem", { name: "让 AI 收尾这一章" });
  await expect(empty).toBeDisabled();
  await expect(empty).toHaveAttribute("title", "这一章还没有正文");
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);

  // —— 有正文的章：点了，输入框备好，停着不发 ——
  await rightClickChapter(page, "青绫纸");
  await shoot(page, "1-menu.png");
  await menu(page).getByRole("menuitem", { name: "让 AI 收尾这一章" }).click();
  await expect(composer(page)).toHaveValue(SENTENCE);
  await expect(composer(page)).toBeFocused();
  // 技能那一枚出来是这一下里最晚的一步（读一趟技能清单）：等它出来再断言一笔对话请求都没发。
  await expect(skillChip(page)).toBeVisible({ timeout: 15_000 });
  expect(sent.filter((one) => one.path === "/agent/chat")).toEqual([]);
  await shoot(page, "2-composer.png");

  // —— 发送：四类各一条 ——
  await page.getByRole("button", { name: "发送" }).click();
  await expect(sidebar(page).getByText("提好了。").first()).toBeVisible({ timeout: 45_000 });
  await expect(cards(page, 0)).toHaveCount(4, { timeout: 15_000 });
  const chat = sent.filter((one) => one.path === "/agent/chat");
  expect(chat).toHaveLength(1);
  await shoot(page, "3-proposals.png");

  // —— 逐条应用：每一条书里都真变了 ——
  let last = before;
  for (let index = 0; index < 4; index += 1) {
    const card = cards(page, 0).nth(index);
    await card.getByRole("button", { name: "应用" }).click();
    await expect(card).toContainText("已采纳", { timeout: 15_000 });
    await expect.poll(() => touched(world), { timeout: 15_000 }).not.toBe(last);
    last = await touched(world);
  }
  const work = await readWork(world);
  expect(work.chapters.find((one) => one.id === "c3")?.outline).toBe("雨夜收到青绫纸封的私信；南市起火，沈砚先报火班。");
  expect(work.concepts.some((one) => one.title === "伍长")).toBe(true);

  // —— 逐条撤回（倒着撤：后应用的先撤）——书回到原样 ——
  for (let index = 3; index >= 0; index -= 1) {
    const card = cards(page, 0).nth(index);
    await card.getByRole("button", { name: "撤回" }).click();
    await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  }
  await expect.poll(() => touched(world), { timeout: 15_000 }).toBe(before);
});

test("停在第 1 章右键第 3 章（WRAPUP 修 1）：先切到第 3 章，发出去的焦点、清单里的「本章」都是它；开着的是第 1 章那条对话时另开一条，那一条框里的字还在", async ({ page, world }) => {
  test.setTimeout(150_000);
  mkdirSync(join(world.builtinSkills, SKILL), { recursive: true });
  copyFileSync(resolve(REPO, "backend/builtin_skills", SKILL, "SKILL.md"), join(world.builtinSkills, SKILL, "SKILL.md"));
  await page.goto("/");
  await railItem(page, "正文").click();
  await tree(page).getByText("入司", { exact: true }).click();
  await expect(composer(page)).toBeVisible();

  // —— 先在第 1 章说一句：开着的就是一条第 1 章的对话 ——
  const firstAsk = page.waitForRequest((request) => request.url().endsWith("/api/agent/chat") && request.method() === "POST");
  await composer(page).fill("这一章先这样。");
  await page.getByRole("button", { name: "发送" }).click();
  const first = await firstAsk;
  await expect(sidebar(page).getByText("提好了。").first()).toBeVisible({ timeout: 45_000 });
  await composer(page).fill("我先记一句");
  await composer(page).blur();

  // —— 右键第 3 章收尾：正文切过去，另开一条新对话备好 ——
  await rightClickChapter(page, "青绫纸");
  await menu(page).getByRole("menuitem", { name: "让 AI 收尾这一章" }).click();
  const current = tree(page).locator('[data-tree-row="c3"] [data-chapter-row] > button[aria-expanded]');
  await expect(current).toHaveCount(1);
  await expect(composer(page)).toHaveValue(SENTENCE);
  await expect(skillChip(page)).toBeVisible({ timeout: 15_000 });

  const wrapAsk = page.waitForRequest((request) => request.url().endsWith("/api/agent/chat") && request.method() === "POST");
  await page.getByRole("button", { name: "发送" }).click();
  const sent = await wrapAsk;
  expect(JSON.parse(sent.headers()["x-agent-focus"])).toEqual({ kind: "chapter", id: "c3" });
  expect(sent.headers()["x-agent-thread-id"]).not.toBe(first.headers()["x-agent-thread-id"]);
  const body = JSON.parse(sent.postData() ?? "{}") as { forwardedProps: { contextText: string; forcedSkillIds: string[] } };
  expect(body.forwardedProps.forcedSkillIds).toEqual([SKILL]);
  // 清单里「本章」那一段是第 3 章的正文。
  expect(body.forwardedProps.contextText).toContain("雨落到第三更才停");
  await expect(sidebar(page).getByText("提好了。").first()).toBeVisible({ timeout: 45_000 });

  // —— 第 1 章那条对话框里的字还在 ——
  const stored = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith("navelstar:chatDrafts:")).map(([, value]) => value));
  expect(stored.join("\n")).toContain("我先记一句");
});

