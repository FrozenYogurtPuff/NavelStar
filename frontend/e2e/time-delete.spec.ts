import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startDecideWorld, type World } from "./lib/world";

/**
 * 删时间点要说清楚连带删什么（EXP-BATCH4 单 18 · B1 + P1，单子 order-fe-time-delete）。真后端、真浏览器、不拦网络。
 *
 * B1（exp 复现 `exp-batch4-evidence/h/br/probe-timeline-delete.mjs`，场景照抄）：北衙（k4）分到「修士」、字段「境界」最初那一份「练气」，在新加的
 * 时间点「突破之夜」写「筑基」——除此之外没有东西引用这一刻。~~行上「0节点·0快照」、算进「无引用」、详情「这一刻没有设定改写」、确认框全是 0；删下去
 * 后端连那一格一起删、回 `cleared.cards = ["concept:k4"]`，前端对不上整笔回滚：横条「没能从包里删掉」、那一行又回来，盘上已经没了~~。
 *
 * P1：AI 提「删文件夹『卷一 · 青绫』」→ 卡上点名里面的时间点、列出会受影响的那几样（数同作者自己连内容删时那个框）；点卡在时间轴上看，文件夹里那几行
 * 都罩红；「应用」先弹作者自己删时那一个框，取消什么都不发；确定才删。B1 那种点 AI 提删时，卡上、框里同样数得出那一格。
 *
 * 浏览器自己的确认框截不进页面截图：框里的字原样记下来，另开一页照字画一张（`shootConfirm`，标明是框里的字）。截图在仓库的 `.tmp/time-delete/`
 * （交活时拷进 `worker-out/timedel/shots/`；打刀的游离树也跑这一份，不直接写过去）。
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
const SHOTS = resolve(HERE, "../../.tmp/time-delete");

const FIELD = "01JCX000000000000000000F01";
const POINT = "01JCX000000000000000000T01";
const FOLDER_INSIDE = ["t1", "t2", "sf3", "t3", "t4", "t5"];

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status} ${await response.clone().text()}`).toBe(true);
  return response.json();
}
type Book = {
  timeNodes: { id: string; parentId: string | null }[];
  concepts: { id: string; fieldValues: Record<string, Record<string, unknown>> }[];
};
const book = async (world: World) => (await api(world, "GET", "/work")) as Book;

/** 探针那一本的那一刻：北衙分到「修士」，「境界」最初「练气」、在「突破之夜」写「筑基」（同 `exp-batch4-evidence/h/br/make_book.py`）。 */
async function realmPoint(world: World) {
  const before = await book(world);
  await api(world, "POST", "/card-categories", { kind: "concept", name: "修士", fields: [{ id: FIELD, name: "境界", type: "text", options: [] }] });
  await api(world, "PATCH", "/concepts/k4", { type: "修士" });
  await api(world, "POST", "/time-nodes", {
    id: POINT,
    parentId: null,
    position: before.timeNodes.filter((one) => one.parentId === null).length,
    kind: "point",
    title: "突破之夜",
  });
  await api(world, "PUT", "/cards/concept/k4/field-values", { timePointId: null, values: { [FIELD]: "练气" } });
  await api(world, "PUT", "/cards/concept/k4/field-values", { timePointId: POINT, values: { [FIELD]: "筑基" } });
  expect((await book(world)).concepts.find((one) => one.id === "k4")?.fieldValues).toEqual({ [FIELD]: { "": "练气", [POINT]: "筑基" } });
}

/** 浏览器自己的确认框：说了什么记下来，按排好的答（没排就取消）。 */
function answerDialogs(page: Page) {
  const said: string[] = [];
  const answers: boolean[] = [];
  page.on("dialog", async (dialog) => {
    said.push(dialog.message());
    if (answers.shift() === true) await dialog.accept();
    else await dialog.dismiss();
  });
  return { said, next: (yes: boolean) => answers.push(yes) };
}

async function shoot(target: Locator | Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  const page = "page" in target ? target.page() : target;
  await page.mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 浏览器确认框里的字原样画一张（框本身截不进页面截图）。 */
async function shootConfirm(page: Page, message: string, name: string) {
  const sheet = await page.context().newPage();
  await sheet.setContent(
    `<!doctype html><meta charset="utf-8"><body style="margin:0;padding:24px;background:#e9e6e2">` +
      `<p style="margin:0 0 8px;font:12px -apple-system,'PingFang SC';color:#7a7068">浏览器确认框里的字（原样）</p>` +
      `<div id="box" style="width:560px;box-sizing:border-box;padding:20px 22px;border-radius:12px;background:#fff;box-shadow:0 6px 24px rgba(0,0,0,.18);` +
      `font:14px/1.6 -apple-system,'PingFang SC';color:#2d2a27;white-space:pre-wrap"></div></body>`,
  );
  await sheet.locator("#box").evaluate((box, text) => {
    box.textContent = text;
  }, message);
  mkdirSync(SHOTS, { recursive: true });
  await sheet.locator("body").screenshot({ path: resolve(SHOTS, name) });
  await sheet.close();
}

async function openTimeline(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "时间轴", exact: true }).click();
  await expect(page.locator('[data-row-id="t1"]')).toBeVisible();
}

const timeRow = (page: Page, id: string) => page.locator(`[data-row-id="${id}"]`);
const detail = (page: Page) => page.locator("section", { has: page.getByLabel(/^(时间点名称|文件夹名称)$/) });
const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const cardOf = (page: Page, itemId: string): Locator => sidebar(page).locator(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`).first();

/** 开书、到某一章、从历史目录进这条对话，等那张卡上「应用」能按（同 `structure-ops.spec.ts`）。 */
async function openRound(page: Page, chapter: string, itemId: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText(chapter, { exact: true }).click();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(cardOf(page, itemId).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 30_000 });
}

/** 这一页发出去的写（不算对话那一格自己那几趟 `/agent/…`）。 */
function writesFrom(page: Page): string[] {
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" && !request.url().includes("/agent/")) sent.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  return sent;
}

const POINT_CONFIRM = [
  "删除「突破之夜」？",
  "",
  "会受影响：",
  "  0 个计划节点的对应时间会被清空",
  "  0 处对应正文的对应时间会被清空",
  "  0 个章节钉住的时间点会被清空",
  "  0 张设定/关系卡在这一刻的快照会被删除",
  "  1 张设定/关系卡在这一刻写的 1 格字段值会被删除",
  "  0 张设定/关系卡的登场或退场时间会被清空（之后它就当作从头就在 / 一直都在）",
  "",
  "初始描述、初始字段值不受影响。",
];

test("B1：只带字段值的时间点——行上、无引用、详情、确认框都说得出那一格；删下去屏幕和盘上一致，不再「没能从包里删掉」", async ({ page, world }) => {
  /*
    下面几处（行上、无引用、详情、框、删完）都是 `expect.soft`：每一处都要能单独红，前面一处红了不许挡住后面的（「尺子照旧不数字段值」那一刀要
    红在这几处每一处，不是红在行上就停）。soft 那几句照缺省等（满负载时屏幕跟上可能要好几秒，CONTROL 10-07「别单写短上限」）；整条上限放到
    300 秒，够那一刀七八句全红、各等满缺省还走得到删完那几句。正常那一路几秒就过。
  */
  test.setTimeout(300_000);
  await realmPoint(world);
  const dialogs = answerDialogs(page);
  await openTimeline(page);

  // 行上：「0节点·0快照·1字段值」（~~0节点·0快照~~）。
  await expect.soft(timeRow(page, POINT)).toContainText("0节点·0快照·1字段值");
  // 「无引用」不收它（「全部删除」就清不掉那一格）。
  await page.getByRole("button", { name: "无引用", exact: true }).click();
  await expect.soft(timeRow(page, POINT)).toHaveCount(0);
  await page.getByRole("button", { name: "全部", exact: true }).click();
  await expect(timeRow(page, POINT)).toBeVisible();

  // 详情：此刻改变的设定与关系里有北衙，境界 练气 → 筑基（~~这一刻没有设定改写~~）。
  await timeRow(page, POINT).locator("button").first().click();
  const changing = page.getByRole("group", { name: "此刻改变的设定与关系" });
  await expect.soft(changing).not.toContainText("这一刻没有设定改写");
  await expect.soft(changing.locator('[data-field-change="境界"]')).toHaveText("− 境界：练气＋ 境界：筑基");
  await shoot(page, "b1-row-and-detail.png");

  // 删除：框里那一格说得出来；确定。
  dialogs.next(true);
  await detail(page).getByRole("button", { name: "删除", exact: true }).click();
  await expect.poll(() => dialogs.said.length).toBe(1);
  expect.soft(dialogs.said[0].split("\n")).toEqual(POINT_CONFIRM);
  await shootConfirm(page, dialogs.said[0], "b1-confirm.png");

  // 删完：那一行不回来、没有「没能从包里删掉」那一句、顶栏「已保存」；盘上那一刻没了、北衙只剩最初那一份「练气」。
  await expect.poll(async () => (await book(world)).timeNodes.some((one) => one.id === POINT)).toBe(false);
  await page.waitForTimeout(1_000);
  await expect.soft(page.getByText(/没能从包里删掉/)).toHaveCount(0);
  await expect.soft(page.getByTestId("save-status")).toHaveText("已保存");
  await expect.soft(timeRow(page, POINT)).toHaveCount(0);
  expect((await book(world)).concepts.find((one) => one.id === "k4")?.fieldValues).toEqual({ [FIELD]: { "": "练气" } });
  // 重开页面照样没有（屏幕和盘上一致）。
  await openTimeline(page);
  await expect(timeRow(page, POINT)).toHaveCount(0);
});

test("P1：AI 提删文件夹「卷一 · 青绫」——卡上点名里面的点、数同作者自己删时那个框；时间轴影子标出文件夹里每一行；应用先弹同一个框，取消什么都不发，确定才删", async ({
  page,
  world,
}) => {
  test.setTimeout(180_000);
  const dialogs = answerDialogs(page);
  // 作者自己连内容删「卷一 · 青绫」时那个框说什么（取消）。
  await openTimeline(page);
  // 点两下：第一下选中也收起，第二下展开（里面那几行后面要看影子）。
  await timeRow(page, "sf2").locator("button").first().click();
  await timeRow(page, "sf2").locator("button").first().click();
  await expect(timeRow(page, "t3")).toBeVisible();
  await detail(page).getByRole("button", { name: "连内容删除", exact: true }).click();
  await expect.poll(() => dialogs.said.length).toBe(1);
  const authorSaid = dialogs.said[0];
  expect(authorSaid).toContain("里面的 5 个时间点一起删除：入司夜、名册被点、青绫抵司、南市火后、结案前夜；还有 1 个文件夹：青绫案发。");
  expect((await book(world)).timeNodes.some((one) => one.id === "sf2")).toBe(true);

  const [[itemId]] = await proposeToolRounds(world, {
    threadId: "e2e-time-delete-folder",
    chapterId: "c1",
    rounds: [[{ tool: "propose_time_point", args: { action: "remove", id: "sf2", parent_id: null, after_id: null, title: null, description: null, rationale: "卷一的时间线整个不要了" } }]],
  });
  if (itemId === undefined) throw new Error("「删文件夹」没记进清单");
  await openRound(page, "入司", itemId);

  // 卡上：文件夹（~~时间点删除~~）、里面那几个点、不是 0 的那几样后果，每一行都在作者那个框里。
  const card = cardOf(page, itemId);
  await expect(card.locator("[data-card-peek]")).toContainText(/^文件夹：/);
  await expect(card.locator("[data-time-members]").first()).toHaveText(
    "里面的 5 个时间点一起删除：入司夜、名册被点、青绫抵司、南市火后、结案前夜；还有 1 个文件夹：青绫案发",
  );
  const effects = await card.locator("[data-time-effect]").allTextContents();
  expect(effects.length).toBeGreaterThan(0);
  for (const line of effects) expect(authorSaid.split("\n")).toContain(`  ${line}`);
  await shoot(card, "p1-folder-card.png");

  // 点卡身展开看全（卡面那一支 `TimeRemoveRows`，同一组钩子）。
  await card.locator("[data-card-peek]").click();
  await expect(card.locator('[data-time-remove-face="folder"]')).toBeVisible();
  await shoot(card, "p1-folder-card-open.png");

  // 卡头 ↗ 在时间轴上看（`lib/landing.ts` 的 `card`）：文件夹那一行和里面每一行都罩红「要删掉」。
  await card.locator("[data-card-jump]").click();
  for (const id of ["sf2", ...FOLDER_INSIDE]) {
    await expect(timeRow(page, id).locator("button").first(), `${id} 那一行`).toHaveAttribute("data-live-mark", "removed");
  }
  await expect(timeRow(page, "t0").locator("button").first()).not.toHaveAttribute("data-live-mark", "removed");
  await shoot(page, "p1-folder-shadow.png");

  // 应用 → 先弹框（和作者自己删时那一个一字不差）；取消 → 一笔不发，书不变，卡还待处理。
  const sent = writesFrom(page);
  await card.getByRole("button", { name: "应用", exact: true }).click();
  await expect.poll(() => dialogs.said.length).toBe(2);
  expect(dialogs.said[1]).toBe(authorSaid);
  await shootConfirm(page, dialogs.said[1], "p1-folder-apply-confirm.png");
  await expect(card.getByRole("button", { name: "应用", exact: true })).toBeEnabled();
  await page.waitForTimeout(1_000);
  expect(sent).toEqual([]);
  expect((await book(world)).timeNodes.filter((one) => ["sf2", ...FOLDER_INSIDE].includes(one.id))).toHaveLength(7);
  expect(((await api(world, "GET", `/change-items/${itemId}`)) as { status: string }).status).toBe("pending");

  // 「过程」那一步说「时间分组删除」，同卡的类名（be 909fd9d 起提议记下的 base 多一格 `isGroup`；~~「过程」那一步一律「时间点删除」~~）。
  const round = sidebar(page).locator('[data-collab-view="live"] article[data-round-index="0"]');
  const step = round.locator("li[data-step-kind]").filter({ hasText: "删除 · " });
  await round.getByRole("tab", { name: /^过程 · / }).click();
  await expect(step).toHaveCount(1);
  await expect.soft(step).toContainText("时间分组删除 · ");
  await round.getByRole("tab", { name: /^回复/ }).click();

  // 再按、确定：整棵删掉。
  dialogs.next(true);
  await card.getByRole("button", { name: "应用", exact: true }).click();
  await expect.poll(() => dialogs.said.length).toBe(3);
  await expect(card).toContainText("已采纳");
  expect((await book(world)).timeNodes.filter((one) => ["sf2", ...FOLDER_INSIDE].includes(one.id))).toEqual([]);
  // 采纳以后文件夹不在书里了：记下的那一条 base 里照样说是文件夹，「过程」那一步不退回「时间点删除」（~~采纳以后只能问书、退回总名~~，单 18 报的那一处）。
  expect(((await api(world, "GET", `/change-items/${itemId}`)) as { base: Record<string, unknown> }).base).toMatchObject({ isGroup: true });
  await round.getByRole("tab", { name: /^过程 · / }).click();
  await expect(step).toContainText("时间分组删除 · ");
  await expect(step).not.toContainText("时间点删除");
});

test("P1：B1 那种只带字段值的点，AI 提删时卡上、框里同样数得出那一格；确定以后那一格跟着删", async ({ page, world }) => {
  test.setTimeout(150_000);
  await realmPoint(world);
  const dialogs = answerDialogs(page);
  const [[itemId]] = await proposeToolRounds(world, {
    threadId: "e2e-time-delete-realm",
    chapterId: "c1",
    rounds: [[{ tool: "propose_time_point", args: { action: "remove", id: POINT, parent_id: null, after_id: null, title: null, description: null, rationale: "突破之夜不要了" } }]],
  });
  if (itemId === undefined) throw new Error("「删时间点」没记进清单");
  await openRound(page, "入司", itemId);
  const card = cardOf(page, itemId);
  await expect(card.locator("[data-card-peek]")).toContainText(/^时间点：/);
  expect(await card.locator("[data-time-effect]").allTextContents()).toEqual(["1 张设定/关系卡在这一刻写的 1 格字段值会被删除"]);
  await shoot(card, "p1-realm-card.png");

  dialogs.next(true);
  await card.getByRole("button", { name: "应用", exact: true }).click();
  await expect.poll(() => dialogs.said.length).toBe(1);
  expect(dialogs.said[0].split("\n")).toEqual(POINT_CONFIRM);
  await expect(card).toContainText("已采纳");
  const after = await book(world);
  expect(after.timeNodes.some((one) => one.id === POINT)).toBe(false);
  expect(after.concepts.find((one) => one.id === "k4")?.fieldValues).toEqual({ [FIELD]: { "": "练气" } });
});
