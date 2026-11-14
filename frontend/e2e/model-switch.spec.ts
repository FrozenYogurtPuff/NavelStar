import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test as base, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { readSettingsFile } from "./lib/settingsFile";
import { startSlowSettingsWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 对话中切换模型，这一轮用的就是屏幕上选着的那一个（作者 2026-10-15：「严格排查bug：现在对话过程中应当允许切换模型！目前偶现切换模型
 * 不生效，或看似生效实则还在用之前模型的情况，务必严格排查。」）。
 *
 * 修之前：选择器是先改屏幕、再排队 `PUT /settings/agent`；这一轮请求不带模型，后端现读设置。写盘慢一点（作者的设置在外置盘上），这一轮
 * 先到，后端读到的是上一个——屏幕上 model-b，服务商收到 model-a（真浏览器复现的原始记录在 be-model-switch 报告里）。现在这一轮请求带着
 * 发出去那一刻选择器上的那一个（`forwardedProps.agentChoice`），后端照它用。
 *
 * 世界是 `startSlowSettingsWorld`：产品原样，只是 `PUT /settings/agent` 晚 1.5 秒才落地（`backend/e2e_fixture.py` 的 `slow-settings-server`）。
 * 浏览器那一路一条不拦——没有 `page.route`。服务商是这条用例自己起的本机 HTTP 服务（`lib/fakeChatProvider.ts`），记下每一次对话请求里的
 * `model` 和 `reasoning_effort`：「真用的」问它。这一轮记下的（`collab.sqlite3` 的 `round_model`）也对一遍。
 */

const MODELS = ["model-a", "model-b", "model-c"];

const test = base.extend<{ world: World; provider: FakeChatProvider }>({
  world: async ({}, use) => {
    const world = await startSlowSettingsWorld();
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

async function api(world: World, method: string, route: string, body: unknown): Promise<void> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
}

const picker = (page: Page) => page.getByRole("combobox", { name: "这本书用哪个模型", exact: true });
const effort = (page: Page) => page.getByRole("button", { name: /^思考深度：/ });

/** 一档指着这个服务商（三个模型都启用），这本书存着的是 model-a、mid；进创作页（第 3 章那条对话）。 */
async function open(page: Page, world: World, provider: FakeChatProvider): Promise<void> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  await page.goto("/");
  await railItem(page, "正文").click();
  await expect(picker(page)).toHaveValue("p1:model-a");
  await expect(effort(page)).toHaveAccessibleName("思考深度：mid");
}

/** 发一句，等这一轮答完（服务商答「收到（它收到的那个模型名）。」）。 */
async function send(page: Page, text: string, answered: number): Promise<void> {
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(text);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByText(/^收到（model-[abc]）。$/)).toHaveCount(answered, { timeout: 30_000 });
}

/** 设置文件里这本书存着的那一个（磁盘说的）。 */
const stored = (world: World) => {
  const agent = (readSettingsFile(world)?.agent ?? null) as { model?: unknown; reasoningEffort?: unknown } | null;
  return agent === null ? null : { model: agent.model, reasoningEffort: agent.reasoningEffort };
};

/**
 * `collab.sqlite3` 里每一轮记下的「真用的」（`round_model`），按存的先后。这一轮流完之后才存（`on_complete`），屏幕上答话出来时可能还没落库：
 * 用的地方一律 `expect.poll`。
 */
function recorded(world: World): { source: string; model: string; effort: string; sent: string[]; responded: string[] }[] {
  const db = new DatabaseSync(join(world.packagePath, "collab.sqlite3"), { readOnly: true, timeout: 5000 });
  try {
    const rows = db
      .prepare(
        "SELECT m.source, m.model, m.reasoning_effort AS effort, m.sent_efforts_json AS sent, m.responded_json AS responded " +
          "FROM round_model m JOIN round r ON r.id = m.round_id ORDER BY r.created_at, r.rowid",
      )
      .all() as { source: string; model: string; effort: string; sent: string; responded: string }[];
    return rows.map((row) => ({ ...row, sent: JSON.parse(row.sent) as string[], responded: JSON.parse(row.responded) as string[] }));
  } finally {
    db.close();
  }
}

test("切模型马上发（设置还没写进去）：服务商收到的是新选的那个，这一轮记下的也是它；设置随后落地", async ({ page, world, provider }) => {
  await open(page, world, provider);
  await picker(page).selectOption({ label: "桩 · model-b" });
  // 写设置那一笔还在路上（晚 1.5 秒）：盘上还是 model-a。
  expect(stored(world)).toEqual({ model: "model-a", reasoningEffort: "medium" });
  await send(page, "换了模型马上说", 1);
  // 变异点：后端照旧只读设置（不认 `agentChoice`）/ 前端带的是共用那份快照里的旧值，这里是 model-a。
  expect(provider.seen.map((one) => [one.model, one.effort])).toEqual([["model-b", "medium"]]);
  await expect(picker(page)).toHaveValue("p1:model-b");
  await expect.poll(() => recorded(world)).toEqual([
    { source: "request", model: "model-b", effort: "medium", sent: ["medium"], responded: ["model-b"] },
  ]);
  await expect.poll(() => stored(world), { timeout: 10_000 }).toEqual({ model: "model-b", reasoningEffort: "medium" });
});

test("连着切两次再发：服务商收到的是最后选的那个", async ({ page, world, provider }) => {
  await open(page, world, provider);
  await picker(page).selectOption({ label: "桩 · model-b" });
  /*
    ~~选择器在写那一笔时是灰的（`AgentPicker` 的 `saving`）：等它能点了~~——CONTROL 10-15 放开：写着也按得动（这里就断这一句）。「能点了」
    从此不再等于「那一笔写进去了」，改成直接等盘上是 model-b，紧跟着再换——这一笔又在路上。
  */
  await expect(picker(page)).toBeEnabled();
  await expect.poll(() => stored(world)?.model, { timeout: 10_000 }).toBe("model-b");
  await picker(page).selectOption({ label: "桩 · model-c" });
  expect(stored(world)?.model).toBe("model-b");
  await send(page, "连换两次再说", 1);
  expect(provider.seen.map((one) => one.model)).toEqual(["model-c"]);
  await expect(picker(page)).toHaveValue("p1:model-c");
  await expect.poll(() => recorded(world).map((one) => one.model)).toEqual(["model-c"]);
});

test("切思考深度马上发：服务商收到的是新选的那一档", async ({ page, world, provider }) => {
  await open(page, world, provider);
  await effort(page).click();
  await page.getByRole("slider", { name: "思考深度", exact: true }).press("ArrowRight");
  await page.keyboard.press("Escape");
  await expect(effort(page)).toHaveAccessibleName("思考深度：high");
  expect(stored(world)?.reasoningEffort).toBe("medium");
  await send(page, "想久一点", 1);
  expect(provider.seen.map((one) => [one.model, one.effort])).toEqual([["model-a", "high"]]);
  await expect.poll(() => recorded(world)).toEqual([
    { source: "request", model: "model-a", effort: "high", sent: ["high"], responded: ["model-a"] },
  ]);
  await expect.poll(() => stored(world)?.reasoningEffort, { timeout: 10_000 }).toBe("high");
});
