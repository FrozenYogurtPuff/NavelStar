import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { failuresOn, report, revealAndMeasure, type Failure, type Seen } from "./lib/contrastGuard";
import { startFakeChatProvider, type FakeChatProvider, type HandoffPlan, type ParallelCall } from "./lib/fakeChatProvider";
import { railItem } from "./lib/nav";
import { allProposalSectionsOpen, openProposalPopup, proposalPopup } from "./lib/proposalBar";
import { startSampleWorld, type World } from "./lib/world";

/*
  默认主题的字和记号都看得清（单子 CONTRAST3，作者 11-25「都做」）：协作栏那一轮的几种状态，每一种整页量一遍（字 + SVG 图标），不到 3:1 的一处都不许有
  （量法 `lib/contrast.ts`，不量的那几格点名在 `lib/contrastGuard.ts` 的 `EXEMPT`）。~~轮抬头 2.24、「过程 · N 步」2.93、↗ 2.64、提议条的分隔点 1.73、一轮右上角
  删除「×」2.72…~~——CONTRAST3 把写字 / 画图标那一处换成同一条梯子上刚到 3:1 的那一格。
  真浏览器、产品原样的后端（样书），模型是本机的假服务商（`lib/fakeChatProvider.ts`），造法照现成的 e2e：collab-running（跑着、停下、出错）、persona、
  long-chat-compress（线调低再起后端，两句短话就过线）、handoff-card / writer-model。九页那几条在 `default-contrast.spec.ts`；这几条单独一个文件，门槛里能和别的文件
  并行跑（CONTROL 11-25：守卫总时长放宽到两分钟以内，超了就拆出来）。
*/
const MODELS = ["model-a"];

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
    const provider = await startFakeChatProvider(MODELS);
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

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
const stop = (page: Page): Locator => page.getByRole("button", { name: "停止回复" });
const rounds = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status} ${await response.clone().text()}`).toBe(true);
  return response.json();
}

async function useFakeModel(world: World, provider: FakeChatProvider) {
  await api(world, "PUT", "/settings/provider", { profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
}

async function openChapter(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(composer(page)).toBeVisible();
}

async function say(page: Page, text: string) {
  await composer(page).fill(text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
}

/** 第 3 章「浆色也对不上」那一处改成 `text`（同 collab-running）。 */
const proposeAt = (id: string, text: string): ParallelCall => ({
  id,
  name: "propose_text_change",
  args: { chapter_id: "c3", action: "replace_exact", exact_text: "浆色也对不上", new_text: text, rationale: "收一收" },
});

test("协作栏：答完一轮带提议卡（收着 / 展开 / 过程 / 提议列表 / 应用之后），一轮右上角的删除「×」指到时，字和记号都到 3:1", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  await useFakeModel(world, provider);
  // 提议列表各段都开着：处理过的那几行（「· 已采纳」）也画。
  await allProposalSectionsOpen(page);
  provider.leadTools({ lead: "第三章那一句可以收一收。", calls: [proposeAt("call-v1", "浆色怎么也仿不出来")] });
  await openChapter(page);
  await say(page, "改「浆色也对不上」");
  await expect(sidebar(page).getByText("收到（model-a）")).toHaveCount(1, { timeout: 30_000 });
  provider.leadTools(null);
  await expect(stop(page)).toHaveCount(0, { timeout: 30_000 });
  const card = sidebar(page).locator("[data-proposed-item-id] li[data-fold-block]").first();
  await expect(card).toBeVisible();
  const seen: Seen = { svg: 0 };
  const failures: Failure[] = [...(await failuresOn(page, "答完 · 卡收着", { seen }))];

  await card.locator("[data-card-expand]").first().click();
  await expect(card).toHaveAttribute("data-expanded", "");
  failures.push(...(await failuresOn(page, "答完 · 卡展开", { seen })));

  const round = rounds(page).first();
  await round.getByRole("tab", { name: /^过程 · / }).click();
  await expect(round.locator("[data-step-kind]").first()).toBeVisible();
  failures.push(...(await failuresOn(page, "答完 · 过程", { seen })));
  await round.getByRole("tab", { name: /^回复/ }).click();

  await openProposalPopup(page);
  failures.push(...(await failuresOn(page, "答完 · 提议列表", { seen })));
  await page.locator("[data-proposal-toggle]").click();
  await expect(proposalPopup(page)).toBeHidden();

  failures.push(...(await revealAndMeasure(page, "协作栏一轮", "[data-delete-round]")));

  // 应用之后：这张卡压暗着（没悬停、焦点没落进来），字降到灰，还要到 3:1。
  await card.getByRole("button", { name: "应用", exact: true }).first().click();
  await expect(sidebar(page).locator('[data-card-status="adopted"]').first()).toBeVisible({ timeout: 15_000 });
  failures.push(...(await failuresOn(page, "应用之后", { seen })));
  await openProposalPopup(page);
  failures.push(...(await failuresOn(page, "应用之后 · 提议列表", { seen })));

  // 每一种状态里协作栏、输入框底下、标签栏都有图标（探针里每一种 35–48 个）：SVG 那一支没了这个数就是 0。
  expect(seen.svg, "协作栏几种状态里一个 SVG 图标都没量到几个").toBeGreaterThanOrEqual(150);
  expect(failures, report(failures)).toEqual([]);
});

test("协作栏：跑着（提议已到、话没说完，连提议列表里 live 那几行）→ 停下 → 再发一句半路出错，字和记号都到 3:1", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  await useFakeModel(world, provider);
  // 工具先回来、提议画出来，这一轮还在说（同 collab-running 方向块那一条：`pace` 说完头一句停很久）。
  provider.leadTools({ lead: "", calls: [proposeAt("call-v1", "浆色怎么也仿不出来")] });
  provider.pace(0, 60_000);
  await openChapter(page);
  await say(page, "改「浆色也对不上」");
  await expect(sidebar(page).locator("[data-proposed-item-id] li[data-fold-block]").first()).toBeVisible({ timeout: 30_000 });
  await expect(stop(page)).toBeVisible();
  const failures: Failure[] = [...(await failuresOn(page, "跑着"))];
  await openProposalPopup(page);
  failures.push(...(await failuresOn(page, "跑着 · 提议列表")));
  await page.locator("[data-proposal-toggle]").click();
  await expect(proposalPopup(page)).toBeHidden();

  await stop(page).click();
  await expect(rounds(page).last().locator("[data-round-stopped]")).toHaveText("已停止", { timeout: 15_000 });
  provider.pace(0, 0);
  provider.leadTools(null);
  failures.push(...(await failuresOn(page, "停下")));

  provider.breakAfter("先说半句，再说半句，");
  await say(page, "这一句会出错");
  await expect(sidebar(page).locator("[data-round-failure]").last()).toContainText("请求失败", { timeout: 30_000 });
  provider.breakAfter(null);
  failures.push(...(await failuresOn(page, "出错")));
  expect(failures, report(failures)).toEqual([]);
});

test("协作栏：人设改写中 / 人设回复 / 原始回复，字和记号都到 3:1", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  await useFakeModel(world, provider);
  const created = (await api(world, "POST", "/settings/personas", { name: "沈砚", description: "冷静、话少，说话先讲结论。" })) as { id: string };
  await api(world, "PUT", "/settings/personas/active", { activeId: created.id });
  await api(world, "PUT", "/settings/personas/enabled", { enabled: true });
  provider.usage({ prompt_tokens: 1200, completion_tokens: 80, total_tokens: 1280 });
  await openChapter(page);
  provider.leadTools({ lead: "第三章「浆色也对不上」这一句可以收一收。", calls: [proposeAt("call-persona-1", "浆色对不上")] });
  provider.holdPersona();
  await say(page, "看看第三章那一句");
  const first = rounds(page).first();
  await expect(first.locator("[data-persona-pending]")).toHaveText("正在生成回复…", { timeout: 30_000 });
  const failures: Failure[] = [...(await failuresOn(page, "人设改写中"))];
  provider.releasePersona();
  provider.leadTools(null);
  await expect(first.locator("[data-persona-reply]")).toBeVisible({ timeout: 30_000 });
  await expect(stop(page)).toHaveCount(0, { timeout: 30_000 });
  failures.push(...(await failuresOn(page, "人设回复")));
  await first.locator("[data-persona-view]").click();
  await expect(first.locator('[data-reply-text="original"]').first()).toBeVisible();
  failures.push(...(await failuresOn(page, "原始回复")));
  provider.usage(null);
  expect(failures, report(failures)).toEqual([]);
});

test("协作栏：压缩提示条 / 正在压缩，字和记号都到 3:1", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  await useFakeModel(world, provider);
  // 线调得很低再起后端（同 long-chat-compress 的 restartWithLines，只是一开始就带上）：两句短话就过提示线，前面那一轮能压。
  await world.stopBackend();
  await world.startBackend({ NAVELSTAR_CHAT_LINES: "1,100000000,1" });
  await openChapter(page);
  for (const [index, text] of ["第一句：说说第三章。", "第二句：再说说第三章。"].entries()) {
    await say(page, text);
    await expect(rounds(page)).toHaveCount(index + 1, { timeout: 30_000 });
    await expect(rounds(page).nth(index).getByText("收到（model-a）。", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(stop(page)).toHaveCount(0, { timeout: 30_000 });
  }
  const hint = sidebar(page).locator("[data-long-thread-hint]");
  await expect(hint).toBeVisible({ timeout: 15_000 });
  const failures: Failure[] = [...(await failuresOn(page, "压缩提示条"))];
  // 压那一下（AI 归纳那一块）慢一点，看得见「正在压缩前面的轮次…」。
  provider.pace(0, 2500);
  await hint.getByRole("button", { name: "压缩", exact: true }).click();
  await expect(sidebar(page).locator("[data-long-thread-running]")).toBeVisible({ timeout: 10_000 });
  failures.push(...(await failuresOn(page, "正在压缩")));
  provider.pace(0, 0);
  expect(failures, report(failures)).toEqual([]);
});

/** 交接单（同 collab-running / handoff-card 那一份的样子，短一点）。 */
const PLAN: HandoffPlan = {
  args: {
    action: "insert_after",
    chapter_id: "c3",
    after_paragraph: 2,
    head: "信是用旧年的青绫纸封的。",
    goal: "沈砚拆信之前先看封口。",
    viewpoint: "沈砚",
    characters: ["沈砚"],
    length: 200,
    avoid: ["不写信里写了什么"],
    refs: [{ chapter_id: "c3", paragraph_start: 0, paragraph_end: 2 }],
    notes: { approach: "先写手上的动作", details: ["封口的青绫纸边上起了一道毛"], open_questions: [] },
    rationale: "作者要接着写拆信之前那一下",
  },
  marker: "封口的青绫纸边上起了一道毛",
  prose: "沈砚把信翻过来，封口的青绫纸边上起了一道毛。",
  pieces: 2,
  drafted: "交接单写好了，你看一眼。",
  reply: "正文写好了，在清单里。",
};

test("协作栏：交接单待批 / 展开 / 正在写，字和记号都到 3:1", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  await useFakeModel(world, provider);
  await api(world, "PUT", "/ai-mode", { mode: "review" });
  provider.handoff(PLAN);
  await openChapter(page);
  await say(page, "接着写拆信之前那一下");
  const card = rounds(page).first().locator("[data-handoff-card]");
  await expect(card).toHaveAttribute("data-handoff-status", "pending", { timeout: 30_000 });
  await expect(stop(page)).toHaveCount(0, { timeout: 30_000 });
  await card.scrollIntoViewIfNeeded();
  const failures: Failure[] = [...(await failuresOn(page, "交接单待批"))];
  await card.locator("[data-handoff-expand]").click();
  await card.scrollIntoViewIfNeeded();
  failures.push(...(await failuresOn(page, "交接单展开")));
  provider.holdWriter();
  await card.getByRole("button", { name: "开始撰写" }).click();
  await expect(card).toHaveAttribute("data-handoff-status", "writing", { timeout: 30_000 });
  await rounds(page).last().scrollIntoViewIfNeeded();
  failures.push(...(await failuresOn(page, "交接 · 正在写")));
  provider.releaseWriter();
  expect(failures, report(failures)).toEqual([]);
});
