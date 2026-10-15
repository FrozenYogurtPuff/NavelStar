import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 每一轮的气泡标出用的模型，底下一行 ↑ ↓ token、缓存、耗时、TPS（作者 2026-10-15：「在 ai 对话每一轮的回复气泡中，右上侧标注使用的模型。
 * 气泡最下侧显示使用的↑ ↓ token 数量、缓存、耗时、TPS等信息。」）。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`），不拦网络（README 第 1 条）。服务商是这条用例自己起的本机 OpenAI 兼容服务
 * （`lib/fakeChatProvider.ts`）：回包里的模型名（`serve`）、收尾那一块的用量（`usage`）、吐字的节奏（`pace`）都由它给，对话走的是真的
 * `EffortRetryModel`。这一档选的是 model-a，回包说的是 served-x。
 *
 * - 本次会话里刚回完的那一轮：前端按发出去时的 runId 去要（`GET …/runs/{runId}/meta`），右上角、底下那一行出来；
 * - 刷新、从目录点回来：库里读回来的那一路，照旧；
 * - 中转不回用量：只剩耗时，不写 0；老记录（删掉那一轮的两行记录）不画；作者停掉的那一轮照样有耗时。
 */

const MODELS = ["model-a"];
const USAGE = { prompt_tokens: 12_345, completion_tokens: 80, total_tokens: 12_425, prompt_tokens_details: { cached_tokens: 10_000 } };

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
const cells = (round: Locator) =>
  round.locator("[data-round-usage] [data-usage-cell]").evaluateAll((nodes) => nodes.map((node) => node.textContent ?? ""));

async function api(world: World, method: string, route: string, body: unknown): Promise<void> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
}

/** 一档指着这个服务商，这本书用 model-a、mid；回包说的模型名是 served-x。进创作页第 3 章。 */
async function open(page: Page, world: World, provider: FakeChatProvider): Promise<void> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  provider.serve("served-x");
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
}

async function send(page: Page, text: string): Promise<void> {
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
}

/** 刷新、从目录点回这一条对话（库里读回来的那一路）。 */
async function reopen(page: Page, first: string): Promise<void> {
  await page.reload();
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await sidebar(page).getByRole("button", { name: new RegExp(first) }).first().click();
  await expect(rounds(page).first()).toBeVisible({ timeout: 30_000 });
}

/** `collab.sqlite3` 里这一轮记下的用量（`round_usage`），按存的先后。 */
function recorded(world: World): { input: number | null; output: number | null; read: number | null; elapsed: number; first: number | null }[] {
  const db = new DatabaseSync(join(world.packagePath, "collab.sqlite3"), { readOnly: true, timeout: 5000 });
  try {
    return db
      .prepare(
        "SELECT u.input_tokens AS input, u.output_tokens AS output, u.cache_read_tokens AS read, u.elapsed_ms AS elapsed, " +
          "u.first_token_ms AS first FROM round_usage u JOIN round r ON r.id = u.round_id ORDER BY r.created_at, r.rowid",
      )
      .all() as { input: number | null; output: number | null; read: number | null; elapsed: number; first: number | null }[];
  } finally {
    db.close();
  }
}

/** 底下那一行的格子读成数：「4.2 s」→ 4.2，「75 tok/s」→ 75。 */
const numberIn = (text: string) => Number(/[\d.]+/.exec(text)?.[0] ?? "NaN");

test("桩回一轮：右上角「选的 model-a · 实际 served-x」，底下 ↑ ↓ 缓存 耗时 TPS 和桩给的对得上（TPS 按首字到结束算）；刷新之后照旧", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(90_000);
  provider.usage(USAGE);
  // 吐第一块之前停 1.5 秒、头一句到说完停 1 秒：总耗时 ≥ 2.5 秒，出字那一段 ≥ 1 秒——80 个 token，TPS 至多 80；÷ 总耗时就落到 32 以下。
  provider.pace(1_500, 1_000);
  await open(page, world, provider);
  await send(page, "说一句看看");
  await expect(page.getByText("收到（served-x）。")).toBeVisible({ timeout: 30_000 });

  const round = rounds(page).first();
  await expect(round.locator("[data-round-model]")).toHaveText("选的 model-a · 实际 served-x", { timeout: 15_000 });
  await expect.poll(() => cells(round), { timeout: 15_000 }).toHaveLength(5);
  const [input, output, cache, elapsed, tps] = await cells(round);
  expect([input, output, cache]).toEqual(["↑ 12.3k", "↓ 80", "缓存 读 10.0k"]);
  expect(numberIn(elapsed)).toBeGreaterThanOrEqual(2.5);
  // 库里那一轮：token 照桩给的，首字至少 1.5 秒、总耗时至少 2.5 秒。
  const [saved] = recorded(world);
  expect([saved.input, saved.output, saved.read]).toEqual([12_345, 80, 10_000]);
  expect(saved.first).toBeGreaterThanOrEqual(1_500);
  expect(saved.elapsed).toBeGreaterThanOrEqual(2_500);
  // TPS = 输出 ÷ 从首字到结束（库里记的那两个时刻；后端一位小数，前端 10 以上取整）。变异点：TPS ÷ 总耗时——首字至少占了总耗时的
  // 1.5 / 2.5，÷ 总耗时至少差 2.5 倍，对不上这一句。~~40 < TPS ≤ 80~~：上界按「出字那一段至少是桩停的那 1 秒」定，可后端记首字是收到、
  // 处理完那一块之后，满负载下记得比桩晚，量出来的那一段比 1 秒短（10-15 门槛在 E 单上红过一次：81）。照库里的数算，不靠桩的节拍。
  const speaking = saved.elapsed - (saved.first ?? Number.NaN);
  const expectedTps = Math.round((80 / (speaking / 1000)) * 10) / 10;
  expect(numberIn(tps)).toBe(expectedTps < 9.95 ? expectedTps : Math.round(expectedTps));

  // 刷新、从目录点回来：库里读回来的那一轮，照旧。
  const before = await cells(round);
  await reopen(page, "说一句看看");
  const stored = rounds(page).first();
  await expect(stored.locator("[data-round-model]")).toHaveText("选的 model-a · 实际 served-x");
  await expect.poll(() => cells(stored)).toEqual(before);
});

test("中转不回用量：底下那一行只剩耗时，↑ ↓ 缓存 TPS 都不画（不写 0）", async ({ page, world, provider }) => {
  test.setTimeout(90_000);
  provider.usage(null);
  await open(page, world, provider);
  await send(page, "说一句看看");
  await expect(page.getByText("收到（served-x）。")).toBeVisible({ timeout: 30_000 });
  const round = rounds(page).first();
  await expect(round.locator("[data-round-model]")).toHaveText("选的 model-a · 实际 served-x", { timeout: 15_000 });
  await expect.poll(() => cells(round), { timeout: 15_000 }).toHaveLength(1);
  expect((await cells(round))[0]).toMatch(/^\d+(\.\d)? s$/);
  // 变异点：不知道写成 0，这里多出「↑ 0」「↓ 0」。
  await expect(round.locator('[data-usage-cell="input"]')).toHaveCount(0);
  const [saved] = recorded(world);
  expect([saved.input, saved.output, saved.read]).toEqual([null, null, null]);
});

test("老记录（这两样记下来之前存的那一轮）：刷新之后右上角、底下那一行都不画，不报错", async ({ page, world, provider }) => {
  test.setTimeout(90_000);
  provider.usage(USAGE);
  await open(page, world, provider);
  await send(page, "说一句看看");
  await expect(page.getByText("收到（served-x）。")).toBeVisible({ timeout: 30_000 });
  await expect(rounds(page).first().locator("[data-round-usage]")).toBeVisible({ timeout: 15_000 });
  // 把这一轮做成「老记录」：删掉那两行（这条用例自己的临时作品包），就是这一单之前存下的轮次的样子。
  const db = new DatabaseSync(join(world.packagePath, "collab.sqlite3"), { timeout: 5000 });
  try {
    db.exec("DELETE FROM round_usage; DELETE FROM round_model;");
  } finally {
    db.close();
  }
  await reopen(page, "说一句看看");
  const stored = rounds(page).first();
  await expect(stored.getByText("收到（served-x）。")).toBeVisible();
  await expect(stored.locator("[data-round-model]")).toHaveCount(0);
  await expect(stored.locator("[data-round-usage]")).toHaveCount(0);
});

test("作者停掉的那一轮：「已停止」底下照样有那一行（停下那一刻的耗时）", async ({ page, world, provider }) => {
  test.setTimeout(90_000);
  provider.usage(USAGE);
  provider.hold();
  await open(page, world, provider);
  await send(page, "说一句看看");
  await expect(page.getByText("收到（served-x）")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "停止回复", exact: true }).click();
  const round = rounds(page).first();
  await expect(round.locator("[data-round-stopped]")).toHaveText("已停止");
  // 用量在最后一块，停掉时没到：token 不知道，只剩耗时；右上角照样是回包里说的那个（头一块就带着模型名）。
  await expect.poll(() => cells(round), { timeout: 15_000 }).toHaveLength(1);
  expect((await cells(round))[0]).toMatch(/^\d+(\.\d)? s$/);
  await expect(round.locator("[data-round-model]")).toHaveText("选的 model-a · 实际 served-x");
  provider.release();
});
