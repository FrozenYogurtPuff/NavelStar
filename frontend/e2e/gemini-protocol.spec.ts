import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeGeminiProvider, type FakeGeminiProvider } from "./lib/fakeGeminiProvider";
import { openSettingsCategory, railItem } from "./lib/nav";
import { readSettingsFile } from "./lib/settingsFile";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 第三种协议 Gemini（作者 11-24「就是现在有openai的，anthropic的，现在再加一个gemini的」，单 order-gemini-protocol）：
 * 真浏览器、真后端、本机假 Gemini 服务（`lib/fakeGeminiProvider.ts`），不拦网络、不连真服务、只用假 key。
 *
 * 走完作者会做的整条路：
 * 1. 设置 → 模型 → 新建档案 → 选 Gemini（空态示例是 `https://api.example.com`，不是官方域名）→ 填假服务地址与假 key →
 *    「获取模型列表」（过滤掉嵌入模型，key 只放 `x-goog-api-key` 头、不在网址里）→ 勾模型 → 保存 → 落盘 `protocol: "gemini"`、
 *    列表挂四角星小标（`data-mark="gemini"`）→ 截图 1（1440×900）；
 * 2. 正文第 3 章「青绫纸」→ 底栏选刚配好的 Gemini 模型 → 协作发一句 → 假 Gemini 流式调一次 `propose_card` → 后端执行后把
 *    `functionResponse` 送回假 Gemini → 假 Gemini 流式回思考 + 回答 + `usageMetadata` → 侧栏出来提议卡、底下一行 ↑ ↓ 缓存有数、
 *    假服务收到了思考档位与工具结果、协作库与请求记录里一个字都没有假 key → 截图 2（1440×900）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/gemini-protocol");
const MODELS = ["gemini-2.5-flash", "gemini-2.5-pro"];
const FAKE_KEY = "AIza-e2e-gemini-fake-secret-7731";
const REPLY_TEXT = "已为你起草将「青绫纸」改名为「青绫信」的提议卡。";

const test = base.extend<{ world: World; provider: FakeGeminiProvider }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
    try {
      await use(world);
    } finally {
      await world.dispose();
    }
  },
  provider: async ({}, use) => {
    const provider = await startFakeGeminiProvider(MODELS);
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
const usageCells = (round: Locator) =>
  round
    .locator("[data-round-usage]:not([data-round-usage-live]) [data-usage-cell]")
    .evaluateAll((nodes) => nodes.map((node) => node.textContent ?? ""));

async function shoot(page: Page, name: string): Promise<void> {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(5, 5);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("Gemini 协议：设置页选 Gemini 并拉模型列表保存 → 协作发一句调工具出提议卡且用量行有数、假 key 不落请求记录", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(120_000);

  provider.toolCall({
    id: "call-gemini-card-1",
    name: "propose_card",
    args: {
      action: "rename",
      id: "k3",
      title: "青绫信",
      rationale: "照作者要求把「青绫纸」改名为「青绫信」",
    },
  });
  provider.thought("先核对青绫纸设定卡，再提议改名。");
  provider.say(REPLY_TEXT);
  provider.usage({
    promptTokenCount: 1200,
    candidatesTokenCount: 60,
    thoughtsTokenCount: 20,
    cachedContentTokenCount: 800,
    totalTokenCount: 1280,
  });

  // —— 1. 设置页：新建档案、选 Gemini、拉模型列表、勾模型保存 ——
  await page.goto("/");
  const settings = await openSettingsCategory(page, "模型");

  await settings.getByRole("button", { name: /新建档案/ }).click();
  const baseUrlInput = settings.getByLabel("Base URL", { exact: true });
  await expect(baseUrlInput).toBeEnabled();

  const group = settings.getByRole("radiogroup", { name: "协议" });
  await group.locator("label").filter({ hasText: "Gemini" }).click();
  await expect(group.getByRole("radio", { name: "Gemini", exact: true })).toBeChecked();
  // 作者 10-05 规矩：空态示例不写厂商官方域名，同 Anthropic 写 https://api.example.com。
  await expect(baseUrlInput).toHaveAttribute("placeholder", "https://api.example.com");

  await baseUrlInput.fill(provider.baseUrl);
  await settings.getByLabel("API key", { exact: true }).fill(FAKE_KEY);
  await settings.getByRole("button", { name: "获取模型列表", exact: true }).click();

  const flashCheckbox = settings.getByRole("checkbox", { name: "gemini-2.5-flash", exact: true });
  await expect(flashCheckbox).toBeVisible({ timeout: 15_000 });
  await expect(settings.getByRole("checkbox", { name: "gemini-2.5-pro", exact: true })).toBeVisible();
  // 非 generateContent 的嵌入模型不列出来。
  await expect(settings.getByRole("checkbox", { name: "text-embedding-004", exact: true })).toHaveCount(0);

  expect(provider.modelListRequests).toHaveLength(1);
  expect(provider.modelListRequests[0].url).toMatch(/^\/v1beta\/models\b/);
  expect(provider.modelListRequests[0].apiKeyHeader).toBe(FAKE_KEY);
  expect(provider.modelListRequests[0].hasKeyQuery).toBe(false);

  await flashCheckbox.check();
  const savedPut = page.waitForResponse(
    (response) => response.request().method() === "PUT" && response.url().endsWith("/settings/provider"),
  );
  await settings.getByRole("button", { name: "保存", exact: true }).click();
  expect((await savedPut).ok()).toBe(true);
  await expect(settings.getByText("已保存。")).toBeVisible();
  await expect(settings.getByRole("button", { name: "编辑档案", exact: true })).toBeVisible();

  // 列表上挂四角星小标，磁盘落 `protocol: "gemini"`。
  const newRow = settings.getByRole("listitem").filter({ has: page.getByRole("radio", { name: "新档案", exact: true }) });
  await expect(newRow.locator('svg[data-mark="gemini"]')).toBeVisible();
  const stored = readSettingsFile(world) as { profiles?: { id: string; protocol?: string; enabledModels: string[] }[] } | null;
  const geminiProfile = (stored?.profiles ?? []).find((one) => one.protocol === "gemini");
  expect(geminiProfile).toBeDefined();
  expect(geminiProfile?.enabledModels).toContain("gemini-2.5-flash");

  await shoot(page, "1-settings-gemini.png");

  // —— 2. 正文页：底栏选这个 Gemini 模型 → 发一句 → 调工具出提议卡 → 用量行有数 ——
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();

  const picker = sidebar(page).getByLabel("这本书用哪个模型", { exact: true });
  const qualified = `${geminiProfile!.id}:gemini-2.5-flash`;
  const agentSaved = page.waitForResponse(
    (response) => response.request().method() === "PUT" && response.url().endsWith("/settings/agent"),
  );
  await picker.selectOption(qualified);
  expect((await agentSaved).ok()).toBe(true);

  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("帮我把青绫纸改名为青绫信");
  await page.getByRole("button", { name: "发送", exact: true }).click();

  await expect(sidebar(page).getByText(REPLY_TEXT)).toBeVisible({ timeout: 30_000 });

  // 提议卡出现：旧名「青绫纸」→ 新名「青绫信」。
  const card = sidebar(page).locator('li[data-card-kind="card.fields"]').first();
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expect(card).toContainText("青绫纸");
  await expect(card).toContainText("青绫信");

  // 用量行有数：2 次请求（调工具 + 回答），每次 prompt 1200 / output 60+20=80 / cache 800 → 合计 2.4k / 160 / 1.6k。
  const round = rounds(page).first();
  await expect.poll(async () => (await usageCells(round)).length, { timeout: 15_000 }).toBeGreaterThanOrEqual(4);
  const shownCells = await usageCells(round);
  expect(shownCells.slice(0, 3)).toEqual(["↑ 2.4k", "↓ 160", "缓存 读 1.6k"]);

  // 假 Gemini 侧核对：2 次请求都走 v1beta、key 只在头里不在网址、传了思考档位、第二次带回了 propose_card 的工具结果。
  expect(provider.seen).toHaveLength(2);
  for (const call of provider.seen) {
    expect(call.url).toMatch(/^\/v1beta\/models\/gemini-2\.5-flash:streamGenerateContent\b/);
    expect(call.apiKeyHeader).toBe(FAKE_KEY);
    expect(call.hasKeyQuery).toBe(false);
    expect(call.thinkingConfig).not.toBeNull();
  }
  expect(provider.seen[0].tools).toContain("propose_card");
  expect(provider.seen[1].functionResponses.some((item) => item.name === "propose_card")).toBe(true);

  // 协作库和请求记录里绝不能出现假 key。
  const db = new DatabaseSync(join(world.packagePath, "collab.sqlite3"), { readOnly: true, timeout: 5000 });
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as { name: string }[];
    for (const { name } of tables) {
      const rows = db.prepare(`SELECT * FROM "${name}"`).all();
      expect(JSON.stringify(rows)).not.toContain(FAKE_KEY);
    }
  } finally {
    db.close();
  }

  await shoot(page, "2-collab-gemini-proposal.png");
});
