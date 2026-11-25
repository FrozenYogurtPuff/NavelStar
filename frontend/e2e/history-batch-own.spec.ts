import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { historyPage, openBookHistory, railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/*
  历史页「一批删除」那一条，自己删的和连带删的分两行（单 `orders/order-batch-own-vs-carried.md`，fe 4b 报告第 9 节）。真浏览器、真后端、样书，不拦网络。
  正文章树多选删第 3–5 章（三章都带节拍）→ 历史页那一条「3 章」→ 详情两行：「删除：3 章（青绫纸、南市、火班）」「连带删除：N 个节拍（…）、…」，
  ~~「连带删除：3 个章（青绫纸、南市、火班）、N 个节拍……」~~（作者读着像那 3 章是被连带删的）。连带那一行的数照这一次时间线回包的 `carried` 认。
  截图放 `.tmp/history-batch-own/`（1440×900）。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/history-batch-own");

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

type Carried = { kind: string; count: number; names: string[] };
type Entry = { type: string; batchId?: string | null; title: string; deleted?: Carried[] | null; carried: Carried[] };

const tree = (page: Page): Locator => page.getByRole("complementary").first();
const box = (page: Page, name: string): Locator => tree(page).getByRole("checkbox", { name: `选中「${name}」` });

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("章树多选删三章（带节拍）→ 历史页那一条详情两行：「删除：3 章（…）」在前、「连带删除：…」只有节拍和对应正文", async ({ page, world }) => {
  test.setTimeout(150_000);
  await page.goto("/");
  await railItem(page, "正文").click();
  await tree(page).getByRole("button", { name: "多选" }).click();
  await box(page, "第3章 青绫纸").click();
  await box(page, "第5章 火班").click({ modifiers: ["Shift"] });
  await tree(page).getByRole("button", { name: "删除 3 项" }).click();
  await page.getByRole("alertdialog", { name: "删除章" }).getByRole("button", { name: "删除", exact: true }).click();
  await expect(page.locator("[data-delete-undo]")).toContainText("已删除 3 章");

  // 这一次后端怎么记的：一批一条，`deleted` 是那三章，`carried` 里没有章、有节拍。
  const response = await page.request.get(`${world.baseURL}/api/history/timeline?show=deleted`);
  expect(response.ok()).toBe(true);
  const batches = ((await response.json()) as { entries: Entry[] }).entries.filter((one) => one.type === "deletion" && typeof one.batchId === "string");
  expect(batches).toHaveLength(1);
  const [entry] = batches;
  expect(entry.deleted).toEqual([{ kind: "chapter", count: 3, names: ["青绫纸", "南市", "火班"] }]);
  expect(entry.carried.map((one) => one.kind)).not.toContain("chapter");
  const beats = entry.carried.find((one) => one.kind === "beat");
  expect(beats?.count ?? 0, "样书第 3–5 章没有节拍").toBeGreaterThan(0);

  const history = await openBookHistory(page);
  await expect(historyPage(page)).toBeVisible();
  const row = history.locator("[data-deletion-id]").filter({ hasText: "3 章" });
  await expect(row).toHaveCount(1);
  await row.click();
  const detail = history.locator("[data-deletion-detail]");
  await expect(detail.locator("[data-deletion-deleted]")).toHaveText("删除：3 章（青绫纸、南市、火班）");
  const carried = detail.locator("[data-deletion-carried]");
  await expect(carried).toContainText(`连带删除：${beats!.count} 个节拍（${beats!.names.join("、")}`);
  await expect(carried).not.toContainText("个章");
  // 单 COPYSET（作者 11-25）：连带那一行和「删除：」那一行同一张量词表，对应正文是「处」（同删章确认框「N 处对应正文会消失」）。
  await expect(carried).not.toContainText("个对应正文");
  const refs = entry.carried.find((one) => one.kind === "textRef");
  expect(refs?.count ?? 0, "样书第 3–5 章没有对应正文").toBeGreaterThan(0);
  await expect(carried).toContainText(`${refs!.count} 处对应正文`);
  await expect(carried).not.toContainText("青绫纸、南市、火班");
  // 两行的先后：自己删的在前。
  const lines = await detail.locator("[data-deletion-deleted], [data-deletion-carried]").allTextContents();
  expect(lines.map((line) => line.split("：")[0])).toEqual(["删除", "连带删除"]);
  await shoot(page, "1-批删除详情两行.png");
});
