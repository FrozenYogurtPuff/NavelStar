import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startReviseWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";
import { openCapsule } from "./lib/proposalBar";

/**
 * 继续抽卡出来的几版并行（作者 2026-10-28：「新版本与旧版本是并行的，而不是替代关系」）：~~点「继续抽卡」后，新版本一到就把旧版本记成
 * 已拒绝（作者 10-15「点击继续抽卡后，默认拒绝旧版本」）~~。只抽卡、没挑，前一版照旧待处理；应用其中一版，同一家别的待处理的自动拒绝
 * （「选了版本 N，自动拒绝」，拒了还看得到）；撤销那一次应用，因它被拒的那几版回到待处理。界面怎么摆几版是 fe 那一单，这里只认现在的界面。
 *
 * 真浏览器、真后端，不拦网络（README 第 1 条）。模型是每一轮都提议的确定模型（`startReviseWorld`，`backend/e2e_fixture.py` 的
 * `_revise_model`）：作者话里用「」点到哪一句就改哪一句，同一句第 n 次改带「（第 n 版）」；话里带「先别改」这一轮只说一句、不提。
 *
 * - 第 1 轮点名「浆色也对不上」→ 一条提议 B；
 * - 在 B 那张卡上「继续抽卡」、写一句、发出去 → 这一轮流过来 B 的第 2 版 B2：B 照旧待处理、能应用；live 里 B2 并进 B 那一处（还是一处、
 *   「版 1 2」、画的是第 2 版）；
 * - 胶囊上应用 B2 → B 已拒绝，卡上写「放弃理由：选了版本 2，自动拒绝」；那一处照旧「版 1 2」（拒绝的那一版还在花名册里，作者要看得到）；
 * - 胶囊上撤销 → B2、B 都回到待处理；
 * - 另一场：继续抽卡那一轮 AI 没给新版本 → B 照旧待处理。
 *
 * 截图在仓库根的 `.tmp/be-reroll-parallel-versions/`。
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
const SHOTS = resolve(HERE, "../../.tmp/be-reroll-parallel-versions");

const AUTO_NOTE = "选了版本 2，自动拒绝";

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const panel = (page: Page): Locator => page.getByRole("region", { name: "提议列表" });
const head = (page: Page): Locator => page.getByRole("group", { name: "审阅提议导航" });
const count = (page: Page): Locator => head(page).locator("[data-live-count]");
const proposed = (page: Page, itemId: string): Locator => sidebar(page).locator(`[data-proposed-item-id="${itemId}"]`);
const versions = (page: Page): Locator => head(page).getByRole("group", { name: "这一处的几个版本" });

type Row = { id: string; status: string; note: string | null; from: string | null; text: string };

/** 清单里每一条（id、状态、理由那一格、改自哪一条、改成的字），按先后。 */
function onDisk(world: World): Row[] {
  const db = new DatabaseSync(join(world.packagePath, "collab.sqlite3"), { readOnly: true, timeout: 5000 });
  try {
    const rows = db
      .prepare("SELECT id, status, outcome_note, derived_from_item_id, payload_json FROM change_item ORDER BY rowid")
      .all() as { id: string; status: string; outcome_note: string | null; derived_from_item_id: string | null; payload_json: string }[];
    return rows.map((row) => ({
      id: row.id,
      status: row.status,
      note: row.outcome_note,
      from: row.derived_from_item_id,
      text: (JSON.parse(row.payload_json) as { text: string }).text,
    }));
  } finally {
    db.close();
  }
}

/** 第 1 轮：点名「浆色也对不上」，等这一轮回完，进 live（没自己进就从顶上那一条胶囊条点进去，同 `live-versions-tally.spec.ts`）。回 B 的 id。 */
async function firstRound(page: Page, world: World): Promise<string> {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("改「浆色也对不上」");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(sidebar(page).getByText("这几处都提好了。")).toHaveCount(1, { timeout: 30_000 });
  const enter = page.getByRole("button", { name: "进入审阅提议" });
  if (await enter.isVisible()) await enter.click();
  // AI 顺势进的预览弹出栏收着（第二期 2c）：胶囊在那一栏里，先点开。
  await openCapsule(page);
  await expect(count(page)).toHaveText("1/1", { timeout: 30_000 });
  const [old] = onDisk(world);
  expect(onDisk(world)).toEqual([{ id: old.id, status: "pending", note: null, from: null, text: "浆色怎么也仿不出来" }]);
  await expect(proposed(page, old.id).getByRole("button", { name: "应用", exact: true })).toBeVisible();
  return old.id;
}

/** 在 B 那张卡上「继续抽卡」、写一句、按框里那颗「继续抽卡」发出去。 */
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

/** live 队列里每一处画着的是哪一条（提议列表那一行的 `data-live-queue-row`）。 */
async function queueRows(page: Page): Promise<(string | null)[]> {
  return panel(page)
    .locator("[data-live-queue-row]")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-live-queue-row")));
}

const PENDING_1 = "待处理 1 · 已采纳 0 · 已拒绝 0 · 失败 0";

test("卡上继续抽卡、新版本到 → 旧那张卡照旧待处理、live 里并进那一处（「版 1 2」）；应用第 2 版 → 旧的已拒绝（选了版本 2，自动拒绝）、还在那一处；撤销 → 两版都回到待处理", async ({
  page,
  world,
}) => {
  test.setTimeout(120_000);
  const old = await firstRound(page, world);
  await expect(panel(page).locator("[data-live-panel-counts]")).toHaveText(PENDING_1);
  expect(await queueRows(page)).toEqual([old]);

  await rerollOnCard(page, old, "再收一点「浆色也对不上」");
  await expect(sidebar(page).getByText("这几处都提好了。")).toHaveCount(2, { timeout: 30_000 });

  // 库里：B2 改自 B、待处理；B 照旧待处理（变异点：留着自动拒，B 是 rejected、理由「重新抽卡后自动拒绝」）。
  await expect.poll(() => onDisk(world).map((row) => [row.status, row.note, row.from === null ? null : "B", row.text])).toEqual([
    ["pending", null, null, "浆色怎么也仿不出来"],
    ["pending", null, "B", "浆色怎么也仿不出来（第 2 版）"],
  ]);
  const fresh = onDisk(world)[1].id;
  expect(onDisk(world)[1].from).toBe(old);

  // 卡上（2026-11-29 改定：一家几版收进最新一版所在轮次，前面旧轮留跳转条，2 版场景第 2 轮不折叠）：卡组在 fresh 所在轮默认翻在版本 2；两版都待处理、都能应用。
  const deckCard = proposed(page, fresh);
  const pager = deckCard.getByRole("group", { name: "这一处的几个版本" });
  await expect(deckCard.locator("[data-version-pager-label]")).toHaveText("版本 2 / 2", { timeout: 15_000 });
  await expect(deckCard.locator("[data-settled-tag]")).toHaveCount(0);
  await expect(deckCard.getByRole("button", { name: "应用本版", exact: true })).toBeVisible();
  await pager.getByRole("button", { name: "看版本 1" }).click();
  await expect(deckCard.locator("[data-settled-tag]")).toHaveCount(0);
  await expect(deckCard.getByRole("button", { name: "应用本版", exact: true })).toBeVisible();
  await pager.getByRole("button", { name: "看版本 2" }).click();
  // 第 1 版在旧轮次变为指向第 2 轮的跳转条，第 2 轮含当前最新宿主不折叠。
  await expect(proposed(page, old).locator(`[data-version-stub="${old}"]`)).toContainText("版本 1 已经收进第 2 轮那张卡");
  await expect(sidebar(page).locator("[data-reroll-line]")).toHaveCount(0);

  // live：B2 并进 B 那一处——还是一处，「版 1 2」，画的是第 2 版。
  await expect.poll(() => queueRows(page), { timeout: 15_000 }).toEqual([fresh]);
  await expect(count(page)).toHaveText("1/1");
  await expect(panel(page).locator("[data-live-panel-counts]")).toHaveText(PENDING_1);
  await expect(versions(page).getByRole("button")).toHaveCount(2, { timeout: 15_000 });
  await expect(head(page).getByRole("group", { name: "这一处的几个版本" }).locator("[data-live-versions-at]")).toHaveText("2/2");
  await shoot(page, head(page), "1-live-two-versions.png");

  // 胶囊上应用第 2 版：B 自动拒绝、理由写着是选了哪一版拒的（变异点：照旧作废，B 是 superseded）。
  await head(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect.poll(() => onDisk(world).map((row) => [row.status, row.note])).toEqual([
    ["rejected", AUTO_NOTE],
    ["adopted", null],
  ]);
  // 卡组翻到版本 1：已拒绝，理由写着是选了哪一版拒的（拒了照样看得见）。
  await pager.getByRole("button", { name: "看版本 1" }).click();
  await expect(deckCard.locator("[data-settled-tag]")).toHaveText("已拒绝", { timeout: 15_000 });
  await expect(deckCard.locator("[data-outcome-note]")).toHaveText(`放弃理由：${AUTO_NOTE}`);
  await shoot(page, deckCard, "2-old-card-auto-rejected.png");
  // live：那一处「已采纳」，拒掉的那一版还在花名册里（作者 10-28「拒绝后点击，仍然能看diff」）。
  await expect(count(page)).toHaveText("1/1");
  await expect(versions(page).getByRole("button")).toHaveCount(2);

  // 胶囊上撤销（撤回前会问一句，作者按「是」）：B2 回到待处理，因它被拒的 B 也回来，理由那一格清掉。
  page.once("dialog", (dialog) => void dialog.accept());
  await head(page).getByRole("button", { name: "撤销", exact: true }).click();
  await expect.poll(() => onDisk(world).map((row) => [row.status, row.note])).toEqual([
    ["pending", null],
    ["pending", null],
  ]);
  await expect(deckCard.locator("[data-settled-tag]")).toHaveCount(0, { timeout: 15_000 });
  await expect(deckCard.getByRole("button", { name: "应用本版", exact: true })).toBeVisible();
  await expect(panel(page).locator("[data-live-panel-counts]")).toHaveText(PENDING_1, { timeout: 15_000 });
  await shoot(page, deckCard, "3-old-card-back-to-pending.png");
});

test("继续抽卡那一轮 AI 没给新版本 → 旧的照旧待处理（不在点下去那一刻拒）", async ({ page, world }) => {
  test.setTimeout(120_000);
  const old = await firstRound(page, world);

  await rerollOnCard(page, old, "先别改，再想想");
  // 那一轮的回复（卡组上没抽出来的那一页「AI 说」里也是这一句）。
  await expect(sidebar(page).locator("article[data-round-index]").last().getByText("这一处先不改了。")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeVisible({ timeout: 15_000 });

  expect(onDisk(world).map((row) => [row.status, row.note])).toEqual([["pending", null]]);
  const card = proposed(page, old);
  // 卡组上那一页「正在生成」回完了、读回来还没有新的一版：写「没抽出来」（单子 order-fe-reroll-version-deck 第 4 条），别的版本不动；「放弃这一页」回到那张卡。
  await expect(card.locator('[data-version-drawing="failed"]')).toHaveText(/没抽出来：这一轮没有给出新的一版/, { timeout: 15_000 });
  await card.getByRole("button", { name: "放弃这一页" }).click();
  await expect(card.locator("[data-version-deck]")).toHaveCount(0);
  await expect(card.locator("[data-settled-tag]")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "应用", exact: true })).toBeVisible();
  // live 里还是 B 那一处、待处理。
  expect(await queueRows(page)).toEqual([old]);
  await expect(count(page)).toHaveText("1/1");
  await expect(panel(page).locator("[data-live-panel-counts]")).toHaveText(PENDING_1);
});
