import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider, type HandoffPlan } from "./lib/fakeChatProvider";
import { enterFromDirectory } from "./lib/openThread";
import { startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 被藏起来的交接单（单子 order-handoff-hidden-copy，作者 11-19）：be HANDOFFHIDE（8ee5f62）起，单删一轮以后，沾了那一轮（起草、AI 改过、批准过）的交接单整张
 * 藏起来——协作栏不显示、按 id 改不了批不了；撤回删除以后回来。起草它的那一轮（留着）下面那一格写作者定的那一句「这张交接单已隐藏：相关的一轮已删除，撤回
 * 删除后会恢复。」（~~这张交接单已经不在了。~~：撤回删除它就回来，那么说误导）。
 *
 * 真后端、样例书（`startSampleWorld`），不拦网络；对话那一边是本机的假服务商（`lib/fakeChatProvider.ts` 的 `handoff`）。两条，第 2 轮各是一种「沾了」：
 *
 * - AI 带 `handoff_id` 改一版（整张卡挪到第 2 轮下面）；
 * - 作者点「开始撰写」批准（这一轮里没有写交接单的调用：删了它「最新那一次写在哪」不变，前端靠删成了以后重读列表才知道，HIDDENCOPY 补的那一处）。
 *
 * 第 3 轮说一句，单删第 2 轮——**删一轮的那颗在协作栏每一轮上（「删除这一轮」）**，协作对话管理里只有撤回删除（单子写的「管理里单删」照产品的路走）——第 1 轮
 * 下面那一格写那一句、没有卡上那几颗；在协作对话管理里撤回删除第 2 轮 → 那张卡回来、照常能点。
 *
 * 截图在仓库根的 `.tmp/handoff-hidden/`：第 1 轮下面那一句（1440 宽；`VITE_AGENTATION=off` 由 `lib/world.ts` 起 vite 时带上）。
 */

const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp/handoff-hidden");
const MODELS = ["model-a"];
const HIDDEN = "这张交接单已隐藏：相关的一轮已删除，撤回删除后会恢复。";
const FIRST = "接着写拆信之前那一下";
const MARKER = "封口的青绫纸边上起了一道毛";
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
    notes: { approach: "先写手上的动作", details: [MARKER], open_questions: [] },
    rationale: "作者要接着写拆信之前那一下",
  },
  marker: MARKER,
  prose: "沈砚把信翻过来，封口的青绫纸边上起了一道毛。\n他认得这种纸。",
  drafted: "交接单写好了，你看一眼。",
  reply: "好的。",
};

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
// 两倍像素：截图给作者看；量的是 CSS 像素。
test.use({ viewport: { width: 1440, height: 1200 }, deviceScaleFactor: 2 });

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const live = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"]');
const rounds = (page: Page): Locator => live(page).locator("article[data-round-index]");
const manage = (page: Page): Locator => page.getByRole("dialog", { name: "协作对话管理" });
/** 卡上那几颗（待批准时有开始撰写 / 修改 / 舍弃，已舍弃时有撤回，写好了有查看正文）：藏起来时一颗都不该有。 */
const CARD_BUTTONS = ["开始撰写", "修改", "舍弃", "撤回", "放大看交接单", "查看正文"] as const;

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

async function say(page: Page, words: string): Promise<void> {
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(words);
  await page.getByRole("button", { name: "发送", exact: true }).click();
}

async function settled(page: Page): Promise<void> {
  await expect(page.getByRole("button", { name: "停止回复" })).toHaveCount(0, { timeout: 30_000 });
}

/** 假服务商、复核模式（作者批准才写），打开第 3 章，第 1 轮起草一张（第 1 版、待批准）。交回交接单 id、这条对话的 id。 */
async function draftFirst(page: Page, world: World, provider: FakeChatProvider): Promise<{ handoffId: string; threadId: string }> {
  page.on("dialog", (dialog) => void dialog.accept());
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  await api(world, "PUT", "/ai-mode", { mode: "review" });
  provider.handoff(PLAN);
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await say(page, FIRST);
  const card = rounds(page).first().locator("[data-handoff-card]");
  await expect(card).toHaveAttribute("data-handoff-status", "pending", { timeout: 30_000 });
  await settled(page);
  return {
    handoffId: (await card.getAttribute("data-handoff-card"))!,
    threadId: (await page.getByTestId("collab-thread").getAttribute("data-thread-id"))!,
  };
}

/** 第 3 轮说一句（交接单不动），再单删第 2 轮；后端列表里没有这一张了。 */
async function thirdThenDeleteSecond(page: Page, world: World, threadId: string, handoffId: string): Promise<void> {
  await say(page, "先这样");
  await expect(rounds(page)).toHaveCount(3);
  await settled(page);
  await rounds(page).nth(1).hover();
  await rounds(page).nth(1).getByRole("button", { name: "删除这一轮" }).click();
  await page.getByRole("alertdialog", { name: "删除这一轮" }).getByRole("button", { name: "删除", exact: true }).click();
  await expect(rounds(page)).toHaveCount(2);
  const listed = (await api(world, "GET", `/agent/threads/${encodeURIComponent(threadId)}/handoffs`)) as { id: string }[];
  expect(listed.map((one) => one.id), "后端列表里还有这一张（be 那一半没藏）").not.toContain(handoffId);
}

/** 第 1 轮下面：那一句一字不差；没有卡、没有「后来改过」那一行、没有卡上那几颗；旧那一句哪里都没有。交回那一句。 */
async function expectHiddenLine(page: Page): Promise<Locator> {
  const hidden = rounds(page).first().locator("[data-handoff-slot] [data-handoff-hidden]");
  await expect(hidden, "第 1 轮下面不是「已隐藏」那一句").toHaveText(HIDDEN);
  await expect(live(page).locator("[data-handoff-card]")).toHaveCount(0);
  await expect(live(page).locator("[data-handoff-superseded]")).toHaveCount(0);
  for (const name of CARD_BUTTONS) await expect(live(page).getByRole("button", { name, exact: true }), name).toHaveCount(0);
  await expect(live(page)).not.toContainText("已经不在了");
  return hidden;
}

/** 协作对话管理里撤回删除那一轮，关掉管理，从目录点回这条对话：三轮都在、那一句没了。 */
async function restoreInManage(page: Page, threadId: string): Promise<void> {
  await sidebar(page).getByRole("button", { name: "列表", exact: true }).click();
  await sidebar(page).getByRole("button", { name: "打开协作对话管理" }).click();
  const dialog = manage(page);
  await expect(dialog).toBeVisible();
  await dialog.locator(`[data-manage-thread="${threadId}"]`).click();
  const deletedRound = dialog.locator('[data-manage-round-deleted="true"]');
  await expect(deletedRound).toHaveCount(1);
  await deletedRound.getByRole("button", { name: "撤回删除" }).click();
  await expect(dialog.locator('[data-manage-round-deleted="true"]')).toHaveCount(0);
  await dialog.getByRole("button", { name: "关闭协作对话管理" }).click();
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: new RegExp(FIRST) }).first());
  await expect(rounds(page)).toHaveCount(3);
}

test("单删 AI 改过交接单的那一轮：第 1 轮下面写「已隐藏」那一句、没有卡上那几颗；在协作对话管理里撤回删除 → 卡回到第 2 轮下面、照常能开始撰写", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(180_000);
  const { handoffId, threadId } = await draftFirst(page, world, provider);

  // 第 2 轮：AI 带 handoff_id 改一版——整张卡挪到第 2 轮下面，第 1 轮只留一行「后来改过」。
  provider.handoff({ ...PLAN, callId: "call-edit-handoff", args: { ...PLAN.args, handoff_id: handoffId, goal: "沈砚拆信之前先看封口，再想起北衙内库。" }, drafted: "改好了。" });
  await say(page, "把北衙内库也写进去");
  await expect(rounds(page).nth(1).locator("[data-handoff-card]")).toHaveAttribute("data-handoff-version", "2", { timeout: 30_000 });
  await settled(page);
  await expect(rounds(page).first().locator("[data-handoff-superseded]")).toContainText("现在是第 2 版");

  await thirdThenDeleteSecond(page, world, threadId, handoffId);
  const hidden = await expectHiddenLine(page);
  // 样式照旧：同「正在读交接单…」那一格的灰（`--c-a0958a`，主题换了值也跟着换，所以跟一颗探针比、不写死色值）、12px。
  const [color, grey, fontSize] = await hidden.evaluate((element) => {
    const probe = document.createElement("span");
    probe.style.color = "var(--c-a0958a)";
    element.parentElement!.appendChild(probe);
    const grey = getComputedStyle(probe).color;
    probe.remove();
    const style = getComputedStyle(element);
    return [style.color, grey, style.fontSize];
  });
  expect(fontSize).toBe("12px");
  expect(color).toBe(grey);
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await rounds(page).first().screenshot({ path: resolve(SHOTS, "1-round1-hidden-line.png"), animations: "disabled" });

  // 撤回删除：卡回到第 2 轮下面（第 2 版、待批准），第 1 轮是「后来改过」那一行。
  await restoreInManage(page, threadId);
  const back = rounds(page).nth(1).locator(`[data-handoff-card="${handoffId}"]`);
  await expect(back, "撤回删除以后卡没回来").toHaveAttribute("data-handoff-status", "pending");
  await expect(back).toHaveAttribute("data-handoff-version", "2");
  await expect(rounds(page).first().locator("[data-handoff-superseded]")).toContainText("现在是第 2 版");
  await expect(live(page).locator("[data-handoff-hidden]")).toHaveCount(0);

  // 照常能点：开始撰写 → 批准那一轮发出去、正文模型写、卡变写好了。
  await back.getByRole("button", { name: "开始撰写" }).click();
  await expect(back).toHaveAttribute("data-handoff-status", "written", { timeout: 30_000 });
  await settled(page);
  expect(provider.writerSeen.length).toBeGreaterThanOrEqual(1);
});

test("单删作者批准它的那一轮（那一轮里没有写交接单的调用）：删完当场第 1 轮下面写「已隐藏」那一句；撤回删除 → 卡回到第 1 轮下面、写好了、照常能点「查看正文」", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(180_000);
  const { handoffId, threadId } = await draftFirst(page, world, provider);

  // 第 2 轮：作者点「开始撰写」批准，正文模型写好、放进提议列表——卡还在第 1 轮下面（批准那一轮不写交接单）。
  const card = rounds(page).first().locator(`[data-handoff-card="${handoffId}"]`);
  await card.getByRole("button", { name: "开始撰写" }).click();
  await expect(card).toHaveAttribute("data-handoff-status", "written", { timeout: 30_000 });
  await settled(page);
  await expect(rounds(page)).toHaveCount(2);
  await expect(rounds(page).nth(1).locator("[data-handoff-slot]")).toHaveCount(0);

  // 单删第 2 轮：不刷新、不换对话，当场就换成那一句（删成了以后重读交接单列表）。
  await thirdThenDeleteSecond(page, world, threadId, handoffId);
  await expectHiddenLine(page);

  // 撤回删除：卡回到第 1 轮下面，写好了；第 2 轮和它写好的那一条提议也回来了。
  await restoreInManage(page, threadId);
  const back = rounds(page).first().locator(`[data-handoff-card="${handoffId}"]`);
  await expect(back, "撤回删除以后卡没回来").toHaveAttribute("data-handoff-status", "written");
  await expect(live(page).locator("[data-handoff-hidden]")).toHaveCount(0);
  const stored = (await api(world, "GET", `/agent/threads/${encodeURIComponent(threadId)}/handoffs`)) as { id: string; proposalItemId: string | null }[];
  const itemId = stored.find((one) => one.id === handoffId)?.proposalItemId ?? null;
  expect(itemId, "撤回删除以后后端这一张没带写好的那一条").not.toBeNull();
  const proposal = rounds(page).nth(1).locator(`[data-proposed-item-id="${itemId}"]`).first();
  await expect(proposal).toBeVisible();
  // 「查看正文」照常能点：那一条的卡就在第 2 轮回复里，点了滚过去、闪一圈（`HandoffCard` 的 `revealWritten` → `revealProposedItem`；卡不在回复里时才进预览，
  // 那一路在 `handoff-unrecorded.spec.ts`）。闪的那一下是 1.2 秒的动画：点完当场看那张卡（连里面）有没有一段在跑。
  const flashing = () => proposal.evaluate((element) => [element, ...element.querySelectorAll("*")].some((one) => one.getAnimations().length > 0));
  await expect.poll(flashing, { message: "还没点就有动画在跑：这一条认不出闪没闪" }).toBe(false);
  await back.getByRole("button", { name: "查看正文" }).click();
  await expect.poll(flashing, { message: "点了「查看正文」那张提议卡没闪", timeout: 1_000 }).toBe(true);
  await expect(proposal).toBeInViewport();
});
