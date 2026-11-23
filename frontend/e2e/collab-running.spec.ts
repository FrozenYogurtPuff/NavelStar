import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider, type HandoffPlan, type ParallelCall } from "./lib/fakeChatProvider";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { enterFromDirectory } from "./lib/openThread";
import { railItem } from "./lib/nav";
import { openProposalPopup, proposalBar, proposalPopup } from "./lib/proposalBar";

/**
 * 协作栏一轮还在回答时的规矩（EXP-BATCH3 单 13 · U1 / U2 / U5 / U6 / U7，单子 order-fe-collab-running；exp 复现在 `exp-batch3-evidence/d/`）。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`），不拦网络；模型是本机的假服务商（`lib/fakeChatProvider.ts`）：`hold()` 让这一轮说完头一句停在闸上（「还在回答」），
 * `pace(0, n)` 让它说完头一句停 n 毫秒（方向块那一轮：工具先回来、方向块画出来，这一轮还在说）、`leadTools` 让它提一条改动 / 给几个方向、`fail` 让它出错。
 *
 * - U1：回答中卡上「继续抽卡」「使用新版重做」、框里那一颗、方向和「其他：我自己说」、胶囊「继续抽卡」、多选「继续抽卡选中的 N 条」、卡组「再抽一次」都灰、悬停那一句；
 *   绕过按钮直接调它们挂的 `onClick`（`askAgainAt` → `pendingAsk`）一个对话请求都不发（数 `POST /agent/chat`）；这一轮说完以后都能用、发一轮。
 * - U2：回答中、全自动模式开着时，历史里别的行点不进（灰、悬停那一句），这一轮照常说完、不被停掉；说完以后能切。
 * - U5：半路出错的那一轮刷新前后都带「这一轮没有说完」，最后一轮带「重试」。
 * - U6：失败的继续抽卡重试带原来的 `derivedFromItemId` 和 `quote`、新版进卡组；失败的开始撰写重试带 `approveHandoff`、交接单照常往下走。
 * - U7：后端还没开流就按停止：只有「已停止」，没有「连不上本机后端」、没有「只提了改动」。拖住开流用的是后端自己那一道（同一条对话上一轮还没收尾，新一轮先等最多
 *   10 秒、响应头还没回）：从页面外面直接打一轮 `/agent/chat` 压在闸上，再从页面发。
 *
 * 截图在仓库根的 `.tmp/collab-running/`（交活时拷进 `worker-out/collab/shots/`）。
 */

const MODELS = ["model-a"];
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/collab-running");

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
test.use({ viewport: { width: 1440, height: 1300 } });

const RUNNING = (act: string) => `AI 正在回复，回复完成后才能${act}。`;
/* ~~`AUTO_RUNNING`：全自动开着时目录里别的行悬停那一句~~——只给 U2 用，U2 照「不同对话同时回答」改了（作者 11-16，单子 order-dual-run），那几行点得进。 */

/** 样书第 3 章「青绫纸」的第 2、3 段（同 `no-overwrite.spec.ts`）。 */
const P2 = "信是用旧年的青绫纸封的。这种纸只在北衙内库里有，外面仿得再像，浆色也对不上。他本不该认得，可三年前他在北衙抄档时摸过同样的一批。";
const P3 = "「大人。」值夜的伍长把灯笼又举高了一寸，「南市方向有火光。按旧例，该报火班，不该报我们。」";

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
const stop = (page: Page): Locator => page.getByRole("button", { name: "停止回复" });
const cardOf = (page: Page, itemId: string): Locator => sidebar(page).locator(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`).first();
const rounds = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');
const capsule = (page: Page): Locator => page.getByRole("group", { name: "审阅提议导航" });
const modeTrigger = (page: Page): Locator => page.getByRole("button", { name: /^AI 模式：/ }).filter({ visible: true }).first();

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
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
}

type Chat = { body: Record<string, unknown> };
/** 这一页发出去的对话请求（`POST /agent/chat`、带请求体的；探测那一次是空的），按先后。 */
function chatRequests(page: Page): Chat[] {
  const seen: Chat[] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST" || !request.url().includes("/agent/chat")) return;
    const raw = request.postData();
    if (raw === null || raw === "") return;
    seen.push({ body: JSON.parse(raw) as Record<string, unknown> });
  });
  return seen;
}
const forwarded = (chat: Chat | undefined) => ((chat?.body.forwardedProps ?? {}) as Record<string, unknown>);

/** 绕过按钮：直接调这颗按钮在 React 上挂的 `onClick`（灰着的按钮浏览器不派点击；这就是「按钮没挡住」时那一路）。 */
async function bypass(button: Locator) {
  await button.evaluate((element) => {
    const key = Object.keys(element).find((one) => one.startsWith("__reactProps$"));
    if (key === undefined) throw new Error("拿不到这颗按钮的 props");
    const props = (element as unknown as Record<string, { onClick?: (event: unknown) => void }>)[key];
    props.onClick?.({ stopPropagation: () => {}, preventDefault: () => {}, currentTarget: element, target: element });
  });
}

async function shoot(target: Locator | Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  const page = "page" in target ? target.page() : target;
  await page.mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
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

/** 第 3 章「浆色也对不上」那一处改成 `text`（同 `reroll-versions.spec.ts`）。 */
const proposeAt = (id: string, text: string): ParallelCall => ({
  id,
  name: "propose_text_change",
  args: { chapter_id: "c3", action: "replace_exact", exact_text: "浆色也对不上", new_text: text, rationale: "收一收" },
});

type Item = { id: string; status: string; derivedFromItemId?: string | null };
const itemsOf = async (world: World, threadId: string) =>
  (await api(world, "GET", `/change-items?threadId=${encodeURIComponent(threadId)}`)) as Item[];
type StoredRound = { userMessage: string; ended: string | null; assistantText: string };
const storedRounds = async (world: World, threadId: string) =>
  ((await api(world, "GET", `/agent/threads/${encodeURIComponent(threadId)}`)) as { rounds: StoredRound[] }).rounds;
type ThreadRow = { threadId: string; firstMessage: string | null };
const threadsOf = async (world: World) => (await api(world, "GET", "/agent/threads")) as ThreadRow[];

/**
 * 这一页上第一条对话（后端记下的那一行）。**等它记下再读**（CONTROL 11-07 再补，be 门槛红在 U6）：~~看到「收到」就读一次 `/agent/threads`~~——屏幕上的字
 * 是流里来的，对话那一行要到这一轮跑完、存下（`agent.on_complete` → `persist_round`）才写；存这一步慢一点（拉长 1.5 秒 5/5 红）读到的就是空的，
 * `thread.threadId` 炸。照缺省的超时等（不另写短上限）。
 */
async function storedThread(world: World): Promise<ThreadRow> {
  await expect.poll(async () => (await threadsOf(world)).length).toBeGreaterThan(0);
  const [thread] = await threadsOf(world);
  return thread;
}

/** 页面上发第一轮：假模型提一条「浆色也对不上」的改动、回一句。交回这条对话的 id 和那一条提议的 id。 */
async function firstCard(page: Page, world: World, provider: FakeChatProvider): Promise<{ threadId: string; itemId: string }> {
  provider.leadTools({ lead: "", calls: [proposeAt("call-v1", "浆色怎么也仿不出来")] });
  await openChapter(page);
  await say(page, "改「浆色也对不上」");
  await expect(sidebar(page).getByText("收到（model-a）")).toHaveCount(1, { timeout: 30_000 });
  provider.leadTools(null);
  const thread = await storedThread(world);
  // 提议那一条同理：等它在后端那一份清单里了再读（~~读一次取第一个~~）。
  await expect.poll(async () => (await itemsOf(world, thread.threadId)).length).toBeGreaterThan(0);
  const [item] = await itemsOf(world, thread.threadId);
  await expect(cardOf(page, item.id)).toBeVisible();
  return { threadId: thread.threadId, itemId: item.id };
}

// ---------------------------------------------------------------------------------------------------------------------------------------
// U1
// ---------------------------------------------------------------------------------------------------------------------------------------

test("U1 · 回答中卡上「继续抽卡」「使用新版重做」、框里那一颗都灰、悬停「这一轮还没说完」；绕过按钮直接调一个请求都不发；说完以后都能用、发一轮", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(180_000);
  const THREAD = "e2e-collab-running-card";
  // 一条段号改写（记了原文）走产品提议路进库，作者在第 3 段末尾添一句：卡上「原文已变」，摆「覆盖应用」「使用新版重做」「继续抽卡」。
  const [[itemId]] = await proposeToolRounds(world, {
    threadId: THREAD,
    chapterId: "c3",
    rounds: [[
      { tool: "read_chapter", args: { chapter_id: "c3" } },
      {
        tool: "propose_text_change",
        args: { chapter_id: "c3", action: "replace_range", from_paragraph: 2, to_paragraph: 3, head: [...P2].slice(0, 12).join(""), new_text: "两段并成一段。", rationale: "两段并成一段" },
      },
    ]],
  });
  if (itemId === undefined) throw new Error("那一条没记进清单");
  const text = ((await api(world, "GET", "/work")) as { chapters: { id: string; text: string }[] }).chapters.find((one) => one.id === "c3")?.text ?? "";
  await api(world, "PUT", "/chapters/c3/text", { text: text.replace(P3, `${P3}火光映得廊下一片红。`) });
  await useFakeModel(world, provider);
  await openChapter(page);
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const card = cardOf(page, itemId);
  const reroll = card.locator('[data-card-button="reroll"]');
  const redo = card.locator('[data-card-button="redo-new"]');
  await expect(redo).toBeEnabled({ timeout: 30_000 });
  await expect(reroll).toBeEnabled();

  const chats = chatRequests(page);
  provider.hold();
  await say(page, "再看看这一段");
  await expect(stop(page)).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => chats.length).toBe(1);
  await expect.soft(reroll).toBeDisabled();
  await expect.soft(reroll).toHaveAttribute("title", RUNNING("继续抽卡"));
  await expect.soft(redo).toBeDisabled();
  await expect.soft(redo).toHaveAttribute("title", RUNNING("重做"));
  await shoot(card, "u1-card-running.png");

  // 绕过按钮：卡上那颗开框（框里那颗同样灰），再绕过框里那颗——拟好的那句话到了收话那一头，`send` 自己拒：一个请求都不发，话落回输入框。
  await bypass(reroll);
  const boxSend = card.locator("[data-refine-send]");
  await expect.soft(boxSend).toBeDisabled();
  await expect.soft(boxSend).toHaveAttribute("title", RUNNING("继续抽卡"));
  await shoot(card, "u1-card-box-running.png");
  await bypass(boxSend);
  await page.waitForTimeout(1_500);
  expect(chats).toHaveLength(1);
  await expect.soft(composer(page)).toHaveValue(/重新出一版/);

  // 绕过的那一下照样起了卡组那一页（会话那一侧在拟话那一刻就起），那一页说为什么没抽出来。
  const deck = sidebar(page).locator("[data-version-deck]").first();
  await expect.soft(deck.locator('[data-version-drawing="failed"]')).toContainText("上一轮还没说完，这一句没有发出去");
  await shoot(deck, "u1-card-bypassed.png");

  // 说完：都能用。那一页的「再抽一次」按下去发一轮（带着基于哪一条）；翻回版本 1，卡上那两颗也能用。
  provider.release();
  await expect(stop(page)).toHaveCount(0, { timeout: 30_000 });
  await composer(page).fill("");
  const redraw = deck.locator("[data-version-redraw]");
  await expect(redraw).toBeEnabled();
  await redraw.click();
  await expect.poll(() => chats.length, { timeout: 30_000 }).toBe(2);
  expect(forwarded(chats[1]).derivedFromItemId).toBe(itemId);
  await expect(stop(page)).toHaveCount(0, { timeout: 30_000 });
  await deck.getByRole("button", { name: "看版本 1" }).click();
  await expect(redo).toBeEnabled();
  await expect(reroll).toBeEnabled();
});

test("U1 · 回答中方向块那几个方向、「其他：我自己说」都灰、悬停那一句；绕过按钮直接调一个请求都不发；说完以后点方向发一轮", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  await useFakeModel(world, provider);
  // 这一轮：头一下就给两个方向（工具回来、方向块画出来），之后那一次回话说完头一句停 12 秒——方向块在，这一轮还在回答。
  provider.leadTools({
    lead: "",
    calls: [{ id: "call-dir", name: "offer_directions", args: { directions: [{ id: "d1", title: "收得更冷", note: "压着写" }, { id: "d2", title: "放出火气", note: "让他发作" }] } }],
  });
  provider.pace(0, 12_000);
  const chats = chatRequests(page);
  await openChapter(page);
  await say(page, "这一段给我几个方向");
  const block = sidebar(page).locator("[data-directions]");
  await expect(block).toBeVisible({ timeout: 30_000 });
  await expect(stop(page)).toBeVisible();
  const d1 = block.locator('[data-direction="d1"]');
  for (const one of [d1, block.locator('[data-direction="d2"]'), block.locator("[data-direction-own]")]) {
    await expect.soft(one).toBeDisabled();
    await expect.soft(one).toHaveAttribute("title", RUNNING("选方向"));
  }
  await shoot(block, "u1-directions-running.png");
  await bypass(d1);
  await page.waitForTimeout(1_500);
  expect(chats).toHaveLength(1);

  await expect(stop(page)).toHaveCount(0, { timeout: 40_000 });
  provider.pace(0, 0);
  provider.leadTools(null);
  await composer(page).fill("");
  await expect(d1).toBeEnabled();
  await d1.click();
  await expect.poll(() => chats.length, { timeout: 30_000 }).toBe(2);
  expect(forwarded(chats[1]).chosenDirectionId).toBe("d1");
});

test("U1 · 回答中卡组「再抽一次」、胶囊「继续抽卡」、多选「继续抽卡选中的 N 条」都灰、悬停那一句；说完以后都能用", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  await useFakeModel(world, provider);
  const { itemId } = await firstCard(page, world, provider);
  // 一次失败的继续抽卡：卡组多一页「没抽出来」，那一页上有「再抽一次」。
  provider.fail({ status: 500, body: { error: { message: "上游炸了" } } });
  const card = cardOf(page, itemId);
  await card.getByRole("button", { name: "继续抽卡", exact: true }).click();
  await card.locator("[data-refine-send]").click();
  const redraw = sidebar(page).locator("[data-version-redraw]");
  await expect(redraw).toBeVisible({ timeout: 30_000 });
  provider.fail(null);

  // 进 live（胶囊上那一排；提议到了多半已经自己进了），再开一轮压在闸上。
  // 「进入」在输入框上面那一条上（第二期 2c，~~协作栏最上面那条胶囊条~~）。AI 顺势进的预览弹出栏收着（`liveEnteredBy`），那一条上写「预览中 n/N」：胶囊在弹出栏最上面一格，先展开。
  const enter = proposalBar(page).getByRole("button", { name: "进入审阅提议" });
  const previewing = proposalBar(page).locator("[data-proposal-previewing]");
  await expect(previewing.or(enter).first()).toBeVisible({ timeout: 30_000 });
  if (await enter.isVisible()) await enter.click();
  await openProposalPopup(page);
  await expect(capsule(page)).toBeVisible();
  provider.hold();
  await say(page, "再说两句");
  await expect(stop(page)).toBeVisible({ timeout: 30_000 });

  await expect.soft(redraw).toBeDisabled();
  await expect.soft(redraw).toHaveAttribute("title", RUNNING("再抽一次"));
  const capsuleReroll = capsule(page).getByRole("button", { name: "继续抽卡", exact: true });
  await expect.soft(capsuleReroll).toBeDisabled();
  await expect.soft(capsuleReroll).toHaveAttribute("title", RUNNING("继续抽卡"));
  await shoot(capsule(page), "u1-capsule-running.png");
  await shoot(sidebar(page).locator("[data-version-deck]").first(), "u1-deck-running.png");
  // ~~「提议列表」那张卡~~（第二期 2c 拆了）：多选、勾选在弹出栏里（胶囊下面那一串，`ProposalList`）。
  const panel = proposalPopup(page);
  await panel.getByRole("button", { name: "多选", exact: true }).click();
  await panel.getByRole("checkbox", { name: "选中第 1 处" }).check();
  const batchReroll = capsule(page).getByRole("group", { name: "批阅选中的几条" }).getByRole("button", { name: "继续抽卡选中的 1 条", exact: true });
  await expect.soft(batchReroll).toBeDisabled();
  await expect.soft(batchReroll).toHaveAttribute("title", RUNNING("继续抽卡"));
  await shoot(capsule(page), "u1-capsule-batch-running.png");

  provider.release();
  await expect(stop(page)).toHaveCount(0, { timeout: 30_000 });
  await expect(batchReroll).toBeEnabled();
  await panel.getByRole("button", { name: "多选", exact: true }).click();
  await expect(capsuleReroll).toBeEnabled();
  await expect(redraw).toBeEnabled();
});

// ---------------------------------------------------------------------------------------------------------------------------------------
// U2
// ---------------------------------------------------------------------------------------------------------------------------------------

/*
  ~~U2 · 回答中、全自动开着时历史里别的行点不进（灰、悬停那一句），这一轮照常说完、不被停掉；说完以后能切~~——作者 11-16 推翻（exp EXP-BATCH37，单子 order-dual-run：
  「同一时间只有一条对话在回答：不可以」）。每个对话标签都是真的：正在回答 / 全自动在跑时在这一条的目录里点别的一行，那一条开在一个新标签里、切过去；正在答的这一条在它
  自己那个标签里接着答，不被停掉（「这一轮照常说完、不被停掉」那一半照旧守着）。
*/
test("U2 · 回答中、全自动开着时在目录里点别的一行：开在新标签里、切过去；正在答的那一轮、全自动在它自己那个标签里照常说完，不被停掉", async ({ page, world, provider }) => {
  test.setTimeout(240_000);
  // 另一条对话（「‹ 历史」里要点的那一行）。
  await proposeToolRounds(world, {
    threadId: "e2e-collab-running-other",
    chapterId: "c3",
    rounds: [[{ tool: "propose_text_change", args: { chapter_id: "c3", action: "replace_exact", exact_text: "浆色也对不上", new_text: "浆色仿不出来", rationale: "另一条" } }]],
  });
  await useFakeModel(world, provider);
  const aborted: string[] = [];
  page.on("requestfailed", (request) => {
    if (request.url().includes("/agent/chat")) aborted.push(request.failure()?.errorText ?? "");
  });
  await openChapter(page);
  const chats = chatRequests(page);
  provider.hold();
  await say(page, "说一段长一点的");
  await expect(stop(page)).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => chats.length).toBe(1);
  // 这一轮还压着、还没存下，目录里还没有它：对话 id 从发出去的那一笔里读。
  const mine = { threadId: String(chats[0].body.threadId) };

  // 在主页上发的这一句：主页那个标签就地变成这一条（`homeBecame`）。记下它的标签，后面切回来用（回主页以后它写「协作」）。
  const mineTab = page.getByRole("tab", { name: "说一段长一点的", exact: true });
  await expect(mineTab).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
  const mineId = await mineTab.getAttribute("data-tab-id");
  const backToMine = async () => {
    /*
      从右组「⌄」切回它（~~直接点栏里那个标签~~）：右组缺省 400 宽画得下两个标签，作者 11-22 起放不下的不画、挪进「⌄ N」（单子 order-tab-overflow）。第二回点进
      另一条以后右组是 [协作, 它, 另一条]、当前是另一条，它正好在「⌄」里（门槛 @64a21f5 红在这里）。「⌄」里每次都列着全部，画没画在栏里都这样切。
    */
    await page.locator('[data-tab-list="right"]').click();
    await page.getByRole("menu", { name: "这一栏全部标签" }).locator(`[role="menuitem"][data-tab-id="${mineId}"]`).click();
    await expect(page.locator(`[role="tab"][data-tab-id="${mineId}"]`)).toHaveAttribute("aria-selected", "true");
    // 那个标签答着时回过主页（「列表」）：从它的目录点回它自己那一条，就地回去（不另开标签）。
    const row = sidebar(page).locator(`[data-thread-row="${mine.threadId}"] > button`).first();
    if (await row.isVisible()) await row.click();
  };

  await sidebar(page).getByRole("button", { name: "列表", exact: true }).click();
  const other = sidebar(page).locator('[data-thread-row="e2e-collab-running-other"] > button').first();
  await expect(other).toBeVisible();
  // ~~灰着、悬停「回复完成后才能打开别的对话」~~：点得进，开在新标签里。
  await expect(other).toBeEnabled();
  await other.click();
  // 切过去了：屏幕上是那一条对话（夹具那一轮的问句，卡上那一处画的是逐字对比，不拿改成的字来认），没有「停止回复」（正在答的那一条在它自己那个标签里）。
  await expect(rounds(page).first()).toContainText("第 1 轮：请改这几处", { timeout: 30_000 });
  await expect(stop(page)).toHaveCount(0);
  await shoot(sidebar(page), "u2-other-while-running.png");
  // 回到正在答的那一条：这一轮还在，没被停掉；放闸以后照常说完。
  await backToMine();
  await expect(stop(page)).toBeVisible();
  provider.release();
  await expect(stop(page)).toHaveCount(0, { timeout: 30_000 });
  expect(aborted).toEqual([]);
  // 等这一轮存下再比（CONTROL 11-07 再补）：~~`.at(-1)?.ended ?? "done"`~~——还没存下（一轮都没有）时也读成「done」，没等就过了；~~`timeout: 15_000`~~ 比缺省（20 秒）还短。
  await expect
    .poll(async () => {
      const last = (await storedRounds(world, mine.threadId)).at(-1);
      return last === undefined ? "还没存下" : (last.ended ?? "done");
    })
    .toBe("done");
  // 那一轮是说完的，不是被掐断的：回复整句都在（「收到（model-a）。」，句号是放闸以后才吐的那一块），后端存下的 `ended` 是空（上一句）、对话请求一个都没失败。
  // ~~看假服务商记下的 `closed`~~：Node 读完请求体就报 close，压在闸上又照常说完的那一次也记成 closed，说明不了什么。
  await expect(rounds(page).last()).toContainText("收到（model-a）。");

  // 全自动开着（第 0 步说完、替身那一次压在闸上：这一刻没有一轮在回答）：~~照样点不进~~ 同样开在新标签里，全自动在这一条自己那个标签里接着跑完。
  provider.holdStandIn();
  provider.standIn([{ next: { kind: "stop", reason: "看过了" } }]);
  await modeTrigger(page).click();
  await page.getByRole("menu", { name: "AI 模式" }).locator('[data-mode-item="auto"]').click();
  await page.getByRole("textbox", { name: "最大步数" }).filter({ visible: true }).first().fill("1");
  await say(page, "把这一章收一收");
  await expect.poll(() => provider.standInSeen.length, { timeout: 60_000 }).toBe(1);
  await sidebar(page).getByRole("button", { name: "列表", exact: true }).click();
  await expect(other).toBeEnabled();
  await other.click();
  await expect(rounds(page).first()).toContainText("第 1 轮：请改这几处", { timeout: 30_000 });
  await backToMine();
  provider.releaseStandIn();
  await expect(sidebar(page).locator("[data-auto-end]")).toContainText("看过了", { timeout: 60_000 });
  expect(aborted).toEqual([]);
});

// ---------------------------------------------------------------------------------------------------------------------------------------
// U5 / U6 / U7
// ---------------------------------------------------------------------------------------------------------------------------------------

test("U5 · 半路出错的那一轮：刷新前有「请求失败 · 回复未完成」和「重试」；刷新后照样有「回复未完成」那一块、最后一轮照样有「重试」，按下去重发", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(150_000);
  await useFakeModel(world, provider);
  // 说了半句再出错（同 exp p7）：一开口就错的那一轮后端连存都不存，刷新以后本来就没有它。
  provider.breakAfter("先说半句，再说半句，");
  await openChapter(page);
  const sent = chatRequests(page);
  await say(page, "这一句会出错");
  const failure = sidebar(page).locator("[data-round-failure]");
  await expect(failure).toContainText("请求失败", { timeout: 30_000 });
  await expect(failure.getByRole("button", { name: "重试" })).toBeVisible();
  const thread = { threadId: String(sent[0].body.threadId) };
  // ~~`timeout: 15_000`~~：比缺省（20 秒）还短，照缺省等（CONTROL 11-07 再补）。
  await expect.poll(async () => (await storedRounds(world, thread.threadId)).at(-1)?.ended ?? null).toBe("failed");
  await shoot(rounds(page).last(), "u5-failed-live.png");

  await page.reload();
  await railItem(page, "正文").click();
  // ~~开页停在目录（⑤-3d）；停在某一条上的话先回目录~~：单 32 起开页回到原来开着的那一条——等开页那一下落定，眼前不是目录就先点「历史」（`lib/openThread.ts`）。
  // ~~`row.or(history)` 先到哪一个就按哪一个~~：读回来之前目录先露一拍，那一拍认成「在目录上」再去点行，紧接着换到那一条里，行跟着藏了。
  const row = sidebar(page).locator(`[data-thread-row="${thread.threadId}"] > button`).first();
  await enterFromDirectory(page, sidebar(page), row);
  await expect(rounds(page)).toHaveCount(1, { timeout: 30_000 });
  const after = rounds(page).last().locator("[data-round-failure]");
  await expect(after).toContainText("请求失败");
  await expect(after).toContainText("回复未完成");
  // 整句逐字（作者 11-07 定）：~~「……半路出错了，当时的原话没有留下来。」~~
  await expect(after).toContainText("回复未完成：半路出错了，错误原因未知。");
  await shoot(rounds(page).last(), "u5-failed-reloaded.png");
  await expect(rounds(page).last()).toContainText("先说半句，再说半句，");
  provider.breakAfter(null);
  const chats = chatRequests(page);
  await after.getByRole("button", { name: "重试" }).click();
  await expect.poll(() => chats.length, { timeout: 30_000 }).toBe(1);
  await expect(rounds(page)).toHaveCount(2, { timeout: 30_000 });
  await expect(rounds(page).last()).toContainText("收到（model-a）");
});

test("U6 · 失败的继续抽卡重试：请求带原来的 derivedFromItemId 和 quote，新的一版进卡组", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  await useFakeModel(world, provider);
  const { threadId, itemId } = await firstCard(page, world, provider);
  const chats = chatRequests(page);
  provider.fail({ status: 500, body: { error: { message: "上游炸了" } } });
  const card = cardOf(page, itemId);
  await card.getByRole("button", { name: "继续抽卡", exact: true }).click();
  await card.getByRole("textbox", { name: "继续抽卡" }).fill("再收一点");
  await card.locator("[data-refine-send]").click();
  const failure = rounds(page).last().locator("[data-round-failure]");
  await expect(failure.getByRole("button", { name: "重试" })).toBeVisible({ timeout: 30_000 });
  expect(chats).toHaveLength(1);
  expect(forwarded(chats[0])).toMatchObject({ derivedFromItemId: itemId, quote: { kind: "card", targetId: itemId } });

  // 重试：这一回模型提出新的一版。
  provider.fail(null);
  provider.leadTools({ lead: "", calls: [proposeAt("call-v2", "浆色怎么也仿不出来（第 2 版）")] });
  await failure.getByRole("button", { name: "重试" }).click();
  await expect.poll(() => chats.length, { timeout: 30_000 }).toBe(2);
  expect(forwarded(chats[1])).toMatchObject({ derivedFromItemId: itemId, quote: { kind: "card", targetId: itemId } });
  await expect.poll(async () => (await itemsOf(world, threadId)).length, { timeout: 30_000 }).toBe(2);
  const fresh = (await itemsOf(world, threadId)).find((one) => one.id !== itemId);
  expect(fresh?.derivedFromItemId ?? null).toBe(itemId);
  // 卡组：新的一版那一页在，翻到「版本 2 / 2」。
  const deck = sidebar(page).locator("[data-version-deck]").first();
  await expect(deck.locator(`[data-version-page="${fresh?.id}"]`)).toContainText("（第 2 版）", { timeout: 30_000 });
  await expect(deck.locator("[data-version-pager-label]")).toHaveText("版本 2 / 2");
});

/** 交接单（同 `handoff-card.spec.ts` 那一份的样子，短一点）。 */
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

test("U6 · 失败的「开始撰写」重试：请求带同一个 approveHandoff（不当普通聊天发），已经写好的交接单不被写第二遍", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  await useFakeModel(world, provider);
  await api(world, "PUT", "/ai-mode", { mode: "review" });
  provider.handoff(PLAN);
  await openChapter(page);
  await say(page, "接着写拆信之前那一下");
  const handoff = rounds(page).first().locator("[data-handoff-card]");
  await expect(handoff).toHaveAttribute("data-handoff-status", "pending", { timeout: 30_000 });
  const chats = chatRequests(page);
  /*
    批准那一轮对话模型只在正文写完之后才被叫到（`agent._handoff_writing_model`：第一步由本地替它发 `write_prose`），所以对话模型那一步出错时正文已经写好、
    交接单已经收好。「写之前就没回成」那一种（请求一上来就失败、交接单还待批准）不拦网络造不出来，在 vitest `handoffThread.test.tsx`。
  */
  provider.fail({ status: 500, body: { error: { message: "上游炸了" } } });
  await handoff.getByRole("button", { name: "开始撰写" }).click();
  const failure = rounds(page).last().locator("[data-round-failure]");
  await expect(failure.getByRole("button", { name: "重试" })).toBeVisible({ timeout: 60_000 });
  expect(chats).toHaveLength(1);
  const approve = forwarded(chats[0]).approveHandoff as { id: string; version: number } | undefined;
  expect(approve?.id).toBeTruthy();
  const writes = provider.writerSeen.length;
  expect(writes).toBeGreaterThan(0);

  provider.fail(null);
  await failure.getByRole("button", { name: "重试" }).click();
  await expect.poll(() => chats.length, { timeout: 30_000 }).toBe(2);
  // 重试是一次批准（同一个 approveHandoff），~~当普通聊天发~~：后端认得出这一张已经写好、不在待批准，不再交给正文模型写第二遍。
  expect(forwarded(chats[1]).approveHandoff).toEqual(approve);
  await expect(rounds(page).last()).toContainText("正文写好了", { timeout: 60_000 });
  await expect(rounds(page).last().locator("[data-round-failure]")).toHaveCount(0);
  expect(provider.writerSeen.length).toBe(writes);
  await expect(handoff).not.toHaveAttribute("data-handoff-status", "pending");
});

test("U7 · 后端还没开流就按停止：只有「已停止」，没有「连不上本机后端」、没有「只提了改动」", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  await useFakeModel(world, provider);
  await openChapter(page);
  await say(page, "第一句：你好");
  await expect(sidebar(page).getByText("收到（model-a）")).toHaveCount(1, { timeout: 30_000 });
  // ~~看到「收到」就读一次~~：等这一轮存下（同 `firstCard`）。
  const thread = await storedThread(world);

  // 从页面外面给同一条对话打一轮、压在闸上：页面那一轮到了后端先等它收尾（最多 10 秒），响应头还没回。
  provider.hold();
  const outside = fetch(`${world.backendBase}/agent/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-agent-thread-id": thread.threadId, "x-agent-focus": JSON.stringify({ kind: "chapter", id: "c3" }) },
    body: JSON.stringify({
      threadId: thread.threadId,
      runId: "e2e-collab-running-outside",
      tools: [],
      context: [],
      messages: [{ id: "u-outside", role: "user", content: "外面那一轮" }],
      forwardedProps: { contextText: "e2e" },
    }),
  });
  await expect.poll(() => provider.seen.some((one) => one.userText.includes("外面那一轮")), { timeout: 30_000 }).toBe(true);

  await say(page, "第二句：这一句发出去马上停");
  await expect(stop(page)).toBeVisible();
  await page.waitForTimeout(500);
  await stop(page).click();
  const last = rounds(page).last();
  await expect(last.locator("[data-round-stopped]")).toHaveText("已停止");
  await page.waitForTimeout(1_000);
  await expect.soft(last).not.toContainText("无法连接本机服务");
  await expect.soft(last.locator("[data-round-failure]")).toHaveCount(0);
  await expect.soft(last.locator("[data-reply-silent]")).toHaveCount(0);
  await shoot(last, "u7-early-stop.png");
  provider.release();
  await (await outside).text();
});
