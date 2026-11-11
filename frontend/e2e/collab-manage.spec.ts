import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { enterFromDirectory } from "./lib/openThread";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/**
 * 协作对话管理（EXP-BATCH15 单 35，作者 11-10 批；盖住 R13）：删对话不再真删，所有对话都能找回、撤回删除。
 *
 * 照方案原文的判据（`orders/exp-batch15-plan.md`「单 35」）：真后端、样例书；提议用产品那条路造（`proposeToolRounds`，真跑 `/agent/chat`），作者接着说的那一句
 * 走本机的假服务商（`lib/fakeChatProvider.ts`，记下每一次收到的消息——问「删掉的那一轮还发不发给模型」）。
 *
 * 截图在仓库的 `.tmp/collab-manage/`：弹窗列表、一条对话里已删除的一轮、「已无法撤回」、新确认框（单子要的四张）。
 */

const MODELS = ["model-a"];
const POINT = "t0";
const POINT_TITLE = "三年前";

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
test.use({ viewport: { width: 1440, height: 1000 } });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/collab-manage");

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');
const manage = (page: Page): Locator => page.getByRole("dialog", { name: "协作对话管理" });
const cardIn = (scope: Locator, itemId: string): Locator => scope.locator(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`).first();
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

const timePoints = async (world: World): Promise<string[]> =>
  ((await api(world, "GET", "/work")) as { timeNodes: { id: string }[] }).timeNodes.map((one) => one.id);

async function useFakeModel(world: World, provider: FakeChatProvider): Promise<void> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
}

async function openChapter(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("入司", { exact: true }).click();
  await expect(composer(page)).toBeVisible();
}

async function shoot(target: Locator, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await target.page().mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 打开「协作对话管理」：回到目录、点抬头上那颗「管理」。 */
async function openManage(page: Page): Promise<Locator> {
  const live = sidebar(page).locator('[data-collab-view="live"]');
  if (await live.isVisible()) await sidebar(page).getByRole("button", { name: "历史", exact: true }).click();
  await sidebar(page).getByRole("button", { name: "打开协作对话管理" }).click();
  await expect(manage(page)).toBeVisible();
  return manage(page);
}

/** 两轮：第 1 轮 AI 提删「三年前」那个时间点，第 2 轮提一处正文改动（剩一轮，删第 1 轮不至于整条没了）。 */
async function twoRounds(world: World, threadId: string): Promise<{ removeId: string; textId: string }> {
  const [[removeId], [textId]] = await proposeToolRounds(world, {
    threadId,
    chapterId: "c1",
    rounds: [
      [{ tool: "propose_time_point", args: { action: "remove", id: POINT, parent_id: null, after_id: null, title: null, description: null, rationale: "三年前那一刻不要了" } }],
      [{ tool: "propose_text_change", args: { chapter_id: "c1", action: "replace_exact", exact_text: "没有月亮", new_text: "一点月光都没有", rationale: "夜色写重一点" } }],
    ],
  });
  if (removeId === undefined || textId === undefined) throw new Error("提议没记进清单");
  return { removeId, textId };
}

test.describe("协作对话管理（单 35）", () => {
  test.beforeEach(async ({ page }) => {
    page.on("dialog", (dialog) => void dialog.accept());
  });

  test("AI 删一个时间点、作者采纳 → 删掉这一轮：协作栏没了它、下一轮发给模型的历史里没有它；管理里它标「已删除」，在那里撤回那张卡 → 时间点回来；撤回删除 → 那一轮回到原来的位置，卡回来", async ({ page, world, provider }) => {
    test.setTimeout(180_000);
    const thread = "e2e-collab-manage-a";
    const { removeId } = await twoRounds(world, thread);
    await useFakeModel(world, provider);
    await openChapter(page);
    await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
    await expect(rounds(page)).toHaveCount(2);

    // 采纳「删掉三年前」：时间点没了。
    await cardIn(sidebar(page), removeId).getByRole("button", { name: "应用", exact: true }).click();
    await expect.poll(() => timePoints(world)).not.toContain(POINT);
    await expect(cardIn(sidebar(page), removeId)).toContainText("已采纳");

    // 删第 1 轮：确认框是新的那一句；删完协作栏只剩第 2 轮，那张卡也没了。
    await rounds(page).first().hover();
    await rounds(page).first().getByRole("button", { name: "删除这一轮" }).click();
    const confirm = page.getByRole("alertdialog", { name: "删除这一轮" });
    await expect(confirm).toContainText("删除这一轮？可以在「协作对话管理」里找回。");
    await shoot(confirm, "4-confirm-round.png");
    await confirm.getByRole("button", { name: "删除", exact: true }).click();
    await expect(rounds(page)).toHaveCount(1);
    await expect(rounds(page).first()).toContainText("第 2 轮：请改这几处");
    await expect(sidebar(page).locator(`[data-proposed-item-id="${removeId}"]`)).toHaveCount(0);
    // 时间点照旧是删掉的（删一轮不撤回它提的改动）。
    expect(await timePoints(world)).not.toContain(POINT);

    // 接着说一句：发给模型的历史里没有第 1 轮。
    await composer(page).fill("删掉第 1 轮之后接着说");
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await expect.poll(() => provider.seen.length).toBeGreaterThan(0);
    const said = provider.seen.at(-1)!.userText;
    expect.soft(said).toContain("删掉第 1 轮之后接着说");
    expect.soft(said).toContain("第 2 轮：请改这几处");
    expect.soft(said).not.toContain("第 1 轮：请改这几处");
    await expect(page.getByRole("button", { name: "停止回复" })).toHaveCount(0, { timeout: 30_000 });

    // 管理：这一条在列表里；点进去，第 1 轮标「已删除」，它那张卡在、已采纳、能撤回。
    const dialog = await openManage(page);
    const row = dialog.locator(`[data-manage-thread="${thread}"]`);
    await expect(row).toBeVisible();
    await expect(row).toContainText("已删除 1 轮");
    await row.click();
    const deletedRound = dialog.locator('[data-manage-round-deleted="true"]');
    await expect(deletedRound).toHaveCount(1);
    await expect(deletedRound).toContainText("已删除");
    await expect(deletedRound).toContainText("第 1 轮：请改这几处");
    const card = cardIn(dialog, removeId);
    await expect(card).toContainText("已采纳");
    await shoot(deletedRound, "2-deleted-round.png");
    await card.getByRole("button", { name: "撤回", exact: true }).click();
    await expect.poll(() => timePoints(world), { timeout: 30_000 }).toContain(POINT);

    // 撤回删除：那一轮回到原来的位置（第 1 轮），协作栏里也回来了、它那张卡也在。
    await deletedRound.getByRole("button", { name: "撤回删除" }).click();
    await expect(dialog.locator('[data-manage-round-deleted="true"]')).toHaveCount(0);
    await dialog.getByRole("button", { name: "关闭协作对话管理" }).click();
    await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
    await expect(rounds(page)).toHaveCount(3);
    await expect(rounds(page).first()).toContainText("第 1 轮：请改这几处");
    await expect(sidebar(page).locator(`[data-proposed-item-id="${removeId}"]`)).toHaveCount(1);
  });

  test("删一轮：它还待处理的那条当场不在「待处理 N 条」里、它的卡也没了（删完就不显示，不等别处重读）；目录那一行的红点也不数它", async ({ page, world }) => {
    const thread = "e2e-collab-manage-e";
    const { textId } = await twoRounds(world, thread);
    await openChapter(page);
    await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
    const pending = page.locator("[data-live-pending]").first();
    await expect(pending).toHaveText("待处理 2 条");
    await rounds(page).nth(1).hover();
    await rounds(page).nth(1).getByRole("button", { name: "删除这一轮" }).click();
    await page.getByRole("alertdialog", { name: "删除这一轮" }).getByRole("button", { name: "删除", exact: true }).click();
    // 三格各自 soft：哪一处还留着删掉那一轮的东西，就红在哪一行（刀「删完页边卡照旧显示」两种去法各咬一行）。
    await expect.soft(rounds(page), "删掉的那一轮还在协作栏上").toHaveCount(1);
    await expect.soft(page.locator(`[data-proposed-item-id="${textId}"]`), "删掉那一轮的提议卡还在页面上").toHaveCount(0);
    await expect.soft(pending, "「待处理 N 条」还数着删掉那一轮的提议").toHaveText("待处理 1 条");
    // 回到目录：那一行的红点也只数剩下那一条（红点读的是全书提议清单，后端缺省不带已删除那一轮）。
    await sidebar(page).getByRole("button", { name: "历史", exact: true }).click();
    // 红点本身是读屏那一截（`sr-only`「条提议没处理」）的父节点（`CollabHistory` 的 `AwaitingBadge`）。~~`span` 按字过滤取第一个~~：拿到的是包着整行的外层。
    const badge = sidebar(page).locator(`[data-thread-row="${thread}"] span.sr-only`, { hasText: "条提议没处理" }).locator("..");
    await expect.soft(badge, "历史红点还数着删掉那一轮的提议").toHaveText(/^1 条提议没处理$/);
  });

  test("删整条 → 管理里「已删除」→ 撤回删除 → 回到协作栏的对话列表", async ({ page, world }) => {
    const thread = "e2e-collab-manage-b";
    await twoRounds(world, thread);
    await openChapter(page);
    const row = sidebar(page).locator(`[data-thread-row="${thread}"]`);
    await expect(row).toBeVisible();
    await row.hover();
    await row.getByRole("button", { name: "删除这条对话" }).click();
    const confirm = page.getByRole("alertdialog", { name: "删除这条对话" });
    await expect(confirm).toContainText("删除这条对话？可以在「协作对话管理」里找回。");
    await confirm.getByRole("button", { name: "删除", exact: true }).click();
    await expect(row).toHaveCount(0);

    const dialog = await openManage(page);
    await dialog.getByRole("button", { name: "已删除", exact: true }).click();
    const listed = dialog.locator(`[data-manage-thread="${thread}"]`);
    await expect(listed).toHaveAttribute("data-manage-status", "deleted");
    await listed.click();
    await expect(dialog.locator("[data-manage-thread-status]")).toHaveText("已删除");
    // 已删除那一条：没有「在协作栏打开」（先撤回删除，后端接着说已删除的回 409 `thread_deleted`）。整条的那一颗叫「撤回删除」（单 37：~~「恢复」~~）。
    await expect(dialog.getByRole("button", { name: "在协作栏打开" })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "恢复", exact: true })).toHaveCount(0);
    await expect(dialog.locator('[data-manage-action="restore"]')).toHaveText("撤回删除");
    await dialog.locator('[data-manage-action="restore"]').click();
    await expect(dialog.locator("[data-manage-thread-status]")).toHaveText("显示中");
    await dialog.getByRole("button", { name: "关闭协作对话管理" }).click();
    await expect(sidebar(page).locator(`[data-thread-row="${thread}"]`)).toBeVisible();
  });

  test("归档 → 不在协作栏列表里 → 在管理里点开、在协作栏打开、发一句 → 回到列表、取消归档", async ({ page, world, provider }) => {
    test.setTimeout(150_000);
    const thread = "e2e-collab-manage-c";
    await twoRounds(world, thread);
    await useFakeModel(world, provider);
    await openChapter(page);
    let dialog = await openManage(page);
    await dialog.locator(`[data-manage-thread="${thread}"]`).click();
    await dialog.getByRole("button", { name: "归档", exact: true }).click();
    await expect(dialog.locator("[data-manage-thread-status]")).toHaveText("已归档");
    await dialog.getByRole("button", { name: "关闭协作对话管理" }).click();
    await expect(sidebar(page).locator(`[data-thread-row="${thread}"]`)).toHaveCount(0);

    dialog = await openManage(page);
    await dialog.getByRole("button", { name: "已归档", exact: true }).click();
    await dialog.locator(`[data-manage-thread="${thread}"]`).click();
    await dialog.getByRole("button", { name: "在协作栏打开" }).click();
    await expect(manage(page)).toHaveCount(0);
    await expect(rounds(page)).toHaveCount(2);
    await composer(page).fill("归档之后接着说");
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await expect(rounds(page)).toHaveCount(3);
    await expect(page.getByRole("button", { name: "停止回复" })).toHaveCount(0, { timeout: 30_000 });
    await expect.poll(async () => ((await api(world, "GET", "/agent/manage/threads")) as { threadId: string; status: string }[]).find((one) => one.threadId === thread)?.status).toBe("shown");
    await sidebar(page).getByRole("button", { name: "历史", exact: true }).click();
    await expect(sidebar(page).locator(`[data-thread-row="${thread}"]`)).toBeVisible();
  });

  test("那条已采纳的改动后来被作者改过：管理里那张卡的「撤回」灰着，写「已无法撤回」和原因", async ({ page, world }) => {
    const thread = "e2e-collab-manage-d";
    const { textId } = await twoRounds(world, thread);
    await openChapter(page);
    await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
    await cardIn(sidebar(page), textId).getByRole("button", { name: "应用", exact: true }).click();
    await expect(cardIn(sidebar(page), textId)).toContainText("已采纳");
    // 作者后来把那一句又改了：采纳写进去的「一点月光都没有」不在了。
    const chapter = ((await api(world, "GET", "/work")) as { chapters: { id: string; text: string }[] }).chapters.find((one) => one.id === "c1")!;
    expect(chapter.text).toContain("一点月光都没有");
    await api(world, "PUT", "/chapters/c1/text", { text: chapter.text.replace("一点月光都没有", "月亮被云遮住了") });
    await page.reload();
    await page.getByRole("button", { name: "创作", exact: true }).click();

    const dialog = await openManage(page);
    await dialog.locator(`[data-manage-thread="${thread}"]`).click();
    const card = cardIn(dialog, textId);
    await expect(card).toContainText("已采纳");
    const undo = card.getByRole("button", { name: "撤回", exact: true });
    await expect.soft(undo).toBeDisabled();
    // 原因那半句不再说一遍「撤不回」（~~「已无法撤回：已经修改，无法撤回」~~）。
    await expect.soft(card.locator("[data-undo-blocked]")).toHaveText(/^已无法撤回：(?!.*无法撤回).+/);
    await shoot(card, "3-cannot-undo.png");
  });

  test("界面上哪里都没有「彻底删除」：管理里四种筛法、显示中 / 已归档 / 已删除的那一条、单删的那一轮、协作栏上两种删除确认框", async ({ page, world }) => {
    test.setTimeout(150_000);
    const [shown, archived, gone] = ["e2e-collab-manage-f1", "e2e-collab-manage-f2", "e2e-collab-manage-f3"];
    for (const one of [shown, archived, gone]) await twoRounds(world, one);
    const { rounds: shownRounds } = (await api(world, "GET", `/agent/manage/threads/${shown}`)) as { rounds: { id: string }[] };
    await api(world, "DELETE", `/agent/threads/${shown}/rounds/${shownRounds[0].id}`);
    await api(world, "POST", `/agent/manage/threads/${archived}/archive`);
    await api(world, "DELETE", `/agent/threads/${gone}`);
    const nowhere = async (where: string) => {
      await expect.soft(page.getByText(/彻底删除/), `${where}：冒出了「彻底删除」`).toHaveCount(0);
      await expect.soft(page.locator('[aria-label*="彻底"], [title*="彻底"]'), `${where}：有按钮叫「彻底…」`).toHaveCount(0);
    };

    await openChapter(page);
    // 协作栏上两种删除确认框：点开、看一眼、取消。
    const row = sidebar(page).locator(`[data-thread-row="${shown}"]`);
    await row.hover();
    await row.getByRole("button", { name: "删除这条对话" }).click();
    await expect(page.getByRole("alertdialog", { name: "删除这条对话" })).toBeVisible();
    await nowhere("删整条的确认框");
    await page.getByRole("alertdialog", { name: "删除这条对话" }).getByRole("button", { name: "取消" }).click();
    await enterFromDirectory(page, sidebar(page), row);
    await rounds(page).first().hover();
    await rounds(page).first().getByRole("button", { name: "删除这一轮" }).click();
    await expect(page.getByRole("alertdialog", { name: "删除这一轮" })).toBeVisible();
    await nowhere("删一轮的确认框");
    await page.getByRole("alertdialog", { name: "删除这一轮" }).getByRole("button", { name: "取消" }).click();

    // 管理：四种筛法各看一遍；每一种里列着的每一条都点进去看一遍（已删除那一条、单删了一轮的那一条、已归档那一条都在里面）。
    const dialog = await openManage(page);
    const expected: Record<string, string[]> = { 全部: [shown, archived, gone], 显示中: [shown], 已归档: [archived], 已删除: [gone] };
    for (const [filter, threads] of Object.entries(expected)) {
      await dialog.getByRole("button", { name: filter, exact: true }).click();
      await expect(dialog.getByRole("button", { name: filter, exact: true })).toHaveAttribute("aria-pressed", "true");
      for (const one of threads) await expect(dialog.locator(`[data-manage-thread="${one}"]`)).toBeVisible();
      // 给作者看的那张列表图在这里截：三种状态各一条（第一句一样，是夹具 `create_tool_rounds_fixture` 写死的「第 N 轮：请改这几处」）。
      if (filter === "全部") await shoot(dialog, "1-manage-list.png");
      await nowhere(`管理列表「${filter}」`);
      for (const one of threads) {
        await dialog.locator(`[data-manage-thread="${one}"]`).click();
        await expect(dialog.locator("[data-manage-round]").first()).toBeVisible();
        if (one === shown) await expect(dialog.locator('[data-manage-round-deleted="true"]')).toHaveCount(1);
        await nowhere(`管理「${filter}」里点开 ${one}`);
        await dialog.getByRole("button", { name: "全部对话" }).click();
      }
    }
  });
});
