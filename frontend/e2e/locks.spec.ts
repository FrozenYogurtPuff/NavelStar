import { expect, test as base, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 锁定（作者 10-21）的后端，在真后端上看一遍：「落锁后ai工具将在这些内容上面只读……并且ai工具在这些修改上的尝试都会回报错误。」
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`），不拦网络（README 第 1 条）。用接口锁上第 3 章（`POST /locks/toggle`，界面那一单还没做），
 * 本机的假服务商（`lib/fakeChatProvider.ts` 的 `parallelTools`）让 AI 提议改这一章的章名。要的：这一轮照常收尾（服务商第二次回的那句话出来、
 * 没有「这一轮没有说完」），书没变，清单里一条提议都没有；AI 收到的工具返回是那一句中文（从服务商第二次收到的请求里看）。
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

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page) => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

type ChapterRow = { id: string; title: string; text: string; outline: string };

test("锁了第 3 章，AI 提议改它的章名：这一轮照常收尾，书没变、清单里没有提议，AI 收到的是「已经由作者锁定（定版）」那一句", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(90_000);
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  const locked = (await api(world, "POST", "/locks/toggle", { kind: "chapter", id: "c3" })) as { locks: unknown[] };
  expect(locked.locks).toEqual([{ kind: "chapter", id: "c3", versionKey: null }]);
  const before = ((await api(world, "GET", "/work")) as { chapters: ChapterRow[] }).chapters.find((one) => one.id === "c3");
  provider.parallelTools(
    [{ id: "call_locked_rename", name: "propose_chapter", args: { action: "rename", id: "c3", title: "改个新名", rationale: "更醒目" } }],
    1,
  );

  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("把这一章的章名改得醒目一点");
  await page.getByRole("button", { name: "发送", exact: true }).click();

  const round = rounds(page).last();
  const said = round.getByText("收到（model-a）。", { exact: true });
  // 这一轮失败了的那一块（`data-round-failure`：每一轮底下的「无响应」、一轮都没有时对话区上方那一块）。~~`getByText(/这一轮没有说完/)`~~：
  // 一轮出错说人话（10-21）之后，认得出的那几类不再以这几个字开头；读它的字时连「详情」里的原文一起读（收着也在 textContent 里）。
  const failed = sidebar(page).locator("[data-round-failure]");
  await expect(said.or(failed).first()).toBeVisible({ timeout: 30_000 });
  await expect(failed, (await failed.allTextContents()).join(" / ")).toHaveCount(0);
  await expect(round.locator("[data-round-usage]:not([data-round-usage-live])")).toBeVisible({ timeout: 15_000 });

  // AI 收到的工具返回：普通的工具错误，那一句点到第 3 章。
  expect(provider.seen.length).toBe(2);
  const [returned] = provider.seen[1].toolResults;
  expect(returned.toolCallId).toBe("call_locked_rename");
  const result = JSON.parse(returned.content) as { error?: string; message?: string };
  expect(result.error).toBe("invalid_target");
  expect(result.message).toBe("『第3章「青绫纸」』已经由作者锁定（定版），只能读，不能改；别再对它提议。");

  // 书没变、一条提议都没记。
  const after = ((await api(world, "GET", "/work")) as { chapters: ChapterRow[] }).chapters.find((one) => one.id === "c3");
  expect(after).toEqual(before);
  expect(await api(world, "GET", "/change-items")).toEqual([]);
  await expect(sidebar(page).getByRole("button", { name: "应用", exact: true })).toHaveCount(0);
});
