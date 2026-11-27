import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page, type Request, type Route } from "@playwright/test";
import { railItem } from "./lib/nav";
import { startDecideWorld, type World } from "./lib/world";

/**
 * 采纳搬到后端 · 第 6 批（收官：拆章 / 并章 / 拆节拍 / 并节拍 4 类 + 过渡老路收口，单子 order-adopt-b6），真浏览器 + 真后端（`startDecideWorld`）：
 *
 * 1. AI 拆章（`chapter.split`）：后端采纳后新章出现在章树（拍图 1：`01-ai-chapter-split.png`）→ 点「撤回」新章消失、原章恢复（拍图 2：`02-after-split-undo.png`）。
 * 2. AI 并章（`chapter.merge`）：后端采纳后被并章消失、保留章含两章正文（拍图 3：`03-ai-chapter-merge.png`）→ 点「撤回」两章复原。
 * 3. AI 拆节拍（`beat.split`）：后端采纳后新节拍出现 → 点「撤回」回到原节拍。
 * 4. AI 并节拍（`beat.merge`）：后端采纳后被并节拍消失、保留节拍合并范围 → 点「撤回」两节拍复原。
 * 5. 并发 / 冻结边界：
 *    - 拆章提议后作者改了正文 → AI「可以，就这个」后端直拒 `needs_author`（不覆盖作者文字，卡显示「原文已变」且无「应用」）；
 *    - 并章采纳往返在路上 → 屏幕显示「正在合并这几章…」且正文编辑区只读，回包落地后自动解冻恢复可编辑。
 *
 * 截图在 `.tmp/adopt-b6/`（1440×900，`VITE_AGENTATION=off`），收尾拷入 `worker-out/adopt-b6/shots/`。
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
const SHOTS = resolve(HERE, "../../.tmp/adopt-b6");
const UNDO_CONFIRM = "撤回这一条？作品会改回采纳之前的样子。";

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const tree = (page: Page): Locator => page.getByRole("complementary").first();
const round = (page: Page, index: number): Locator => sidebar(page).locator(`article[data-round-index="${index}"]`);
const cards = (page: Page, index: number): Locator => round(page, index).locator("[data-proposed-item-id] li[data-fold-block]");
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });

type BeatShape = {
  id: string;
  position: number;
  title: string;
  range: { start: number; end: number } | null;
};

type ChapterShape = {
  id: string;
  volumeId: string | null;
  position: number;
  title: string;
  text: string;
  beats: BeatShape[];
};

type WorkShape = {
  chapters: ChapterShape[];
};

async function api<T = unknown>(world: World, method: string, route: string, body?: unknown): Promise<T> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status} ${await response.clone().text()}`).toBe(true);
  return (await response.json()) as T;
}

const readWork = (world: World) => api<WorkShape>(world, "GET", "/work");

type SeenReq = { method: string; path: string; body: string | null };

function watchRequests(page: Page): SeenReq[] {
  const seen: SeenReq[] = [];
  page.on("request", (request: Request) => {
    const url = new URL(request.url());
    seen.push({ method: request.method(), path: url.pathname.replace(/^\/api/, ""), body: request.postData() });
  });
  return seen;
}

function watchDialogs(page: Page): { seen: string[]; undo: () => void } {
  const seen: string[] = [];
  let undoing = false;
  page.on("dialog", (dialog) => {
    seen.push(dialog.message());
    if (undoing && dialog.message() === UNDO_CONFIRM) {
      void dialog.accept();
    } else {
      void dialog.dismiss();
    }
  });
  return {
    seen,
    undo: () => {
      undoing = true;
    },
  };
}

async function openChapter(page: Page, title: string) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await tree(page).getByText(title, { exact: true }).click();
  await expect(composer(page)).toBeVisible();
}

async function leaveReview(page: Page) {
  const exit = page.locator("[data-proposal-bar]").getByRole("button", { name: "退出审阅" });
  await exit.waitFor({ state: "visible", timeout: 10_000 }).catch(() => undefined);
  if (await exit.isVisible()) await exit.click();
  await expect(exit).toHaveCount(0, { timeout: 10_000 });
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

const chapterTitles = async (world: World): Promise<string[]> =>
  (await readWork(world)).chapters
    .filter((one) => one.volumeId === "v1")
    .sort((a, b) => a.position - b.position)
    .map((one) => one.title);

const beatsOf = async (world: World, chapterId: string): Promise<BeatShape[]> => {
  const ch = (await readWork(world)).chapters.find((one) => one.id === chapterId);
  expect(ch, `找不到章 ${chapterId}`).toBeDefined();
  return [...(ch?.beats ?? [])].sort((a, b) => a.position - b.position);
};

// ---------------------------------------------------------------------------
// 1. AI 拆章（chapter.split）→ 新章出现（拍图 1）→ 撤回复原（拍图 2）
// ---------------------------------------------------------------------------

test("AI 拆章（chapter.split）：后端采纳后新章出现（拍图 1）→ 撤回恢复原章（拍图 2）；零老路请求", async ({ page, world }) => {
  test.setTimeout(180_000);
  const dialogs = watchDialogs(page);
  const sent = watchRequests(page);
  const beforeText = (await readWork(world)).chapters.find((one) => one.id === "c3")!.text;
  const beforeTitles = await chapterTitles(world);
  expect(beforeTitles).not.toContain("旧年青绫");

  await openChapter(page, "青绫纸");
  await say(page, "把「青绫纸」从「信是用旧年的青绫纸封的」拆出新章「旧年青绫」", "提好了。");
  const card = cards(page, 0).first();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await leaveReview(page);

  await say(page, "可以，就这个", /已采纳：把章节「青绫纸」拆出新章「旧年青绫」（能撤回）/);
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  await expect(card.getByRole("button", { name: "撤回" })).toBeVisible({ timeout: 15_000 });
  await expect(tree(page).getByText("旧年青绫", { exact: true })).toBeVisible({ timeout: 15_000 });

  const afterSplit = await readWork(world);
  const c3After = afterSplit.chapters.find((one) => one.id === "c3")!;
  const newChapter = afterSplit.chapters.find((one) => one.title === "旧年青绫");
  expect(newChapter).toBeDefined();
  expect(c3After.text).toContain("雨落到第三更才停");
  expect(c3After.text).not.toContain("信是用旧年的青绫纸封的");
  expect(newChapter!.text).toContain("信是用旧年的青绫纸封的");

  // AI 采纳走后端直写：零前端老路（/split、/decisions/、PATCH /status、前端 POST /change-items/adopt）。
  expect(dialogs.seen).toEqual([]);
  expect(sent.filter((one) => one.method === "POST" && one.path.endsWith("/split"))).toEqual([]);
  expect(sent.filter((one) => one.path.includes("/decisions/"))).toEqual([]);
  expect(sent.filter((one) => one.method === "PATCH" && one.path.endsWith("/status"))).toEqual([]);
  expect(sent.filter((one) => one.path === "/change-items/adopt")).toEqual([]);

  await shoot(page, "01-ai-chapter-split.png");

  // 点「撤回」：走后端 POST /change-items/{id}/undo，零 restore-structure / revert。
  dialogs.undo();
  await card.getByRole("button", { name: "撤回" }).click();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await expect(tree(page).getByText("旧年青绫", { exact: true })).toHaveCount(0, { timeout: 15_000 });

  await expect.poll(() => chapterTitles(world), { timeout: 15_000 }).toEqual(beforeTitles);
  const restoredText = (await readWork(world)).chapters.find((one) => one.id === "c3")!.text;
  expect(restoredText).toBe(beforeText);
  expect(sent.filter((one) => one.method === "POST" && one.path.endsWith("/undo"))).toHaveLength(1);
  expect(sent.filter((one) => one.path.endsWith("/restore-structure"))).toEqual([]);
  expect(sent.filter((one) => one.path.endsWith("/revert"))).toEqual([]);

  await shoot(page, "02-after-split-undo.png");
});

// ---------------------------------------------------------------------------
// 2. AI 并章（chapter.merge）→ 合并落地（拍图 3）→ 撤回两章复原
// ---------------------------------------------------------------------------

test("AI 并章（chapter.merge）：后端采纳后两章合并（拍图 3）→ 撤回恢复两章；零老路请求", async ({ page, world }) => {
  test.setTimeout(180_000);
  const dialogs = watchDialogs(page);
  const sent = watchRequests(page);
  const before = await readWork(world);
  const c1Before = before.chapters.find((one) => one.id === "c1")!.text;
  const c2Before = before.chapters.find((one) => one.id === "c2")!.text;
  const beforeTitles = await chapterTitles(world);

  await openChapter(page, "入司");
  await say(page, "把「入司」和「名册」合成一章", "提好了。");
  const card = cards(page, 0).first();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await leaveReview(page);

  await say(page, "可以，就这个", /已采纳：把章节「.+」合并为「入司」（能撤回）/);
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  await expect(card.getByRole("button", { name: "撤回" })).toBeVisible({ timeout: 15_000 });
  await expect(tree(page).locator('[data-chapter-block="c2"]')).toHaveCount(0, { timeout: 15_000 });

  const afterMerge = await readWork(world);
  expect(afterMerge.chapters.some((one) => one.id === "c2")).toBe(false);
  const c1Merged = afterMerge.chapters.find((one) => one.id === "c1")!.text;
  expect(c1Merged).toContain(c1Before);
  expect(c1Merged).toContain(c2Before);
  await expect(page.getByRole("textbox", { name: "章节正文" })).toContainText(c2Before, { timeout: 15_000 });

  expect(dialogs.seen).toEqual([]);
  expect(sent.filter((one) => one.method === "POST" && one.path.endsWith("/merge"))).toEqual([]);
  expect(sent.filter((one) => one.path.includes("/decisions/"))).toEqual([]);
  expect(sent.filter((one) => one.method === "PATCH" && one.path.endsWith("/status"))).toEqual([]);
  expect(sent.filter((one) => one.path === "/change-items/adopt")).toEqual([]);

  await shoot(page, "03-ai-chapter-merge.png");

  // 撤回并章：c2 插回，两章正文回到原样。
  dialogs.undo();
  await card.getByRole("button", { name: "撤回" }).click();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await expect(tree(page).locator('[data-chapter-block="c2"]')).toHaveCount(1, { timeout: 15_000 });

  await expect.poll(() => chapterTitles(world), { timeout: 15_000 }).toEqual(beforeTitles);
  const restored = await readWork(world);
  expect(restored.chapters.find((one) => one.id === "c1")!.text).toBe(c1Before);
  expect(restored.chapters.find((one) => one.id === "c2")!.text).toBe(c2Before);
  expect(sent.filter((one) => one.method === "POST" && one.path.endsWith("/undo"))).toHaveLength(1);
  expect(sent.filter((one) => one.path.endsWith("/restore-structure"))).toEqual([]);
  expect(sent.filter((one) => one.path.endsWith("/revert"))).toEqual([]);
});

// ---------------------------------------------------------------------------
// 3. AI 拆节拍（beat.split）→ 新节拍出现 → 撤回恢复原节拍
// ---------------------------------------------------------------------------

test("AI 拆节拍（beat.split）：后端采纳后新节拍出现 → 撤回恢复原节拍", async ({ page, world }) => {
  test.setTimeout(180_000);
  const dialogs = watchDialogs(page);
  const sent = watchRequests(page);
  const beforeBeats = await beatsOf(world, "c3");
  expect(beforeBeats.map((one) => one.title)).toEqual(["雨停", "未拆的信", "南市火光"]);

  await openChapter(page, "青绫纸");
  // 「南市火光」（b6）跨第 3–7 段，从第 5 段「伍长应声下去」拆出新节拍「廊下铜铃」（落在段界上）。
  await say(page, "把节拍「南市火光」从「伍长应声下去」拆出新节拍「廊下铜铃」", "提好了。");
  const card = cards(page, 0).first();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await leaveReview(page);

  await say(page, "可以，就这个", /已采纳：把节拍「南市火光」拆出新节拍「廊下铜铃」（能撤回）/);
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  await expect(card.getByRole("button", { name: "撤回" })).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await beatsOf(world, "c3")).map((one) => one.title), { timeout: 15_000 }).toEqual([
    "雨停",
    "未拆的信",
    "南市火光",
    "廊下铜铃",
  ]);
  expect(sent.filter((one) => one.method === "POST" && one.path.endsWith("/split"))).toEqual([]);
  expect(sent.filter((one) => one.path.includes("/decisions/"))).toEqual([]);

  dialogs.undo();
  await card.getByRole("button", { name: "撤回" }).click();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => beatsOf(world, "c3"), { timeout: 15_000 }).toEqual(beforeBeats);
  expect(sent.filter((one) => one.method === "POST" && one.path.endsWith("/undo"))).toHaveLength(1);
  expect(sent.filter((one) => one.path.endsWith("/restore-structure"))).toEqual([]);
});

// ---------------------------------------------------------------------------
// 4. AI 并节拍（beat.merge）→ 节拍合并 → 撤回恢复原节拍
// ---------------------------------------------------------------------------

test("AI 并节拍（beat.merge）：后端采纳后节拍合并 → 撤回恢复原节拍", async ({ page, world }) => {
  test.setTimeout(180_000);
  const dialogs = watchDialogs(page);
  const sent = watchRequests(page);
  const beforeBeats = await beatsOf(world, "c3");
  expect(beforeBeats.map((one) => one.title)).toEqual(["雨停", "未拆的信", "南市火光"]);

  await openChapter(page, "青绫纸");
  await say(page, "把节拍「雨停」和「未拆的信」合成一个节拍", "提好了。");
  const card = cards(page, 0).first();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await leaveReview(page);

  await say(page, "可以，就这个", /已采纳：把节拍「.+」合并为「雨停」（能撤回）/);
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  await expect(card.getByRole("button", { name: "撤回" })).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await beatsOf(world, "c3")).map((one) => one.title), { timeout: 15_000 }).toEqual([
    "雨停",
    "南市火光",
  ]);
  const mergedRange = (await beatsOf(world, "c3"))[0]?.range;
  expect(mergedRange).toEqual({ start: 0, end: 103 });
  expect(sent.filter((one) => one.method === "POST" && one.path.endsWith("/merge"))).toEqual([]);
  expect(sent.filter((one) => one.path.includes("/decisions/"))).toEqual([]);

  dialogs.undo();
  await card.getByRole("button", { name: "撤回" }).click();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => beatsOf(world, "c3"), { timeout: 15_000 }).toEqual(beforeBeats);
  expect(sent.filter((one) => one.method === "POST" && one.path.endsWith("/undo"))).toHaveLength(1);
  expect(sent.filter((one) => one.path.endsWith("/restore-structure"))).toEqual([]);
});

// ---------------------------------------------------------------------------
// 5. 并发 / 冻结边界：作者改稿后 AI 不覆盖 + 并章往返期间正文冻结与恢复
// ---------------------------------------------------------------------------

test("并发边界：拆章提议后作者改正文 → AI 直拒不覆盖", async ({ page, world }) => {
  test.setTimeout(180_000);
  const sent = watchRequests(page);
  const beforeText = (await readWork(world)).chapters.find((one) => one.id === "c3")!.text;

  await openChapter(page, "青绫纸");
  await say(page, "把「青绫纸」从「信是用旧年的青绫纸封的」拆出新章「旧年青绫」", "提好了。");
  const splitCard = cards(page, 0).first();
  await expect(splitCard.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await leaveReview(page);

  const editedText = `${beforeText}\n\n作者新补一句。`;
  await api(world, "PUT", "/chapters/c3/text", { text: editedText });

  await say(page, "可以，就这个", /没采纳：/);
  const afterRefuse = await readWork(world);
  expect(afterRefuse.chapters.some((one) => one.title === "旧年青绫")).toBe(false);
  expect(afterRefuse.chapters.find((one) => one.id === "c3")!.text).toBe(editedText);
  expect(sent.filter((one) => one.path.includes("/decisions/"))).toEqual([]);
});

test("冻结边界：并章采纳往返在路上时冻结正文提示「正在合并这几章…」，落地后自动解冻", async ({ page, world }) => {
  test.setTimeout(180_000);
  await openChapter(page, "入司");
  await say(page, "把「入司」和「名册」合成一章", "提好了。");
  const mergeCard = cards(page, 0).first();
  await expect(mergeCard.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await leaveReview(page);

  let holdReached!: () => void;
  const reached = new Promise<void>((resolve) => {
    holdReached = resolve;
  });
  let releaseAdopt!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseAdopt = resolve;
  });
  await page.route("**/api/change-items/adopt", async (route: Route) => {
    holdReached();
    await gate;
    await route.continue();
  });

  await mergeCard.getByRole("button", { name: "应用" }).click();
  await reached;
  await expect(page.getByText("正在合并这几章…")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("textbox", { name: "章节正文" })).toHaveAttribute("contenteditable", "false");

  releaseAdopt();
  await expect(page.getByText("正在合并这几章…")).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByRole("textbox", { name: "章节正文" })).toHaveAttribute("contenteditable", "true", { timeout: 15_000 });
  await expect(mergeCard).toContainText("已采纳", { timeout: 15_000 });
  await expect(tree(page).locator('[data-chapter-block="c2"]')).toHaveCount(0, { timeout: 15_000 });
  expect((await readWork(world)).chapters.some((one) => one.id === "c2")).toBe(false);
});
