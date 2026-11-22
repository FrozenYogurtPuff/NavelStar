import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startSampleWorld, type World } from "./lib/world";
import { historyPage, openBookHistory, railItem } from "./lib/nav";

/**
 * 失败句（单 copy-pass A 段第 1、6 条）：同一个后端失败，在时间线「拿回」、删完底下那一条「撤回删除」、「只恢复当前项」三处，说的是同一种话——
 * 「{前缀}{后端那一句}。」，不叠「服务返回了错误：」。撤回时后端回 404，说后端那一句（不带内部词）。
 *
 * 真后端、样书；只有失败的那一下用 `page.route` 回同一个 409 / 404（回包形状照后端 `{"error", "detail"}`）：三处要的是**同一个**失败，
 * 真后端在三条路上造不出同一句。
 *
 * 404 带中文 detail 三处各一条（撤回删除那一条带截图）：A 段补 1 之后只有这一种分得出三处走没走同一个函数。
 *
 * 截图在仓库的 `.tmp/failure-lines/`：同一个 409 在三处的失败句、撤回时 404 的那一句。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/failure-lines");

const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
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
test.use({ viewport: { width: 1440, height: 1000 } });

/** 后端拿不回时那一句：只放原因句、不带前缀（CONTROL 11-12：前缀一律前端加；~~「复原不了：……」~~）。 */
const SENTENCE = "一并删除的关系卡另一端的设定卡已被删除。";
const CONFLICT = (error: string, detail: string) => ({ status: 409, contentType: "application/json", body: JSON.stringify({ error, detail }) });
/** 撤回时那一条删除记录已经不在了：后端 404 的那一句（单 copy-pass A 段 be 第 2 条不带「墓碑」；B 段 be COPYB 改成这一句）。 */
const GONE_SENTENCE = "这条删除记录不存在。";

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status} ${await response.clone().text()}`).toBe(true);
  return response.json();
}

const acceptDialogs = (page: Page) => page.on("dialog", (dialog) => void dialog.accept());
const undoBar = (page: Page): Locator => page.locator("[data-delete-undo]");
/** 删完底下那一行 5 秒后自己收（作者 11-21）：后面还要点「撤回删除」的那两条，先把指针停在那一行的字上（停着不收）。 */
const holdUndoBar = (page: Page) => undoBar(page).locator("[data-delete-undo-note]").hover();
/**
 * 撤回失败那一句不自己收（CONTROL 11-21，单子 order-undo-toast「交活回复」；~~同样 5 秒后收~~）：指针挪开、焦点离开这一行，在页面里过 6 秒，那一句还在。
 * 时间在页面里量（`performance.now()`），同 undo-toast.spec。
 */
async function failureStays(page: Page, text: string) {
  await page.mouse.move(2, 2);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const since = await page.evaluate(() => performance.now());
  await page.waitForFunction((start) => performance.now() - start >= 6_000, since, { timeout: 20_000 });
  await expect(undoBar(page).locator("[data-delete-undo-note]")).toHaveText(text);
}
/** 点 × 才没（这一叠一起放下）。 */
async function closeUndoBar(page: Page) {
  await undoBar(page).getByRole("button", { name: "关闭" }).click();
  await expect(undoBar(page)).toHaveCount(0);
}

async function openWrite(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await expect(page.getByRole("complementary").first()).toBeVisible();
}

async function deleteChapterInTree(page: Page, id: string) {
  const row = page.locator(`[data-chapter-block="${id}"] [data-chapter-row]`).first();
  await row.hover();
  await row.getByRole("button", { name: /^删除「/ }).click();
}

async function openHistory(page: Page): Promise<Locator> {
  // ~~正文按钮条 ▤「查看历史版本」开面板~~：▤ 换成「本章历史」（落到单项 · 这一章，作者 11-15）；看版本列表从图标栏「历史」进「全书」。
  const history = await openBookHistory(page);
  await expect(historyPage(page)).toBeVisible();
  return history;
}

async function shoot(target: Locator, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await target.page().mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 拿回删除那条口子（`POST /tombstones/{id}/restore`）这一下回 `answer`。 */
async function failRestore(page: Page, answer: { status: number; contentType: string; body: string }) {
  await page.route("**/api/tombstones/*/restore", async (route) => {
    if (route.request().method() === "POST") await route.fulfill(answer);
    else await route.fallback();
  });
}

test("同一个 409，时间线「撤回删除」：撤回删除失败：{后端那一句原因}", async ({ page, world }) => {
  await api(world, "DELETE", "/chapters/c2?tombstone=1");
  await failRestore(page, CONFLICT("already_modified", SENTENCE));
  await page.goto("/");
  const history = await openHistory(page);
  await history.locator("[data-deletion-id]").filter({ hasText: "名册" }).click();
  await history.locator("[data-deletion-restore]").click();
  const notice = history.getByRole("status").first();
  await expect(notice).toHaveText(`撤回删除失败：${SENTENCE}`);
  await shoot(page.locator("[data-workbench]"), "1-409-timeline.png");
});

test("同一个 409，删完底下那一条「撤回删除」：撤回删除失败：{后端那一句原因}；这一句不自己收（过 6 秒还在），点 × 才没", async ({ page, world }) => {
  acceptDialogs(page);
  await openWrite(page);
  await deleteChapterInTree(page, "c2");
  await holdUndoBar(page);
  await expect.poll(async () => ((await api(world, "GET", "/work")) as { chapters: { id: string }[] }).chapters.some((one) => one.id === "c2")).toBe(false);
  await failRestore(page, CONFLICT("already_modified", SENTENCE));
  await undoBar(page).getByRole("button", { name: "撤回删除「第2章 名册」", exact: true }).click();
  await expect(undoBar(page).locator("[data-delete-undo-note]")).toHaveText(`撤回删除失败：${SENTENCE}`);
  await failureStays(page, `撤回删除失败：${SENTENCE}`);
  await shoot(undoBar(page), "2-409-undo-bar.png");
  await closeUndoBar(page);
});

test("同一个 409，「只恢复当前项」：恢复失败：{后端那一句原因}", async ({ page, world }) => {
  await api(world, "PUT", "/cards/concept/k1/text", { timePointId: null, text: "早上的说明。" });
  await api(world, "POST", "/history", { label: "早上" });
  await api(world, "PUT", "/cards/concept/k1/text", { timePointId: null, text: "现在的说明。" });
  await page.route("**/api/history/*/take-back*", async (route) => {
    if (route.request().method() === "POST") await route.fulfill(CONFLICT("cannot_take_back", SENTENCE));
    else await route.fallback();
  });
  await page.goto("/");
  const history = await openHistory(page);
  await history.locator("[data-version-id]:not([data-version-id='current'])").filter({ hasText: "早上" }).first().click();
  await history.getByRole("button", { name: "和当前比", exact: true }).click();
  await history.locator('[data-change-row="concept:k1"]').click();
  await history.locator('[data-take-back-item="concept:k1"]').click();
  const dialog = page.getByRole("dialog", { name: "只恢复当前项" });
  await expect(dialog.locator("[data-take-back-action]")).toBeVisible();
  await dialog.locator("[data-take-back-run]").click();
  await expect(dialog.locator("[data-take-back-note]")).toHaveText(`恢复失败：${SENTENCE}`);
  await shoot(dialog, "3-409-take-back.png");
});

/** 打开「只恢复当前项」那个框（早上那一份、设定卡 k1）：几条共用。 */
async function openTakeBack(page: Page, world: World) {
  await api(world, "PUT", "/cards/concept/k1/text", { timePointId: null, text: "早上的说明。" });
  await api(world, "POST", "/history", { label: "早上" });
  await api(world, "PUT", "/cards/concept/k1/text", { timePointId: null, text: "现在的说明。" });
  await page.goto("/");
  const history = await openHistory(page);
  await history.locator("[data-version-id]:not([data-version-id='current'])").filter({ hasText: "早上" }).first().click();
  await history.getByRole("button", { name: "和当前比", exact: true }).click();
  await history.locator('[data-change-row="concept:k1"]').click();
  await history.locator('[data-take-back-item="concept:k1"]').click();
  return page.getByRole("dialog", { name: "只恢复当前项" });
}

/*
  只恢复当前项那几句后端只回原因句（be 1b266ff，CONTROL 11-12：前缀一律前端加）：预览就看得出拿不回时「无法恢复：{原因}」（同时间线「无法撤回删除：」）；
  牵连没勾全 409 `needs_more` 时「恢复失败：{原因}」（同拿不回那一路）。两句都只一层前缀。
*/
test("预览就看得出拿不回：无法恢复：{后端那一句原因}", async ({ page, world }) => {
  const why = "原来的上一级现在位于当前项之下。";
  await page.route("**/api/history/*/take-back*", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), canTakeBack: false, why } });
  });
  const dialog = await openTakeBack(page, world);
  await expect(dialog.locator("[data-take-back-why]")).toHaveText(`无法恢复：${why}`);
  await expect(dialog.locator("[data-take-back-run]")).toBeDisabled();
  await shoot(dialog, "6-preview-cannot.png");
});

test("牵连没勾全（409 needs_more）：恢复失败：{后端那一句原因}，框重新预览", async ({ page, world }) => {
  const detail = "勾选的「巡夜司」不是恢复当前项所需的。";
  await page.route("**/api/history/*/take-back*", async (route) => {
    if (route.request().method() === "POST") await route.fulfill(CONFLICT("needs_more", detail));
    else await route.fallback();
  });
  const dialog = await openTakeBack(page, world);
  await expect(dialog.locator("[data-take-back-action]")).toBeVisible();
  await dialog.locator("[data-take-back-run]").click();
  await expect(dialog.locator("[data-take-back-note]")).toHaveText(`恢复失败：${detail}`);
  await expect(dialog.locator("[data-take-back-note]")).not.toContainText("恢复失败：恢复失败：");
});

test("撤回时那一条删除记录已经不在了（404）：撤回删除失败：{后端那一句}；这一句不自己收（过 6 秒还在），点 × 才没", async ({ page, world }) => {
  acceptDialogs(page);
  await openWrite(page);
  await deleteChapterInTree(page, "c2");
  await holdUndoBar(page);
  await expect.poll(async () => ((await api(world, "GET", "/work")) as { chapters: { id: string }[] }).chapters.some((one) => one.id === "c2")).toBe(false);
  await failRestore(page, { status: 404, contentType: "application/json", body: JSON.stringify({ error: "not_found", detail: GONE_SENTENCE }) });
  await undoBar(page).getByRole("button", { name: "撤回删除「第2章 名册」", exact: true }).click();
  const note = undoBar(page).locator("[data-delete-undo-note]");
  await expect(note).toHaveText(`撤回删除失败：${GONE_SENTENCE}`);
  await expect(note).not.toContainText("墓碑");
  await failureStays(page, `撤回删除失败：${GONE_SENTENCE}`);
  await shoot(undoBar(page), "4-404-undo-bar.png");
  await closeUndoBar(page);
});

/*
  404 带中文 detail（单 copy-pass A 段补 1 之后）：`reasonOf` 对中文 409 也原样了，只有 409 分不出三处走没走 `actionFailedLine`（刀 k1 9aa3c7a 那一轮没红）。
  404 那一支两条路说的不一样：走那个函数是「{前缀}{后端那一句}」，不走是 `reasonOf` 的「内容已不存在。」。时间线、只恢复当前项各钉一条（撤回删除那一条在上面）。
*/
test("404 带中文 detail，时间线「撤回删除」：撤回删除失败：{后端那一句}（不是「内容已不存在。」）", async ({ page, world }) => {
  await api(world, "DELETE", "/chapters/c2?tombstone=1");
  await failRestore(page, { status: 404, contentType: "application/json", body: JSON.stringify({ error: "not_found", detail: GONE_SENTENCE }) });
  await page.goto("/");
  const history = await openHistory(page);
  await history.locator("[data-deletion-id]").filter({ hasText: "名册" }).click();
  await history.locator("[data-deletion-restore]").click();
  await expect(history.getByRole("status").first()).toHaveText(`撤回删除失败：${GONE_SENTENCE}`);
});

test("404 带中文 detail，「只恢复当前项」：恢复失败：{后端那一句}（不是「内容已不存在。」）", async ({ page, world }) => {
  // 后端这一路 404 现在回的是英文；这里注一句中文，钉的是「前缀 + 后端那一句」这一种拼法。
  const gone = "那一份存档已经不在了。";
  await api(world, "PUT", "/cards/concept/k1/text", { timePointId: null, text: "早上的说明。" });
  await api(world, "POST", "/history", { label: "早上" });
  await api(world, "PUT", "/cards/concept/k1/text", { timePointId: null, text: "现在的说明。" });
  await page.route("**/api/history/*/take-back*", async (route) => {
    if (route.request().method() === "POST") await route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: "not_found", detail: gone }) });
    else await route.fallback();
  });
  await page.goto("/");
  const history = await openHistory(page);
  await history.locator("[data-version-id]:not([data-version-id='current'])").filter({ hasText: "早上" }).first().click();
  await history.getByRole("button", { name: "和当前比", exact: true }).click();
  await history.locator('[data-change-row="concept:k1"]').click();
  await history.locator('[data-take-back-item="concept:k1"]').click();
  const dialog = page.getByRole("dialog", { name: "只恢复当前项" });
  await expect(dialog.locator("[data-take-back-action]")).toBeVisible();
  await dialog.locator("[data-take-back-run]").click();
  await expect(dialog.locator("[data-take-back-note]")).toHaveText(`恢复失败：${gone}`);
});
