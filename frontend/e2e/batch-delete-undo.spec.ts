import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { railItem } from "./lib/nav";
import { enterFromDirectory } from "./lib/openThread";
import { openProposalPopup, proposalBar, proposalPopup } from "./lib/proposalBar";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";

/*
  BATCHDELETE 第 3 步（单子 `orders/order-batch-delete-3.md`，PLAN 4.1 / 第 5 节，后端接口 dc8e90d）：
  - 「全部应用」那一个框的数改读后端的批量影响面（`POST /deletions/impact`，后端去重），~~第 0 步前端照屏幕上那一份书自己数~~；
  - 一趟一起采纳带同一个批号（`batchId`），每张卡上多一颗「撤回这一批」（作者 11-22「整批一起回来就够」），撞上撤不回的停在那一条、卡上说清楚。
  判据：
  1. 样书后面加一卷 108 章，其中两章带节拍、一条计划安排有一处对应正文从第一章跨到第二章（逐章加会数两回）→ 同一条对话提 108 条删章 → 弹出栏全选「全部应用」→
     **一个**应用里的框，框里的数就是这一次 `POST /deletions/impact` 回的那几个（去重：2 处对应正文、1 条计划安排、3 个节拍）→「删除」逐条采纳，108 次
     `POST /change-items/adopt` 带同一个批号 → 那一卷的章都没了 → 卡上「撤回这一批」（截图）→ 108 条回到待处理、那 108 章和删之前逐字一样（名字、正文、卷、先后、
     节拍），那两处对应正文也回来了。
  2. 删第 4 章（卷一）、第 7、8 章（卷二）一起采纳以后，作者在卷一里加了一章 → 「撤回这一批」倒着撤：第 8、7 章回来，第 4 章撤不回（卷一的章的先后变了）→ 停在那儿，
     停下那一句挂在第 4 章那一张卡上：停在第 1 条、为什么、后面 2 条已经撤回（截图）；第 4 章那一条还是已采纳。
  真浏览器、真后端，不拦网络。截图放 `.tmp/batch-delete-3/`。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/batch-delete-3");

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

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const dialog = (page: Page): Locator => page.locator("[data-confirm-delete]");
const card = (page: Page, itemId: string): Locator => sidebar(page).locator(`[data-proposed-item-id="${itemId}"]`);
/** 后端认的 id 形状（26 位、Crockford 那一套字）：一个字母 + 25 位数字。 */
const ulid = (kind: string, n: number): string => `${kind}${String(n).padStart(25, "0")}`;

type Beat = { id: string; title: string; range: { start: number; end: number } | null };
type Chapter = { id: string; title: string; text: string; volumeId: string; position: number; beats: Beat[] };
type TextRef = { id: string; from: { chapterId: string }; to: { chapterId: string } };
type Book = {
  chapters: Chapter[];
  volumes: { id: string }[];
  lines: { id: string }[];
  nodes: { id: string; lineId: string; parentId: string | null; textRefs: TextRef[] }[];
};

async function book(page: Page, world: World): Promise<Book> {
  const response = await page.request.get(`${world.baseURL}/api/work`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as Book;
}
async function post(page: Page, world: World, route: string, data: unknown): Promise<void> {
  const response = await page.request.post(`${world.baseURL}/api${route}`, { data });
  expect(response.ok(), `${route} → ${response.status()} ${await response.text()}`).toBe(true);
}
async function statuses(page: Page, world: World, ids: readonly string[]): Promise<string[]> {
  const response = await page.request.get(`${world.baseURL}/api/change-items`);
  expect(response.ok()).toBe(true);
  const all = (await response.json()) as { id: string; status: string }[];
  return ids.map((id) => all.find((one) => one.id === id)?.status ?? "missing");
}
/** 一章「逐字一样」比的那几格：名字、正文、哪一卷、第几个、节拍（id、名字、范围）。 */
const chapterShape = (one: Chapter) => ({
  id: one.id,
  title: one.title,
  text: one.text,
  volumeId: one.volumeId,
  position: one.position,
  beats: one.beats.map((beat) => ({ id: beat.id, title: beat.title, range: beat.range })),
});

async function openThreadAndApplyAll(page: Page, pending: string): Promise<void> {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  await expect(proposalBar(page).locator("[data-proposal-pending]")).toHaveText(pending, { timeout: 60_000 });
  await openProposalPopup(page);
  await proposalPopup(page).getByRole("button", { name: "多选", exact: true }).click();
  await proposalPopup(page).getByRole("button", { name: "全选", exact: true }).click();
  const applyAll = proposalPopup(page).locator("[data-proposal-apply-all]");
  await expect(applyAll).toBeEnabled({ timeout: 15_000 });
  await applyAll.click();
}

/** 收起弹出栏、把那一轮合成一行的卡展开（同一轮同类合成一行，`CollabRound` 的 `groupProposals`），交回那一张卡上的「撤回这一批」。 */
async function batchUndoOn(page: Page, roundIndex: number, itemId: string): Promise<Locator> {
  if (await proposalPopup(page).isVisible()) await proposalBar(page).locator("[data-proposal-toggle]").click();
  await expect(proposalPopup(page)).toBeHidden();
  const round = sidebar(page).locator(`article[data-round-index="${roundIndex}"]`);
  const expand = round.getByRole("button", { name: /^展开这 \d+ 条$/ });
  if ((await expand.count()) > 0) await expand.first().click();
  const button = card(page, itemId).getByRole("button", { name: "撤回这一批" });
  await expect(button).toBeVisible({ timeout: 30_000 });
  await button.scrollIntoViewIfNeeded();
  return button;
}

test("「全部应用」108 条删章：框里的数是后端去重的那一份；逐条采纳带同一个批号；卡上「撤回这一批」整批回来，章和删之前逐字一样", async ({ page, world }) => {
  test.setTimeout(720_000);
  // 样书卷一六章、卷二两章；后面加一卷 108 章（第 9–116 章）。
  const volume = ulid("V", 3);
  await post(page, world, "/volumes", { id: volume, position: 2, title: "卷三 · 试删" });
  const chapters = Array.from({ length: 108 }, (_, index) => ulid("C", index + 1));
  for (const [index, id] of chapters.entries()) {
    await post(page, world, "/chapters", { id, volumeId: volume, position: index, title: `试删${index + 1}`, text: `第 ${index + 1} 章的正文，删了再拿回来要一字不差。` });
  }
  // 第一章两个节拍、第二章一个；一条计划安排两处对应正文：一处从第一章跨到第二章（逐章加会数两回）、一处在第三章。
  await post(page, world, `/chapters/${chapters[0]}/beats`, { id: ulid("B", 1), position: 0, title: "开头", range: { start: 0, end: 3 } });
  await post(page, world, `/chapters/${chapters[0]}/beats`, { id: ulid("B", 2), position: 1, title: "后半", range: { start: 3, end: 8 } });
  await post(page, world, `/chapters/${chapters[1]}/beats`, { id: ulid("B", 3), position: 0, title: "整章", range: { start: 0, end: 5 } });
  const seeded = await book(page, world);
  const lineId = seeded.lines[0].id;
  const node = ulid("N", 1);
  // 排在那条线顶层最后（位置只能在已有的那几个之间或末尾）。
  const last = seeded.nodes.filter((one) => one.lineId === lineId && one.parentId === null).length;
  await post(page, world, "/plan-nodes", { id: node, lineId, parentId: null, position: last, title: "试删的安排" });
  await post(page, world, `/plan-nodes/${node}/text-refs`, { id: ulid("R", 1), position: 0, from: { chapterId: chapters[0] }, to: { chapterId: chapters[1] } });
  await post(page, world, `/plan-nodes/${node}/text-refs`, { id: ulid("R", 2), position: 1, from: { chapterId: chapters[2] }, to: { chapterId: chapters[2] } });
  const before = await book(page, world);
  expect(before.chapters).toHaveLength(116);
  const beforeChapters = before.chapters.filter((one) => chapters.includes(one.id)).map(chapterShape);
  const beforeRefs = before.nodes.find((one) => one.id === node)?.textRefs.map((ref) => ref.id);
  expect(beforeRefs).toEqual([ulid("R", 1), ulid("R", 2)]);

  // 分三轮、每轮 36 条（假模型一轮最多调 50 次）。
  const calls = chapters.map((id, index) => ({ tool: "propose_chapter", args: { action: "remove", id, rationale: `试删第 ${index + 9} 章` } }));
  const ids = (
    await proposeToolRounds(world, { threadId: "e2e-batch-delete-undo-108", chapterId: "c3", rounds: [calls.slice(0, 36), calls.slice(36, 72), calls.slice(72)] })
  ).flat();
  expect(ids).toHaveLength(108);

  // 记下逐条采纳那 108 次带的批号；原生确认框（「撤回这一批」那一句）一律点头。
  const batchIds: (string | null)[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/change-items/adopt") {
      batchIds.push((request.postDataJSON() as { batchId?: string }).batchId ?? null);
    }
  });
  page.on("dialog", (native) => void native.accept());
  const impactAsked = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/deletions/impact", { timeout: 60_000 });
  await openThreadAndApplyAll(page, "108 条待处理");

  // —— 一个框，数是后端那一份 ——
  const impactResponse = await impactAsked;
  const asked = impactResponse.request().postDataJSON() as { items: { kind: string; id: string }[] };
  expect(asked.items.map((one) => one.kind)).toEqual(Array(108).fill("chapter"));
  expect(new Set(asked.items.map((one) => one.id))).toEqual(new Set(chapters));
  const impact = (await impactResponse.json()) as { sections: { kind: string; impact: Record<string, number> }[] };
  const counts = impact.sections.find((one) => one.kind === "chapter")!.impact;
  // 后端去重：跨两章那一处只数一次（逐章加是 3 处）。
  expect(counts).toMatchObject({ textRefs: 2, planNodes: 1, beats: 3 });
  await expect(dialog(page)).toHaveCount(1, { timeout: 30_000 });
  const message = dialog(page).getByRole("alertdialog", { name: "一起删除" });
  await expect(message).toContainText("删除这 108 章？");
  await expect(message).toContainText(`${counts.textRefs} 处对应正文会消失`);
  await expect(message).toContainText(`${counts.planNodes} 条计划安排会少掉它们的对应处`);
  await expect(message).toContainText(`${counts.beats} 个节拍会跟着删掉`);
  await expect(message).toContainText(`${counts.threads} 条协作脉络会失去它钉着的章`);

  // —— 「删除」：逐条采纳，108 次都带同一个批号 ——
  await message.getByRole("button", { name: "删除", exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect.poll(async () => (await statuses(page, world, ids)).filter((one) => one === "adopted").length, { timeout: 360_000, intervals: [2_000] }).toBe(108);
  // 前面那一道是测试进程自己问后端（page.request GET /change-items）：`page.on("request")` 的事件要从浏览器传回来，可能比它晚到，听到的那一份要 poll（r2 add-chapter-rename 那一类）。
  await expect.poll(() => batchIds).toHaveLength(108);
  expect(batchIds[0]).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  expect(new Set(batchIds).size).toBe(1);
  const gone = await book(page, world);
  expect(gone.chapters.some((one) => chapters.includes(one.id))).toBe(false);
  expect(gone.nodes.find((one) => one.id === node)?.textRefs ?? []).toEqual([]);

  // —— 卡上「撤回这一批」：整批回来 ——
  const undoBatch = await batchUndoOn(page, 0, ids[0]);
  await expect(card(page, ids[0]).locator("[data-undo-batch-size]")).toHaveText("这一批共 108 条");
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, "1-卡上撤回这一批.png"), animations: "disabled" });
  await undoBatch.click();
  await expect.poll(async () => (await statuses(page, world, ids)).filter((one) => one === "pending").length, { timeout: 180_000, intervals: [2_000] }).toBe(108);
  const after = await book(page, world);
  expect(after.chapters.filter((one) => chapters.includes(one.id)).map(chapterShape)).toEqual(beforeChapters);
  expect(after.nodes.find((one) => one.id === node)?.textRefs.map((ref) => ref.id)).toEqual(beforeRefs);
  expect(after.chapters).toHaveLength(116);
});

test("撤到一半撞上撤不回的：删第 4、7、8 章一起采纳，作者在卷一加了一章 →「撤回这一批」第 8、7 章回来、停在第 4 章，卡上说停在第几条、为什么、后面的撤回了", async ({ page, world }) => {
  test.setTimeout(240_000);
  const [ids] = await proposeToolRounds(world, {
    threadId: "e2e-batch-delete-undo-stop",
    chapterId: "c3",
    rounds: [
      [
        { tool: "propose_chapter", args: { action: "remove", id: "c4", rationale: "删南市" } },
        { tool: "propose_chapter", args: { action: "remove", id: "c7", rationale: "删旧档重启" } },
        { tool: "propose_chapter", args: { action: "remove", id: "c8", rationale: "删认纸" } },
      ],
    ],
  });
  expect(ids).toHaveLength(3);
  const before = await book(page, world);
  const volumeOne = before.chapters.find((one) => one.id === "c4")!.volumeId;

  page.on("dialog", (native) => void native.accept());
  await openThreadAndApplyAll(page, "3 条待处理");
  const message = dialog(page).getByRole("alertdialog", { name: "一起删除" });
  await expect(message).toContainText("删除这 3 章？", { timeout: 30_000 });
  await message.getByRole("button", { name: "删除", exact: true }).click();
  await expect.poll(() => statuses(page, world, ids), { timeout: 60_000 }).toEqual(["adopted", "adopted", "adopted"]);

  // 作者在卷一里加了一章：第 4 章原来那一卷的章的先后变了，拿不回原位。
  await post(page, world, "/chapters", { id: ulid("C", 900), volumeId: volumeOne, position: 0, title: "后来加的一章", text: "" });

  // 点的是第 8 章那一张（最后采纳的）：它撤回了、回到待处理；那一句挂在停下的那一张（第 4 章）上。
  const undoBatch = await batchUndoOn(page, 0, ids[2]);
  await undoBatch.click();
  const stopped = card(page, ids[0]).locator("[data-batch-undo-stopped]");
  await expect(stopped).toHaveText(/^撤回这一批停在第 1 条（共 3 条）：.+。比它后采纳的 2 条已经撤回；它这一次没有动。$/, { timeout: 60_000 });
  expect(await statuses(page, world, ids)).toEqual(["adopted", "pending", "pending"]);
  const after = await book(page, world);
  expect(after.chapters.some((one) => one.id === "c4")).toBe(false);
  expect(after.chapters.filter((one) => one.id === "c7" || one.id === "c8").map(chapterShape)).toEqual(
    before.chapters.filter((one) => one.id === "c7" || one.id === "c8").map(chapterShape),
  );
  await stopped.scrollIntoViewIfNeeded();
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, "2-撤到一半停住.png"), animations: "disabled" });
});
