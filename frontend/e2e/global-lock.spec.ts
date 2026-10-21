import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";

/**
 * 全局锁定（只读模式）（作者 10-21 20:55：「只审不改干脆叫全局锁定（只读模式）吧……只不过全局锁定不会更改现在的锁定条目」；单子
 * order-be-review-only-mode 末尾那一节）：整本书、所有对话一个开关，存在书里。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`），不拦网络（README 第 1 条）。模型是本机的假服务商（`lib/fakeChatProvider.ts`）：uvicorn 往外那
 * 一跳真敲到它，它记下每一次请求交给模型的工具名（`seen[].tools`）。问的是模型手上真有什么。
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

const GLOBAL_TITLE = "全局锁定中，关掉才能应用";

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');
const toggle = (page: Page): Locator => page.getByRole("button", { name: "全局锁定", exact: true }).filter({ visible: true }).first();
const capsule = (page: Page): Locator => page.getByRole("group", { name: "live mode 导航" });

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

type WorkRow = { locks: { kind: string; id: string; versionKey: string | null }[]; chapters: { id: string; text: string }[] };
const work = async (world: World) => (await api(world, "GET", "/work")) as WorkRow;
const chapterText = async (world: World, id: string) => (await work(world)).chapters.find((one) => one.id === id)?.text ?? "";
const globalLockOf = async (world: World) => ((await api(world, "GET", "/global-lock")) as { on: boolean }).on;

async function useFakeModel(world: World, provider: FakeChatProvider) {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
}

async function openChapter3(page: Page) {
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "对这一章说点什么" })).toBeVisible();
}

/** 点那颗开关，等它写进书里（`PUT /global-lock` 落定：后端那一格和屏幕上一样）。 */
async function switchGlobalLock(page: Page, world: World, on: boolean) {
  await toggle(page).click();
  await expect(toggle(page)).toHaveAttribute("aria-pressed", on ? "true" : "false");
  await expect.poll(() => globalLockOf(world), { timeout: 10_000 }).toBe(on);
}

/** 发一句，等这一轮收尾；交回这一轮交给模型的工具名（带工具的那一次请求——读章顺手写摘要那种不带工具的不算）。 */
async function send(page: Page, provider: FakeChatProvider, words: string): Promise<string[]> {
  const before = provider.seen.length;
  const roundsBefore = await rounds(page).count();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(words);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const round = rounds(page).nth(roundsBefore);
  await expect(round.getByText("收到（model-a）。", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(round.locator("[data-round-usage]:not([data-round-usage-live])")).toBeVisible({ timeout: 15_000 });
  const asked = provider.seen.slice(before).filter((one) => one.tools.length > 0);
  expect(asked.length, "这一轮没有一次带工具的请求").toBeGreaterThan(0);
  return asked[0].tools;
}

const WRITERS = /^(propose_|decide_proposals$)/;

test("开全局锁定发一轮：模型手上没有 propose_* 和 decide_proposals，读的都在；换一条对话还开着；刷新还开着；关掉再发，写的回来", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(150_000);
  await useFakeModel(world, provider);
  await page.goto("/");
  await openChapter3(page);
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
  await expect(toggle(page)).toHaveAttribute("title", "开着时 AI 只读、只给意见，不改这本书；你自己照样能改");
  await switchGlobalLock(page, world, true);
  await expect(toggle(page)).toHaveAttribute("data-global-lock", "on");
  await expect(toggle(page).locator('[data-icon="lock"]')).toBeVisible();

  const locked = await send(page, provider, "帮我看看这一章哪里写得不好");
  expect(locked.filter((name) => WRITERS.test(name))).toEqual([]);
  for (const reader of ["read_chapter", "search_manuscript", "read_card", "list_chapters"]) expect(locked).toContain(reader);

  // 换一条对话：整本书一个开关，还开着。
  await sidebar(page).getByRole("button", { name: "＋ 新对话" }).click();
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");
  // 刷新：存在书里，还开着。
  await page.reload();
  await openChapter3(page);
  await expect(toggle(page)).toHaveAttribute("aria-pressed", "true");

  await switchGlobalLock(page, world, false);
  const open = await send(page, provider, "那就照你说的改一改");
  expect(open).toContain("propose_text_change");
  expect(open).toContain("decide_proposals");
  expect(open.length).toBeGreaterThan(locked.length);
});

/** 第 3 章先进库两条正文提议（同 `live-apply-loading.spec.ts`，不经过模型），从历史目录进这段对话，卡流过来、还待处理。 */
async function withProposals(page: Page, world: World) {
  await proposeTextRounds(world, {
    threadId: "e2e-global-lock",
    chapterId: "c3",
    rounds: [[{ exact: "雨落到第三更才停", text: "雨下到三更才歇" }], [{ exact: "南市方向有火光", text: "南边坊里有火光" }]],
  });
  await page.goto("/");
  await openChapter3(page);
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(page.getByText("待处理 2 条", { exact: true })).toBeVisible({ timeout: 30_000 });
}

const firstCard = (page: Page): Locator =>
  sidebar(page).locator('article[data-round-index="0"] [data-proposed-item-id] li[data-fold-block]').first();

test("已有提议：开全局锁定「应用」灰、悬停那句、放弃照常；锁一章照常锁上、库里只有那一把；关掉之后那一章的锁还在，提议能应用", async ({ page, world }) => {
  test.setTimeout(150_000);
  await withProposals(page, world);
  const apply = firstCard(page).getByRole("button", { name: "应用", exact: true });
  await expect(apply).toBeEnabled({ timeout: 15_000 });
  const before = await chapterText(world, "c3");

  await switchGlobalLock(page, world, true);
  await expect(apply).toBeDisabled();
  await expect(apply).toHaveAttribute("title", GLOBAL_TITLE);
  await expect(firstCard(page).locator("[data-card-locked]")).toHaveAttribute("title", GLOBAL_TITLE);
  await expect(firstCard(page).getByRole("button", { name: "放弃", exact: true })).toBeEnabled();
  // 全局锁定不动各条锁：库里一把都没有。
  expect((await work(world)).locks).toEqual([]);

  // 开着时照常点某一章的锁：照常锁上（只这一把）。
  const chapterLock = page.locator('[data-lock-target="chapter:c2"]');
  await chapterLock.click();
  await expect(chapterLock).toHaveAttribute("data-lock", "own", { timeout: 10_000 });
  await expect.poll(async () => (await work(world)).locks).toEqual([{ kind: "chapter", id: "c2", versionKey: null }]);
  expect(await chapterText(world, "c3")).toBe(before);

  await switchGlobalLock(page, world, false);
  await expect(chapterLock).toHaveAttribute("data-lock", "own");
  expect((await work(world)).locks).toEqual([{ kind: "chapter", id: "c2", versionKey: null }]);
  await expect(apply).toBeEnabled();
  await expect(firstCard(page).locator("[data-card-locked]")).toHaveCount(0);
  await apply.click();
  await expect(firstCard(page)).toContainText("已采纳", { timeout: 15_000 });
  await expect.poll(() => chapterText(world, "c3"), { timeout: 15_000 }).toContain("雨下到三更才歇");
});

test("live 胶囊上：开全局锁定「应用」「一次同意到这一条」都灰、悬停那句；书没动", async ({ page, world }) => {
  test.setTimeout(150_000);
  await withProposals(page, world);
  const before = await chapterText(world, "c3");
  await switchGlobalLock(page, world, true);
  await page.getByRole("button", { name: "进入 live mode" }).click();
  await expect(capsule(page).locator("[data-live-count]")).toHaveText("1/2");
  const apply = capsule(page).getByRole("button", { name: "应用", exact: true });
  await expect(apply).toBeDisabled({ timeout: 15_000 });
  await expect(apply).toHaveAttribute("title", GLOBAL_TITLE);
  const checkAll = capsule(page).getByRole("button", { name: "一次同意到这一条", exact: true });
  await expect(checkAll).toBeDisabled();
  await expect(checkAll).toHaveAttribute("title", GLOBAL_TITLE);
  await expect(capsule(page).getByRole("button", { name: "放弃", exact: true })).toBeEnabled();
  expect(await chapterText(world, "c3")).toBe(before);
});
