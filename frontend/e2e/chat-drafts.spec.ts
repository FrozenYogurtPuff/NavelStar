import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";
import { enterFromDirectory } from "./lib/openThread";
import { railItem } from "./lib/nav";

/**
 * 对话框里打了一半、没发出去的字不丢（EXP-BATCH3 单 14 · U4，exp `p3_switch_thread.mjs` 的 P4a / P4b；CONTROL 定的规矩）：
 *
 * - 点「＋ 新对话」：框里的字**跟到新对话里**（作者的意思就是「这句另开一条发」），原来那一条框里不留；
 * - 从历史切到别的对话：每一条各记各的，切回来还在，切过去那一条框里不是它；
 * - 刷新：每本书每条对话没发的字记在浏览器里，还在（新对话那一格刷新后照样在框里；建起来的那一条从历史点开还在）；单 32（作者 11-10）起刷新回到原来
 *   开着的那一条（新对话就回新对话界面），框里是那一条自己的那一句；
 * - 发出去了就清掉：发完刷新，框是空的。
 *
 * ~~字是 `PinnedThread` 的 `useState`~~：换一条对话就是换 `CollabThread` 的 `key`，那一格跟着没了，也没有存。真浏览器、产品原样的后端
 * （`startSampleWorld`），两条对话经后端真的 `/agent/chat` 造（同 exp 的 seed 那几个），模型是本机的假服务商（`lib/fakeChatProvider.ts`）。
 */

const MODELS = ["model-a"];
const CHAPTER = "青绫纸";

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
const rounds = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');

async function api(world: World, method: string, route: string, body: unknown): Promise<void> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
}

/** 两条对话：经后端真的 `/agent/chat` 各说一轮（同 exp 的 seed：钉在第 3 章）。 */
const THREADS = { a: { id: "chat-a", first: "甲那一条：雨夜的灯笼" }, b: { id: "chat-b", first: "乙那一条：青绫纸的来历" } } as const;

async function seed(world: World, threadId: string, text: string): Promise<void> {
  const response = await fetch(`${world.backendBase}/agent/chat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "x-agent-thread-id": threadId,
      "x-agent-focus": JSON.stringify({ kind: "chapter", id: "c3" }),
    },
    body: JSON.stringify({
      threadId,
      runId: `seed-${threadId}`,
      messages: [{ id: `seed-user-${threadId}`, role: "user", content: text }],
      tools: [],
      context: [],
      forwardedProps: { contextText: "种子轮", includeRecap: false, canDecide: true },
    }),
  });
  const body = await response.text();
  expect(response.status, `造对话 ${threadId}：${body.slice(0, 300)}`).toBe(200);
  expect(body, `造对话 ${threadId} 没说完`).toContain("RUN_FINISHED");
}

async function setUp(world: World, provider: FakeChatProvider): Promise<void> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  await seed(world, THREADS.a.id, THREADS.a.first);
  await seed(world, THREADS.b.id, THREADS.b.first);
}

/** 进创作页、点开那一章：协作栏那个框出来（这时手上是一条还没建的新对话）。刷新以后也走这一遍。 */
async function openWrite(page: Page): Promise<void> {
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText(CHAPTER, { exact: true }).click();
  await expect(composer(page)).toBeVisible();
}

/** 从「历史」点进那一条，等它那一轮读回来。 */
async function enter(page: Page, thread: { id: string; first: string }): Promise<void> {
  const row = sidebar(page).locator(`[data-thread-row="${thread.id}"] > button`).first();
  // ~~那一行不在眼前就先点「历史」~~：刷新以后读回来之前目录先露一拍（单 32 起会回到原来开着的那一条）——等开页那一下落定再判（`lib/openThread.ts`）。
  await enterFromDirectory(page, sidebar(page), row);
  await expect(rounds(page).first()).toContainText(thread.first);
}

/** 发出去，等这一轮回完（假服务商回「收到（model-a）。」）、框空了。 */
async function sendAndSettle(page: Page, text: string, expectRounds: number): Promise<void> {
  await composer(page).fill(text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(rounds(page)).toHaveCount(expectRounds);
  await expect(rounds(page).nth(expectRounds - 1).getByText("收到（model-a）。", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "停止回复" })).toHaveCount(0);
  await expect(composer(page)).toHaveValue("");
}

test.describe("没发出去的字不丢（EXP-BATCH3 单 14 · U4）", () => {
  test.beforeEach(async ({ page, world, provider }) => {
    await setUp(world, provider);
    await page.goto("/");
    await openWrite(page);
  });

  test("打一半点「＋ 新对话」：新对话框里是那句话，原来那一条框里不留", async ({ page }) => {
    const half = "草稿甲：这一段我还没发出去，想先另开一条对话再发";
    await enter(page, THREADS.a);
    await composer(page).fill(half);
    const fresh = sidebar(page).getByRole("button", { name: "＋ 新对话" });
    await expect(fresh).toBeEnabled();
    await fresh.click();
    await expect(rounds(page)).toHaveCount(0);
    await expect(composer(page)).toHaveValue(half);
    // 挪过去，不是抄一份：甲那一条框里不留。
    await enter(page, THREADS.a);
    await expect(composer(page)).toHaveValue("");
  });

  test("打一半切到历史里另一条：再切回来那句话还在，另一条框里不是它（各记各的）", async ({ page }) => {
    const halfA = "草稿乙：打了一半，想去历史里找那条旧对话接着说";
    const halfB = "乙那一条里也打了一半";
    await enter(page, THREADS.a);
    await composer(page).fill(halfA);
    await enter(page, THREADS.b);
    await expect(composer(page)).toHaveValue("");
    await composer(page).fill(halfB);
    await enter(page, THREADS.a);
    await expect(composer(page)).toHaveValue(halfA);
    await enter(page, THREADS.b);
    await expect(composer(page)).toHaveValue(halfB);
  });

  test("打一半刷新：还在——刷新回到原来开着的那一条，框里是它那一句（新对话那一格、建起来的那一条都是）", async ({ page }) => {
    const halfNew = "新对话里打了一半，刷新一下";
    const halfA = "甲那一条里打了一半，刷新一下";
    await expect(rounds(page)).toHaveCount(0);
    await composer(page).fill(halfNew);
    await page.reload();
    await openWrite(page);
    // 手上是那条还没建的新对话（开页停在目录上也是它那一格）：框里是它那一句。
    await expect(rounds(page)).toHaveCount(0);
    await expect(composer(page)).toHaveValue(halfNew);
    await enter(page, THREADS.a);
    await composer(page).fill(halfA);
    await page.reload();
    await openWrite(page);
    // ~~刷新后手上是那条新对话（钉子不过刷新）~~：单 32 起回到原来开着的甲那一条，框里是它那一句。
    await expect(rounds(page)).toHaveCount(1);
    await expect(rounds(page).first()).toContainText(THREADS.a.first);
    await expect(composer(page)).toHaveValue(halfA);
  });

  test("发出去以后刷新：框是空的（新对话发的第一句、建起来的那一条接着发的一句都清掉）", async ({ page }) => {
    await sendAndSettle(page, "新对话里这一句发出去", 1);
    await enter(page, THREADS.a);
    await sendAndSettle(page, "甲那一条接着这一句发出去", 2);
    await page.reload();
    await openWrite(page);
    // ~~刷新后手上是那条新对话~~：单 32 起回到原来开着的甲那一条——两轮，框是空的。
    await expect(rounds(page)).toHaveCount(2);
    await expect(composer(page)).toHaveValue("");
    // 新对话那一格也是空的（新对话发出去的第一句清掉了）。
    await sidebar(page).getByRole("button", { name: "＋ 新对话" }).first().click();
    await expect(rounds(page)).toHaveCount(0);
    await expect(composer(page)).toHaveValue("");
  });
});
