import { expect, test as base, type Locator, type Page } from "@playwright/test";

import { startFakeChatProvider, type ChatSeen, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 写作守则的适用范围（作者 10-21 使用意见第 8 条：「可以加一个适用范围字段，然后定向注入」；CONTROL 10-22 定按作者发这一轮时在哪一页带）：
 * 守则页上给一条勾「正文」→ 刷新还在、在「正文」那一组；创作页发一轮，模型开场拿到它的全文；换到世界观页再发，只剩开头那一行。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`），模型是本机的假服务商（`lib/fakeChatProvider.ts`）：uvicorn 往外那一跳真敲到它，它记下每一次
 * 请求里 user 那几条的字（`seen[].userText`，开场清单就在里面）。问的是模型真拿到了什么。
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

const EVERYWHERE = "人物对话不加引号。";
const TEXT_ONLY = "正文里不写心理独白，用动作和对白把人物的心思带出来，一段不超过三百字。";
/** 只列一行时的开头：前 24 个字接「…」（同 `src/ruleScopes.ts` 的 `ruleHead`；这一句没有空白、没有辅助平面的字，按码点截就是它）。 */
const TEXT_ONLY_HEAD = `${Array.from(TEXT_ONLY).slice(0, 24).join("")}…`;

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

type WorkRules = { writingRules: { id: string; scope: string[] }[] };
const scopeOf = async (world: World, id: string) =>
  ((await api(world, "GET", "/work")) as WorkRules).writingRules.find((rule) => rule.id === id)?.scope;

async function useFakeModel(world: World, provider: FakeChatProvider) {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
}

async function openRules(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "作品菜单" }).click();
  await page.getByRole("button", { name: "项目设置" }).click();
  const settings = page.getByRole("dialog", { name: "项目设置" });
  await settings.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "写作守则" }).click();
  return settings;
}

/** 发一句，等这一轮收尾；交回这一轮那一次带工具的请求（对话那一次——读章顺手写摘要那种不带工具的不算）。 */
async function send(page: Page, provider: FakeChatProvider, words: string): Promise<ChatSeen> {
  const before = provider.seen.length;
  const roundsBefore = await rounds(page).count();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(words);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const round = rounds(page).nth(roundsBefore);
  await expect(round.getByText("收到（model-a）。", { exact: true })).toBeVisible({ timeout: 30_000 });
  const asked = provider.seen.slice(before).filter((one) => one.tools.length > 0);
  expect(asked.length, "这一轮没有一次带工具的请求").toBeGreaterThan(0);
  return asked[0];
}

test("守则勾上「正文」：刷新还在、在「正文」那一组；创作页发一轮开场里是全文，换到世界观页再发只剩开头", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  await useFakeModel(world, provider);
  await api(world, "POST", "/writing-rules", { id: "rule-all", text: EVERYWHERE });
  await api(world, "POST", "/writing-rules", { id: "rule-text", text: TEXT_ONLY });
  await page.goto("/");

  // ① 守则页上勾「正文」：当场存进书里。
  let settings = await openRules(page);
  const scopes = () => settings.locator('[data-rule-row="rule-text"]').getByRole("group", { name: /的适用范围$/ });
  await expect(scopes().getByRole("button", { name: "全部", exact: true })).toHaveAttribute("aria-pressed", "true");
  await scopes().getByRole("button", { name: "正文", exact: true }).click();
  await expect(scopes().getByRole("button", { name: "正文", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect.poll(() => scopeOf(world, "rule-text"), { timeout: 10_000 }).toEqual(["text"]);

  // ② 刷新还在，在「正文」那一组；没勾的那一条在「全部」那一组。
  await page.reload();
  settings = await openRules(page);
  await expect(scopes().getByRole("button", { name: "正文", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(settings.getByRole("region", { name: "写作守则 · 正文" }).locator('[data-rule-row="rule-text"]')).toBeVisible();
  await expect(settings.getByRole("region", { name: "写作守则 · 全部" }).locator('[data-rule-row="rule-all"]')).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);

  // ③ 创作页发一轮：开场里这一条是全文（标着只对正文），全部那一条照旧全文。
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const writing = await send(page, provider, "看看这一章");
  expect(writing.userText).toContain(`rule-text · （只对正文）${TEXT_ONLY}`);
  expect(writing.userText).toContain(`rule-all · ${EVERYWHERE}`);

  // ④ 换到世界观页再发：这一条只剩开头那一行，全文不在；全部那一条照旧全文。
  await page.getByRole("button", { name: "世界观", exact: true }).click();
  const world_ = await send(page, provider, "看看这些设定");
  expect(world_.userText).toContain(`rule-text · （只对正文，写到这一类内容时会附上全文）${TEXT_ONLY_HEAD}`);
  expect(world_.userText).not.toContain(TEXT_ONLY);
  expect(world_.userText).toContain(`rule-all · ${EVERYWHERE}`);
});
