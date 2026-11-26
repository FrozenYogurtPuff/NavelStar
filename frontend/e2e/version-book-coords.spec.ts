import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startReviseWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";
import { openCapsule } from "./lib/proposalBar";

/**
 * 同一家几版都对着书里的原文记（单子 order-be-version-book-coords，CONTROL 10-29 定）：按段号换掉一段、再在那张卡上「继续抽卡」（~~重新抽卡~~，
 * 10-28 改的名），这一轮 AI 在 read_chapter 里看到的那一段是叠上去的第 1 版，照它换（`head` 是第 1 版的开头）。后端记下那一刻把第 2 版对回书里
 * 原来那一段，所以挑第 2 版落得进书：采纳那一道按记下的段号、`head` 落到书里，书里那一段是第 2 版的字（~~前端采纳那一道（`landParagraphs` / `headFits`）~~
——正文两类第 4 批搬到了后端，单子 order-adopt-b4：`backend/adopt_text.py` 的 `land_paragraphs` / `_head_fits`，合同 `contracts/adopt-cases.json` 和前端那一份逐条比）。
 * 一家几版收在第 1 版那张卡的位置、横着翻（卡组，单子 order-fe-reroll-version-deck）：挑第 2 版是卡组翻到版本 2、点「应用本版」。
 * ~~记下的照原样是第 1 版的开头~~：作者挑第 2 版时书里那一段还是原文，前端那一档「原文已变」、写不进去。
 *
 * 真浏览器、真后端，不拦网络（README 第 1 条）。模型是每一轮都提议的确定模型（`startReviseWorld`，`backend/e2e_fixture.py` 的
 * `_revise_model`）：话里带「换第 N 段」时先 `read_chapter` 读第 3 章，再照读到的那一份换掉第 N 段，同真模型。
 *
 * 截图在仓库根的 `.tmp/be-version-book-coords/`。
 */
const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startReviseWorld();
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
const SHOTS = resolve(HERE, "../../.tmp/be-version-book-coords");

const FIRST = "第 5 段改写";
const SECOND = "第 5 段改写（第 2 版）";

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const head = (page: Page): Locator => page.getByRole("group", { name: "审阅提议导航" });
const count = (page: Page): Locator => head(page).locator("[data-live-count]");
const proposed = (page: Page, itemId: string): Locator => sidebar(page).locator(`[data-proposed-item-id="${itemId}"]`);

type Row = { id: string; status: string; note: string | null; from: string | null; text: string; target: Record<string, unknown> };

/** 清单里每一条（id、状态、理由那一格、改自哪一条、改成的字、记下的位置），按先后。 */
function onDisk(world: World): Row[] {
  const db = new DatabaseSync(join(world.packagePath, "collab.sqlite3"), { readOnly: true, timeout: 5000 });
  try {
    const rows = db
      .prepare("SELECT id, status, outcome_note, derived_from_item_id, payload_json, target_json FROM change_item ORDER BY rowid")
      .all() as { id: string; status: string; outcome_note: string | null; derived_from_item_id: string | null; payload_json: string; target_json: string }[];
    return rows.map((row) => ({
      id: row.id,
      status: row.status,
      note: row.outcome_note,
      from: row.derived_from_item_id,
      text: (JSON.parse(row.payload_json) as { text: string }).text,
      target: JSON.parse(row.target_json) as Record<string, unknown>,
    }));
  } finally {
    db.close();
  }
}

/** 后端那份第 3 章的正文，一段一项（不经过浏览器；分段同 `manuscriptParagraphRanges`：一个换行一段，空行不算一段）。 */
async function chapterParagraphs(world: World): Promise<string[]> {
  const response = await fetch(`${world.backendBase}/work`);
  expect(response.ok).toBe(true);
  const work = (await response.json()) as { chapters: { id: string; text: string }[] };
  const found = work.chapters.find((chapter) => chapter.id === "c3");
  if (found === undefined) throw new Error("样书里没有第 3 章");
  return found.text.split(/\n(?:[\t ]*\n)*/).filter((one) => one !== "");
}

/** 在那张卡上「继续抽卡」、写一句、按框里那颗「继续抽卡」发出去（同 `reroll-parallel-versions.spec.ts`）。 */
async function rerollOnCard(page: Page, itemId: string, words: string) {
  const card = proposed(page, itemId);
  await card.getByRole("button", { name: "继续抽卡", exact: true }).click();
  await card.getByRole("textbox", { name: "继续抽卡" }).fill(words);
  await card.getByRole("button", { name: "继续抽卡", exact: true }).click();
  await expect(card.getByRole("textbox", { name: "继续抽卡" })).toHaveCount(0);
}

async function shoot(page: Page, target: Locator, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await target.scrollIntoViewIfNeeded();
  await page.mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("按段号换掉的那一段继续抽卡：第 2 版对回书里原来那一段，挑第 2 版写进书、书里那一段是第 2 版的字，第 1 版自动拒", async ({ page, world }) => {
  test.setTimeout(120_000);
  const original = await chapterParagraphs(world);
  expect(original.length).toBeGreaterThanOrEqual(5);

  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("换第 5 段");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(sidebar(page).getByText("这几处都提好了。")).toHaveCount(1, { timeout: 30_000 });
  const enter = page.getByRole("button", { name: "进入审阅提议" });
  if (await enter.isVisible()) await enter.click();
  // AI 顺势进的预览弹出栏收着（第二期 2c）：胶囊在那一栏里，先点开。
  await openCapsule(page);
  await expect(count(page)).toHaveText("1/1", { timeout: 30_000 });
  const [first] = onDisk(world);
  expect([first.status, first.text, first.target.replace_from, first.target.replace_to]).toEqual(["pending", FIRST, 5, 5]);
  expect(first.target.head).toBe(original[4].slice(0, 12));

  // 继续抽卡那一轮：read_chapter 里第 5 段是叠上去的第 1 版，模型照它换（head 是「第 5 段改写」的开头）。
  await rerollOnCard(page, first.id, "再来一版：换第 5 段");
  await expect(sidebar(page).getByText("这几处都提好了。")).toHaveCount(2, { timeout: 30_000 });
  await expect.poll(() => onDisk(world).length, { timeout: 15_000 }).toBe(2);
  const second = onDisk(world)[1];
  expect([second.status, second.from, second.text]).toEqual(["pending", first.id, SECOND]);

  // 挑第 2 版：卡组翻到版本 2、点「应用本版」（~~在第 2 版那张卡上点「应用」~~：第 2 版不另画一张卡，收进第 1 版那张卡的位置），前端照记下的
  // 段号、head 落到书里（变异点：拿掉换算，记下的 head 是「第 5 段改写」——书里那一段还是原文，前端「原文已变」，那一页上没有「应用本版」，
  // 红在点它这一步）。胶囊画不画第 2 版、记下的位置对不对都不先断，不挡在前端这一道前面；卡组翻页只看版本几，不看能不能落进书。
  const card = proposed(page, first.id);
  await expect(card.locator("[data-version-pager-label]")).toHaveText("版本 2 / 2", { timeout: 15_000 });
  await shoot(page, card, "1-second-version-card.png");
  await card.getByRole("button", { name: "应用本版", exact: true }).click({ timeout: 15_000 });
  await expect.poll(() => onDisk(world).map((row) => [row.status, row.note]), { timeout: 15_000 }).toEqual([
    ["rejected", "选了版本 2，自动拒绝"],
    ["adopted", null],
  ]);
  await expect.poll(() => chapterParagraphs(world), { timeout: 15_000 }).toEqual([...original.slice(0, 4), SECOND, ...original.slice(5)]);
  await shoot(page, card, "2-second-version-applied.png");
  // 记下的是书里原来那一段：段号、head 同第 1 版（第 1 版本来就是对着书写的）。
  expect(second.target).toEqual(first.target);
});
