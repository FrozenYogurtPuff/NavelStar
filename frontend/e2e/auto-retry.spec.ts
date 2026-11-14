import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 服务商临时出错时自动重试一次、并告诉作者上一次失败了（作者 11-11「自动重试一次即可。而且重试的话，上一次也提示」；单子
 * `orders/order-auto-retry-once.md`，合同 `contracts/auto-retry.json`）。真后端、样书、本机的假服务商（`lib/fakeChatProvider.ts` 的 `fail(how, times)`）：
 * - 第一次 503、第二次照常 → 那一轮里「请求失败（服务商暂时不可用），正在自动重试…」，这一轮照常说完，那一行变成小字「第一次请求失败（…），已自动重试」留着；
 *   对话那一次一共发了两次。
 * - 两次都 503 → 报错那一句前面带「已自动重试 1 次。」、有「重试」；一共两次，不再多。
 * 截图在仓库的 `.tmp/auto-retry/`：重试中、重试过、两次都失败。
 */

const MODELS = ["model-a"];
const RECEIVED = "收到（model-a）。";
const UNAVAILABLE = { status: 503, body: { error: { message: "upstream temporarily unavailable", type: "server_error" } } };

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
const SHOTS = resolve(HERE, "../../.tmp/auto-retry");

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');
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

async function openWrite(page: Page, world: World, provider: FakeChatProvider): Promise<void> {
  await api(world, "PUT", "/settings/provider", { profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("入司", { exact: true }).click();
  await expect(composer(page)).toBeVisible();
}

async function shoot(target: Locator, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await target.page().mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

const chatRequests = (provider: FakeChatProvider): number => provider.seen.filter((one) => one.tools.length > 0).length;

test("第一次 503、第二次照常：那一轮里「正在自动重试…」，说完以后变成小字「已自动重试」留着；一共发了两次", async ({ page, world, provider }) => {
  await openWrite(page, world, provider);
  provider.fail(UNAVAILABLE, 1);
  await composer(page).fill("把青绫抵司那一段收紧一点");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  // 后端等 2 秒再重发（合同 `times`）：这一段里那一行在。
  const retrying = rounds(page).first().locator('[data-auto-retry="retrying"]');
  await expect(retrying).toHaveText("请求失败（服务商暂时不可用），正在自动重试…");
  await shoot(sidebar(page), "1-retrying.png");

  await expect(rounds(page).first().getByText(RECEIVED, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "停止回复" })).toHaveCount(0);
  await expect(retrying).toHaveCount(0);
  await expect(rounds(page).first().locator('[data-auto-retry="done"]')).toHaveText("第一次请求失败（服务商暂时不可用），已自动重试");
  await expect(rounds(page).first().locator("[data-round-failure]")).toHaveCount(0);
  expect(chatRequests(provider)).toBe(2);
  await shoot(rounds(page).first(), "2-retried.png");
});

test("两次都 503：报错那一句前面带「已自动重试 1 次。」、有「重试」；一共两次，不再多", async ({ page, world, provider }) => {
  await openWrite(page, world, provider);
  provider.fail(UNAVAILABLE);
  await composer(page).fill("把青绫抵司那一段收紧一点");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const failure = rounds(page).first().locator("[data-round-failure]");
  await expect(failure).toContainText("已自动重试 1 次。服务暂时无法响应，请稍后重试。", { timeout: 30_000 });
  await expect(rounds(page).first().getByRole("button", { name: "重试", exact: true })).toBeVisible();
  // 「正在自动重试」那一行收了（失败那一句已经说了重试过）。
  await expect(rounds(page).first().locator('[data-auto-retry="retrying"]')).toHaveCount(0);
  await page.waitForTimeout(1500);
  expect(chatRequests(provider)).toBe(2);
  await shoot(rounds(page).first(), "3-both-failed.png");
  provider.fail(null);
});
