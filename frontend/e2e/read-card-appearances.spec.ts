import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 「过程」里查出场那一步说得出一共几处（单子 order-fe-small-leftovers 第 3 条，接单 3 · AI 工具上限）：后端 `read_card(include=["appearances"])` 最多列 30 处、
 * 回包带一共几处（`total`）、`truncated`；截了，那一步先说「出场共 N 处，列了前 30 处」。
 *
 * ~~前端读顶层的 `hits`~~：真回包里出场套在 `appearances` 底下（T7 R3 合成 `read_card` 起），「过程」里一处都画不出来——vitest 喂的是合并之前的老形状，一直是绿的。
 * 所以这一条走真的那一趟：产品原样的后端（`startSampleWorld`）在样书上真的跑 `read_card`，模型那一侧由本机的假服务商（`lib/fakeChatProvider.ts`）调它；
 * 期望的数**照后端交给模型的那一份回包**（`seen[].toolResults`），不在这里另算。截图在仓库根的 `.tmp/read-card-appearances/`。
 */

const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp/read-card-appearances");
const MODELS = ["model-a"];
const CALL_ID = "call_read_card_appearances";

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
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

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

type Book = { concepts: { id: string; title: string }[]; chapters: { id: string; text: string }[] };

test("查出场截了：「过程」里那一步先说一共几处、列了前几处，数照后端真的那一份回包", async ({ page, world, provider }) => {
  const book = (await api(world, "GET", "/work")) as Book;
  const card = book.concepts.find((one) => one.title.trim() !== "");
  expect(card, "样书里没有设定卡").toBeDefined();
  const chapter = book.chapters.find((one) => one.id === "c1");
  expect(chapter, "样书里没有第 1 章").toBeDefined();
  const { id, title } = card as { id: string; title: string };
  // 这张卡的名字在第 1 章里再写 40 次：一共一定超过 30 处，后端截。
  const more = Array.from({ length: 40 }, (_, at) => `第${at + 1}回，${title}到了。`).join("");
  await api(world, "PUT", "/chapters/c1/text", { text: `${(chapter as { text: string }).text}\n\n${more}` });

  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  provider.parallelTools([{ id: CALL_ID, name: "read_card", args: { id, at: "now", include: ["appearances"] } }], 1);
  provider.say("看过出场了。");

  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(`看看${title}出场几次`);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const round = rounds(page).first();
  await expect(round.getByText("看过出场了。", { exact: true })).toBeVisible({ timeout: 30_000 });

  // 后端交给模型的那一份回包：期望的数从这里取。
  const returned = provider.seen.flatMap((one) => one.toolResults).find((one) => one.toolCallId === CALL_ID);
  expect(returned, "假服务商没收到 read_card 的结果").toBeDefined();
  const content = (returned as { content: string }).content;
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error(`后端交给模型的那一份不是 JSON：${content.slice(0, 600)}`);
  }
  const result = parsed as { appearances?: { total?: number; truncated?: boolean; hits?: unknown[] } };
  const appearances = result.appearances;
  expect(appearances, `回包里没有 appearances：${content.slice(0, 300)}`).toBeDefined();
  const total = appearances?.total ?? -1;
  const listed = appearances?.hits?.length ?? -1;
  expect(total).toBeGreaterThan(30);
  expect(appearances?.truncated).toBe(true);
  expect(listed).toBe(30);

  await round.getByRole("tab", { name: /^过程/ }).click();
  const step = round.locator(`[data-step="${CALL_ID}"]`);
  await expect(step).toContainText(`读取设定卡 · ${title}`);
  const preview = step.locator("[data-step-preview]").first();
  await expect(preview).toBeVisible();
  // 第一行就是那一句（收着的时候也露在外面）。
  await expect.poll(async () => (await preview.innerText()).split("\n")[0]).toBe(`出场共 ${total} 处，列了前 ${listed} 处`);
  await expect(preview).toContainText(`${title}到了。`);

  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await step.scrollIntoViewIfNeeded();
  await sidebar(page).screenshot({ path: resolve(SHOTS, "1-process-step-total.png"), animations: "disabled" });
});
