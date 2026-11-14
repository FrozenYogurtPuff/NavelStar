import { expect, test as base, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider, type ParallelCall } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 模型一次回复并行调几个工具、参数片段交错着流回来（作者 10-21 转来另一位用户的包：`gemini-4-argon` 走第三方中转，第一步一口气并行调 5 个——
 * 4 个读技能、1 个读章节目录；协作栏反复报「回复未完成：Cannot send 'TOOL_CALL_ARGS' event: No active tool call found with ID …」，整轮断掉）。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`），不拦网络（README 第 1 条）。服务商是这条用例自己起的本机 OpenAI 兼容服务
 * （`lib/fakeChatProvider.ts` 的 `parallelTools`）：照中转那样先把 5 个调用都开起来，再把参数切成 3 截倒着轮着发。浏览器里收流、校验
 * 事件的是 `@ag-ui/client` 本身，按 id 拼参数的是 assistant-ui 的 `RunAggregator`——都不桩。
 *
 * 要的：这一轮说完（服务商第二次回的那句话出来、底下那一行用量定下来），屏幕上没有「这一轮没有说完」；「过程」里 5 个工具调用那 5 步，每一步按自己的 id
 * 找得到，写的是它自己那一份参数（读的哪一项技能、目录的第几章到第几章）。
 */

const MODELS = ["model-a"];

const CALLS: ParallelCall[] = [
  { id: "call_fc7c5dec42e54cd88142f98b95355385", name: "read_skill", args: { skill: "审稿" } },
  { id: "call_0b1d6f3c9a2e4e5f8a7b6c5d4e3f2a1b", name: "read_skill", args: { skill: "开篇" } },
  { id: "call_9e8d7c6b5a4f4e3d2c1b0a9f8e7d6c5b", name: "read_skill", args: { skill: "章纲" } },
  { id: "call_1a2b3c4d5e6f4a7b8c9d0e1f2a3b4c5d", name: "read_skill", args: { skill: "拆书" } },
  { id: "call_5f4e3d2c1b0a4f9e8d7c6b5a4f3e2d1c", name: "list_chapters", args: { offset: 0, limit: 20 } },
];

/** 每一步「过程」里那一行该写的（`toolSummary.ts`：读技能写技能名，读目录写看的是哪一份、第几章到第几章）。 */
const STEP_TEXT: Record<string, string> = {
  call_fc7c5dec42e54cd88142f98b95355385: "读了技能「审稿」",
  call_0b1d6f3c9a2e4e5f8a7b6c5d4e3f2a1b: "读了技能「开篇」",
  call_9e8d7c6b5a4f4e3d2c1b0a9f8e7d6c5b: "读了技能「章纲」",
  call_1a2b3c4d5e6f4a7b8c9d0e1f2a3b4c5d: "读了技能「拆书」",
  call_5f4e3d2c1b0a4f9e8d7c6b5a4f3e2d1c: "读章节目录 · 全书 · 第 1–20 章",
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
test.use({ viewport: { width: 1440, height: 900 } });

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page) => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');

async function api(world: World, method: string, route: string, body: unknown): Promise<void> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
}

/** 一档指着这个服务商，这本书用 model-a、mid。进创作页第 3 章。 */
async function open(page: Page, world: World, provider: FakeChatProvider): Promise<void> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
}

test("一次回复并行调 5 个工具、参数交错着回：这一轮说完、没有「这一轮没有说完」，「过程」里 5 个调用各是各的参数", async ({ page, world, provider }) => {
  test.setTimeout(90_000);
  provider.parallelTools(CALLS, 3);
  await open(page, world, provider);
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("先看看技能和目录");
  await page.getByRole("button", { name: "发送", exact: true }).click();

  const round = rounds(page).last();
  const said = round.getByText("收到（model-a）。", { exact: true });
  // 这一轮失败了的那一块（`data-round-failure`：每一轮底下的「无响应」、一轮都没有时对话区上方那一块）。~~`getByText(/这一轮没有说完/)`~~：
  // 一轮出错说人话（10-21）之后，认得出的那几类不再以这几个字开头；读它的字时连「详情」里的原文一起读（收着也在 textContent 里）。
  const failed = sidebar(page).locator("[data-round-failure]");
  // 先等「说完」和「没说完」二者之一出来，再判是哪一个：没修的时候红在校验那一句上（它原样写进断言信息），不是等到超时。
  await expect(said.or(failed).first()).toBeVisible({ timeout: 30_000 });
  await expect(failed, (await failed.allTextContents()).join(" / ")).toHaveCount(0);
  await expect(said).toBeVisible();
  // 这一轮正常收尾：进行中那一行换成定下来的那一行；服务商问了两次（第二次带着 5 个工具结果）。
  await expect(round.locator("[data-round-usage]:not([data-round-usage-live])")).toBeVisible({ timeout: 15_000 });
  await expect(round.locator("[data-round-usage-live]")).toHaveCount(0);
  expect(provider.seen.length).toBe(2);

  // 6 步：头一步是这一轮带上的材料（`CollabRound` 的 `context`，当前章那几格），后面 5 步是 5 个工具调用。
  await round.getByRole("tab", { name: "过程 · 6 步" }).click();
  await expect(round.locator("[data-step-kind='context']")).toHaveCount(1);
  for (const call of CALLS) {
    await expect(round.locator(`[data-step="${call.id}"]`), call.id).toContainText(STEP_TEXT[call.id]);
  }
  await expect(round.locator("[data-step-kind='tool']")).toHaveCount(5);
});
