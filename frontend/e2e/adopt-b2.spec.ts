import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page, type Request } from "@playwright/test";
import { railItem } from "./lib/nav";
import { startDecideWorld, type World } from "./lib/world";

/**
 * 采纳搬到后端 · 第 2 批（新增 15 类，单子 order-adopt-b2）：
 * 挑真书里最多的四类新增（新建设定卡、新增节拍、新增计划节点、新增故事线），真浏览器 + 真后端（`startDecideWorld`）：
 * 1. AI 新建设定卡（`card.add`）→ 设定卡页看得到 → 拍图 `1-ai-card-added.png` → 点「撤回」→ 消失 → 拍图 `2-ai-card-undone.png`；
 * 2. AI 新增节拍（`beat.add`）→ 章树里出现 → 点「撤回」→ 消失；
 * 3. AI 新增计划节点（`plan.node.add`）→ 故事线页看得到 → 点「撤回」→ 消失；
 * 4. AI 新增故事线（`story_line.add`）→ 故事线页出现新线 → 点「撤回」→ 消失；
 * 5. 作者自己点「应用」（`card.add`）→ 只发 `POST /change-items/adopt`（不发 `POST /concepts` / `PATCH …/status` / `POST /history`）→ 设定卡页出现 → 点「撤回」→ 只发 `POST /change-items/{id}/undo`（不发 `DELETE` / `…/revert`）。
 *
 * 截图在仓库 `.tmp/fe-adopt-b2/`（1440×900，`VITE_AGENTATION=off`）。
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
const SHOTS = resolve(HERE, "../../.tmp/fe-adopt-b2");
const UNDO_CONFIRM = "撤回这一条？作品会改回采纳之前的样子。";

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const tree = (page: Page): Locator => page.getByRole("complementary").first();
const round = (page: Page, index: number): Locator => sidebar(page).locator(`article[data-round-index="${index}"]`);
const cards = (page: Page, index: number): Locator => round(page, index).locator("[data-proposed-item-id] li[data-fold-block]");
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
const worldList = (page: Page): Locator => page.locator("[data-world-list]");
const worldMain = (page: Page): Locator => page.locator("[data-world-main]");
const outlineTree = (page: Page): Locator => page.getByRole("tree", { name: "故事线大纲" });

type WorkShape = {
  concepts: { id: string; title: string; type: string; description: string }[];
  chapters: { id: string; title: string; beats: { id: string; title: string }[] }[];
  lines: { id: string; title: string }[];
  nodes: { id: string; lineId: string; title: string }[];
};

async function readWork(world: World): Promise<WorkShape> {
  const response = await fetch(`${world.backendBase}/work`);
  expect(response.ok).toBe(true);
  return (await response.json()) as WorkShape;
}

function watchRequests(page: Page): { method: string; path: string }[] {
  const seen: { method: string; path: string }[] = [];
  page.on("request", (request: Request) => {
    const url = new URL(request.url());
    seen.push({ method: request.method(), path: url.pathname.replace(/^\/api/, "") });
  });
  return seen;
}

async function openChapter(page: Page, title: string) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await tree(page).getByText(title, { exact: true }).click();
  await expect(composer(page)).toBeVisible();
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

test("AI 新建设定卡（card.add）：后端采纳后设定卡页立即可见（拍图）→ 点「撤回」干净移除（拍图）", async ({ page, world }) => {
  test.setTimeout(180_000);
  const dialogs: string[] = [];
  let undoing = false;
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    if (undoing && dialog.message() === UNDO_CONFIRM) void dialog.accept();
    else void dialog.dismiss();
  });
  const sent = watchRequests(page);

  await openChapter(page, "对质");
  await say(page, "新建设定卡「周掌柜」", "提好了。");
  const card = cards(page, 0).first();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  expect((await readWork(world)).concepts.some((one) => one.title === "周掌柜")).toBe(false);

  await say(page, "可以，就这个", /已采纳：新建了设定卡「周掌柜」（能撤回）/);
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  await expect(card.getByRole("button", { name: "撤回" })).toBeVisible({ timeout: 15_000 });
  expect(dialogs).toEqual([]);
  // 后端在 decide_proposals 内直接写入：前端不发 POST /concepts、不发 PATCH /status、不发 /change-items/adopt。
  expect(sent.filter((one) => one.method === "POST" && one.path === "/concepts")).toEqual([]);
  expect(sent.filter((one) => one.method === "PATCH" && one.path.endsWith("/status"))).toEqual([]);
  expect(sent.filter((one) => one.path === "/change-items/adopt")).toEqual([]);

  const added = (await readWork(world)).concepts.find((one) => one.title === "周掌柜");
  expect(added).toBeDefined();

  // 切到设定卡页，点开新建的「周掌柜」，左侧列表 + 中间卡详情 + 右侧协作栏同框截第 1 张图。
  await railItem(page, "设定卡").click();
  await expect(worldList(page)).toBeVisible({ timeout: 15_000 });
  const row = worldList(page).getByRole("button", { name: "周掌柜", exact: true });
  await expect(row).toBeVisible({ timeout: 15_000 });
  await row.click();
  await expect(worldMain(page).getByRole("textbox", { name: "设定标题" })).toHaveValue("周掌柜", { timeout: 15_000 });
  await expect(worldMain(page).getByRole("textbox", { name: "描述" })).toHaveValue("巡夜司外勤档录，掌夜巡名册。", { timeout: 15_000 });
  await page.waitForLoadState("networkidle");
  await shoot(page, "1-ai-card-added.png");

  // 点「撤回」：走 POST /change-items/{id}/undo，不发 DELETE /concepts、不发 /revert。
  undoing = true;
  await card.getByRole("button", { name: "撤回" }).click();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await expect(worldList(page).getByRole("button", { name: "周掌柜", exact: true })).toHaveCount(0, { timeout: 15_000 });
  expect((await readWork(world)).concepts.some((one) => one.title === "周掌柜")).toBe(false);
  expect(dialogs).toEqual([UNDO_CONFIRM]);
  expect(sent.some((one) => one.method === "POST" && /^\/change-items\/[^/]+\/undo$/.test(one.path))).toBe(true);
  expect(sent.filter((one) => one.method === "DELETE")).toEqual([]);
  expect(sent.filter((one) => one.path.endsWith("/revert"))).toEqual([]);
  await page.waitForLoadState("networkidle");
  await shoot(page, "2-ai-card-undone.png");
});

test("AI 新增节拍（beat.add）：后端采纳后章树立即出现 → 点「撤回」干净移除", async ({ page, world }) => {
  test.setTimeout(180_000);
  const sent = watchRequests(page);
  await openChapter(page, "青绫纸");
  await say(page, "在「青绫纸」里新添节拍「雨夜密信」", "提好了。");
  const card = cards(page, 0).first();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });

  await say(page, "可以，就这个", /已采纳：在「青绫纸」里新增了节拍「雨夜密信」（能撤回）/);
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  await expect(tree(page).getByText("雨夜密信", { exact: true })).toHaveCount(1, { timeout: 15_000 });
  expect(
    (await readWork(world)).chapters.find((one) => one.id === "c3")?.beats.some((beat) => beat.title === "雨夜密信"),
  ).toBe(true);
  expect(sent.filter((one) => one.method === "POST" && one.path.endsWith("/beats"))).toEqual([]);
  expect(sent.filter((one) => one.method === "PATCH" && one.path.endsWith("/status"))).toEqual([]);

  page.once("dialog", (dialog) => void dialog.accept());
  await card.getByRole("button", { name: "撤回" }).click();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await expect(tree(page).getByText("雨夜密信", { exact: true })).toHaveCount(0, { timeout: 15_000 });
  expect(
    (await readWork(world)).chapters.find((one) => one.id === "c3")?.beats.some((beat) => beat.title === "雨夜密信"),
  ).toBe(false);
  expect(sent.some((one) => one.method === "POST" && /^\/change-items\/[^/]+\/undo$/.test(one.path))).toBe(true);
  expect(sent.filter((one) => one.method === "DELETE")).toEqual([]);
});

test("AI 新增计划节点（plan.node.add）：后端采纳后故事线页立即可见 → 点「撤回」干净移除", async ({ page, world }) => {
  test.setTimeout(180_000);
  const sent = watchRequests(page);
  await openChapter(page, "对质");
  await say(page, "在「主线」线上新添计划节点「核对出库单」", "提好了。");
  const card = cards(page, 0).first();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });

  await say(page, "可以，就这个", /已采纳：新增了计划节点「核对出库单」（能撤回）/);
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  expect((await readWork(world)).nodes.some((one) => one.title === "核对出库单")).toBe(true);
  expect(sent.filter((one) => one.method === "POST" && one.path === "/plan-nodes")).toEqual([]);
  expect(sent.filter((one) => one.method === "PATCH" && one.path.endsWith("/status"))).toEqual([]);

  await railItem(page, "故事线").click();
  await expect(outlineTree(page)).toBeVisible({ timeout: 15_000 });
  const mainLine = outlineTree(page).getByRole("region", { name: "主线", exact: true });
  await expect.poll(
    () =>
      mainLine
        .locator('textarea[aria-label$=" 标题"]')
        .evaluateAll((fields) => fields.map((el) => (el as HTMLTextAreaElement).value)),
    { timeout: 15_000 },
  ).toContain("核对出库单");

  page.once("dialog", (dialog) => void dialog.accept());
  await card.getByRole("button", { name: "撤回" }).click();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await expect.poll(
    () =>
      mainLine
        .locator('textarea[aria-label$=" 标题"]')
        .evaluateAll((fields) => fields.map((el) => (el as HTMLTextAreaElement).value)),
    { timeout: 15_000 },
  ).not.toContain("核对出库单");
  expect((await readWork(world)).nodes.some((one) => one.title === "核对出库单")).toBe(false);
  expect(sent.some((one) => one.method === "POST" && /^\/change-items\/[^/]+\/undo$/.test(one.path))).toBe(true);
  expect(sent.filter((one) => one.method === "DELETE")).toEqual([]);
});

test("AI 新增故事线（story_line.add）：后端采纳后故事线页出现新线 → 点「撤回」干净移除", async ({ page, world }) => {
  test.setTimeout(180_000);
  const sent = watchRequests(page);
  await openChapter(page, "对质");
  await say(page, "新添故事线「南市旧账」", "提好了。");
  const card = cards(page, 0).first();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });

  await say(page, "可以，就这个", /已采纳：新增了故事线「南市旧账」（能撤回）/);
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  expect((await readWork(world)).lines.some((one) => one.title === "南市旧账")).toBe(true);
  expect(sent.filter((one) => one.method === "POST" && one.path === "/story-lines")).toEqual([]);
  expect(sent.filter((one) => one.method === "PATCH" && one.path.endsWith("/status"))).toEqual([]);

  await railItem(page, "故事线").click();
  await expect(outlineTree(page)).toBeVisible({ timeout: 15_000 });
  await expect(outlineTree(page).getByRole("region", { name: "南市旧账", exact: true })).toBeVisible({ timeout: 15_000 });

  page.once("dialog", (dialog) => void dialog.accept());
  await card.getByRole("button", { name: "撤回" }).click();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await expect(outlineTree(page).getByRole("region", { name: "南市旧账", exact: true })).toHaveCount(0, { timeout: 15_000 });
  expect((await readWork(world)).lines.some((one) => one.title === "南市旧账")).toBe(false);
  expect(sent.some((one) => one.method === "POST" && /^\/change-items\/[^/]+\/undo$/.test(one.path))).toBe(true);
  expect(sent.filter((one) => one.method === "DELETE")).toEqual([]);
});

test("作者自己点「应用」（card.add）：发 POST /change-items/adopt 接书出现 → 点「撤回」发 POST …/undo 移除", async ({ page, world }) => {
  test.setTimeout(180_000);
  const sent = watchRequests(page);
  await openChapter(page, "对质");
  await say(page, "新建设定卡「陆主簿」", "提好了。");
  const card = cards(page, 0).first();
  const apply = card.getByRole("button", { name: "应用" });
  await expect(apply).toBeVisible({ timeout: 15_000 });

  await apply.click();
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  expect(sent.filter((one) => one.method === "POST" && one.path === "/change-items/adopt")).toHaveLength(1);
  expect(sent.filter((one) => one.method === "POST" && one.path === "/concepts")).toEqual([]);
  expect(sent.filter((one) => one.method === "PATCH" && one.path.endsWith("/status"))).toEqual([]);
  expect(sent.filter((one) => one.method === "POST" && one.path === "/history")).toEqual([]);
  expect((await readWork(world)).concepts.some((one) => one.title === "陆主簿")).toBe(true);

  await railItem(page, "设定卡").click();
  await expect(worldList(page).getByRole("button", { name: "陆主簿", exact: true })).toBeVisible({ timeout: 15_000 });

  page.once("dialog", (dialog) => void dialog.accept());
  await card.getByRole("button", { name: "撤回" }).click();
  await expect(apply).toBeVisible({ timeout: 15_000 });
  await expect(worldList(page).getByRole("button", { name: "陆主簿", exact: true })).toHaveCount(0, { timeout: 15_000 });
  expect((await readWork(world)).concepts.some((one) => one.title === "陆主簿")).toBe(false);
  expect(sent.filter((one) => one.method === "POST" && /^\/change-items\/[^/]+\/undo$/.test(one.path))).toHaveLength(1);
  expect(sent.filter((one) => one.method === "DELETE")).toEqual([]);
  expect(sent.filter((one) => one.path.endsWith("/revert"))).toEqual([]);
});
