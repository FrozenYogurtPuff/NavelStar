import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { previewJumps } from "./lib/cardJump";
import { railItem } from "./lib/nav";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";

/*
  BATCHDELETE 第 4 步 4a（作者 11-21「正文、故事线、大纲、设定卡、参考资料等都要支持批量删除」；单子 `orders/order-batch-delete-4.md`）：正文章树多选删除。
  真浏览器、真后端，不拦网络：
  1. 开「多选」，勾第 3 章、Shift 点第 5 章 → 第 3–5 章勾上（第 3 章事先锁上：锁只管 AI，作者自己照样删得掉）→「删除 3 项」→ **一个**框，数和后端影响面
     （`POST /deletions/impact`）那一份一样 → 删 → 书里三章都没了、底下那一行一笔「已删除 3 章」→ 撤回一下整批回来，三章的正文、章纲逐字和删之前一样。
  2. 画着 AI 影子时「多选」灰着、悬停说为什么；开着多选进的预览，「删除 N 项」灰着。
  两张截图（多选开着勾了几章、确认框）放 `.tmp/batch-delete-4a/`。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/batch-delete-4a");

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
test.use({ viewport: { width: 1440, height: 900 } });

type Chapter = { id: string; title: string; text: string; outline: string };
type Impact = { sections: { kind: string; count: number; impact: Record<string, number> }[]; missing: unknown[] };

async function api(page: Page, world: World, method: "GET" | "POST", path: string, body?: unknown): Promise<unknown> {
  const response = method === "GET" ? await page.request.get(`${world.baseURL}/api${path}`) : await page.request.post(`${world.baseURL}/api${path}`, { data: body });
  expect(response.ok(), `${method} ${path}`).toBe(true);
  return response.json();
}
const chapters = async (page: Page, world: World): Promise<Chapter[]> => ((await api(page, world, "GET", "/work")) as { chapters: Chapter[] }).chapters;

const tree = (page: Page): Locator => page.getByRole("complementary").first();
const box = (page: Page, name: string): Locator => tree(page).getByRole("checkbox", { name: `选中「${name}」` });
const undoBar = (page: Page): Locator => page.locator("[data-delete-undo]");
/** 按钮旁边那一句（`liveLockedStep`，同 `live-locked-menu.spec.ts`）。 */
const lockedReason = (what: string) => `正在审阅提议，先不能${what}。退出审阅，或者把待处理的提议处理完。`;

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

async function openWrite(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await expect(tree(page)).toBeVisible();
}

test("勾第 3 章、Shift 点第 5 章（第 3 章锁着）→ 一个框（数同后端影响面）→ 删 → 底下一笔 → 撤回整批回来，逐字一样", async ({ page, world }) => {
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  await api(page, world, "POST", "/locks/toggle", { kind: "chapter", id: "c3" });
  const before = await chapters(page, world);
  const doomed = before.filter((one) => ["c3", "c4", "c5"].includes(one.id));
  expect(doomed).toHaveLength(3);
  const expected = (await api(page, world, "POST", "/deletions/impact", { items: doomed.map((one) => ({ kind: "chapter", id: one.id })) })) as Impact;
  const numbers = expected.sections.find((one) => one.kind === "chapter")?.impact ?? {};

  await openWrite(page);
  await tree(page).getByRole("button", { name: "多选" }).click();
  await box(page, "第3章 青绫纸").click();
  await box(page, "第5章 火班").click({ modifiers: ["Shift"] });
  for (const name of ["第3章 青绫纸", "第4章 南市", "第5章 火班"]) await expect(box(page, name)).toBeChecked();
  for (const name of ["第2章 名册", "第6章 对质"]) await expect(box(page, name)).not.toBeChecked();
  const remove = tree(page).getByRole("button", { name: "删除 3 项" });
  await expect(remove).toBeEnabled();
  await page.mouse.move(2, 2);
  await shoot(page, "1-tree-picked.png");

  await remove.click();
  const dialog = page.getByRole("alertdialog", { name: "删除章" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("删除这 3 章？");
  await expect(dialog).toContainText("「第3章 青绫纸」、「第4章 南市」、「第5章 火班」");
  // 框里的数就是后端影响面那一份（后端去重：一处对应正文钉在两章上只算一次）。
  await expect(dialog).toContainText(`${numbers.textRefs} 处对应正文会消失`);
  await expect(dialog).toContainText(`${numbers.planNodes} 条计划安排会少掉它们的对应处`);
  await expect(dialog).toContainText(`${numbers.beats} 个节拍会跟着删掉`);
  await expect(dialog).toContainText(`${numbers.threads} 条协作脉络会失去它钉着的章`);
  await shoot(page, "2-confirm.png");

  await dialog.getByRole("button", { name: "删除", exact: true }).click();
  await expect(undoBar(page)).toContainText("已删除 3 章");
  // 停在那一行上：它 5 秒后自己收，指针停着不数。
  await undoBar(page).locator("[data-delete-undo-note]").hover();
  for (const id of ["c3", "c4", "c5"]) await expect(tree(page).locator(`[data-tree-row="${id}"]`)).toHaveCount(0);
  await expect(tree(page).locator('[data-tree-row="c2"]')).toHaveCount(1);
  const gone = await chapters(page, world);
  expect(gone.map((one) => one.id).filter((id) => ["c3", "c4", "c5"].includes(id))).toEqual([]);
  expect(gone).toHaveLength(before.length - 3);
  // 一个框：应用里那一个，没有一个系统确认框。
  expect(dialogs).toEqual([]);

  await undoBar(page).getByRole("button", { name: "撤回删除", exact: true }).click();
  await expect(undoBar(page)).toContainText("已撤回删除 3 章。");
  for (const id of ["c3", "c4", "c5"]) await expect(tree(page).locator(`[data-tree-row="${id}"]`)).toHaveCount(1);
  const back = await chapters(page, world);
  expect(back.map((one) => one.id)).toEqual(before.map((one) => one.id));
  for (const one of doomed) {
    const got = back.find((chapter) => chapter.id === one.id);
    expect(got?.title).toBe(one.title);
    expect(got?.text).toBe(one.text);
    expect(got?.outline).toBe(one.outline);
  }
});

test("画着 AI 影子时：「多选」灰着、悬停说为什么；开着多选进的预览，「删除 N 项」灰着", async ({ page, world }) => {
  await proposeTextRounds(world, { threadId: "e2e-batch-delete-4a", chapterId: "c3", rounds: [[{ exact: "被潮气浸透一角", text: "被雨气浸透了半边" }]] });
  await openWrite(page);
  await tree(page).getByRole("button", { name: "多选" }).click();
  await box(page, "第4章 南市").click();
  await expect(tree(page).getByRole("button", { name: "删除 1 项" })).toBeEnabled();

  // 进预览：点开第 3 章、侧栏那一轮的卡头 ↗（同 `live-locked-menu.spec.ts` 的 `stopOnProposal`）。
  await tree(page).locator('[data-tree-row="c3"] [data-chapter-row] > button').click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const card = previewJumps(sidebar, "第3章 青绫纸");
  await expect(card).toHaveCount(1, { timeout: 30_000 });
  await card.first().click();
  await expect(page.getByRole("group", { name: "审阅提议导航" }).locator("[data-live-count]")).toHaveText("1/1");

  const remove = tree(page).getByRole("button", { name: "删除 1 项" });
  await expect(remove).toBeDisabled();
  await expect(tree(page).locator("[data-select-bar] span[title]")).toHaveAttribute("title", lockedReason("删除"));
  // 关掉多选照样关得掉；关掉以后再开不了。
  await tree(page).getByRole("button", { name: "多选" }).click();
  const toggle = tree(page).getByRole("button", { name: "多选" });
  await expect(toggle).toBeDisabled();
  await expect(tree(page).locator("[data-select-toggle]")).toHaveAttribute("title", lockedReason("删除"));
});
