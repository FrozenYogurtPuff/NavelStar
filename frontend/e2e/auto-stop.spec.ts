import { expect, test as base, type Locator, type Page, type Request } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { proposeToolRounds, startAdoptGateWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 点了「停止」要停得住（EXP-BATCH5 单 23 · R3，单子 order-fe-auto-stop；后端那一半 be-auto-stop f36202f，合同 `contracts/auto-stop.json`）。
 *
 * 前端掐断请求，后端不会因为断开停下：全自动替身那一次照跑完、照把名单里的删除写进书；聊天停在 `decide_proposals` 写书那一下，那一笔在线程里照样写完。
 * 这一头停下以后告诉后端（`auto-step/stop`）、等它收完（stop 回包 / `settled`），一律接一次书。
 *
 * 真浏览器、产品原样的后端，只是删章那一笔写完第一条以后停在闸上（`startAdoptGateWorld`，`backend/e2e_fixture.py` 的
 * `_hold_after_first_chapter_remove`：`waitForStep(1)` 等到书里已经没了那一章、还没记成已采纳，`releaseStep(1)` 放）。对话那一次、替身那一次都由
 * 本机的假服务商回（同 `adopt-on-backend-auto.spec.ts`）；替身那一次要拉长就 `holdStandIn()`。删章那几条先走产品那一条提议路进库
 * （`proposeToolRounds`），从历史目录进这条对话，作者开着的是「对质」那一章。
 *
 * 三条：
 * 1. 全自动、替身还在想（拍了「删南市」还没回来）时点停止 → 书里一样不少（真后端 GET 核），这一步记成作者停的、一条没做，卡还是待处理。
 * 2. 全自动、替身拍了删两章，后端写完第一条那一下点停止 → 第一章屏幕上跟着没了、第二章还在；没挂过失败横条；停下以后在「对质」接着写的字存得进去。
 * 3. 聊天、AI 照作者的话采纳删两章（`decide_proposals`），写完第一条那一下点「停止回复」→ 等这一轮在后端收完，第一章屏幕上跟着没了；没挂过失败横条。
 *
 * 屏幕上没有新字：停下以后底下照旧是「你停下了全自动模式」，合同里那两句（「点了停止」「点了停止，这一条没做」）只进后端的记录，协作栏不画。
 */

const MODELS = ["model-a"];
const THREAD = "e2e-auto-stop";

const test = base.extend<{ world: World; provider: FakeChatProvider }>({
  world: async ({}, use) => {
    const world = await startAdoptGateWorld();
    try {
      await use(world);
    } finally {
      // 闸上还停着的（没走到放行那一步就红了的用例）：先放开，后端才关得干净。
      world.releaseStep?.(1);
      await world.dispose();
    }
  },
  provider: async ({}, use) => {
    const provider = await startFakeChatProvider(MODELS);
    try {
      await use(provider);
    } finally {
      provider.releaseStandIn();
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
const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const modeTrigger = (page: Page): Locator => page.getByRole("button", { name: /^AI 模式：/ }).filter({ visible: true }).first();
const stopButton = (page: Page): Locator => page.getByRole("button", { name: "停止回复" });
const endLine = (page: Page): Locator => page.locator("[data-auto-end]");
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
type BookRow = { chapters: { id: string; text: string }[] };
const book = async (world: World) => (await api(world, "GET", "/work")) as BookRow;
const chapterIds = async (world: World) => (await book(world)).chapters.map((one) => one.id);
const statusOf = async (world: World, itemId: string) => ((await api(world, "GET", `/change-items/${itemId}`)) as { status: string }).status;
type StoredStep = { runId: string; step: number; decisions: { itemId: string }[]; dropped: { itemId: string; why: string }[]; next: { kind: string; reason?: string } | null };
async function autoSteps(world: World): Promise<StoredStep[]> {
  const thread = (await api(world, "GET", `/agent/threads/${THREAD}`)) as { rounds: { autoSteps?: StoredStep[] }[] };
  return thread.rounds.flatMap((round) => round.autoSteps ?? []);
}

/**
 * 接上桩服务商；删章那几条（`ids` 里的章）走产品那一条提议路进库，一条一轮（同一轮同类提议会合成一行、少一颗「应用」）。交回各条的 id，按 `ids` 的
 * 先后。
 */
async function seedRemovals(world: World, provider: FakeChatProvider, ids: readonly string[]): Promise<string[]> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  const rounds = await proposeToolRounds(world, {
    threadId: THREAD,
    chapterId: "c6",
    rounds: ids.map((id) => [{ tool: "propose_chapter", args: { action: "remove", id, rationale: `停下验收：删 ${id}` } }]),
  });
  const items = rounds.map((round) => round[0]);
  expect(items).toHaveLength(ids.length);
  return items;
}

/** 打开「对质」、从历史目录点开第 1 轮，等卡上「应用」能按；南市、火班都在章树里。 */
async function openSeededRound(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await tree(page).getByText("对质", { exact: true }).click();
  await expect(composer(page)).toBeVisible();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(seededCard(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 30_000 });
  await expect(tree(page).getByText("南市", { exact: true })).toHaveCount(1);
  await expect(tree(page).getByText("火班", { exact: true })).toHaveCount(1);
}

async function pickAuto(page: Page) {
  await modeTrigger(page).click();
  await page.getByRole("menu", { name: "AI 模式" }).locator('[data-mode-item="auto"]').click();
}

async function send(page: Page, text: string) {
  await composer(page).fill(text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
}

/**
 * 从这一刻起页面上出现过的每一条失败横条（`role="alert"`）的字，收掉了也记着（同 `adopt-on-backend.spec.ts` 的 `watchAlerts`：那一笔 404 照通用失败
 * 收场时横条会挂上，后面那一笔被短路当成功收了、横条跟着收掉，最后数的时候已经没了）。
 */
async function watchAlerts(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __alerts: string[] }).__alerts = seen;
    const note = () =>
      document.querySelectorAll('[role="alert"]').forEach((one) => {
        const text = one.textContent ?? "";
        if (!seen.includes(text)) seen.push(text);
      });
    note();
    new MutationObserver(note).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  return () => page.evaluate(() => (window as unknown as { __alerts: string[] }).__alerts);
}

/** 记下每一次 stop、settled 请求（路径、体）。 */
function watchStops(page: Page): { stops: Record<string, unknown>[]; settled: string[] } {
  const seen = { stops: [] as Record<string, unknown>[], settled: [] as string[] };
  page.on("request", (request: Request) => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/auto-step/stop")) seen.stops.push(JSON.parse(request.postData() ?? "{}") as Record<string, unknown>);
    if (path.endsWith("/settled")) seen.settled.push(path);
  });
  return seen;
}

test("全自动：替身还在想（拍了删「南市」、还没回来）时点停止 → 书里一样不少，这一步记成作者停的、一条没做，卡还是待处理", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  // 这一条不走写书那一下：闸先放开，万一写了（刀：停止时不发 stop）也不卡在闸上，红在书里少了那一章。
  world.releaseStep!(1);
  const [itemId] = await seedRemovals(world, provider, ["c4"]);
  const watched = watchStops(page);
  await openSeededRound(page);
  provider.standIn([{ decisions: [{ itemId, decision: "adopt" }], next: { kind: "stop", reason: "删好了" } }]);
  provider.holdStandIn();
  await pickAuto(page);
  await send(page, "把南市那一章去掉");

  // 第 0 步那一轮回完，替身被问到了、停在闸上（后端在等它）。
  await expect.poll(() => provider.standInSeen.length, { timeout: 60_000 }).toBe(1);
  await stopButton(page).click();
  await expect(endLine(page)).toHaveText("你停下了全自动模式");
  // 替身这时才答「删」：后端要是没收手，就照它写进书。
  provider.releaseStandIn();

  // 等这一步在后端记下（停下那一下记、或者替身答完写完再记），再看书。
  await expect.poll(async () => (await autoSteps(world)).length, { timeout: 60_000 }).toBe(1);
  expect(await chapterIds(world)).toContain("c4");
  const [step] = await autoSteps(world);
  expect(step.next?.kind).toBe("author_stopped");
  // 替身那一次在后端被取消了（没答出来），这一步一条都没写；没答出来的那一条不进 `dropped`（后端取消得了的那一种，be 报告测试 2）。
  expect(step.decisions).toEqual([]);
  expect(await statusOf(world, itemId)).toBe("pending");
  // 屏幕上：章树里南市还在，卡还是待处理（「应用」能按，不是「已采纳」）。
  await page.waitForLoadState("networkidle");
  await expect(tree(page).getByText("南市", { exact: true })).toHaveCount(1);
  await expect(seededCard(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled();
  await expect(seededCard(page)).not.toContainText("已采纳");
  // 停下那一下告诉了后端：带的是这一次全自动的 runId。
  expect(watched.stops).toEqual([{ runId: step.runId }]);
});

test("全自动：替身拍了删两章，后端写完第一条那一下点停止 → 第一章屏幕上跟着没了、第二章还在；没挂过失败横条；停下以后接着写的字存得进去", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  const [first, second] = await seedRemovals(world, provider, ["c4", "c5"]);
  const watched = watchStops(page);
  await openSeededRound(page);
  provider.standIn([
    {
      decisions: [
        { itemId: first, decision: "adopt" },
        { itemId: second, decision: "adopt" },
      ],
      next: { kind: "stop", reason: "删好了" },
    },
  ]);
  await pickAuto(page);
  const alerts = await watchAlerts(page);
  await send(page, "把南市、火班这两章去掉");

  // 后端写完第一条（南市已经从书里删了、还没记成已采纳），停在闸上；这时点停止。
  await world.waitForStep!(1);
  expect(await chapterIds(world)).not.toContain("c4");
  const stopSent = page.waitForRequest((request) => new URL(request.url()).pathname.endsWith("/auto-step/stop"));
  await stopButton(page).click();
  await stopSent;
  await expect(endLine(page)).toHaveText("你停下了全自动模式");
  // 让 stop 先到后端、记下「停了」（它等在跑的那一步收完才回），再放写书那一下过去：第二条之前那一道看得见停了。
  await page.waitForTimeout(2_000);
  world.releaseStep!(1);

  // 停下以后接了书：南市屏幕上跟着没了，火班还在（后端没写第二条）。
  await expect(tree(page).getByText("南市", { exact: true })).toHaveCount(0, { timeout: 60_000 });
  await expect(tree(page).getByText("火班", { exact: true })).toHaveCount(1);
  const ids = await chapterIds(world);
  expect(ids).not.toContain("c4");
  expect(ids).toContain("c5");
  expect(await statusOf(world, first)).toBe("adopted");
  expect(await statusOf(world, second)).toBe("pending");
  expect(watched.stops).toHaveLength(1);

  // 停下以后在「对质」接着写：存得进去（真后端 GET 核），一条失败横条都没挂过。
  await editor(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type("停下以后接着写。");
  await expect.poll(async () => (await book(world)).chapters.find((one) => one.id === "c6")?.text ?? "", { timeout: 30_000 }).toContain(
    "停下以后接着写。",
  );
  await page.waitForLoadState("networkidle");
  expect(await alerts()).toEqual([]);
});

test("聊天：AI 照作者的话采纳删两章，写完第一条那一下点「停止回复」→ 等这一轮在后端收完，第一章屏幕上跟着没了；没挂过失败横条", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  const [first, second] = await seedRemovals(world, provider, ["c4", "c5"]);
  const watched = watchStops(page);
  await openSeededRound(page);
  provider.leadTools({
    lead: "好，照你的话办。",
    calls: [
      {
        id: "call-decide-stop",
        name: "decide_proposals",
        args: {
          decisions: [
            { item_id: first, decision: "adopt" },
            { item_id: second, decision: "adopt" },
          ],
        },
      },
    ],
  });
  const alerts = await watchAlerts(page);
  await send(page, "可以，这两章都删");

  // `decide_proposals` 写完第一条（南市已经从书里删了），停在闸上；这时点「停止回复」。
  await world.waitForStep!(1);
  expect(await chapterIds(world)).not.toContain("c4");
  await stopButton(page).click();
  // 发送键回来了：这一轮在这一头停了。让后端也看见断开、把这一次工具调用停下（`halted`），再放写书那一下过去：那一笔在线程里写完、这一轮才算收完。
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeVisible();
  await page.waitForTimeout(1_000);
  world.releaseStep!(1);

  await expect(tree(page).getByText("南市", { exact: true })).toHaveCount(0, { timeout: 60_000 });
  expect(await chapterIds(world)).not.toContain("c4");
  expect(await statusOf(world, first)).toBe("adopted");
  // 问的是这一轮那一个 runId；不是全自动，没有 stop。
  expect(watched.settled).toHaveLength(1);
  expect(watched.settled[0]).toMatch(new RegExp(`/agent/threads/${THREAD}/runs/[^/]+/settled$`));
  expect(watched.stops).toEqual([]);
  await page.waitForLoadState("networkidle");
  expect(await alerts()).toEqual([]);
});
