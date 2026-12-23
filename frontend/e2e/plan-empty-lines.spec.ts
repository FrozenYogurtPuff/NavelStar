import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { Locator, Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { railItem } from "./lib/nav";

/**
 * 故事计划页「故事线」视图：空包上中间不画节点层次（作者 2026-10-04：「没有添加故事线的时候，不要显示中间的
 * 故事线层次，会让人困惑」）。
 *
 * jsdom 那一半（`src/variants/VariantA.test.tsx`「空包上的故事线视图」）问的是渲染分支和会话交出来的 `lineId`；
 * 这里问的是桩答不了的：真包、真后端上，空包打开就是那一句、没有插入位；在左栏建一条线，中间当场换成大纲（2026-10-06 起故事线
 * 就是大纲，~~节点那一组~~）；写第一个节点，**库里**多出一行、挂在刚建的那条线上。
 *
 * 不拦网络（README 第 1 条）。截图放 `.tmp/plan-empty-lines/`：空包的故事线视图、建完第一条线之后各一张；另有三张
 * `other-*.png` 是同一个空包上大纲 / 时间轴 / 时序图的样子，给 CONTROL 定「别的视图有没有空架子」那一条用，不断言。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/plan-empty-lines");
const EMPTY_LINES = "还没有故事线。先在左边〔新建故事线〕建一条，节点在这里一层一层排开。";
const LINE = "灯塔看守人";

type DiskPlanNode = { id: string; lineId: string; parentId: string | null };

/** 库里那几条线和那几个计划节点。每次重开、读完就关（理由同 `lib/db.ts` 的 `readWorkDb`）。 */
function planOnDisk(packagePath: string): { lines: { id: string; title: string }[]; nodes: DiskPlanNode[] } {
  const db = new DatabaseSync(join(packagePath, "work.sqlite3"), { readOnly: true, timeout: 5000 });
  try {
    const lines = db.prepare("SELECT id, title FROM story_line ORDER BY position").all() as { id: string; title: string }[];
    const nodes = db.prepare("SELECT id, line_id AS lineId, parent_id AS parentId FROM plan_node").all() as DiskPlanNode[];
    return { lines: lines.map((row) => ({ ...row })), nodes: nodes.map((row) => ({ ...row })) };
  } finally {
    db.close();
  }
}

/** 「故事线」那一视图的主体（`data-pane-fit="故事线"`）：左栏之外的那一块。 */
const storyLinePane = (page: Page) => page.locator('[data-pane-fit="故事线"]');

async function shoot(target: Locator, page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(5, 5);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("空包的故事线视图：中间只有一句话、没有插入位 → 左栏建一条线 → 中间换成节点那一组 → 插一个节点，库里挂在这条线上", async ({
  page,
  world,
}) => {
  await page.goto("/");
  await expect(page.getByText("这本书还是空的，还没有卷章——从下面三件事里挑一件开始，顺序随你。")).toBeVisible();
  await railItem(page, "故事线").click();

  // —— 空包：中间只有那一句；没有添节点的钮、没有大纲（~~「当前层」~~）、右边没有节点详情 ——
  const pane = storyLinePane(page);
  await expect(pane.getByText(EMPTY_LINES, { exact: true })).toBeVisible();
  await expect(pane.getByRole("button", { name: /插入节点|这条线还没有节点|在末尾添节点/ })).toHaveCount(0);
  await expect(pane.getByRole("tree", { name: "故事线大纲" })).toHaveCount(0);
  await expect(pane.locator("[data-plan-details]")).toHaveCount(0);
  await expect(pane.getByText(/插入位按下去不会有节点落下来/)).toHaveCount(0);
  expect(planOnDisk(world.packagePath)).toEqual({ lines: [], nodes: [] });
  // 整页拍：左栏那个建线框（那一句指的就是它）和中间那一块要在同一张里。
  await shoot(page.locator("body"), page, "01-empty-package.png");

  // —— 给 CONTROL 看的另外三个视图（只拍不断言）——
  for (const [label, file] of [
    ["大纲", "other-volumes-empty.png"],
    ["时间轴", "other-timeline-empty.png"],
    ["时序图", "other-chronology-empty.png"],
  ] as const) {
    await page.getByRole("button", { name: label, exact: true }).click();
    await page.waitForLoadState("networkidle");
    await shoot(page.locator("body"), page, file);
  }
  await page.getByRole("button", { name: "故事线", exact: true }).click();
  await expect(pane.getByText(EMPTY_LINES, { exact: true })).toBeVisible();

  // —— 左栏建一条线：中间当场换成大纲，画着这条线（~~「线名 · 根层」「当前层」~~）——
  await page.getByRole("textbox", { name: "新建故事线" }).fill(LINE);
  await page.getByRole("button", { name: "确认新建故事线" }).click();
  await expect(pane.getByText(EMPTY_LINES, { exact: true })).toHaveCount(0);
  await expect(pane.getByRole("tree", { name: "故事线大纲" }).getByRole("region", { name: LINE, exact: true })).toBeVisible();
  await expect(pane.locator("[data-plan-details]")).toBeVisible();
  await expect.poll(() => planOnDisk(world.packagePath).lines.map((line) => line.title)).toEqual([LINE]);
  const lineId = planOnDisk(world.packagePath).lines[0].id;

  // —— 写第一个节点（~~「在第 1 个位置插入节点」~~：空线上那一行「从这里写第一个」）：真的建出来，库里挂在这条线的根层 ——
  const slot = pane.getByRole("button", { name: /这条线还没有节点/ });
  await expect(slot).toHaveCount(1);
  await slot.click();
  await expect(pane.getByText("1 个节点", { exact: true })).toBeVisible();
  await expect.poll(() => planOnDisk(world.packagePath).nodes.length).toBe(1);
  expect(planOnDisk(world.packagePath).nodes).toEqual([{ id: expect.any(String), lineId, parentId: null }]);

  await shoot(page.locator("body"), page, "02-first-line.png");
});
