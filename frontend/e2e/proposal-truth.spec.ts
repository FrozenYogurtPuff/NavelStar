import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeTextRounds, proposeToolRounds, startDecideWorld, type World } from "./lib/world";

/**
 * AI 提议卡和预览照实说（EXP-BATCH4 单 19，单子 order-fe-proposal-truth）。真后端、真浏览器、不拦网络；提议走产品那一条提议路进库（`proposeToolRounds`）。
 *
 * - P4：AI 提「没有月亮。」→「月亮躲在云后。」（提议那一刻锚点唯一，后端只收唯一的），之后作者把第 1 章改出第二处、锁了第一处所在的节拍「夜试」。卡上两处：
 *   第一处那颗「就用这一处」灰、悬停说锁着那一句；第二处能用、写在第二处。~~两颗都能按、选第一处就改了锁着那一拍~~。
 * - P5：两条「新添一章」都挂在第 1 章「入司」后面（甲是第 1 轮、乙是第 2 轮），预览是入司 → 甲 → 乙。~~按卡的先后采纳落成入司 → 乙 → 甲~~：按卡先后、
 *   ✓✓（「连同前面的一起同意」）、多选（「应用选中的 2 条」）、倒着点（先乙后甲），四种落下来都是入司 → 甲 → 乙；撤回甲照旧对。
 * - P6：提议删「程录事」时它只挂着一张关系卡（rel1），之后作者又给它挂了两张。卡上照现在的书：「连带删掉 3 张关系卡（提议时是 1 张，之后变过）」、三张点名；
 *   「覆盖应用」删的就是这三张。
 * - P7：预览合第 4、5 章时，大纲页那两章的章纲只读、旁边说为什么；别的章照常。
 * - 五：AI 提删文件夹「卷一 · 青绫」，卡头 ↗ 在时间轴上看，标了「要删掉」的七行名字都读得全（至多截最后一两个字）。~~「入…」「青·」~~（单 18 截图）。
 *
 * 截图在仓库的 `.tmp/proposal-truth/`（交活时拷进 `worker-out/truth/shots/`；打刀的游离树也跑这一份，不直接写过去）。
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
const SHOTS = resolve(HERE, "../../.tmp/proposal-truth");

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
  chapters: { id: string; volumeId: string | null; position: number; title: string; outline: string; text: string }[];
  relations: { id: string }[];
};
const book = async (world: World) => (await api(world, "GET", "/work")) as Book;
const statusOf = async (world: World, itemId: string) => ((await api(world, "GET", `/change-items/${itemId}`)) as { status: string }).status;

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const cardOf = (page: Page, itemId: string): Locator => sidebar(page).locator(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`).first();
const capsule = (page: Page): Locator => page.getByRole("group", { name: "live mode 导航" });

async function shoot(target: Locator | Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  const page = "page" in target ? target.page() : target;
  await page.mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 撤回前那一问一律点「确定」。 */
function acceptDialogs(page: Page) {
  page.on("dialog", (dialog) => void dialog.accept());
}

/**
 * 开书、到某一章、从历史目录进这条对话，等「待处理 N 条」。`null`：锚点不止一处那一种不进 live 那一队（提议列表说「这段对话里没有待处理的提议」），
 * 不等那一句，调的人自己等卡。
 */
async function openThread(page: Page, chapter: string, pending: number | null) {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText(chapter, { exact: true }).click();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  if (pending !== null) await expect(page.getByText(`待处理 ${pending} 条`, { exact: true })).toBeVisible({ timeout: 60_000 });
}

async function enterLive(page: Page, count: number) {
  await page.getByRole("button", { name: "进入 live mode" }).click();
  await expect(capsule(page).locator("[data-live-count]")).toHaveText(`1/${count}`);
}

/* ==========================================================================
 * P4：锚点原文在章里不止一处，锁按作者指的那一处量
 * ========================================================================== */

test("P4 · 锚点两处、第一处在锁着的节拍里：第一处那颗灰、说锁着那一句；第二处能用、写在第二处，锁着那一拍一个字没动", async ({ page, world }) => {
  test.setTimeout(150_000);
  const [[itemId]] = await proposeTextRounds(world, { threadId: "e2e-truth-ambiguous", chapterId: "c1", rounds: [[{ exact: "没有月亮。", text: "月亮躲在云后。" }]] });
  if (itemId === undefined) throw new Error("正文提议没记进清单");
  // 提议之后作者改了书：第 1 章多了一处「没有月亮。」；再锁第一处所在的节拍「夜试」[0, 14)。
  const text = "沈砚入司的那个晚上没有月亮。\n第二夜还是没有月亮。";
  await api(world, "PUT", "/chapters/c1/text", { text });
  await api(world, "POST", "/locks/toggle", { kind: "beat", id: "b1", versionKey: null });
  await openThread(page, "入司", null);
  const card = cardOf(page, itemId);
  const here = (index: number) => card.locator(`[data-occurrence="${index}"]`).getByRole("button", { name: "就用这一处" });
  await expect(here(1)).toBeVisible({ timeout: 60_000 });
  await expect(here(0)).toBeDisabled();
  await expect(here(0)).toHaveAttribute("title", "已锁定，解锁后才能应用");
  await expect(here(1)).toBeEnabled();
  await shoot(card, "p4-card.png");
  await here(1).click();
  await expect.poll(() => statusOf(world, itemId)).toBe("adopted");
  expect((await book(world)).chapters.find((one) => one.id === "c1")?.text).toBe("沈砚入司的那个晚上没有月亮。\n第二夜还是月亮躲在云后。");
});

/* ==========================================================================
 * P5：同一个锚点后面挂着两条新添一章
 * ========================================================================== */

const addChapter = (title: string) => ({
  tool: "propose_chapter",
  args: { action: "add", id: null, volume_id: "v1", after_id: "c1", title, text: "", outline: "", rationale: `在入司后面添「${title}」` },
});
const EXPECTED = ["入司", "新章甲", "新章乙", "名册", "青绫纸", "南市", "火班", "对质"];
const volumeOne = async (world: World) =>
  (await book(world)).chapters
    .filter((one) => one.volumeId === "v1")
    .sort((a, b) => a.position - b.position)
    .map((one) => one.title);

/** 甲是第 1 轮、乙是第 2 轮（同一轮同类两条会合成一行，见 memory「同一轮同类提议会合成一行」）。 */
async function twoChapters(world: World, thread: string): Promise<[string, string]> {
  const [[jia], [yi]] = await proposeToolRounds(world, { threadId: thread, chapterId: "c1", rounds: [[addChapter("新章甲")], [addChapter("新章乙")]] });
  if (jia === undefined || yi === undefined) throw new Error("两条新添一章没记进清单");
  return [jia, yi];
}

async function applyCard(page: Page, world: World, itemId: string) {
  await cardOf(page, itemId).getByRole("button", { name: "应用", exact: true }).click();
  await expect.poll(() => statusOf(world, itemId)).toBe("adopted");
}

test("P5 · 按卡的先后点：入司 → 甲 → 乙（和预览一样）", async ({ page, world }) => {
  test.setTimeout(150_000);
  const [jia, yi] = await twoChapters(world, "e2e-truth-order-cards");
  await openThread(page, "入司", 2);
  await applyCard(page, world, jia);
  await applyCard(page, world, yi);
  await expect.poll(() => volumeOne(world)).toEqual(EXPECTED);
});

test("P5 · 倒着点（先乙后甲）：照样入司 → 甲 → 乙；撤回甲，乙留在入司后面", async ({ page, world }) => {
  test.setTimeout(150_000);
  acceptDialogs(page);
  const [jia, yi] = await twoChapters(world, "e2e-truth-order-reverse");
  await openThread(page, "入司", 2);
  await applyCard(page, world, yi);
  await applyCard(page, world, jia);
  await expect.poll(() => volumeOne(world)).toEqual(EXPECTED);
  // 撤回照旧对。
  await cardOf(page, jia).getByRole("button", { name: "撤回", exact: true }).click();
  await expect.poll(() => statusOf(world, jia)).toBe("pending");
  await expect.poll(() => volumeOne(world)).toEqual(EXPECTED.filter((title) => title !== "新章甲"));
});

/** 两条都记成了已采纳（写进书、记账都成了；~~只看书里的先后~~：记账那一笔回 422 时书里照样是对的）。 */
async function bothAdopted(world: World, ids: readonly string[]) {
  for (const id of ids) await expect.poll(() => statusOf(world, id), { message: `${id} 没记成已采纳` }).toBe("adopted");
}

test("P5 · ✓✓（连同前面的一起同意）：预览是入司 → 甲 → 乙，落下来也是", async ({ page, world }) => {
  test.setTimeout(150_000);
  const ids = await twoChapters(world, "e2e-truth-order-check-all");
  await openThread(page, "入司", 2);
  await enterLive(page, 2);
  await capsule(page).getByRole("button", { name: "下一处", exact: true }).click();
  await expect(capsule(page).locator("[data-live-count]")).toHaveText("2/2");
  // 预览：章树上两行绿影，甲（浅，走过的那一层）在前、乙在后。
  const tree = page.getByRole("complementary").first();
  await expect(tree.locator('[data-live-ghost="新章乙"]').first()).toBeVisible();
  expect(await tree.locator("[data-live-ghost]").evaluateAll((all) => all.map((one) => one.getAttribute("data-live-ghost")))).toEqual(["新章甲", "新章乙"]);
  await shoot(page, "p5-preview.png");
  await capsule(page).getByRole("button", { name: "连同前面的一起同意", exact: true }).click();
  await expect.poll(() => volumeOne(world)).toEqual(EXPECTED);
  await bothAdopted(world, ids);
  await page.getByRole("button", { name: "退出 live mode" }).click();
  await shoot(page, "p5-adopted.png");
});

test("P5 · 多选（应用选中的 2 条）：入司 → 甲 → 乙", async ({ page, world }) => {
  test.setTimeout(150_000);
  const ids = await twoChapters(world, "e2e-truth-order-multi");
  await openThread(page, "入司", 2);
  await enterLive(page, 2);
  const panel = sidebar(page).getByRole("region", { name: "提议列表" });
  await panel.getByRole("button", { name: "多选", exact: true }).click();
  await panel.getByRole("checkbox", { name: "选中第 1 处" }).check();
  await panel.getByRole("checkbox", { name: "选中第 2 处" }).check();
  await capsule(page).getByRole("group", { name: "批阅选中的几条" }).getByRole("button", { name: "应用选中的 2 条", exact: true }).click();
  await expect.poll(() => volumeOne(world)).toEqual(EXPECTED);
  await bothAdopted(world, ids);
});

/* ==========================================================================
 * P6：删设定卡，提议之后关系变了
 * ========================================================================== */

const CARD_ARGS = {
  id: null, at: null, description: null, exists_from: null, exists_until: null, title: null, card_type: null, fields: null, aliases: null,
  rationale: "e2e",
};

test("P6 · 提议时「程录事」挂 1 张关系卡、之后作者又挂了 2 张：卡上照现在的书说 3 张、三张点名、带一句提议时 1 张；覆盖应用删的就是这 3 张", async ({ page, world }) => {
  test.setTimeout(150_000);
  const [[itemId]] = await proposeToolRounds(world, {
    threadId: "e2e-truth-card-remove",
    chapterId: "c3",
    rounds: [[{ tool: "propose_card", args: { ...CARD_ARGS, action: "remove", id: "k5" } }]],
  });
  if (itemId === undefined) throw new Error("删程录事没记进清单");
  // 提议之后作者又给程录事挂了两张关系卡。
  await api(world, "POST", "/relations", { id: "01JCX000000000000000000R01", aId: "k5", bId: "k1", type: "", value: "后来加的一" });
  await api(world, "POST", "/relations", { id: "01JCX000000000000000000R02", aId: "k2", bId: "k5", type: "", value: "后来加的二" });
  await openThread(page, "青绫纸", 1);
  const card = cardOf(page, itemId);
  const cascade = card.locator("[data-cascade-relations]").first();
  await expect(cascade).toContainText("连带删掉 3 张关系卡（提议时是 1 张，之后变过）");
  for (const value of ["怀疑", "后来加的一", "后来加的二"]) await expect(cascade).toContainText(value);
  // 展开看全（收着只有两行）：三张逐行点名。
  await card.getByRole("button", { name: "展开", exact: true }).click();
  await expect(card.locator("[data-concept-remove-face] [data-cascade-relations] li")).toHaveCount(3);
  await shoot(card, "p6-card.png");
  // 覆盖应用（提议之后连带的关系卡变过，判成原文已变）：删的就是卡上说的这三张。
  await card.getByRole("button", { name: "覆盖应用", exact: true }).click();
  await expect.poll(() => statusOf(world, itemId)).toBe("adopted");
  const left = (await book(world)).relations.map((one) => one.id);
  for (const gone of ["rel1", "01JCX000000000000000000R01", "01JCX000000000000000000R02"]) expect(left).not.toContain(gone);
});

/* ==========================================================================
 * P7：预览合章时，大纲页那两章的章纲只读
 * ========================================================================== */

test("P7 · 预览合第 4、5 章：大纲页这两章的章纲只读、说为什么，打字不进去；第 3 章照常能改；卡照旧能应用", async ({ page, world }) => {
  test.setTimeout(150_000);
  const [[itemId]] = await proposeToolRounds(world, {
    threadId: "e2e-truth-merge-outline",
    chapterId: "c4",
    rounds: [[{ tool: "propose_chapter_structure", args: { action: "merge", ids: ["c4", "c5"], keep_id: "c4", rationale: "两章合成一章" } }]],
  });
  if (itemId === undefined) throw new Error("合章没记进清单");
  const before = (await book(world)).chapters.find((one) => one.id === "c5")?.outline ?? "";
  await openThread(page, "南市", 1);
  await enterLive(page, 1);
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "大纲", exact: true }).click();
  const c5 = page.getByRole("textbox", { name: "章纲 · 第5章 火班" });
  await expect(c5).toHaveAttribute("readonly", "");
  await expect(page.getByText("这一条要合并这几章，改章纲会让它作废，预览时章纲先不能改。点「退出 live mode」就能接着改。").first()).toBeVisible();
  await c5.click();
  await page.keyboard.insertText("又补一句");
  await page.waitForTimeout(1_000);
  expect((await book(world)).chapters.find((one) => one.id === "c5")?.outline ?? "").toBe(before);
  await shoot(page, "p7-outline-locked.png");
  // 第 3 章不在这一条里：照常能改。
  await expect(page.getByRole("textbox", { name: "章纲 · 第3章 青绫纸" })).not.toHaveAttribute("readonly", "");
  // 卡照旧能应用（没被改作废）。
  await expect(capsule(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled();
});

/* ==========================================================================
 * 五：标了「要删掉」的那几行，名字读得全
 * ========================================================================== */

test("五 · AI 提删文件夹「卷一 · 青绫」、卡头 ↗ 看时间轴：七行都罩红「要删掉」，名字都读得全（至多截最后一两个字）", async ({ page, world }) => {
  test.setTimeout(150_000);
  const [[itemId]] = await proposeToolRounds(world, {
    threadId: "e2e-truth-time-names",
    chapterId: "c1",
    rounds: [[{ tool: "propose_time_point", args: { action: "remove", id: "sf2", parent_id: null, after_id: null, title: null, description: null, rationale: "卷一的时间线整个不要了" } }]],
  });
  if (itemId === undefined) throw new Error("删文件夹没记进清单");
  await openThread(page, "入司", 1);
  await cardOf(page, itemId).locator("[data-card-jump]").click();
  const names: Record<string, string> = { sf2: "卷一 · 青绫", t1: "入司夜", t2: "名册被点", sf3: "青绫案发", t3: "青绫抵司", t4: "南市火后", t5: "结案前夜" };
  for (const [id, title] of Object.entries(names)) {
    const row = page.locator(`[data-row-id="${id}"]`);
    await expect(row.locator("button").first(), `${id} 那一行`).toHaveAttribute("data-live-mark", "removed");
    const name = row.locator("[data-time-name]");
    await expect(name).toHaveText(title);
    // 量名字那一格：内容宽 − 看得见的宽，换成字数（14px 一个字），至多差两个字。不是量外框。
    const hidden = await name.evaluate((one) => {
      const size = Number.parseFloat(getComputedStyle(one).fontSize);
      return (one.scrollWidth - one.clientWidth) / size;
    });
    expect(hidden, `${title}：被截掉 ${hidden.toFixed(1)} 个字`).toBeLessThanOrEqual(2);
  }
  await shoot(page, "five-after.png");
});
