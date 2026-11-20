import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";
import { pickOpenCopy, railItem } from "./lib/nav";

/**
 * 提议卡 ↗ 一律跳到主界面看 diff（作者 10-29：「为什么正文修改卡片我点右上角的↗ 给我原地跳转卡片，而不是展示正文diff页面？其它卡片同理」「之前不是说，
 * 已经放弃的卡片也应该能显示当时的diff么」「所以点击↗ 的时候应该跳转到当时的diff」；派单后又追加：「同时应该进live mode，这样退出之后又回到正常正文
 * 或者之前的界面」；单子 order-fe-card-jump-diff）。
 *
 * - 已处理的卡 ↗：进 live、主界面换到它那一处，画**当时的**前 → 后（已采纳的照采纳记录、已放弃的照它当初提的），只能看（胶囊上没有批阅那几颗）。
 * - 退出 live（胶囊上那一颗）回到 ↗ 之前那一处：别的页回到那一页、那一张；正文回到那一章、滚回原来那一处。待处理的卡同样。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`），不拦网络。提议是本机的假服务商给的（`lib/fakeChatProvider.ts`）。截图在仓库根的 `.tmp/card-jump-diff/`。
 */

const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp/card-jump-diff");
const MODELS = ["model-a"];

/** 第 3 章三段；第 2 段里那半句是 A，提议改成 B；采纳了的那一条，作者后来又改成 C。 */
const A = "浆色也对不上";
const B = "浆色怎么也仿不出来";
const C = "浆色到底差在哪里";
const CHAPTER = ["雨停的时候，沈砚还在门洞下。", `这种纸只在北衙内库里有，外面仿得再像，${A}。`, "他把信收进袖里。"].join("\n");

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
// 两倍像素：截图给作者看。
test.use({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const card = (page: Page): Locator => sidebar(page).locator("[data-proposed-item-id] li[data-fold-block]").first();
const capsule = (page: Page): Locator => page.locator('[data-live-bar="live"]');
const preview = (page: Page): Locator => page.getByRole("article", { name: "正文预览" });

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 这一轮说完时 live 可能已经开着（新提议落进来）：退出来，从「平常」开始。 */
async function leaveLive(page: Page): Promise<void> {
  const exit = page.locator("[data-proposal-bar]").getByRole("button", { name: "退出审阅" });
  if (await exit.isVisible()) await exit.click();
  await expect(capsule(page)).toHaveCount(0);
}

/** 接上假服务商，第 3 章写成那三段；开书、站到第 3 章、说一句，等 AI 交出那一张卡（`tool` 是它这一轮调的那一个工具）。 */
async function propose(page: Page, world: World, provider: FakeChatProvider, tool: { name: string; args: Record<string, unknown> }): Promise<void> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  await api(world, "PUT", "/chapters/c3/text", { text: CHAPTER });
  provider.parallelTools([{ id: "call_jump", ...tool }], 1);
  provider.say("提了一条。");
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("改一处");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(card(page)).toHaveAttribute("data-card-status", "pending", { timeout: 30_000 });
  await leaveLive(page);
}

const TEXT_CHANGE = {
  name: "propose_text_change",
  args: { chapter_id: "c3", action: "replace_exact", exact_text: A, new_text: B, rationale: "这半句更顺" },
};

/** 世界观那一页、设定卡「巡夜司」。 */
async function onSettingCard(page: Page): Promise<void> {
  await railItem(page, "设定卡").click();
  await page.locator("[data-world-list]").getByRole("button", { name: "巡夜司", exact: true }).click();
  await expect(page.locator('[data-world-main] [aria-label="设定标题"]')).toHaveValue("巡夜司");
}

async function backOnSettingCard(page: Page): Promise<void> {
  await expect(page.locator('[data-world-main] [aria-label="设定标题"]')).toHaveValue("巡夜司");
  await expect(preview(page)).toHaveCount(0);
}

/** 第 1 章写长一点（八十段），滚得动：「正文第 N 章中间点 ↗」那几条要它。开页之前写。 */
const LONG = Array.from({ length: 80 }, (_, index) => `第${index + 1}段：夜里巡到第${index + 1}条街，灯笼还亮着。`).join("\n");

/** 正文那一格的滚动区（`PlainTextManuscript` 最外那一层）：此刻滚到哪；给了 `to` 就先滚到那儿。 */
async function manuscriptTop(page: Page, to?: number): Promise<number> {
  return page.getByRole("textbox", { name: "章节正文" }).evaluate((editor, top) => {
    let scroll = editor.parentElement;
    while (scroll !== null && getComputedStyle(scroll).overflowY !== "auto") scroll = scroll.parentElement;
    if (scroll === null) throw new Error("正文那一格没有滚动区");
    if (top !== null) scroll.scrollTop = top;
    return scroll.scrollTop;
  }, to ?? null);
}

/** 一行多高（正文那一格的行高，px）。 */
const lineHeight = (page: Page): Promise<number> =>
  page.getByRole("textbox", { name: "章节正文" }).evaluate((editor) => parseFloat(getComputedStyle(editor).lineHeight));

/** 站到第 1 章、滚到中间那一截（记下滚到了哪）。 */
async function midChapterOne(page: Page): Promise<number> {
  await page.getByRole("complementary").first().getByText("入司", { exact: true }).click();
  // 第 1 章开页就有一个标签（作者 11-19 多开，单子 order-1119-layout-text D 第 2 条：点到已经开着的弹小列表，点头一行切过去，`pickOpenCopy`）。
  await pickOpenCopy(page);
  await expect(page.getByRole("textbox", { name: "章节正文" })).toContainText("第80段");
  const top = await manuscriptTop(page, 1500);
  expect(top).toBeGreaterThan(1000);
  return top;
}

/** 退出 live 以后回到第 1 章、滚回 ↗ 之前那一处（差不过一行）。 */
async function backMidChapterOne(page: Page, top: number): Promise<void> {
  await expect(page.getByRole("textbox", { name: "章节正文" })).toContainText("第80段");
  await expect(preview(page)).toHaveCount(0);
  const line = await lineHeight(page);
  await expect.poll(async () => Math.abs((await manuscriptTop(page)) - top)).toBeLessThanOrEqual(line);
}

/** 重开页面以后对话那一格回到这一条（历史里那一行）。 */
async function reopenThread(page: Page): Promise<void> {
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  // 重开以后标签记录摆回了第 3 章那个标签（作者 11-19 多开，单子 order-1119-layout-text D 第 2 条：点到已经开着的弹小列表，点头一行切过去，`pickOpenCopy`）。
  await pickOpenCopy(page);
  const thread = sidebar(page).getByRole("button", { name: /改一处/ });
  if (await thread.isVisible()) await thread.click();
}

test("已放弃的正文卡：在设定卡那一页点 ↗ → 进 live、到第 3 章画当时提的 A → B、没有「应用」「放弃」；退出回到那张设定卡", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  await propose(page, world, provider, TEXT_CHANGE);
  await card(page).getByRole("button", { name: "放弃", exact: true }).click();
  await expect(card(page)).toHaveAttribute("data-settled", "rejected", { timeout: 15_000 });
  await leaveLive(page);

  await onSettingCard(page);
  const jump = card(page).getByRole("button", { name: "查看历史修改" });
  await expect(jump).toHaveAttribute("aria-pressed", "false");
  await jump.click();

  // 主界面换到了第 3 章（不是只有侧栏滚了一下）：正文那一格是预览，画的是当时提的 A → B。
  await expect(preview(page)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("textbox", { name: "章节正文" })).toHaveCount(0);
  await expect(preview(page).locator('[data-diff="removed"]').first()).toBeInViewport();
  expect((await preview(page).locator('[data-diff="removed"]').allTextContents()).join("")).toContain(A);
  await expect(page.getByText("已拒绝，没有写进稿子，只能看。", { exact: false })).toBeVisible();
  expect((await preview(page).locator('[data-diff="added"]').allTextContents()).join("")).toContain(B);
  await expect(page.locator('[data-world-main]')).toHaveCount(0);
  // 胶囊：只能看那一档。
  await expect(capsule(page)).toHaveAttribute("data-live-recalled", "rejected");
  await expect(capsule(page)).toContainText("历史修改 · 已拒绝");
  for (const name of ["应用", "放弃", "撤回", "上一处", "下一处"]) await expect(capsule(page).getByRole("button", { name, exact: true })).toHaveCount(0);
  await expect(jump).toHaveAttribute("aria-pressed", "true");
  await shoot(page, "1-rejected-text.png");

  await capsule(page).getByRole("button", { name: "退出审阅" }).click();
  await backOnSettingCard(page);
  await expect(capsule(page)).toHaveCount(0);
});

test("采纳 A → B、书后来改成 C：在正文第 1 章中间点 ↗ → 到第 3 章画的是 A → B、不是 C（「这里后来又改过，显示的是当时的位置」）；退出回到第 1 章、滚回原处", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  await api(world, "PUT", "/chapters/c1/text", { text: LONG });
  await propose(page, world, provider, TEXT_CHANGE);
  await card(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect(card(page)).toHaveAttribute("data-settled", "adopted", { timeout: 15_000 });
  // 作者后来又改成 C（绕过页面写进包里，刷新一下，同作者在页面上改过的样子）。
  await api(world, "PUT", "/chapters/c3/text", { text: CHAPTER.replace(A, C) });
  await page.reload();
  await reopenThread(page);
  await expect(card(page)).toHaveAttribute("data-settled", "adopted", { timeout: 30_000 });
  await leaveLive(page);

  const top = await midChapterOne(page);
  await card(page).getByRole("button", { name: "查看历史修改" }).click();

  await expect(preview(page)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "青绫纸" })).toBeVisible();
  await expect(preview(page).locator("[data-diff]").first()).toBeInViewport();
  expect((await preview(page).locator('[data-diff="removed"]').allTextContents()).join("")).toContain(A);
  expect((await preview(page).locator('[data-diff="added"]').allTextContents()).join("")).toContain(B);
  await expect(preview(page)).not.toContainText(C);
  await expect(capsule(page)).toHaveAttribute("data-live-recalled", "adopted");
  await expect(capsule(page)).toContainText("历史修改 · 已采纳");
  // 位置是当时的那一句在正文抬头下面那一行（「旁边一句」）；胶囊那一段窄，悬停那一句看得到。
  await expect(page.getByText(/这里后来又改过，显示的是当时的位置/)).toBeVisible();
  await expect(capsule(page).locator("[data-live-recalled-label]")).toHaveAttribute("title", /这里后来又改过，显示的是当时的位置/);
  for (const name of ["应用", "放弃", "撤回"]) await expect(capsule(page).getByRole("button", { name, exact: true })).toHaveCount(0);
  await shoot(page, "2-adopted-text-then-C.png");

  await capsule(page).getByRole("button", { name: "退出审阅" }).click();
  await backMidChapterOne(page, top);
  // 书里照旧是 C：看一眼当时的改动，一个字没动。
  expect(((await api(world, "GET", "/work")) as { chapters: { id: string; text: string }[] }).chapters.find((one) => one.id === "c3")?.text).toBe(CHAPTER.replace(A, C));
});

test("一张已采纳的设定卡描述：在正文里点 ↗ → 到那张设定卡那一页，画当时的前 → 后（不是后来又改成的那一份）；退出回到第 3 章", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  const book = (await api(world, "GET", "/work")) as { concepts: { id: string; title: string; description: string }[] };
  const night = book.concepts.find((one) => one.title === "巡夜司");
  if (night === undefined) throw new Error("样例书里没有「巡夜司」");
  const was = night.description;
  const now = "南衙下属，专管夜巡和火盗。";
  await propose(page, world, provider, {
    name: "propose_card",
    args: { action: "set_description", id: night.id, at: "origin", description: now, rationale: "说清楚管什么" },
  });
  await card(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect(card(page)).toHaveAttribute("data-settled", "adopted", { timeout: 15_000 });
  await api(world, "PUT", `/cards/concept/${night.id}/text`, { timePointId: null, text: "后来又改过的描述。" });
  await page.reload();
  await reopenThread(page);
  await expect(card(page)).toHaveAttribute("data-settled", "adopted", { timeout: 30_000 });
  await leaveLive(page);
  await expect(page.getByRole("textbox", { name: "章节正文" })).toBeVisible();

  await card(page).getByRole("button", { name: "查看历史修改" }).click();
  const main = page.locator("[data-world-main]");
  await expect(main.locator('[aria-label="设定标题"]')).toHaveValue("巡夜司", { timeout: 15_000 });
  await expect(main.locator('[data-diff="added"]').first()).toBeVisible();
  expect((await main.locator('[data-diff="added"]').allTextContents()).join("")).toContain("专管夜巡");
  await expect(main.getByText(/历史修改 · 改成（初始 这一版）/)).toBeVisible();
  expect((await main.locator('[data-diff="removed"]').allTextContents()).join("").length).toBeGreaterThan(0);
  expect(was).not.toBe("");
  await expect(main).not.toContainText("后来又改过的描述。");
  await expect(capsule(page)).toHaveAttribute("data-live-recalled", "adopted");
  await expect(capsule(page)).toContainText("历史修改 · 已采纳");
  await shoot(page, "3-adopted-card-description.png");

  await capsule(page).getByRole("button", { name: "退出审阅" }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toContainText(CHAPTER.split("\n")[0]);
  await expect(page.locator("[data-world-main]")).toHaveCount(0);
});

test("待处理的正文卡照旧进预览；在设定卡那一页点 ↗、在正文第 1 章中间点 ↗，退出都回到原处", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  await api(world, "PUT", "/chapters/c1/text", { text: LONG });
  await propose(page, world, provider, TEXT_CHANGE);
  const jump = card(page).getByRole("button", { name: "在正文里看这一处" });

  // 设定卡那一页点 ↗：进预览、到第 3 章、有「应用」「放弃」（胶囊上那几颗）；退出回到那张设定卡。
  await onSettingCard(page);
  await jump.click();
  await expect(preview(page)).toBeVisible({ timeout: 15_000 });
  await expect(capsule(page)).not.toHaveAttribute("data-live-recalled", /.*/);
  await expect(capsule(page).locator("[data-live-deck]")).toHaveCount(1);
  await expect(jump).toHaveAttribute("aria-pressed", "true");
  await shoot(page, "4-pending-text.png");
  await capsule(page).getByRole("button", { name: "退出审阅" }).click();
  await backOnSettingCard(page);

  // 正文第 1 章中间点 ↗：到第 3 章；退出回到第 1 章、滚回原处。
  await railItem(page, "正文").click();
  const top = await midChapterOne(page);
  await jump.click();
  await expect(preview(page)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("heading", { name: "青绫纸" })).toBeVisible();
  await capsule(page).getByRole("button", { name: "退出审阅" }).click();
  await backMidChapterOne(page, top);
  // 再点一下 ↗ 熄掉，也回去。
  const again = await midChapterOne(page);
  await jump.click();
  await expect(preview(page)).toBeVisible({ timeout: 15_000 });
  await jump.click();
  await backMidChapterOne(page, again);
});
