import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 只读锁定（三个模式里的那一档，作者 10-26；单子 order-fe-ai-modes）：整本书、所有对话一个档，存在书里（`GET` / `PUT /ai-mode`）。从协作框左下角那个下拉换。
 * ~~全局锁定（只读模式）那颗开关~~（作者 10-21 20:55：「只审不改干脆叫全局锁定（只读模式）吧……只不过全局锁定不会更改现在的锁定条目」；单子
 * order-be-review-only-mode 末尾那一节；`GET` / `PUT /global-lock`，10-27 随下拉拿掉）。原来叫 `global-lock.spec.ts`。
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

const READONLY_TITLE = "只读锁定中，换到「允许修改」才能应用";

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');
const modeTrigger = (page: Page): Locator => page.getByRole("button", { name: /^AI 模式：/ }).filter({ visible: true }).first();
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
const aiModeOf = async (world: World) => ((await api(world, "GET", "/ai-mode")) as { mode: string }).mode;

async function useFakeModel(world: World, provider: FakeChatProvider) {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
}

async function openChapter3(page: Page) {
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "对这一章说点什么" })).toBeVisible();
}

/**
 * 从下拉换一档，等它写进书里（`PUT /ai-mode` 落定：后端那一格和屏幕上一样）。只读锁定点第一层那一项；「允许修改」直接点那一行的字（沿用上一次那一种，
 * 这本书一直是「正文需复核」）。
 */
async function switchMode(page: Page, world: World, mode: "readonly" | "review") {
  await modeTrigger(page).click();
  const menu = page.getByRole("menu", { name: "AI 模式" });
  if (mode === "readonly") await menu.locator('[data-mode-item="readonly"]').click();
  else await menu.locator('[data-mode-item="edit"]').getByText("允许修改", { exact: true }).click();
  await expect(menu).toHaveCount(0);
  await expect(modeTrigger(page)).toHaveAttribute("data-mode-trigger", mode);
  await expect.poll(() => aiModeOf(world), { timeout: 10_000 }).toBe(mode);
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

test("换到只读锁定发一轮：模型手上没有 propose_* 和 decide_proposals，读的都在；换一条对话还是只读锁定；刷新还是；换回允许修改再发，写的回来", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(150_000);
  await useFakeModel(world, provider);
  await page.goto("/");
  await openChapter3(page);
  // 没换过档的书是「允许修改·复核」。
  await expect(modeTrigger(page)).toHaveAttribute("data-mode-trigger", "review");
  await expect(modeTrigger(page)).toHaveText("允许修改·复核");
  await switchMode(page, world, "readonly");
  await expect(modeTrigger(page)).toHaveText("只读锁定");
  await expect(modeTrigger(page)).toHaveAttribute("title", "AI 只能阅读、讨论，不能发起修改");

  const locked = await send(page, provider, "帮我看看这一章哪里写得不好");
  expect(locked.filter((name) => WRITERS.test(name))).toEqual([]);
  for (const reader of ["read_chapter", "search_manuscript", "read_card", "list_chapters"]) expect(locked).toContain(reader);
  // 这一轮抬头上标着当时那一档（后端 meta 里的 `mode`）。
  await expect(rounds(page).first().locator('[data-round-mode="readonly"]')).toHaveText("只读锁定");

  // 换一条对话：整本书一个档，还是只读锁定。
  await sidebar(page).getByRole("button", { name: "＋ 新对话" }).click();
  await expect(modeTrigger(page)).toHaveAttribute("data-mode-trigger", "readonly");
  // 刷新：存在书里，还是只读锁定。
  await page.reload();
  await openChapter3(page);
  await expect(modeTrigger(page)).toHaveAttribute("data-mode-trigger", "readonly");

  await switchMode(page, world, "review");
  const open = await send(page, provider, "那就照你说的改一改");
  expect(open).toContain("propose_text_change");
  expect(open).toContain("decide_proposals");
  expect(open.length).toBeGreaterThan(locked.length);
});

/** 第 3 章先进库两条正文提议（同 `live-apply-loading.spec.ts`，不经过模型），从历史目录进这段对话，卡流过来、还待处理。 */
async function withProposals(page: Page, world: World) {
  await proposeTextRounds(world, {
    threadId: "e2e-readonly-mode",
    chapterId: "c3",
    rounds: [[{ exact: "雨落到第三更才停", text: "雨下到三更才歇" }], [{ exact: "南市方向有火光", text: "南边坊里有火光" }]],
  });
  await page.goto("/");
  await openChapter3(page);
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(page.locator("[data-proposal-pending]")).toHaveText("2 条待处理", { timeout: 30_000 });
}

const firstCard = (page: Page): Locator =>
  sidebar(page).locator('article[data-round-index="0"] [data-proposed-item-id] li[data-fold-block]').first();

test("已有提议：换到只读锁定「应用」灰、悬停那句、放弃照常；锁一章照常锁上、库里只有那一把；换回允许修改之后那一章的锁还在，提议能应用", async ({ page, world }) => {
  test.setTimeout(150_000);
  await withProposals(page, world);
  const apply = firstCard(page).getByRole("button", { name: "应用", exact: true });
  await expect(apply).toBeEnabled({ timeout: 15_000 });
  const before = await chapterText(world, "c3");

  await switchMode(page, world, "readonly");
  await expect(apply).toBeDisabled();
  await expect(apply).toHaveAttribute("title", READONLY_TITLE);
  await expect(firstCard(page).locator("[data-card-locked]")).toHaveAttribute("title", READONLY_TITLE);
  await expect(firstCard(page).getByRole("button", { name: "放弃", exact: true })).toBeEnabled();
  // 只读锁定不动各条锁：库里一把都没有。
  expect((await work(world)).locks).toEqual([]);

  // 只读锁定时照常点某一章的锁：照常锁上（只这一把）。
  const chapterLock = page.locator('[data-lock-target="chapter:c2"]');
  await chapterLock.click();
  await expect(chapterLock).toHaveAttribute("data-lock", "own", { timeout: 10_000 });
  await expect.poll(async () => (await work(world)).locks).toEqual([{ kind: "chapter", id: "c2", versionKey: null }]);
  expect(await chapterText(world, "c3")).toBe(before);

  await switchMode(page, world, "review");
  await expect(chapterLock).toHaveAttribute("data-lock", "own");
  expect((await work(world)).locks).toEqual([{ kind: "chapter", id: "c2", versionKey: null }]);
  await expect(apply).toBeEnabled();
  await expect(firstCard(page).locator("[data-card-locked]")).toHaveCount(0);
  await apply.click();
  await expect(firstCard(page)).toContainText("已采纳", { timeout: 15_000 });
  await expect.poll(() => chapterText(world, "c3"), { timeout: 15_000 }).toContain("雨下到三更才歇");
});

test("live 胶囊上：换到只读锁定「应用」「连同前面的一起同意」都灰、悬停那句；书没动", async ({ page, world }) => {
  test.setTimeout(150_000);
  await withProposals(page, world);
  const before = await chapterText(world, "c3");
  await switchMode(page, world, "readonly");
  await page.getByRole("button", { name: "进入 live mode" }).click();
  await expect(capsule(page).locator("[data-live-count]")).toHaveText("1/2");
  const apply = capsule(page).getByRole("button", { name: "应用", exact: true });
  await expect(apply).toBeDisabled({ timeout: 15_000 });
  await expect(apply).toHaveAttribute("title", READONLY_TITLE);
  const checkAll = capsule(page).getByRole("button", { name: "连同前面的一起同意", exact: true });
  await expect(checkAll).toBeDisabled();
  await expect(checkAll).toHaveAttribute("title", READONLY_TITLE);
  await expect(capsule(page).getByRole("button", { name: "放弃", exact: true })).toBeEnabled();
  expect(await chapterText(world, "c3")).toBe(before);
});
