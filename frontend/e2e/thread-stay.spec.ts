import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";
import { pickOpenCopy, railItem, settingsArea, settingsPage } from "./lib/nav";

/**
 * 开着哪条对话就发进哪条，刷新 / 重开书后回到原来那一条（EXP-BATCH13 单 32，作者 11-10「派。刷新后，停在原来开着的那一条。」）。
 *
 * - 进哪条 = 眼下开着的那一条；只有「停在对话目录上发」「点了＋ 新对话」两种另起。~~跨章且离上一句超过超时时间 → 另开 / 弹「接着哪条对话」~~ 删了。
 * - 刷新、退出作品再打开：回到原来开着的那一条（记在后端协作库，`GET` / `PUT /agent/open-thread`）；记着的那一条没了 → 目录、不报错；原来开着的是
 *   一条还没说过话的新对话 → 新对话界面，框里没发的字还在。
 * - 停在目录上：~~框上写着「在这里发，会开一条新对话」~~——作者 11-14：「+在这里发，会开一条新对话 这行小字去掉。」那一行**不在**，在那里发照旧新开一条。设置里没有「协作」那一类
 *   （超时时间、跨章直接开新对话）了。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`），模型是本机的假服务商（`lib/fakeChatProvider.ts`，回「收到（model-a）。」）。每一轮去了哪条对话，
 * 判据落在后端的对话目录上（`GET /agent/threads` 的轮数），不只看屏幕。
 *
 * 截图在仓库的 `.tmp/thread-stay/`：刷新后停在那一条、目录上（~~那句提示~~ 11-14 起没有那句了）、设置页没了那两项（单子要的三张）。
 */

const MODELS = ["model-a"];
/** 停在目录上时框上面原来那一句（单 32）；作者 11-14：「+在这里发，会开一条新对话 这行小字去掉。」这里只用来断言它**不在**。 */
const HINT = "在这里发，会开一条新对话";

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

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/thread-stay");

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
const live = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"]');
const rounds = (page: Page): Locator => live(page).locator("article[data-round-index]");
const directory = (page: Page): Locator => sidebar(page).locator('[data-collab-scroll="index"]');
const hint = (page: Page): Locator => page.getByText(HINT, { exact: true });

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

type ThreadRow = { threadId: string; roundCount: number; firstMessage: string };
/** 后端的对话目录：哪几条、各几轮。 */
const threads = async (world: World): Promise<ThreadRow[]> => (await api(world, "GET", "/agent/threads")) as ThreadRow[];
/** 第一句是 `first` 的那一条（没有就 `undefined`）。 */
const threadOf = async (world: World, first: string): Promise<ThreadRow | undefined> =>
  (await threads(world)).find((one) => one.firstMessage === first);

async function setUp(world: World, provider: FakeChatProvider): Promise<void> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
}

/** 进创作页、点开那一章：协作栏那个框出来。刷新以后也走这一遍。 */
async function openWrite(page: Page, chapter = "青绫纸"): Promise<void> {
  await railItem(page, "正文").click();
  await goToChapter(page, chapter);
  await expect(composer(page)).toBeVisible();
}

async function goToChapter(page: Page, chapter: string): Promise<void> {
  await page.getByRole("complementary").first().getByText(chapter, { exact: true }).click();
}

/** 发出去，等这一轮回完（假服务商回「收到（model-a）。」）、框空了。`expectRounds`：发完以后眼前这一条有几轮。 */
async function sendAndSettle(page: Page, text: string, expectRounds: number): Promise<void> {
  await composer(page).fill(text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(rounds(page)).toHaveCount(expectRounds);
  await expect(rounds(page).nth(expectRounds - 1).getByText("收到（model-a）。", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "停止回复" })).toHaveCount(0);
  await expect(composer(page)).toHaveValue("");
}

/** 「后端记下了开着哪条」落了盘再刷新：切换那一下的 PUT 是发出去不等的。 */
async function openThreadSaved(world: World, expected: { kind: string; threadId?: string | null }): Promise<void> {
  await expect.poll(async () => {
    const state = (await api(world, "GET", "/agent/open-thread")) as { kind: string; threadId: string | null };
    return expected.threadId === undefined ? { kind: state.kind } : state;
  }).toEqual(expected.threadId === undefined ? { kind: expected.kind } : expected);
}

async function shoot(page: Page, target: Locator, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test.describe("开着哪条对话就发进哪条（EXP-BATCH13 单 32）", () => {
  test.beforeEach(async ({ page, world, provider }) => {
    await setUp(world, provider);
    await page.goto("/");
    await openWrite(page);
  });

  test("问两句 → 刷新 → 协作栏直接在那一条里（不是目录）→ 再问 → 同一条，3 轮", async ({ page, world }) => {
    const first = "刷新那一条：第一句";
    await sendAndSettle(page, first, 1);
    await sendAndSettle(page, "刷新那一条：第二句", 2);
    const thread = await threadOf(world, first);
    expect(thread?.roundCount).toBe(2);
    await openThreadSaved(world, { kind: "thread", threadId: thread!.threadId });

    await page.reload();
    await openWrite(page);
    // 一下都没点：回来就在那一条里，两轮都在；目录、目录上那句提示都不在。
    await expect.soft(rounds(page)).toHaveCount(2);
    await expect.soft(rounds(page).first()).toContainText(first);
    await expect.soft(directory(page)).toBeHidden();
    await expect.soft(hint(page)).toHaveCount(0);
    await shoot(page, sidebar(page), "1-refresh-stays-in-thread.png");

    await sendAndSettle(page, "刷新那一条：第三句", 3);
    expect((await threads(world)).map((one) => one.threadId)).toEqual([thread!.threadId]);
    expect((await threadOf(world, first))?.roundCount).toBe(3);
  });

  test("退出作品（回到书架）再打开 → 还在那一条里，再问 → 同一条", async ({ page, world }) => {
    const first = "重开那一条：第一句";
    await sendAndSettle(page, first, 1);
    await sendAndSettle(page, "重开那一条：第二句", 2);
    const thread = await threadOf(world, first);
    await openThreadSaved(world, { kind: "thread", threadId: thread!.threadId });

    // 样例世界的书不在作品文件夹里（书架上一部都没列）：先把作品文件夹设到它所在的那个文件夹（同作者在设置里填「作品文件夹」），书架上才有它可点。
    await api(world, "PUT", "/settings/works-root", { worksRoot: dirname(world.packagePath) });
    await page.getByRole("button", { name: "回到书架" }).click();
    await page.getByRole("button", { name: /^巡夜录/ }).click();
    await openWrite(page);
    await expect.soft(rounds(page)).toHaveCount(2);
    await expect.soft(directory(page)).toBeHidden();

    await sendAndSettle(page, "重开那一条：第三句", 3);
    expect((await threads(world)).map((one) => one.threadId)).toEqual([thread!.threadId]);
    expect((await threadOf(world, first))?.roundCount).toBe(3);
  });

  test("换一章、时钟拨过 30 分钟以上再问 → 同一条，不弹框（~~跨章 + 超时另开~~）", async ({ page, world }) => {
    const first = "换章那一条：在青绫纸问的";
    await sendAndSettle(page, first, 1);
    await goToChapter(page, "名册");
    await expect(composer(page)).toBeVisible();
    // 页面时钟拨到 31 分钟以后（计时器照走）：原来那条规则拿的就是「页面时钟 - 上一轮的时刻」。
    await page.clock.setFixedTime(Date.now() + 31 * 60_000);
    await sendAndSettle(page, "换章那一条：到名册、隔了 31 分钟", 2);
    await expect(page.getByRole("dialog", { name: "接着哪条对话" })).toHaveCount(0);
    expect((await threads(world)).map((one) => one.firstMessage)).toEqual([first]);
    expect((await threadOf(world, first))?.roundCount).toBe(2);
  });

  test("在 A 里点「历史」回目录、点开 B → 问 → 进 B", async ({ page, world }) => {
    const firstA = "A 那一条：第一句";
    const firstB = "B 那一条：第一句";
    await sendAndSettle(page, firstA, 1);
    await sidebar(page).getByRole("button", { name: "＋ 新对话" }).first().click();
    await expect(rounds(page)).toHaveCount(0);
    await sendAndSettle(page, firstB, 1);
    // 回到 A，再从目录点开 B。
    await sidebar(page).getByRole("button", { name: "列表", exact: true }).click();
    const rowA = (await threadOf(world, firstA))!.threadId;
    const rowB = (await threadOf(world, firstB))!.threadId;
    await sidebar(page).locator(`[data-thread-row="${rowA}"] > button`).first().click();
    // A 那一条在别的标签开着（作者 11-20 同一条对话能开两份）：弹小列表，点那一行切过去（同从前）。
    await pickOpenCopy(page);
    await expect(rounds(page).first()).toContainText(firstA);
    await sidebar(page).getByRole("button", { name: "列表", exact: true }).click();
    await sidebar(page).locator(`[data-thread-row="${rowB}"] > button`).first().click();
    await expect(rounds(page).first()).toContainText(firstB);

    await sendAndSettle(page, "B 那一条：第二句", 2);
    expect((await threadOf(world, firstB))?.roundCount).toBe(2);
    expect((await threadOf(world, firstA))?.roundCount).toBe(1);
    expect(await threads(world)).toHaveLength(2);
  });

  test("停在目录上问 → 新开一条；框上没有「在这里发，会开一条新对话」那一行（作者 11-14 去掉）", async ({ page, world }) => {
    const first = "目录那一条：先说过话的";
    await sendAndSettle(page, first, 1);
    await sidebar(page).getByRole("button", { name: "列表", exact: true }).click();
    await expect(directory(page)).toBeVisible();
    // ~~框上写着那一句~~（单 32）——作者 11-14：「+在这里发，会开一条新对话 这行小字去掉。」
    await expect.soft(page.locator("[data-new-thread-hint]")).toHaveCount(0);
    await expect.soft(hint(page)).toHaveCount(0);
    // 整个窗口：目录在侧栏里、底下输入框上面没有那一行，一张里两样都看得见。
    await page.mouse.move(2, 2);
    await mkdir(SHOTS, { recursive: true });
    await page.screenshot({ path: resolve(SHOTS, "2-directory-no-hint.png"), animations: "disabled" });

    const fresh = "目录那一条：在目录上问的";
    await composer(page).fill(fresh);
    await page.getByRole("button", { name: "发送", exact: true }).click();
    // 发出去就回到正在说的那一条：新的那一条，一轮。
    await expect(rounds(page)).toHaveCount(1);
    await expect(rounds(page).first()).toContainText(fresh);
    await expect(rounds(page).first().getByText("收到（model-a）。", { exact: true })).toBeVisible();
    await expect(hint(page)).toHaveCount(0);
    await expect.poll(async () => (await threadOf(world, fresh))?.roundCount).toBe(1);
    expect((await threadOf(world, first))?.roundCount).toBe(1);
    expect(await threads(world)).toHaveLength(2);
  });

  test("点「＋ 新对话」→ 新开一条；没发的字刷新以后还在新对话界面里（原来开着的是一条还没说过话的新对话）", async ({ page, world }) => {
    const first = "新对话那一条：旧的";
    await sendAndSettle(page, first, 1);
    await sidebar(page).getByRole("button", { name: "＋ 新对话" }).first().click();
    await expect(rounds(page)).toHaveCount(0);
    await openThreadSaved(world, { kind: "new" });
    const half = "新对话里打了一半、还没发";
    await composer(page).fill(half);

    await page.reload();
    await openWrite(page);
    // 回到新对话界面（不是目录、不是旧那一条），框里那半句还在。
    await expect.soft(live(page)).toBeVisible();
    await expect.soft(rounds(page)).toHaveCount(0);
    await expect.soft(directory(page)).toBeHidden();
    await expect.soft(composer(page)).toHaveValue(half);

    await composer(page).fill("新对话那一条：新的");
    await page.getByRole("button", { name: "发送", exact: true }).click();
    await expect(rounds(page)).toHaveCount(1);
    await expect.poll(async () => (await threadOf(world, "新对话那一条：新的"))?.roundCount).toBe(1);
    expect((await threadOf(world, first))?.roundCount).toBe(1);
  });

  test("记着的那一条被删了（另一个标签页删的）→ 刷新落在目录，没有报错", async ({ page, world }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const first = "被删那一条：第一句";
    await sendAndSettle(page, first, 1);
    const thread = (await threadOf(world, first))!;
    await openThreadSaved(world, { kind: "thread", threadId: thread.threadId });
    await api(world, "DELETE", `/agent/threads/${encodeURIComponent(thread.threadId)}`);

    await page.reload();
    await openWrite(page);
    await expect.soft(directory(page)).toBeVisible();
    await expect.soft(rounds(page)).toHaveCount(0);
    // ~~框上写着「在这里发，会开一条新对话」~~（作者 11-14：「+在这里发，会开一条新对话 这行小字去掉。」）
    await expect.soft(hint(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test("设置里没有「协作」那一类（超时时间、跨章直接开新对话那两项拿掉了）", async ({ page }) => {
  await page.goto("/");
  // ~~开设置框（`getByRole("dialog")`）~~：设置是图标栏里的一页（作者 11-15）；分类在列表栏「设置分类」那一列，内容在中间那一块（`settingsArea` 两截都包）。
  await railItem(page, "设置").click();
  await expect(settingsPage(page)).toBeVisible();
  const settings = settingsArea(page);
  const nav = page.getByRole("navigation", { name: "设置分类" });
  await expect(nav.getByRole("button", { name: "模型", exact: true })).toBeVisible();
  await expect.soft(nav.getByRole("button", { name: "协作", exact: true })).toHaveCount(0);
  await expect.soft(settings.getByText(/超时时间|跨章/)).toHaveCount(0);
  await shoot(page, page.locator("[data-workbench]"), "3-settings-no-collab.png");
});
