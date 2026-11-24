import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator } from "@playwright/test";
import { openBookHistory } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 历史页删除记录「加载更早的记录」、搜索走后端（EXP-BATCH45 第 2 条前端那一半，外审报、exp 核过）。
 *
 * ~~挂上时只取一次 500 条、`nextBefore` 没人用~~：删除记录不过期，第 501 条起永远看不到；搜索也只在这 500 条里筛。
 * 真浏览器、真后端、样书，不拦网络（README 第 1 条）。删除记录照作者那样一条条真删出来：建一张笔记、带 `?tombstone=1` 删掉，502 次。
 *
 * - 一页 500 条：第 501、502 条（最早删的两条）不在；最下面「加载更早的记录」；点了接着往下取，两条都在，那一颗没了。
 * - 重开历史页（又只有第一页），搜最早那一条的名字：搜得到（后端 `q`），比第一页还早。
 * 截一张面板最下面「加载更早的记录」的图（`.tmp/history-load-older/`）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/history-load-older");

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

/** 一共删几条：比一页（500）多两条。 */
const TOTAL = 502;
/** 最早删的那一条正文第一行（笔记的名字）：样书里别处没有这个词。 */
const OLDEST = "最早删掉的那张笔记·鹤顶红";
const nameOf = (n: number) => (n === 1 ? OLDEST : `删除记录第 ${n} 张`);

async function api(world: World, method: string, route: string, body?: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status} ${await response.clone().text()}`).toBe(true);
  return (await response.json()) as Record<string, unknown>;
}

/** 建 `TOTAL` 张笔记、一张张删掉（第 1 张最早删）。回每一张的墓碑 id，下标 = 第几张 - 1。 */
async function deleteNotes(world: World): Promise<string[]> {
  const tombstones: string[] = [];
  for (let n = 1; n <= TOTAL; n += 1) {
    // id 要是 ULID（26 位 Crockford base32）：固定前缀 + 四位序号，同后端 test_history_timeline_paging 的 `u(n)`。
    const id = `01ARZ3NDEKTSV4RRFFQ69H${String(n).padStart(4, "0")}`;
    await api(world, "POST", "/notes", { id, body: `${nameOf(n)}\n第 ${n} 张，删掉看历史。` });
    const gone = await api(world, "DELETE", `/notes/${id}?tombstone=1`);
    expect(typeof gone.tombstoneId).toBe("string");
    tombstones.push(gone.tombstoneId as string);
  }
  return tombstones;
}

const rows = (history: Locator) => history.locator("[data-deletion-id]");
const rowOf = (history: Locator, tombstoneId: string) => history.locator(`[data-deletion-id="${tombstoneId}"]`);

test("删除记录多过一页：最下面「加载更早的记录」，点了看到第 501、502 条；搜最早那一条的名字，第一页里没有也搜得到", async ({ page, world }) => {
  test.setTimeout(300_000);
  const tombstones = await deleteNotes(world);
  const [first, second, third] = tombstones;

  await page.goto("/");
  const history = await openBookHistory(page);
  await history.getByRole("button", { name: "删除", exact: true }).click();
  // 第一页：最新的 500 条（第 3 张到第 502 张），最早删的两张不在。
  await expect(rows(history)).toHaveCount(500, { timeout: 30_000 });
  await expect(rowOf(history, third)).toHaveCount(1);
  await expect(rowOf(history, second)).toHaveCount(0);
  await expect(rowOf(history, first)).toHaveCount(0);

  // 最下面「加载更早的记录」：滚到底看得见，截一张。
  const older = history.getByRole("button", { name: "加载更早的记录" });
  await older.scrollIntoViewIfNeeded();
  await expect(older).toBeVisible();
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: `${SHOTS}/load-older.png`, animations: "disabled" });

  // 点了：接着往下取，第 501、502 条（第 2、1 张）出现在最下面，没有更早的了，那一颗没了。
  await older.click();
  await expect(rows(history)).toHaveCount(TOTAL, { timeout: 30_000 });
  await expect(rowOf(history, second)).toHaveCount(1);
  await expect(rowOf(history, first)).toContainText(OLDEST);
  const order = await rows(history).evaluateAll((all) => all.map((one) => one.getAttribute("data-deletion-id")));
  expect(order.slice(-2)).toEqual([second, first]);
  await expect(older).toHaveCount(0);

  // 重开（又只读第一页）：搜最早那一条的名字（「鹤顶红」）→ 后端在全部删除记录里搜，搜得到。
  await page.reload();
  const again = await openBookHistory(page);
  await expect(rows(again)).toHaveCount(500, { timeout: 30_000 });
  await expect(rowOf(again, first)).toHaveCount(0);
  await again.getByRole("searchbox").fill("鹤顶红");
  await expect(rowOf(again, first)).toHaveCount(1, { timeout: 15_000 });
  await expect(rows(again)).toHaveCount(1);
  await expect(again.getByRole("button", { name: "加载更早的记录" })).toHaveCount(0);
  // 清空：回到不搜的那一串（第一页 500 条，「加载更早的记录」还在）。
  await again.getByRole("searchbox").fill("");
  await expect(rows(again)).toHaveCount(500);
  await expect(again.getByRole("button", { name: "加载更早的记录" })).toHaveCount(1);
});
