import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { railItem, railLabelOf } from "./lib/nav";

/**
 * 故事计划页另两处空架子（作者 10-05 同意）：时序图没有故事线、时间轴一个时间点都没有。
 *
 * jsdom 那一半（`ChronologyWorkbench.test.tsx`「时序图 · 空着的时候」、`TimelineWorkbench.test.tsx`「时间轴 · 一个时间点都没有」）
 * 问的是各个分支；这里问的是真包、真后端上那条路走得通：空包的时序图只有一句话 → 去「故事线」建一条线 → 回时序图，选线下拉
 * 出现、停在这条线上；时间轴空包说「还没有时间点。」→〔新建时间点〕→ 库里多一个 → 筛到一个都不剩，说的是「没有符合的时间点。」。
 *
 * 不拦网络（README 第 1 条）。截图放 `.tmp/plan-empty-others/`：时序图空包、时间轴空包、时间轴筛空各一张。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/plan-empty-others");
const CHRONOLOGY_EMPTY = "还没有故事线。先到「故事线」里〔新建故事线〕建一条，这里按它的节点画时序图。";
const NO_TIME_POINTS = "还没有时间点。";
const TIMELINE_EMPTY_DETAIL = "先用左下〔新建时间点〕建一个，选中它，这里显示它的内容与此刻发生的事。";
const FILTERED_OUT = "没有符合的时间点。";
const LINE = "灯塔看守人";

/** 库里那几条线、那几个时间节点。每次重开、读完就关（理由同 `lib/db.ts` 的 `readWorkDb`）。 */
function onDisk(packagePath: string): { lines: { id: string; title: string }[]; timeNodes: { id: string; kind: string }[] } {
  const db = new DatabaseSync(join(packagePath, "work.sqlite3"), { readOnly: true, timeout: 5000 });
  try {
    const lines = db.prepare("SELECT id, title FROM story_line ORDER BY position").all() as { id: string; title: string }[];
    const timeNodes = db.prepare("SELECT id, kind FROM time_node").all() as { id: string; kind: string }[];
    return { lines: lines.map((row) => ({ ...row })), timeNodes: timeNodes.map((row) => ({ ...row })) };
  } finally {
    db.close();
  }
}

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(5, 5);
  await page.locator("body").screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 换页 / 换格：~~顶栏、版图上那几颗~~ → 图标栏那一项（作者 11-14 批的左侧导航，`lib/nav.ts`）。 */
const pane = (page: Page, label: string) => railItem(page, railLabelOf(label));

test("空包的时序图只有一句话 → 建一条线 → 时序图左栏（线的图例）出现这一条、选中着；时间轴空包「还没有时间点」→ 建一个 → 筛空是「没有符合的时间点」", async ({
  page,
  world,
}) => {
  await page.goto("/");
  await expect(page.getByText("这本书还是空的，还没有卷章——从下面三件事里挑一件开始，顺序随你。")).toBeVisible();
  await pane(page, "故事计划").click();

  // —— 时序图，空包：只有那一句；没有选线下拉、没有两种排法、没有图例 ——
  await pane(page, "时序图").click();
  const chronology = page.locator('[data-pane-fit="时序图"]');
  await expect(chronology.getByText(CHRONOLOGY_EMPTY, { exact: true })).toBeVisible();
  // ~~没有选线下拉~~：下拉拿掉了（作者 11-14 批的左侧导航：时序图左栏放线的清单当图例），空包时左栏说一句「还没有故事线。」。
  await expect(chronology.getByRole("combobox", { name: "故事线" })).toHaveCount(0);
  await expect(page.locator("[data-list-column]").getByText("还没有故事线。", { exact: true })).toBeVisible();
  await expect(chronology.getByRole("button", { name: "计划节点序", exact: true })).toHaveCount(0);
  await expect(chronology.getByRole("button", { name: "全书章序", exact: true })).toHaveCount(0);
  await expect(chronology.getByText("声明", { exact: true })).toHaveCount(0);
  await expect(chronology.getByText("这条线上还没有节点。", { exact: true })).toHaveCount(0);
  await shoot(page, "01-chronology-empty.png");

  // —— 去「故事线」建一条线，回时序图：选线下拉出现、停在这条线上，正文是「这条线上还没有节点。」——
  await pane(page, "故事线").click();
  // 「新建故事线」进了列表栏的主按钮（作者 11-14 批的左侧导航）：点了才出那一格。`exact`：「确认新建故事线」也带这几个字。
  await page.locator("[data-list-column]").getByRole("button", { name: "新建故事线", exact: true }).click();
  await page.getByRole("textbox", { name: "新建故事线" }).fill(LINE);
  await page.getByRole("button", { name: "确认新建故事线" }).click();
  await expect.poll(() => onDisk(world.packagePath).lines.map((line) => line.title)).toEqual([LINE]);
  const lineId = onDisk(world.packagePath).lines[0].id;

  await pane(page, "时序图").click();
  // ~~选线下拉出现、停在这条线上~~ → 左栏线的清单里有这一条、按下着（`aria-pressed`，`ChronologyLegend`）。
  const legendRow = page.locator(`[data-list-column] [data-chronology-line="${lineId}"]`);
  await expect(legendRow).toBeVisible();
  await expect(legendRow).toHaveAttribute("aria-pressed", "true");
  await expect(chronology.getByText(CHRONOLOGY_EMPTY, { exact: true })).toHaveCount(0);
  await expect(chronology.getByText("这条线上还没有节点。", { exact: true })).toBeVisible();
  await expect(chronology.getByText("声明", { exact: true })).toBeVisible();

  // —— 时间轴，空包：「还没有时间点。」；没有筛选；中间说第一个从哪儿来 ——
  await pane(page, "时间轴").click();
  // 时间点那一列：认它底下那颗〔新建时间点〕。
  const rail = page.locator("aside").filter({ has: page.getByRole("button", { name: "新建时间点", exact: true }) });
  await expect(rail.getByText(NO_TIME_POINTS, { exact: true })).toBeVisible();
  await expect(rail.getByText(FILTERED_OUT, { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("筛选时间点", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "无引用", exact: true })).toHaveCount(0);
  await expect(page.getByText(TIMELINE_EMPTY_DETAIL, { exact: true })).toBeVisible();
  expect(onDisk(world.packagePath).timeNodes).toEqual([]);
  await shoot(page, "02-timeline-empty.png");

  // —— 建一个时间点：那句话走了，筛选回来，库里多一个 ——
  await page.getByRole("button", { name: "新建时间点", exact: true }).click();
  await expect(rail.getByText(NO_TIME_POINTS, { exact: true })).toHaveCount(0);
  await expect(page.getByLabel("筛选时间点", { exact: true })).toBeVisible();
  await expect.poll(() => onDisk(world.packagePath).timeNodes).toEqual([{ id: expect.any(String), kind: "point" }]);

  // —— 筛到一个都不剩：新建的那一个没有快照，「有快照」一个都不收 ——
  await page.getByRole("button", { name: "有快照", exact: true }).click();
  await expect(rail.getByText(FILTERED_OUT, { exact: true })).toBeVisible();
  await expect(rail.getByText(NO_TIME_POINTS, { exact: true })).toHaveCount(0);
  await shoot(page, "03-timeline-filtered-empty.png");
});
