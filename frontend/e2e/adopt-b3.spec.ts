import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page, type Request, type Route } from "@playwright/test";
import { railItem } from "./lib/nav";
import { startDecideWorld, type World } from "./lib/world";

/**
 * 采纳搬到后端 · 第 3 批（整格改字 20 类，单子 order-adopt-b3），真浏览器 + 真后端（`startDecideWorld`，照稿子的模型）：
 *
 * 1. 真书里最多的四类（章纲、卡片描述、计划节点几格、卷纲）：AI 照作者的话采纳 → 页面上那一格就是 AI 那一份 → 点「撤回」→ 回到原样。
 *    AI 那一路前端一笔都不写（不发那一格的保存、不发 `PATCH …/status`、不发 `/change-items/adopt`）。章纲那一条拍两张图（采纳后、撤回后）。
 * 2. 作者自己点「应用」（章纲）：只发 `POST /change-items/adopt`，撤回只发 `POST …/undo`。
 * 3. 改在场区间、作者自己点「应用」：那道门照旧弹（「改完之后…读不到」），按取消一字不写、不调后端、不多打点。
 * 4. **AI 那一路撞上作者正在打字**（这一批真正要 BASECHECK 的地方，单子第 5 条）：先按住这一轮（`POST /agent/chat` 还没到后端），作者在那一格打字、
 *    拦住那一笔保存，再放行这一轮——AI 写的时候作者那一笔正停在路上（同第 1 批 10.2 那一招）；放行那一笔 → 后端回 409 base_changed：
 *    清单上「已采纳」是真的、书里是 AI 那一份、作者的字在屏幕上、出 BASECHECK 那句话；〔保留我的修改〕→ 书里是作者那一份，卡上照实说
 *    「已经修改，无法撤回」；〔改用最新内容〕→ 屏幕换成 AI 那一份、撤回照常能撤。章纲、卡片描述各一条；章纲那一条拍图。
 * 5. 防误报：AI 采纳以后作者接着在那一格打字，照常存上、一次都不撞（守卫不放过；单子第 7 条那一刀「landRemoteWork 不让底稿跟上」红在这里）。
 *
 * 截图在仓库 `.tmp/adopt-b3/`（1440×900，`VITE_AGENTATION=off`）。
 */

const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startDecideWorld();
    try {
      await use(world);
    } finally {
      await world.dispose();
    }
  },
  baseURL: async ({ world }, use) => {
    await use(world.baseURL);
  },
});

test.use({ viewport: { width: 1440, height: 900 } });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/adopt-b3");
const UNDO_CONFIRM = "撤回这一条？作品会改回采纳之前的样子。";
const SENTENCE_TAIL = "在你编辑期间已被其他地方修改（可能是 AI，也可能是另一个窗口），你的修改还没有保存。";
const AI_OUTLINE = "青绫纸从北衙内库流出，沈砚决定先不拆信。";
const AI_DESCRIPTION = "巡夜司掌京城夜禁，夜里只认腰牌。";

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const tree = (page: Page): Locator => page.getByRole("complementary").first();
const round = (page: Page, index: number): Locator => sidebar(page).locator(`article[data-round-index="${index}"]`);
const cards = (page: Page, index: number): Locator => round(page, index).locator("[data-proposed-item-id] li[data-fold-block]");
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
const worldList = (page: Page): Locator => page.locator("[data-world-list]");
const worldMain = (page: Page): Locator => page.locator("[data-world-main]");
const chapterOutline = (page: Page): Locator => page.getByRole("textbox", { name: "章纲 · 第3章 青绫纸", exact: true });
const volumeOutline = (page: Page): Locator => page.getByRole("textbox", { name: "卷纲 · 卷一 · 青绫", exact: true });
const description = (page: Page): Locator => worldMain(page).getByRole("textbox", { name: "描述" });
const banner = (page: Page): Locator => page.locator("[data-conflicts]");

type WorkShape = {
  volumes: { id: string; outline: string }[];
  chapters: { id: string; title: string; outline: string }[];
  concepts: { id: string; title: string; description: string; existsFrom: string | null }[];
  nodes: { id: string; title: string }[];
};

async function readWork(world: World): Promise<WorkShape> {
  const response = await fetch(`${world.backendBase}/work`);
  expect(response.ok).toBe(true);
  return (await response.json()) as WorkShape;
}

const outlineOf = async (world: World, id: string) => (await readWork(world)).chapters.find((one) => one.id === id)?.outline;
const volumeOutlineOf = async (world: World, id: string) => (await readWork(world)).volumes.find((one) => one.id === id)?.outline;
const descriptionOf = async (world: World, id: string) => (await readWork(world)).concepts.find((one) => one.id === id)?.description;

async function historyCount(world: World): Promise<number> {
  const response = await fetch(`${world.backendBase}/history`);
  expect(response.ok).toBe(true);
  const body = (await response.json()) as unknown[] | { versions?: unknown[] };
  return Array.isArray(body) ? body.length : (body.versions ?? []).length;
}

function watchRequests(page: Page): { method: string; path: string }[] {
  const seen: { method: string; path: string }[] = [];
  page.on("request", (request: Request) => {
    const url = new URL(request.url());
    seen.push({ method: request.method(), path: url.pathname.replace(/^\/api/, "") });
  });
  return seen;
}

/** 这一页上弹过的框（AI 那一路一个都不许有）；撤回那一步的「撤回这一条？」只在 `undoing` 时点确定。 */
function watchDialogs(page: Page): { seen: string[]; undo: () => void } {
  const seen: string[] = [];
  let undoing = false;
  page.on("dialog", (dialog) => {
    seen.push(dialog.message());
    if (undoing && dialog.message() === UNDO_CONFIRM) void dialog.accept();
    else void dialog.dismiss();
  });
  return { seen, undo: () => { undoing = true; } };
}

async function openChapter(page: Page, title: string) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await tree(page).getByText(title, { exact: true }).click();
  await expect(composer(page)).toBeVisible();
}

/**
 * 提议一提完页面就进了审阅（「审阅中 1/1」）：大纲、设定卡那一格画的是提议的预览，不是能打字的那一格。作者要在那一格里打字、或者看书里现在那一份，
 * 先退出审阅（提议卡还在协作栏里，「应用」「撤回」照点）。
 */
async function leaveReview(page: Page) {
  const exit = page.locator("[data-proposal-bar]").getByRole("button", { name: "退出审阅" });
  await exit.waitFor({ state: "visible", timeout: 10_000 }).catch(() => undefined);
  if (await exit.isVisible()) await exit.click();
  await expect(exit).toHaveCount(0, { timeout: 10_000 });
}

async function openOutlineView(page: Page) {
  await page.getByRole("button", { name: "大纲", exact: true }).click();
  await expect(chapterOutline(page)).toBeVisible();
}

async function openCard(page: Page, title: string) {
  await railItem(page, "设定卡").click();
  await expect(worldList(page)).toBeVisible({ timeout: 15_000 });
  await worldList(page).getByRole("button", { name: title, exact: true }).click();
  await expect(worldMain(page).getByRole("textbox", { name: "设定标题" })).toHaveValue(title, { timeout: 15_000 });
}

async function say(page: Page, words: string, answer: string | RegExp) {
  await composer(page).fill(words);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(sidebar(page).getByText(answer).first()).toBeVisible({ timeout: 45_000 });
}

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

async function appendTo(page: Page, box: Locator, words: string) {
  await box.click();
  await box.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(field.value.length, field.value.length));
  await page.keyboard.insertText(words);
  await box.blur();
}

/** 先按住这一轮（`POST /agent/chat` 还没到后端），交回放行它的那只手（同 `adopt-on-backend.spec.ts`）。 */
async function holdRound(page: Page): Promise<{ release: () => void; held: Promise<void> }> {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let arrived: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  await page.route("**/api/agent/chat", async (route: Route) => {
    arrived();
    await gate;
    await route.continue();
  });
  return { release, held };
}

/** 拦住下一笔保存：停在路上，放行时原样交给真后端（`route.continue`，一个字不改），交回那一笔的回包。 */
async function holdSave(page: Page, path: string, method: string) {
  let held: Route | null = null;
  let seen: (request: Request) => void = () => {};
  const arrived = new Promise<Request>((resolve) => {
    seen = resolve;
  });
  await page.route(`**/api${path}`, async (route) => {
    if (route.request().method() !== method || held !== null) return route.continue();
    held = route;
    seen(route.request());
  });
  return {
    arrived,
    release: async () => {
      const route = held as Route | null;
      if (route === null) throw new Error("那一笔还没发出来");
      const answered = page.waitForResponse((response) => response.url().endsWith(`/api${path}`) && response.request().method() === method);
      await route.continue();
      const response = await answered;
      await page.unroute(`**/api${path}`);
      return response;
    },
  };
}

// ---------------------------------------------------------------------------
// 1. 四类：AI 采纳 → 页面上出现 → 撤回回去
// ---------------------------------------------------------------------------

test("AI 改章纲（chapter.outline）：后端采纳后大纲那一格就是 AI 那一份（拍图）→ 点「撤回」回到原样（拍图）；前端一笔都不写", async ({ page, world }) => {
  test.setTimeout(180_000);
  const dialogs = watchDialogs(page);
  const sent = watchRequests(page);
  const original = await outlineOf(world, "c3");

  await openChapter(page, "青绫纸");
  await say(page, `把「青绫纸」的章纲改成「${AI_OUTLINE}」`, "提好了。");
  const card = cards(page, 0).first();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await leaveReview(page);
  await openOutlineView(page);
  await expect(chapterOutline(page)).toHaveValue(original ?? "");

  await say(page, "可以，就这个", /已采纳：改了章节「青绫纸」的章纲（能撤回）/);
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  await expect(chapterOutline(page)).toHaveValue(AI_OUTLINE, { timeout: 15_000 });
  expect(await outlineOf(world, "c3")).toBe(AI_OUTLINE);
  expect(dialogs.seen).toEqual([]);
  expect(sent.filter((one) => one.method === "PUT" && one.path === "/chapters/c3/outline")).toEqual([]);
  expect(sent.filter((one) => one.method === "PATCH" && one.path.endsWith("/status"))).toEqual([]);
  expect(sent.filter((one) => one.path === "/change-items/adopt")).toEqual([]);
  await shoot(page, "1-ai-outline-adopted.png");

  dialogs.undo();
  await card.getByRole("button", { name: "撤回" }).click();
  await expect.poll(() => outlineOf(world, "c3"), { timeout: 15_000 }).toBe(original);
  await expect(chapterOutline(page)).toHaveValue(original ?? "", { timeout: 15_000 });
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  expect(sent.filter((one) => one.method === "POST" && /\/change-items\/[^/]+\/undo$/.test(one.path))).toHaveLength(1);
  expect(sent.filter((one) => one.method === "PUT" && one.path === "/chapters/c3/outline")).toEqual([]);
  await shoot(page, "2-ai-outline-undone.png");
});

test("AI 改卷纲（volume.outline）：大纲那一页上卷纲那一格就是 AI 那一份 → 撤回回去", async ({ page, world }) => {
  test.setTimeout(180_000);
  const dialogs = watchDialogs(page);
  const original = await volumeOutlineOf(world, "v1");
  await openChapter(page, "青绫纸");
  await say(page, "把「卷一 · 青绫」的卷纲改成「这一卷写青绫案的来龙去脉。」", "提好了。");
  const card = cards(page, 0).first();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await say(page, "可以，就这个", /已采纳：改了「卷一 · 青绫」的卷纲（能撤回）/);
  await openOutlineView(page);
  await expect(volumeOutline(page)).toHaveValue("这一卷写青绫案的来龙去脉。", { timeout: 15_000 });
  expect(dialogs.seen).toEqual([]);
  dialogs.undo();
  await card.getByRole("button", { name: "撤回" }).click();
  await expect.poll(() => volumeOutlineOf(world, "v1"), { timeout: 15_000 }).toBe(original);
  await expect(volumeOutline(page)).toHaveValue(original ?? "", { timeout: 15_000 });
});

test("AI 改设定卡描述（card.description）：设定卡页上描述那一格就是 AI 那一份 → 撤回回去", async ({ page, world }) => {
  test.setTimeout(180_000);
  const dialogs = watchDialogs(page);
  const original = await descriptionOf(world, "k2");
  await openChapter(page, "青绫纸");
  await say(page, `把设定卡「巡夜司」的描述改成「${AI_DESCRIPTION}」`, "提好了。");
  const card = cards(page, 0).first();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await say(page, "可以，就这个", /已采纳：改了设定卡「巡夜司」的描述（能撤回）/);
  expect(await descriptionOf(world, "k2")).toBe(AI_DESCRIPTION);
  await openCard(page, "巡夜司");
  await expect(description(page)).toHaveValue(AI_DESCRIPTION, { timeout: 15_000 });
  expect(dialogs.seen).toEqual([]);
  dialogs.undo();
  await card.getByRole("button", { name: "撤回" }).click();
  await expect.poll(() => descriptionOf(world, "k2"), { timeout: 15_000 }).toBe(original);
  await expect(description(page)).toHaveValue(original ?? "", { timeout: 15_000 });
});

test("AI 改计划节点标题（plan.node.fields）：故事线页上那个节点就是新标题 → 撤回回去", async ({ page, world }) => {
  test.setTimeout(180_000);
  const dialogs = watchDialogs(page);
  await openChapter(page, "青绫纸");
  await say(page, "把计划节点「青绫私信」改名叫「青绫私信到手」", "提好了。");
  const card = cards(page, 0).first();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await say(page, "可以，就这个", /已采纳：改了计划节点「青绫私信」的几格（能撤回）/);
  expect((await readWork(world)).nodes.find((one) => one.id === "n3")?.title).toBe("青绫私信到手");
  await railItem(page, "故事线").click();
  const outline = page.getByRole("tree", { name: "故事线大纲" });
  await expect(outline.getByText("青绫私信到手", { exact: true })).toBeVisible({ timeout: 15_000 });
  expect(dialogs.seen).toEqual([]);
  dialogs.undo();
  await card.getByRole("button", { name: "撤回" }).click();
  await expect.poll(async () => (await readWork(world)).nodes.find((one) => one.id === "n3")?.title, { timeout: 15_000 }).toBe("青绫私信");
  await expect(outline.getByText("青绫私信", { exact: true })).toBeVisible({ timeout: 15_000 });
});

// ---------------------------------------------------------------------------
// 2. 作者自己点「应用」
// ---------------------------------------------------------------------------

test("作者自己点「应用」（章纲）：只发 POST /change-items/adopt，撤回只发 POST …/undo；不发那一格的保存、不发 PATCH status", async ({ page, world }) => {
  test.setTimeout(150_000);
  const dialogs = watchDialogs(page);
  const sent = watchRequests(page);
  const original = await outlineOf(world, "c3");
  await openChapter(page, "青绫纸");
  await say(page, `把「青绫纸」的章纲改成「${AI_OUTLINE}」`, "提好了。");
  const card = cards(page, 0).first();
  await card.getByRole("button", { name: "应用" }).click();
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  await expect.poll(() => outlineOf(world, "c3"), { timeout: 15_000 }).toBe(AI_OUTLINE);
  expect(sent.filter((one) => one.method === "POST" && one.path === "/change-items/adopt")).toHaveLength(1);
  expect(sent.filter((one) => one.method === "PUT" && one.path === "/chapters/c3/outline")).toEqual([]);
  expect(sent.filter((one) => one.method === "PATCH" && one.path.endsWith("/status"))).toEqual([]);
  dialogs.undo();
  await card.getByRole("button", { name: "撤回" }).click();
  await expect.poll(() => outlineOf(world, "c3"), { timeout: 15_000 }).toBe(original);
  expect(sent.filter((one) => one.method === "POST" && /\/change-items\/[^/]+\/undo$/.test(one.path))).toHaveLength(1);
  expect(sent.filter((one) => one.method === "POST" && one.path.endsWith("/revert"))).toEqual([]);
  expect(sent.filter((one) => one.method === "PUT" && one.path === "/chapters/c3/outline")).toEqual([]);
});

// ---------------------------------------------------------------------------
// 3. 改在场区间：作者点「应用」时那道门照旧弹
// ---------------------------------------------------------------------------

test("改在场区间、作者自己点「应用」：那道门照旧弹；按取消一字不写、不调后端、不多打点", async ({ page, world }) => {
  test.setTimeout(150_000);
  const sent = watchRequests(page);
  await openChapter(page, "青绫纸");
  // 沈砚在「青绫抵司」（t3）有一份描述；登场挪到「南市火后」（t4），那一份落到区间外——门要问。
  await say(page, "把设定卡「沈砚」的登场改到「南市火后」", "提好了。");
  const card = cards(page, 0).first();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  const points = await historyCount(world);
  await card.getByRole("button", { name: "应用" }).click();
  const gate = page.getByRole("dialog", { name: "登场区间确认" });
  await expect(gate).toBeVisible({ timeout: 15_000 });
  await gate.getByRole("button", { name: "取消" }).click();
  await expect(gate).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  expect((await readWork(world)).concepts.find((one) => one.id === "k1")?.existsFrom).toBeNull();
  expect(sent.filter((one) => one.path === "/change-items/adopt")).toEqual([]);
  expect(sent.filter((one) => one.method === "PATCH" && one.path.endsWith("/existence"))).toEqual([]);
  expect(await historyCount(world)).toBe(points);
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible();

  // 再点、按「仍然改」：走后端那一趟写成。
  await card.getByRole("button", { name: "应用" }).click();
  await gate.getByRole("button", { name: "仍然改" }).click();
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  expect((await readWork(world)).concepts.find((one) => one.id === "k1")?.existsFrom).toBe("t4");
  expect(sent.filter((one) => one.path === "/change-items/adopt")).toHaveLength(1);
  expect(sent.filter((one) => one.method === "PATCH" && one.path.endsWith("/existence"))).toEqual([]);
});

// ---------------------------------------------------------------------------
// 4. AI 那一路撞上作者正在打字
// ---------------------------------------------------------------------------

/** AI 采纳章纲那一刻，作者在章纲里打的那一笔正停在路上。交回那一笔、那一张卡、作者打进去的整份。 */
async function aiAdoptsOutlineWhileAuthorTypes(page: Page, world: World) {
  world.expectBaseChanged();
  const original = (await outlineOf(world, "c3")) ?? "";
  await openChapter(page, "青绫纸");
  await say(page, `把「青绫纸」的章纲改成「${AI_OUTLINE}」`, "提好了。");
  const card = cards(page, 0).first();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await leaveReview(page);
  await openOutlineView(page);

  const roundHeld = await holdRound(page);
  await composer(page).fill("可以，就这个");
  await page.getByRole("button", { name: "发送" }).click();
  await roundHeld.held;
  // 这一轮还没到后端：作者在章纲里打一句，那一笔保存拦在路上（底稿是原来那一份）。
  const save = await holdSave(page, "/chapters/c3/outline", "PUT");
  const typed = "作者在这里补了一句。";
  await appendTo(page, chapterOutline(page), typed);
  const request = await save.arrived;
  expect((request.postDataJSON() as { base?: { text?: string } }).base?.text).toBe(original);
  roundHeld.release();
  // AI 在后端写了那一格，清单上「已采纳」，书里是 AI 那一份。
  await expect(sidebar(page).getByText(/已采纳：改了章节「青绫纸」的章纲/).first()).toBeVisible({ timeout: 45_000 });
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  expect(await outlineOf(world, "c3")).toBe(AI_OUTLINE);
  const answered = await save.release();
  expect(answered.status()).toBe(409);
  return { card, mine: `${original}${typed}` };
}

test("AI 采纳章纲时作者正在打字：清单「已采纳」是真的、书里是 AI 的、作者的字在屏幕上、出那句话（拍图）；〔保留我的修改〕→ 书里是作者的，卡上「已经修改，无法撤回」", async ({ page, world }) => {
  test.setTimeout(240_000);
  const { card, mine } = await aiAdoptsOutlineWhileAuthorTypes(page, world);
  await expect(chapterOutline(page)).toHaveValue(mine);
  await expect(banner(page)).toContainText(`「第3章 青绫纸」的章纲${SENTENCE_TAIL}`, { timeout: 15_000 });
  await expect(page.locator('[data-conflict-inline="chapterOutline:c3"]')).toBeVisible();
  expect(await outlineOf(world, "c3")).toBe(AI_OUTLINE);
  await shoot(page, "3-ai-outline-collides-with-typing.png");

  await banner(page).getByRole("button", { name: "保留我的修改" }).click();
  await expect.poll(() => outlineOf(world, "c3"), { timeout: 15_000 }).toBe(mine);
  await expect(banner(page)).toHaveCount(0);
  await expect(card).toContainText("已经修改，无法撤回", { timeout: 15_000 });
});

test("AI 采纳章纲时作者正在打字：〔改用最新内容〕→ 屏幕换成 AI 那一份、作者那一份不再发；撤回照常撤得回", async ({ page, world }) => {
  test.setTimeout(240_000);
  const dialogs = watchDialogs(page);
  const sent = watchRequests(page);
  const original = (await outlineOf(world, "c3")) ?? "";
  const { card } = await aiAdoptsOutlineWhileAuthorTypes(page, world);
  await banner(page).getByRole("button", { name: "改用最新内容" }).click();
  await expect(chapterOutline(page)).toHaveValue(AI_OUTLINE, { timeout: 15_000 });
  await expect(banner(page)).toHaveCount(0);
  await page.waitForTimeout(1_000);
  expect(sent.filter((one) => one.method === "PUT" && one.path === "/chapters/c3/outline")).toHaveLength(1);
  expect(await outlineOf(world, "c3")).toBe(AI_OUTLINE);
  dialogs.undo();
  await card.getByRole("button", { name: "撤回" }).click();
  await expect.poll(() => outlineOf(world, "c3"), { timeout: 15_000 }).toBe(original);
  await expect(chapterOutline(page)).toHaveValue(original, { timeout: 15_000 });
});

test("AI 采纳卡片描述时作者正在打字：书里是 AI 的、作者的字在屏幕上、出那句话；〔保留我的修改〕→ 书里是作者的", async ({ page, world }) => {
  test.setTimeout(240_000);
  world.expectBaseChanged();
  const original = (await descriptionOf(world, "k2")) ?? "";
  await page.goto("/");
  await openCard(page, "巡夜司");
  await say(page, `把设定卡「巡夜司」的描述改成「${AI_DESCRIPTION}」`, "提好了。");
  const card = cards(page, 0).first();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await leaveReview(page);
  // 提议改的是初始那一版，作者也得在初始那一版上打字才是同一格：版本轴上点「初始」。
  await worldMain(page).getByRole("group", { name: "版本轴" }).getByRole("button", { name: /^查看 初始/ }).click();
  await expect(worldMain(page).getByText("这是初始版本，早于全部时间点。")).toBeVisible({ timeout: 15_000 });
  await expect(description(page)).toBeEditable({ timeout: 15_000 });

  const roundHeld = await holdRound(page);
  await composer(page).fill("可以，就这个");
  await page.getByRole("button", { name: "发送" }).click();
  await roundHeld.held;
  const save = await holdSave(page, "/cards/concept/k2/text", "PUT");
  const typed = "作者补的一句。";
  await appendTo(page, description(page), typed);
  const request = await Promise.race([
    save.arrived,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("作者在描述里打的那一笔保存 15 秒内没发出来")), 15_000)),
  ]);
  expect((request.postDataJSON() as { base?: { text?: string } }).base?.text).toBe(original);
  roundHeld.release();
  await expect(sidebar(page).getByText(/已采纳：改了设定卡「巡夜司」的描述/).first()).toBeVisible({ timeout: 45_000 });
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  expect(await descriptionOf(world, "k2")).toBe(AI_DESCRIPTION);
  expect((await save.release()).status()).toBe(409);

  await expect(description(page)).toHaveValue(`${original}${typed}`);
  await expect(banner(page)).toContainText(SENTENCE_TAIL, { timeout: 15_000 });
  await banner(page).getByRole("button", { name: "保留我的修改" }).click();
  await expect.poll(() => descriptionOf(world, "k2"), { timeout: 15_000 }).toBe(`${original}${typed}`);
  await expect(card).toContainText("已经修改，无法撤回", { timeout: 15_000 });
});

// ---------------------------------------------------------------------------
// 5. 防误报
// ---------------------------------------------------------------------------

test("防误报：AI 采纳章纲以后作者接着在章纲里打字，照常存上、一次都不撞（守卫不放过）", async ({ page, world }) => {
  test.setTimeout(180_000);
  await openChapter(page, "青绫纸");
  await say(page, `把「青绫纸」的章纲改成「${AI_OUTLINE}」`, "提好了。");
  await leaveReview(page);
  await openOutlineView(page);
  await say(page, "可以，就这个", /已采纳：改了章节「青绫纸」的章纲（能撤回）/);
  await expect(chapterOutline(page)).toHaveValue(AI_OUTLINE, { timeout: 15_000 });
  await appendTo(page, chapterOutline(page), "作者接着写。");
  await expect.poll(() => outlineOf(world, "c3"), { timeout: 15_000 }).toBe(`${AI_OUTLINE}作者接着写。`);
  await expect(banner(page)).toHaveCount(0);
});
