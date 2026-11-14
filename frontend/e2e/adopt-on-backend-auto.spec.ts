import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { failedShapes, watchStatusTrail } from "./lib/statusTrail";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 采纳搬到后端 · 第 1 批（单子 order-fe-adopt-b1）——全自动模式的替身那一路：替身拍了采纳一条删章，后端在 `auto-step` 回包之前就把它采纳了
 * （`AutoStepDecision.result`），页面不再替它按「应用」，照回包把新的书接进来（会话的 `decideForAuto` → `landRemoteWork`）。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`）；对话那一次和替身那一次都由本机的假服务商回（同 `auto-mode.spec.ts`）。删章那一条先走产品那一条
 * 提议路进库（`proposeToolRounds`），从历史目录进这条对话。
 *
 * 两条：页面接上、不替它按；从发出去起记下卡上状态（MutationObserver），一次「失败」都不许出现——接书和清单重读之间那张卡还读成待处理、对着新书
 * 找不到「南市」，不先记成已采纳（会话的 `adoptedAhead`）就闪一下（11-02 量过，main 上没有）。全自动下不进 live，没有提议列表那一行。
 */

const MODELS = ["model-a"];
const THREAD = "e2e-adopt-auto";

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
const tree = (page: Page): Locator => page.getByRole("complementary").first();
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
const modeTrigger = (page: Page): Locator => page.getByRole("button", { name: /^AI 模式：/ }).filter({ visible: true }).first();
const seededCard = (page: Page): Locator =>
  sidebar(page).locator('article[data-round-index="0"] [data-proposed-item-id] li[data-fold-block]').first();

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}
const chapterIds = async (world: World) => ((await api(world, "GET", "/work")) as { chapters: { id: string }[] }).chapters.map((one) => one.id);

/** 接上桩服务商，删章那一条（c4「南市」）走产品那一条提议路进库。交回它的 id。 */
async function seedRemove(world: World, provider: FakeChatProvider): Promise<string> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  const [[itemId]] = await proposeToolRounds(world, {
    threadId: THREAD,
    chapterId: "c6",
    rounds: [[{ tool: "propose_chapter", args: { action: "remove", id: "c4", rationale: "替身那一路的删章" } }]],
  });
  return itemId;
}

/** 打开「对质」、从历史目录点开第 1 轮，等卡上「应用」能按。 */
async function openSeededRound(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  // 「名册」既是章名又是第 1 章里一个节拍的名字：钉在「对质」上。
  await tree(page).getByText("对质", { exact: true }).click();
  await expect(composer(page)).toBeVisible();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(seededCard(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 30_000 });
  await expect(tree(page).getByText("南市", { exact: true })).toHaveCount(1);
}

/** 替身拍「采纳那一条、停下」，换到全自动。 */
async function standInAdopts(page: Page, provider: FakeChatProvider, itemId: string) {
  provider.standIn([{ decisions: [{ itemId, decision: "adopt" }], next: { kind: "stop", reason: "删好了" } }]);
  await modeTrigger(page).click();
  await page.getByRole("menu", { name: "AI 模式" }).locator('[data-mode-item="auto"]').click();
}

async function send(page: Page) {
  await composer(page).fill("把南市那一章去掉");
  await page.getByRole("button", { name: "发送", exact: true }).click();
}

test("替身采纳一条删章：后端在回包之前就删了，页面接上（章树里没了），不替它按「应用」、一个框都不弹", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  const itemId = await seedRemove(world, provider);
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  const requests: { method: string; path: string }[] = [];
  page.on("request", (request) => requests.push({ method: request.method(), path: new URL(request.url()).pathname.replace(/^\/api/, "") }));

  await openSeededRound(page);
  await standInAdopts(page, provider, itemId);
  await send(page);

  await expect(tree(page).getByText("南市", { exact: true })).toHaveCount(0, { timeout: 90_000 });
  expect(await chapterIds(world)).not.toContain("c4");
  await expect(seededCard(page)).toContainText("已采纳", { timeout: 15_000 });
  expect(dialogs).toEqual([]);
  // 书是后端写的：页面没替它按「应用」——没有 adopt、没有删除、没有记账。
  expect(requests.filter((one) => one.path === "/change-items/adopt")).toEqual([]);
  expect(requests.filter((one) => one.method === "DELETE" || (one.method === "PATCH" && one.path.endsWith("/status")))).toEqual([]);
});

test("替身采纳一条删章：从发出去到卡上「已采纳」，卡一次「失败」都没出现过", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  const itemId = await seedRemove(world, provider);
  await openSeededRound(page);
  await standInAdopts(page, provider, itemId);

  const trail = await watchStatusTrail(page);
  await send(page);
  await expect(tree(page).getByText("南市", { exact: true })).toHaveCount(0, { timeout: 90_000 });
  await expect(seededCard(page)).toContainText("已采纳", { timeout: 15_000 });
  await page.waitForLoadState("networkidle");
  const seen = await trail();
  // 记的那只手接上了：头一种卡是待处理、最后一种是已采纳（没接上的话下面那一句什么都没记，空着也是绿的）。
  expect(seen[0]?.cards).toEqual(["pending"]);
  expect(seen[seen.length - 1]?.cards).toEqual(["adopted"]);
  expect(failedShapes(seen)).toEqual([]);
});
