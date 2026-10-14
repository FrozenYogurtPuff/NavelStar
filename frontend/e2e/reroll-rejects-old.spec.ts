import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startReviseWorld, type World } from "./lib/world";

/**
 * 点「重新抽卡」后，新版本一到就把旧版本记成已拒绝（作者 2026-10-15：「点击重新抽卡后，默认拒绝旧版本」）。
 *
 * 真浏览器、真后端，不拦网络（README 第 1 条）。模型是每一轮都提议的确定模型（`startReviseWorld`，`backend/e2e_fixture.py` 的
 * `_revise_model`）：作者话里用「」点到哪一句就改哪一句，同一句第 n 次改带「（第 n 版）」；话里带「先别改」这一轮只说一句、不提。
 *
 * - 第 1 轮点名「浆色也对不上」→ 一条提议 B；
 * - 在 B 那张卡上「重新抽卡」、写一句、发出去 → 这一轮流过来 B 的第 2 版 B2：**B2 记进清单的那一刻** B 记成已拒绝，卡上写「放弃理由：
 *   重新抽卡后自动拒绝」；live 里 B 离开（有了结论、是更早一轮的，作者 10-12「此前轮次接受 / 拒绝的移出队列」），只剩 B2 一处、计数还是
 *   一处、没有「版 1 2」（~~旧版本在版本里标「已拒绝」~~：单子里那半句没对上 10-12 规矩，CONTROL 10-15 作废）；
 * - B 卡上「撤回」→ 回到待处理，B 并进 B2 那一处，「版 1 2」出来；
 * - 另一场：重新抽卡那一轮 AI 没给新版本 → B 照旧待处理（不在点下去那一刻拒）。
 *
 * 截图在仓库根的 `.tmp/be-reroll-rejects-old/`。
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
const SHOTS = resolve(HERE, "../../.tmp/be-reroll-rejects-old");

const REROLL_NOTE = "重新抽卡后自动拒绝";

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const panel = (page: Page): Locator => page.getByRole("region", { name: "提议列表" });
const head = (page: Page): Locator => page.getByRole("group", { name: "live mode 导航" });
const count = (page: Page): Locator => head(page).locator("[data-live-count]");
const proposed = (page: Page, itemId: string): Locator => sidebar(page).locator(`[data-proposed-item-id="${itemId}"]`);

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
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("改「浆色也对不上」");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(sidebar(page).getByText("这几处都提好了。")).toHaveCount(1, { timeout: 30_000 });
  const enter = page.getByRole("button", { name: "进入 live mode" });
  if (await enter.isVisible()) await enter.click();
  await expect(count(page)).toHaveText("1/1", { timeout: 30_000 });
  const [old] = onDisk(world);
  expect(onDisk(world)).toEqual([{ id: old.id, status: "pending", note: null, from: null, text: "浆色怎么也仿不出来" }]);
  await expect(proposed(page, old.id).getByRole("button", { name: "应用", exact: true })).toBeVisible();
  return old.id;
}

/** 在 B 那张卡上「重新抽卡」、写一句、按框里那颗「重新抽卡」发出去。 */
async function rerollOnCard(page: Page, itemId: string, words: string) {
  const card = proposed(page, itemId);
  await card.getByRole("button", { name: "重新抽卡", exact: true }).click();
  await card.getByRole("textbox", { name: "重新抽卡" }).fill(words);
  await card.getByRole("button", { name: "重新抽卡", exact: true }).click();
  await expect(card.getByRole("textbox", { name: "重新抽卡" })).toHaveCount(0);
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

test("卡上重新抽卡、新版本到 → 旧那张卡已拒绝（放弃理由：重新抽卡后自动拒绝）、live 里只剩新版本、计数一处；撤回旧的 → 回到待处理、「版 1 2」出来", async ({
  page,
  world,
}) => {
  test.setTimeout(120_000);
  const old = await firstRound(page, world);
  await expect(panel(page).locator("[data-live-panel-counts]")).toHaveText(PENDING_1);
  expect(await queueRows(page)).toEqual([old]);

  await rerollOnCard(page, old, "再收一点「浆色也对不上」");
  await expect(sidebar(page).getByText("这几处都提好了。")).toHaveCount(2, { timeout: 30_000 });

  // 库里：B2 改自 B、待处理；B 已拒绝、理由那一格写着是重新抽卡拒的（变异点：不拒，B 还是 pending）。
  await expect.poll(() => onDisk(world).map((row) => [row.status, row.note, row.from === null ? null : "B", row.text])).toEqual([
    ["rejected", REROLL_NOTE, null, "浆色怎么也仿不出来"],
    ["pending", null, "B", "浆色怎么也仿不出来（第 2 版）"],
  ]);
  const fresh = onDisk(world)[1].id;
  expect(onDisk(world)[1].from).toBe(old);

  // 卡上：B 那张是「已拒绝」，写着为什么；B2 那张待处理、能应用。
  const oldCard = proposed(page, old);
  await expect(oldCard.locator("[data-settled-tag]")).toHaveText("已拒绝", { timeout: 15_000 });
  await expect(oldCard.locator("[data-outcome-note]")).toHaveText(`放弃理由：${REROLL_NOTE}`);
  await expect(proposed(page, fresh).getByRole("button", { name: "应用", exact: true })).toBeVisible();
  await shoot(page, oldCard, "1-old-card-rejected.png");

  // live：B 有了结论、是更早一轮的，照 10-12「此前轮次接受 / 拒绝的移出队列」离开 live；只剩 B2 一处、待处理，没有「版 1 2」。
  await expect.poll(() => queueRows(page), { timeout: 15_000 }).toEqual([fresh]);
  await expect(count(page)).toHaveText("1/1");
  await expect(panel(page).locator("[data-live-panel-counts]")).toHaveText(PENDING_1);
  await expect(head(page).getByRole("group", { name: "这一处的各版" })).toHaveCount(0);
  await shoot(page, head(page), "2-live-only-new-version.png");

  // 撤回 B：回到待处理，理由那一格清掉；卡上又是「应用」那一排。拒绝没碰过作品，不问确认（问了就是没监听、被自动关掉，这里会红）。
  await oldCard.getByRole("button", { name: "撤回", exact: true }).click();
  await expect.poll(() => onDisk(world).map((row) => [row.status, row.note])).toEqual([
    ["pending", null],
    ["pending", null],
  ]);
  await expect(oldCard.locator("[data-settled-tag]")).toHaveCount(0, { timeout: 15_000 });
  await expect(oldCard.getByRole("button", { name: "应用", exact: true })).toBeVisible();
  // live：B 回来、并进 B2 那一处——还是一处，「版 1 2」出来，画的还是第 2 版。
  await expect(head(page).getByRole("group", { name: "这一处的各版" }).getByRole("button")).toHaveCount(2, { timeout: 15_000 });
  await expect(head(page).getByRole("button", { name: "看第 2 版" })).toHaveAttribute("aria-pressed", "true");
  await expect(count(page)).toHaveText("1/1");
  await expect(panel(page).locator("[data-live-panel-counts]")).toHaveText(PENDING_1);
  await shoot(page, oldCard, "3-old-card-undone.png");
});

test("重新抽卡那一轮 AI 没给新版本 → 旧的照旧待处理（不在点下去那一刻拒）", async ({ page, world }) => {
  test.setTimeout(120_000);
  const old = await firstRound(page, world);

  await rerollOnCard(page, old, "先别改，再想想");
  await expect(sidebar(page).getByText("这一处先不改了。")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeVisible({ timeout: 15_000 });

  // 变异点：点下去（这一轮一开跑）就拒，B 在这里已经是 rejected。
  expect(onDisk(world).map((row) => [row.status, row.note])).toEqual([["pending", null]]);
  const card = proposed(page, old);
  await expect(card.locator("[data-settled-tag]")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "应用", exact: true })).toBeVisible();
  // live 里还是 B 那一处、待处理。
  expect(await queueRows(page)).toEqual([old]);
  await expect(count(page)).toHaveText("1/1");
  await expect(panel(page).locator("[data-live-panel-counts]")).toHaveText(PENDING_1);
});
