import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeToolRounds, startDecideWorld, type World } from "./lib/world";

/**
 * 挪时间点的确认框、合章卡和预览（EXP-BATCH3 单 10 · T6 + EXP-BATCH4 P3，单子 order-fe-structure-ops；后端那一半 be-structure ed471b2，合同
 * `contracts/structure-ops.json`）。
 *
 * 真后端、真浏览器、不拦网络。样书：先经 `PATCH /cards/concept/k3/existence` 把「青绫纸」的在场区间定成从「入司夜」（t1）到「名册被点」（t2）——
 * 把入司夜挪到名册被点后面，它就颠倒了。AI 那几条走产品那一条提议路进库（`proposeToolRounds` 真跑 `/agent/chat`），「可以，采纳吧」由照作者的话
 * 拍板的确定模型调 `decide_proposals`（`startDecideWorld`）。
 *
 * 1. 时间轴上拖入司夜到名册被点后面 → 弹框点名「青绫纸」、说清确认以后对调成什么样；取消 → 书不变；再拖、确认 → 挪了、青绫纸起止对调（书里核）。
 * 2. 不会让任何一张卡颠倒的挪（南市火后挪到结案前夜后面）→ 不弹框，直接挪。
 * 3. AI 提「挪时间点」（入司夜挪到名册被点后面）→ 作者按「应用」弹同一个框；取消 → 书不变、卡还待处理；作者说「可以，采纳吧」→ AI 不替作者确认：
 *    书不变、卡还在，报回去那一笔带 `needs_author`。
 * 4. AI 提合第 1、2 章 → 卡上点出会去掉第 2 章钉住的「名册被点」；在正文里看：第 1 章末尾「没有月亮。」和第 2 章开头「名册上第三十七行」之间是一个换行，
 *    交界成了两段（exp 复跑那一处：原来粘成一段）。
 * 5. 撤回一次确认过的挪（CONTROL 11-05 FSTRUCT-Q1，采纳记录的 `swapped`，be b718b1f）：AI 提挪 → 作者按应用 → 确认对调 → 卡上撤回 → 时间点和那张卡的区间
 *    都回原样、不弹框；撤回之前另一张卡（巡夜司）也改成撤回时会颠倒 → 照常弹框、点名两张。
 *
 * 截图（单子要的四张）在仓库的 `.tmp/fe-structure-shots/`（交活时拷进 `worker-out/structure-fe/shots/`；不直接写过去：打刀的游离树也跑这一份，会盖掉）：
 * 拖时间点那一下弹的框、AI 卡上按「应用」弹的框、合章卡、合章的 live 预览。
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
const SHOTS = resolve(HERE, "../../.tmp/fe-structure-shots");

const LEAD = "挪了以后，这几张卡的登场时间会排到退场时间后面（在场区间颠倒）：「青绫纸」。";
const SWAP = "确认后「青绫纸」的在场区间改成从「名册被点」到「入司夜」。";

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}
type Book = {
  timeNodes: { id: string; parentId: string | null; position: number }[];
  concepts: { id: string; existsFrom: string | null; existsUntil: string | null }[];
};
const book = async (world: World) => (await api(world, "GET", "/work")) as Book;
const order = async (world: World, parentId: string) =>
  (await book(world)).timeNodes
    .filter((one) => one.parentId === parentId)
    .sort((a, b) => a.position - b.position)
    .map((one) => one.id);
const range = async (world: World, cardId: string) => {
  const card = (await book(world)).concepts.find((one) => one.id === cardId);
  return { existsFrom: card?.existsFrom ?? null, existsUntil: card?.existsUntil ?? null };
};

/** 青绫纸：从入司夜到名册被点。 */
async function closeK3(world: World) {
  await api(world, "PATCH", "/cards/concept/k3/existence", { existsFrom: "t1", existsUntil: "t2" });
  expect(await range(world, "k3")).toEqual({ existsFrom: "t1", existsUntil: "t2" });
}

const dialog = (page: Page): Locator => page.getByRole("dialog", { name: "挪时间点确认" });
const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const cardOf = (page: Page, itemId: string): Locator => sidebar(page).locator(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`).first();

async function openTimeline(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "时间轴", exact: true }).click();
  await expect(page.locator('[data-row-id="t1"]')).toBeVisible();
}

/** 真鼠标拖：`from` 那一行的按钮拖到 `onto` 那一行的下半截（排在它后面）。 */
async function dragAfter(page: Page, from: string, onto: string) {
  const target = page.locator(`[data-row-id="${onto}"]`);
  const box = await target.boundingBox();
  if (box === null) throw new Error(`${onto} 那一行没画出来`);
  await page.locator(`[data-row-id="${from}"] button`).first().dragTo(target, { targetPosition: { x: 24, y: box.height * 0.8 } });
}

async function shoot(target: Locator, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await target.page().mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 开书、到某一章、从历史目录进这条对话，等那张卡上「应用」能按。 */
async function openRound(page: Page, chapter: string, itemId: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText(chapter, { exact: true }).click();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(cardOf(page, itemId).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 30_000 });
}

test("拖时间点会让一张卡颠倒：弹框点名那张卡、说清对调成什么样；取消 → 书不变；再拖、确认 → 挪了、那张卡起止对调", async ({ page, world }) => {
  test.setTimeout(120_000);
  await closeK3(world);
  await openTimeline(page);
  // 挪那一笔回的状态码：先问过 impact 再挪，后端一次 409 都不该回（不问直接挪的话，后端兜底 409、框照样弹得出来——那不是这一单要的那一道门）。
  const moves: number[] = [];
  page.on("response", (response) => {
    if (response.request().method() === "PUT" && response.url().endsWith("/time-nodes/t1/location")) moves.push(response.status());
  });

  await dragAfter(page, "t1", "t2");
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page)).toContainText(LEAD);
  await expect(dialog(page)).toContainText(SWAP);
  await shoot(dialog(page).locator("div").first(), "time-move-drag-dialog.png");

  await dialog(page).getByRole("button", { name: "取消" }).click();
  await expect(dialog(page)).toHaveCount(0);
  // 先放空一拍：写入链是异步出门的（取消以后本来就一笔不发，这一拍是给「发了」留的机会）。
  await page.waitForTimeout(1_000);
  expect(await order(world, "sf2")).toEqual(["t1", "t2", "sf3"]);
  expect(await range(world, "k3")).toEqual({ existsFrom: "t1", existsUntil: "t2" });
  // 时间轴回原样（本来就没动）：入司夜还排在名册被点前面。
  const rows = page.locator("[data-row-id]");
  const ids = await rows.evaluateAll((all) => all.map((one) => one.getAttribute("data-row-id")));
  expect(ids.indexOf("t1")).toBeLessThan(ids.indexOf("t2"));

  await dragAfter(page, "t1", "t2");
  await expect(dialog(page)).toBeVisible();
  await dialog(page).getByRole("button", { name: "仍然挪" }).click();
  await expect.poll(() => order(world, "sf2"), { timeout: 15_000 }).toEqual(["t2", "t1", "sf3"]);
  expect(await range(world, "k3")).toEqual({ existsFrom: "t2", existsUntil: "t1" });
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(moves).toEqual([200]);
});

test("不会让任何一张卡颠倒的挪：不弹框，直接挪", async ({ page, world }) => {
  test.setTimeout(120_000);
  await closeK3(world);
  await openTimeline(page);
  await dragAfter(page, "t4", "t5");
  await expect.poll(() => order(world, "sf3"), { timeout: 15_000 }).toEqual(["t3", "t5", "t4"]);
  await expect(dialog(page)).toHaveCount(0);
  expect(await range(world, "k3")).toEqual({ existsFrom: "t1", existsUntil: "t2" });
});

test("AI 提「挪时间点」会颠倒：作者按「应用」弹同一个框，取消书不变；作者说「可以，采纳吧」→ AI 不替作者确认，书不变、卡还在、报回去带 needs_author", async ({
  page,
  world,
}) => {
  test.setTimeout(150_000);
  await closeK3(world);
  const [[itemId]] = await proposeToolRounds(world, {
    threadId: "e2e-structure-time-move",
    chapterId: "c1",
    rounds: [[{ tool: "propose_time_point", args: { action: "move", id: "t1", parent_id: "sf2", after_id: "t2", rationale: "入司夜挪到名册被点后面" } }]],
  });
  if (itemId === undefined) throw new Error("「挪时间点」没记进清单");
  await openRound(page, "入司", itemId);

  await cardOf(page, itemId).getByRole("button", { name: "应用", exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page)).toContainText(LEAD);
  await expect(dialog(page)).toContainText(SWAP);
  await shoot(dialog(page).locator("div").first(), "time-move-apply-dialog.png");
  await dialog(page).getByRole("button", { name: "取消" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await expect(cardOf(page, itemId).getByRole("button", { name: "应用", exact: true })).toBeEnabled();
  await page.waitForTimeout(1_000);
  expect(await order(world, "sf2")).toEqual(["t1", "t2", "sf3"]);
  expect(((await api(world, "GET", `/change-items/${itemId}`)) as { status: string }).status).toBe("pending");

  // 报没成那一笔只记下来、最后再断（同 `no-overwrite.spec.ts`：等它的话，替 AI 按下去了就卡在这里，红不到「书不变」那一句上）。
  const misses: { code?: unknown }[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/decisions/")) misses.push(JSON.parse(request.postData() ?? "{}") as { code?: unknown });
  });
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("可以，采纳吧");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const reply = sidebar(page).locator('article[data-round-index="1"]');
  await expect(reply).toContainText(/已采纳「|没采纳/, { timeout: 45_000 });
  await page.waitForTimeout(1_000);
  await expect(dialog(page)).toHaveCount(0);
  expect(await order(world, "sf2")).toEqual(["t1", "t2", "sf3"]);
  expect(await range(world, "k3")).toEqual({ existsFrom: "t1", existsUntil: "t2" });
  expect(((await api(world, "GET", `/change-items/${itemId}`)) as { status: string }).status).toBe("pending");
  await expect(cardOf(page, itemId).getByRole("button", { name: "应用", exact: true })).toBeEnabled();
  // 那只手按下去了、由那道门挡（CONTROL 11-07：不在按之前就报）：卡上挂那一句。
  await expect.soft(cardOf(page, itemId)).toContainText("的在场区间会颠倒，要作者自己确认，这一条没有写进作品、也没有记成已采纳。");
  // 记账放最后：报回去那一笔带 needs_author（合同 `timeMove.aiHand`）。
  expect(misses.map((one) => one.code)).toEqual(["needs_author"]);
});

/** 撤回前那一下浏览器自带的确认（「撤回这一条？」）一律点「确定」，说了什么记下来（同 `card-categories.spec.ts`）。 */
function acceptBrowserConfirms(page: Page): string[] {
  const said: string[] = [];
  page.on("dialog", async (one) => {
    said.push(one.message());
    await one.accept();
  });
  return said;
}

/** AI 提「入司夜挪到名册被点后面」，作者在卡上按「应用」、在框上「仍然挪」：采纳成了，入司夜在名册被点后面、青绫纸对调成从名册被点到入司夜。 */
async function adoptConfirmedMove(page: Page, world: World): Promise<string> {
  await closeK3(world);
  const [[itemId]] = await proposeToolRounds(world, {
    threadId: "e2e-structure-time-undo",
    chapterId: "c1",
    rounds: [[{ tool: "propose_time_point", args: { action: "move", id: "t1", parent_id: "sf2", after_id: "t2", rationale: "入司夜挪到名册被点后面" } }]],
  });
  if (itemId === undefined) throw new Error("「挪时间点」没记进清单");
  await openRound(page, "入司", itemId);
  await cardOf(page, itemId).getByRole("button", { name: "应用", exact: true }).click();
  await expect(dialog(page)).toBeVisible();
  await dialog(page).getByRole("button", { name: "仍然挪" }).click();
  await expect(cardOf(page, itemId)).toContainText("已采纳", { timeout: 15_000 });
  expect(await order(world, "sf2")).toEqual(["t2", "t1", "sf3"]);
  expect(await range(world, "k3")).toEqual({ existsFrom: "t2", existsUntil: "t1" });
  // 采纳记录记下了当场对调的那一张（合同 `timeMove.application`）。
  const stored = (await api(world, "GET", `/change-items/${itemId}`)) as { application?: { swapped?: unknown } };
  expect(stored.application?.swapped).toEqual([{ kind: "concept", id: "k3" }]);
  return itemId;
}

test("撤回一次确认过的挪：卡上撤回 → 时间点和那张卡的区间都回原样，不弹挪时间点的框", async ({ page, world }) => {
  test.setTimeout(150_000);
  const said = acceptBrowserConfirms(page);
  const itemId = await adoptConfirmedMove(page, world);
  await cardOf(page, itemId).getByRole("button", { name: "撤回" }).click();
  await expect.poll(() => order(world, "sf2"), { timeout: 15_000 }).toEqual(["t1", "t2", "sf3"]);
  expect(await range(world, "k3")).toEqual({ existsFrom: "t1", existsUntil: "t2" });
  await expect(dialog(page)).toHaveCount(0);
  // 弹过的只有撤回前那一句（作者自己点的那一下），挪时间点那个框一次都没出来（它不是浏览器自带的框，`said` 里本来就不会有它，上面那一句才断它）。
  expect(said).toEqual(["撤回这一条？作品会改回采纳之前的样子。"]);
});

test("撤回之前另一张卡也改成撤回时会颠倒：照常弹框，点名两张；取消就不撤", async ({ page, world }) => {
  test.setTimeout(150_000);
  acceptBrowserConfirms(page);
  const itemId = await adoptConfirmedMove(page, world);
  // 巡夜司（k2）：从名册被点到入司夜——此刻（入司夜在后）合法，撤回把入司夜挪回前面它就颠倒了。
  await api(world, "PATCH", "/cards/concept/k2/existence", { existsFrom: "t2", existsUntil: "t1" });
  await cardOf(page, itemId).getByRole("button", { name: "撤回" }).click();
  await expect(dialog(page)).toBeVisible();
  // 名字照后端点名的先后（概念卡按 id：巡夜司 k2 在青绫纸 k3 前面）。
  await expect(dialog(page)).toContainText("（在场区间颠倒）：「巡夜司」、「青绫纸」。");
  await dialog(page).getByRole("button", { name: "取消" }).click();
  await expect(dialog(page)).toHaveCount(0);
  await page.waitForTimeout(1_000);
  expect(await order(world, "sf2")).toEqual(["t2", "t1", "sf3"]);
  expect(await range(world, "k3")).toEqual({ existsFrom: "t2", existsUntil: "t1" });
  expect(await range(world, "k2")).toEqual({ existsFrom: "t2", existsUntil: "t1" });
});

test("AI 提合第 1、2 章：卡上点出会去掉第 2 章钉住的时间点；在正文里看，两章交界是两段（补了一个换行）", async ({ page, world }) => {
  test.setTimeout(120_000);
  const [[itemId]] = await proposeToolRounds(world, {
    threadId: "e2e-structure-merge",
    chapterId: "c1",
    rounds: [[{ tool: "propose_chapter_structure", args: { action: "merge", ids: ["c1", "c2"], keep_id: "c1", rationale: "两章合成一章" } }]],
  });
  if (itemId === undefined) throw new Error("「合章」没记进清单");
  // 高一点：摊开的合章卡（两栏 + 下面那一句）整张摆得下，截图截得全。
  await page.setViewportSize({ width: 1440, height: 1600 });
  await openRound(page, "入司", itemId);

  const card = cardOf(page, itemId);
  // 收着的卡上就看得见（接在章名后面）。
  await expect(card).toContainText("会去掉「名册」钉住的时间点「名册被点」");
  await shoot(card, "chapter-merge-card.png");
  // 摊开：两栏下面那一句（`data-structure-note`）。
  await card.getByRole("button", { name: "展开", exact: true }).click();
  await expect(card.locator("[data-structure-note]")).toHaveText(["会去掉「名册」钉住的时间点「名册被点」"]);
  await shoot(card, "chapter-merge-card-open.png");

  await card.getByRole("button", { name: "在正文里看这一处", exact: true }).click();
  const preview = page.getByLabel("正文预览");
  await expect(preview.locator('[data-diff="added"]').first()).toBeVisible({ timeout: 15_000 });
  const shown = await preview.evaluate((one) => (one as HTMLElement).innerText);
  // 补的那个换行是新加的字，预览照「加进来的换行」那一套标一个「↵」（`markNewlines`），后面另起一段。
  expect(shown).toContain("没有月亮。↵\n名册上第三十七行");
  expect(shown).not.toContain("没有月亮。名册上第三十七行");
  // 新加的那一截从补的那个换行起：第 2 章的字整个画成新加的。
  const added = await preview.locator('[data-diff="added"]').allInnerTexts();
  expect(added.join("")).toContain("名册上第三十七行");
  await shoot(preview, "chapter-merge-live.png");
});
