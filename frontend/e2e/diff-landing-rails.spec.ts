import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { card, landed, openRound, settle } from "./lib/landing";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 换到一条提议时落到它第一处改动上（作者 10-12：「diff mode里预览部分，直接移动到出现diff的部分」，`src/landing.ts`）——世界观那一页之外的
 * 几处：创作页左栏章树（章、节拍）、大纲页左边快速道（卷）、时间轴（详情那一栏、清单）、故事线大纲的镜头。真浏览器、样例书、真跑
 * `/agent/chat` 造的提议；量法同 `diff-landing.spec.ts`（`lib/landing.ts` 的 `landed`）。
 *
 * 每一条先把主界面每一个会滚的都滚到底（作者停在别处），再换到那一条：
 *
 * - 章树：拆第 3 章（那一行在树的上面一截）；删第 3 章的第一拍（节拍那一行）。
 * - 章树「同一棵树上两条」：先改第 1 章的名、再改第 8 章的名，胶囊换到第二条——落到第 8 章，不停在第 1 章那一行（浅的那一层）上。
 * - 正文那一条不拽章树：先改第 8 章的名、再改正文，胶囊换到正文那一条——树上只剩第 8 章那一行浅影，树不动（章树只认画在列表上的那几族）。
 * - 快速道：卷一改名（胶囊那一排在快速道最上面）。
 * - 时间轴：改一个时刻的名（详情那一栏的名字框）；删一个时刻（清单里那一行罩红，摸底时一块记号都没量到）。
 * - 故事线大纲：改一个节点的标题，镜头落到那一行离大纲顶 72（~~正中~~，CONTROL 10-13 定：同别处的落点）。
 * - 故事线大纲：往上挪一个节点，镜头落到排在前面的新位置那一行绿影（原位那一行在它下面，也在第一屏）。
 *
 * 截图 `.tmp/fe-diff-landing-2/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-diff-landing-2");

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

test.beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
});

/** 主界面每一个会滚的（协作栏、底部协作栏、live 卡抬头以外）都滚到底：作者停在别处。 */
async function scrollAllToBottom(page: Page) {
  await page.evaluate(() => {
    for (const el of document.querySelectorAll<HTMLElement>("*")) {
      if (el.closest('[aria-label="统一侧边栏"], [data-collab-dock], [data-live-head]') !== null) continue;
      const style = getComputedStyle(el);
      if (!/(auto|scroll)/.test(style.overflowY) || el.scrollHeight <= el.clientHeight + 1) continue;
      el.scrollTop = el.scrollHeight;
    }
  });
  await settle(page);
}

const scrollOf = (scroller: Locator) => scroller.evaluate((node) => node.scrollTop);

/** `row` 有没有整个落在 `scroller` 看得见的那一截里（量「换过去之前它不在」用：不在才问得出落没落）。 */
async function inView(scroller: Locator, row: Locator): Promise<boolean> {
  const box = await scroller.boundingBox();
  const r = await row.boundingBox();
  if (box === null || r === null) throw new Error("量不到那一层 / 那一行");
  return r.y >= box.y && r.y + r.height <= box.y + box.height;
}

/** 创作页左栏章树那一层（会滚的那一格：每一组 `data-tree-group` 的上一层）。 */
const chapterTree = (page: Page) => page.locator("[data-tree-group]").first().locator("xpath=..");

const CHAPTER_SPLIT = {
  tool: "propose_chapter_structure",
  args: { action: "split", ids: ["c3"], split_at_text: "巡夜司不查文官私信。这是北衙与南衙心照不宣的界限。越过这条线，不是立功，是把脖子伸进别人的刀把里。", new_title: "拆出来的一章", keep_id: null, rationale: "拆章" },
};
const BEAT_REMOVE = {
  tool: "propose_beat",
  args: { action: "remove", id: "b4", chapter_id: null, after_id: null, title: null, range_text: null, color: null, tail_following: null, rationale: "删一拍" },
};
const renameChapter = (id: string, title: string) => ({
  tool: "propose_chapter",
  args: { action: "rename", id, volume_id: null, after_id: null, title, text: null, outline: null, rationale: "改章名" },
});
const VOLUME_RENAME = {
  tool: "propose_volume",
  args: { action: "rename", id: "v1", title: "卷一 · 青绫纸", outline: null, after_id: null, rationale: "卷改名" },
};
const TIME_RENAME = {
  tool: "propose_time_point",
  args: { action: "edit", id: "t4", parent_id: null, after_id: null, title: "南市火起之后", description: null, rationale: "时刻改名" },
};
const TIME_REMOVE = {
  tool: "propose_time_point",
  args: { action: "remove", id: "t0", parent_id: null, after_id: null, title: null, description: null, rationale: "删一个时刻" },
};
const NODE_TITLE = {
  tool: "propose_plan_node",
  args: { action: "set_title", id: "n4", line_id: null, parent_id: null, after_id: null, title: "南市放火（改）", body: null, rationale: "节点标题" },
};

/**
 * 往「卷二 · 未名」那个文件夹里加 `count` 个时刻，把时间轴清单撑长（样例书只有十个时间节点，一屏放得下，问不出清单落没落）。窗口不压矮：
 * 矮了底部协作栏横着压进清单右沿（时间轴那一对居中摆），哪一行都和它相交。
 */
async function padTimeline(world: World, count: number) {
  for (let at = 0; at < count; at += 1) {
    const created = await fetch(`${world.backendBase}/time-nodes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: `01M3TT${"0".repeat(18)}${String(at).padStart(2, "0")}`, parentId: "sf4", position: at, kind: "point", title: `垫底的第${at + 1}刻` }),
    });
    expect(created.status).toBe(200);
  }
}

async function planPane(page: Page, pane: "大纲" | "时间轴" | "故事线") {
  await railItem(page, "故事线").click();
  await page.getByRole("button", { name: pane, exact: true }).click();
}

test("章树（拆章）：作者停在树的下面一截，点「拆章」那条提议——树落回第 3 章那一行", async ({ page, world }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  await proposeToolRounds(world, { threadId: "e2e-rails-split", chapterId: "c3", rounds: [[CHAPTER_SPLIT]] });
  const sidebar = await openRound(page);
  const tree = chapterTree(page);
  const row = page.locator('[data-tree-row="c3"] [data-chapter-row]');
  await scrollAllToBottom(page);
  const before = await scrollOf(tree);
  expect(await inView(tree, row), "换过去之前第 3 章那一行还看得见：窗口太高，问不出落没落").toBe(false);
  await card(sidebar, "chapter.split").click();
  await expect(row).toHaveAttribute("data-live-mark", "focus");
  expect(await landed(page, row, "拆章"), "树没动").toBeLessThan(before);
  await page.mouse.move(700, 300);
  await page.screenshot({ path: resolve(SHOTS, "1-chapter-tree.png"), animations: "disabled" });
});

test("章树（节拍）：作者停在树的下面一截，点「删一拍」那条提议——树落回第 3 章第一拍那一行", async ({ page, world }) => {
  // ~~700~~ 630：作者 11-14 批的左侧导航拆了 68 高的顶栏，章树高了 69，700 时滚到底那一拍还看得见，问不出落没落。窗口高只是这个前提要的。
  await page.setViewportSize({ width: 1440, height: 630 });
  await proposeToolRounds(world, { threadId: "e2e-rails-beat", chapterId: "c3", rounds: [[BEAT_REMOVE]] });
  const sidebar = await openRound(page);
  const tree = chapterTree(page);
  const row = page.locator('[data-beat-row="b4"]');
  await scrollAllToBottom(page);
  const before = await scrollOf(tree);
  expect(await inView(tree, row), "换过去之前那一拍还看得见：窗口太高，问不出落没落").toBe(false);
  await card(sidebar, "beat.remove").click();
  await expect(row).toHaveAttribute("data-live-mark", "removed");
  expect(await landed(page, row, "删一拍"), "树没动").toBeLessThan(before);
});

test("章树同一棵树上两条：先改第 1 章、再改第 8 章，胶囊换到第二条——落到第 8 章，不停在第 1 章那一行（浅的那一层）", async ({ page, world }) => {
  // 窗口矮一些：换到第 8 章时第 1 章的节拍收起、树短了一截，560 高时第 8 章那一行自己挪进了视野，问不出停在哪一条上。
  await page.setViewportSize({ width: 1440, height: 480 });
  await proposeToolRounds(world, {
    threadId: "e2e-rails-two",
    chapterId: "c3",
    rounds: [[renameChapter("c1", "入司（改）"), renameChapter("c8", "认纸（改）")]],
  });
  const sidebar = await openRound(page);
  const panel = sidebar.getByRole("region", { name: "提议列表" });
  await expect(panel.page().locator("[data-proposal-pending]")).toHaveText("2 条待处理", { timeout: 60_000 });
  await panel.page().getByRole("button", { name: "进入 live mode" }).click();
  const tree = chapterTree(page);
  const first = page.locator('[data-tree-row="c1"] [data-chapter-row]');
  const second = page.locator('[data-tree-row="c8"] [data-chapter-row]');
  await expect(first).toHaveAttribute("data-live-mark", "changed");
  await landed(page, first, "第一条");
  expect(await inView(tree, second), "第 8 章那一行和第 1 章同时看得见：窗口太高，问不出停在哪一条上").toBe(false);
  await page.getByRole("button", { name: "下一处" }).click();
  await expect(second).toHaveAttribute("data-live-mark", "changed");
  // 前一条那一行还画着（浅的那几层），排在第 8 章前面。
  await expect(first).toHaveAttribute("data-live-mark", "changed");
  expect(await landed(page, second, "第二条")).toBeGreaterThan(0);
});

test("正文那一条不拽章树：先改第 8 章名、再改第 3 章正文，胶囊换到正文那一条——树不被拽回第 8 章那一行（浅的那一层）", async ({ page, world }) => {
  await page.setViewportSize({ width: 1440, height: 560 });
  await proposeToolRounds(world, {
    threadId: "e2e-rails-text",
    chapterId: "c3",
    rounds: [[
      renameChapter("c8", "认纸（改）"),
      { tool: "propose_text_change", args: { chapter_id: "c3", action: "replace_exact", exact_text: "被潮气浸透一角", new_text: "被雨气浸透了半边", rationale: "正文一处" } },
    ]],
  });
  const sidebar = await openRound(page);
  const panel = sidebar.getByRole("region", { name: "提议列表" });
  await expect(panel.page().locator("[data-proposal-pending]")).toHaveText("2 条待处理", { timeout: 60_000 });
  await panel.page().getByRole("button", { name: "进入 live mode" }).click();
  const tree = chapterTree(page);
  const renamed = page.locator('[data-tree-row="c8"] [data-chapter-row]');
  await expect(renamed).toHaveAttribute("data-live-mark", "changed");
  // 铺垫：第一条落在第 8 章（第 3 章的节拍收起，它本来就进了视野，用不着滚）。
  await landed(page, renamed, "改章名", false);
  // 作者把树滚回顶上，再按「下一处」：正文那一条落在创作页，树上只剩第 8 章那一行浅影。
  await tree.evaluate((node) => {
    node.scrollTop = 0;
  });
  await page.getByRole("button", { name: "下一处" }).click();
  await expect(page.getByLabel("正文预览")).toBeVisible();
  await expect(renamed).toHaveAttribute("data-live-faint", "");
  // 问的是内容里的位置（不随这一层滚到哪变）：滚到顶时它在不在第一屏里。
  const belowFold = await renamed.evaluate((node) => {
    const scroller = node.closest("[data-tree-group]")!.parentElement!;
    return node.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop > scroller.clientHeight;
  });
  expect(belowFold, "第 8 章那一行在树顶上就看得见：窗口太高，问不出拽没拽").toBe(true);
  for (let at = 0; at < 10; at += 1) await settle(page);
  expect(await scrollOf(tree), "树被拽到了前一条那一行上").toBe(0);
});

test("快速道（卷改名）：作者停在大纲页快速道的下面一截，点「卷改名」那条提议——快速道落回卷那一排", async ({ page, world }) => {
  // ~~700~~ 520：各滚动区不再为浮着的输入框垫那一截（作者 11-14，单子 order-collab-layout-abcf · A），同一份内容在 700 高的窗口里滚不出「下面一截」。
  await page.setViewportSize({ width: 1440, height: 520 });
  await proposeToolRounds(world, { threadId: "e2e-rails-volume", chapterId: "c3", rounds: [[VOLUME_RENAME]] });
  const sidebar = await openRound(page);
  await planPane(page, "大纲");
  const lane = page.getByRole("complementary", { name: "卷与章" }).locator("div.overflow-y-auto").first();
  await scrollAllToBottom(page);
  const before = await scrollOf(lane);
  expect(before, "快速道滚不动：窗口太高，问不出落没落").toBeGreaterThan(60);
  await card(sidebar, "volume.rename").click();
  const mark = lane.locator("[data-live-mark]:not([data-live-faint])").first();
  await expect(mark).toContainText("青绫纸");
  expect(await landed(page, mark, "卷改名"), "快速道没动").toBeLessThan(before);
  await page.mouse.move(700, 300);
  await page.screenshot({ path: resolve(SHOTS, "2-volume-lane.png"), animations: "disabled" });
});

test("时间轴（时刻改名）：作者停在详情那一栏的下面一截，点「时刻改名」那条提议——详情落回名字框", async ({ page, world }) => {
  // ~~700~~ 520：各滚动区不再为浮着的输入框垫那一截（作者 11-14，单子 order-collab-layout-abcf · A），同一份内容在 700 高的窗口里滚不出「下面一截」。
  await page.setViewportSize({ width: 1440, height: 520 });
  await proposeToolRounds(world, { threadId: "e2e-rails-time", chapterId: "c3", rounds: [[TIME_RENAME]] });
  const sidebar = await openRound(page);
  await planPane(page, "时间轴");
  await page.locator('[data-row-id="t4"] button').first().click();
  const detail = page.getByRole("textbox", { name: "时间点名称" }).locator("xpath=ancestor::section[1]");
  await scrollAllToBottom(page);
  const before = await scrollOf(detail);
  expect(before, "详情那一栏滚不动：窗口太高，问不出落没落").toBeGreaterThan(60);
  await card(sidebar, "time.point.rename").click();
  const mark = page.locator("[data-live-time-title] [data-diff]").first();
  await expect(page.locator("[data-live-time-title]")).toContainText("南市火起之后");
  expect(await landed(page, mark, "时刻改名"), "详情那一栏没动").toBeLessThan(before);
  await page.mouse.move(700, 300);
  await page.screenshot({ path: resolve(SHOTS, "3-timeline-detail.png"), animations: "disabled" });
});

test("时间轴（删一个时刻）：作者停在清单的下面一截，点「删时刻」那条提议——清单落回罩红的那一行", async ({ page, world }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  await padTimeline(world, 14);
  await proposeToolRounds(world, { threadId: "e2e-rails-time-remove", chapterId: "c3", rounds: [[TIME_REMOVE]] });
  const sidebar = await openRound(page);
  await planPane(page, "时间轴");
  // 锁定（作者 10-21）起每一行和它旁边那颗锁包在一层里，清单那一层是 `data-row-id` 的上上一层。~~`xpath=..`~~。
  const list = page.locator('[data-row-id="t0"]').locator("xpath=../..");
  const row = page.locator('[data-row-id="t0"] button').first();
  await scrollAllToBottom(page);
  const before = await scrollOf(list);
  expect(await inView(list, row), "换过去之前那一行还看得见：窗口太高，问不出落没落").toBe(false);
  await card(sidebar, "time.point.remove").click();
  await expect(row).toHaveAttribute("data-live-mark", "removed");
  await expect(row).toContainText("要删掉");
  expect(await landed(page, row, "删时刻"), "清单没动").toBeLessThan(before);
});

test("故事线大纲（节点标题）：作者停在大纲的下面一截，点「改节点标题」那条提议——镜头落到那一行离大纲顶 72", async ({ page, world }) => {
  // ~~700~~ 520：各滚动区不再为浮着的输入框垫那一截（作者 11-14，单子 order-collab-layout-abcf · A），同一份内容在 700 高的窗口里滚不出「下面一截」。
  await page.setViewportSize({ width: 1440, height: 520 });
  await proposeToolRounds(world, { threadId: "e2e-rails-node", chapterId: "c3", rounds: [[NODE_TITLE]] });
  const sidebar = await openRound(page);
  await planPane(page, "故事线");
  const outline = page.getByRole("tree", { name: "故事线大纲" });
  const row = outline.locator('[data-outline-row="n4"]');
  await scrollAllToBottom(page);
  const before = await scrollOf(outline);
  expect(await inView(outline, row), "换过去之前那一行还看得见：窗口太高，问不出落没落").toBe(false);
  await card(sidebar, "plan.node.fields").click();
  await expect(row).toHaveAttribute("data-live-mark", "changed");
  const top = await landed(page, row, "节点标题");
  expect(top, "大纲没动").toBeLessThan(before);
  expect(top, "大纲滚到了顶：那一行离顶 72 摆得下，问不出落点高低").toBeGreaterThan(0);
});

test("故事线大纲（往上挪一个节点）：镜头落到排在前面的新位置那一行绿影离顶 72，原位那一行也在第一屏", async ({ page, world }) => {
  /*
    ~~700~~ 520：绿影插在第 1 个节点后面、靠上，要滚到底时它在视野上面才问得出落没落。作者 11-14 批的左侧导航拆了 68 高的顶栏、中间那一列窄了 76，
    700 / 630 时滚到底只滚得动二百来像素，绿影还在视野里（离顶 93.5 / 23.5），落点照规矩不动这一层——探针（每帧位置 + `scrollTop` 写入栈）量过：
    点卡之后一笔 `scrollTop` 都没写，不是落错了。窗口高只是这个前提要的。
  */
  await page.setViewportSize({ width: 1440, height: 520 });
  await proposeToolRounds(world, {
    threadId: "e2e-rails-node-move",
    chapterId: "c3",
    rounds: [[{ tool: "propose_plan_node", args: { action: "move", id: "n6", line_id: null, parent_id: null, after_id: "n1", title: null, body: null, rationale: "往上挪" } }]],
  });
  const sidebar = await openRound(page);
  await planPane(page, "故事线");
  const outline = page.getByRole("tree", { name: "故事线大纲" });
  await scrollAllToBottom(page);
  const before = await scrollOf(outline);
  // 前提：第 1 个节点那一行（绿影就插在它后面）滚到了视野上面。
  expect(await inView(outline, outline.locator('[data-outline-row="n1"]')), "滚到底了第 1 个节点还看得见：窗口太高，问不出落没落").toBe(false);
  await card(sidebar, "plan.node.move").click();
  const ghost = outline.locator('[data-live-ghost="当众揭穿"] [data-live-current]');
  await expect(ghost).toContainText("挪到这里");
  const top = await landed(page, ghost, "挪到这里");
  expect(top, "大纲没动").toBeLessThan(before);
  expect(top, "大纲滚到了顶：那一行离顶 72 摆得下，问不出落点高低").toBeGreaterThan(0);
  // ~~只认原位那一行~~：摆到离顶 72 时排在它上面的绿影滚出视野（10-13 摸底：「落到（78）」变「没落到（-62）」）。原位那一行在绿影下面，也看得见。
  expect(await inView(outline, outline.locator('[data-outline-row="n6"]')), "原位那一行不在第一屏").toBe(true);
});
