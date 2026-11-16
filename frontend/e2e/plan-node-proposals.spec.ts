import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * AI 提议调整故事线大纲（作者 10-07，spec-plan-node-proposals）：真包、真后端、真浏览器，AI 真提（`proposeToolRounds` 走 `/agent/chat`，
 * 工具是产品那一个 `propose_plan_node`）。每一条问的都是**书里**变成了什么（读库），不是屏幕先变了什么：
 *
 * 1. 缩进 + 改时间：live 上原位压淡、挂「将挪到 青绫私信 下」，绿影画在 2 那一组、和 2.1 一样深（量出来的横坐标）；时间小签旧的划掉、新的绿
 *    → 采纳 → 书里 n6 挂到 n3 底下、时间换了 → 撤回 → 书里回到原样。
 * 2. 跨线连子树 + 改标题：原位小签「将挪到 北衙旧案 · 顶层」，绿影在北衙旧案那一块、说「连同 1 个子节点」；标题逐字 → 采纳 → 书里 n3、
 *    n4 都到了北衙旧案（子节点跟着换线）、n1 改了名 → 撤回 → 回到原样。
 * 3. 作者在提议之后又挪过那个节点：卡上「原文已变」照给采纳（「覆盖应用」），落到提议那一处；采纳之后作者再挪一下 → 撤不回。
 *
 * 不拦网络（README 第 1 条）。样例书《巡夜录》：主线 = 1 沈砚入巡夜司（1.1 名册第三十七行、1.1.1 墨点是谁点的）、2 青绫私信（2.1 南市
 * 放火）、3 当众揭穿（时间：结案前夜）；北衙旧案 = 1 北衙抄档旧事、2 核心诡计 · 青绫辨伪。截图 `.tmp/plan-node-proposals/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/plan-node-proposals");

let world: World;

test.beforeEach(async () => {
  world = await startSampleWorld();
});

test.afterEach(async () => {
  await world.dispose();
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

test.use({ viewport: { width: 1440, height: 900 } });

type DiskNode = { id: string; lineId: string; parentId: string | null; position: number; title: string; timePointId: string | null };

/** 库里的计划节点。每次重开、读完就关；只读要等锁（后端关连接那一瞬会锁一下）。 */
function nodesOnDisk(): DiskNode[] {
  const db = new DatabaseSync(join(world.packagePath, "work.sqlite3"), { readOnly: true, timeout: 5000 });
  try {
    const rows = db
      .prepare(
        "SELECT id, line_id AS lineId, parent_id AS parentId, position, title, time_point_id AS timePointId FROM plan_node ORDER BY id",
      )
      .all() as DiskNode[];
    return rows.map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}

const nodeOnDisk = (id: string) => nodesOnDisk().find((node) => node.id === id);

const plan = (args: Record<string, unknown>) => ({
  tool: "propose_plan_node",
  args: { id: null, line_id: null, parent_id: null, after_id: null, title: null, body: null, rationale: "调整大纲", ...args },
});

const tree = (page: Page) => page.getByRole("tree", { name: "故事线大纲" });
const row = (page: Page, id: string) => tree(page).locator(`[data-outline-row="${id}"]`);
const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const capsule = (page: Page) => page.getByRole("group", { name: "live mode 导航" });
const details = (page: Page) => page.getByRole("complementary", { name: "节点详情" });

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(4, 4);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 落在第三章（对话钉在这一章），点开第 1 轮，进 live mode。 */
async function enterLive(page: Page, count: number) {
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const panel = page.getByRole("region", { name: "提议列表" });
  await expect(panel.page().getByText(`${count} 条待处理`)).toBeVisible({ timeout: 60_000 });
  await panel.page().getByRole("button", { name: "进入 live mode" }).click();
  await expect(capsule(page)).toBeVisible();
}

/** 一处 diff 里红的、绿的那几段字。 */
async function marks(root: Locator, kind: "removed" | "added"): Promise<string> {
  return (await root.locator(`[data-diff="${kind}"]`).allTextContents()).join("");
}

/** 一张卡上的「撤回」：确认框照接。 */
async function undoCard(page: Page, kind: string) {
  const card = sidebar(page).locator(`li[data-card-kind="${kind}"]`);
  await card.getByRole("button", { name: "撤回", exact: true }).click();
}

/** 书里原样（这几条用例只看它们动到的那几格）。 */
const ORIGINAL = () => nodesOnDisk().map(({ id, lineId, parentId, position, title, timePointId }) => `${id}:${lineId}/${parentId ?? "-"}#${position} ${title} @${timePointId ?? "-"}`);

test("缩进 + 改时间：live 画在目标那一层、时间旧的划掉新的绿 → 采纳，书里对 → 撤回，回到原样", async ({ page }) => {
  test.setTimeout(180_000);
  await proposeToolRounds(world, {
    threadId: "e2e-plan-layout-indent",
    chapterId: "c3",
    rounds: [[plan({ action: "indent", id: "n6" }), plan({ action: "set_time", id: "n6", time_point_id: "t3" })]],
  });
  const original = ORIGINAL();
  page.on("dialog", (dialog) => void dialog.accept());
  await enterLive(page, 2);

  // —— 1/2 缩进：原位压淡 + 小签；绿影挂在 2 那一组里、排在 2.1 后面，横坐标和 2.1 一样（缩进照目标层级） ——
  await expect(capsule(page).locator("span.tabular-nums")).toHaveText("1/2");
  const moved = row(page, "n6");
  await expect(moved).toHaveAttribute("data-live-mark", "moved");
  await expect(moved.locator("[data-live-move-tag]")).toHaveText("将挪到 青绫私信 下");
  expect(await moved.getByRole("textbox", { name: "3 标题" }).evaluate((node) => getComputedStyle(node).opacity)).toBe("0.45");
  const ghost = tree(page).locator('[data-live-ghost="当众揭穿"]');
  await expect(ghost.getByText("挪到这里")).toBeVisible();
  const ghostX = (await ghost.locator("[data-ghost-bullet]").boundingBox())?.x;
  const childX = (await row(page, "n4").locator('[data-drag-handle="n4"]').boundingBox())?.x;
  const topX = (await moved.locator('[data-drag-handle="n6"]').boundingBox())?.x;
  expect(ghostX).toBeDefined();
  // 绿影外面多一圈 1px 的虚线框，圆点因此右移 1px；一层缩进是 26px，差不到那么多就是同一层。
  expect(Math.abs((ghostX ?? 0) - (childX ?? -100))).toBeLessThanOrEqual(1.5);
  expect((ghostX ?? 0) - (topX ?? 0)).toBeGreaterThan(20);
  await shoot(page, "01-live-indent.png");
  await capsule(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect.poll(() => nodeOnDisk("n6")).toMatchObject({ lineId: "l1", parentId: "n3", position: 1 });

  // —— 2/2 改时间：行上、详情里时间小签「结案前夜」划掉、「青绫抵司」绿 ——
  await expect(capsule(page).locator("span.tabular-nums")).toHaveText("2/2", { timeout: 15_000 });
  const timeTag = row(page, "n6").locator("[data-live-time]");
  await expect(timeTag).toBeVisible();
  expect(await marks(timeTag, "removed")).toBe("结案前夜");
  expect(await marks(timeTag, "added")).toBe("青绫抵司");
  expect(await timeTag.locator('[data-diff="removed"]').evaluate((node) => getComputedStyle(node).textDecorationLine)).toContain("line-through");
  const detailsTime = details(page).locator("[data-live-time]");
  expect(await marks(detailsTime, "removed")).toBe("结案前夜");
  expect(await marks(detailsTime, "added")).toBe("青绫抵司");
  await shoot(page, "04-live-time.png");
  await capsule(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect.poll(() => nodeOnDisk("n6")?.timePointId).toBe("t3");

  // —— 撤回两条：书里回到原样 ——
  await page.getByRole("button", { name: "退出 live mode", exact: true }).first().click();
  /*
    退出以后等胶囊格从弹出栏里撤掉、版面停下再点卡上那几颗（第二期 2c：胶囊在输入框上面那一栏里，撤掉那一下那一栏变矮、对话那一片跟着挪；挪之前算好的落点点空了，
    探针 probe-p2 核过：「撤回」点下去 `decideCard` 一次都没叫到）。
  */
  await expect(page.getByRole("group", { name: "live mode 导航" })).toHaveCount(0);
  await expect(page.locator("[data-collab-head]")).toHaveCount(0);
  await undoCard(page, "plan.node.fields");
  await expect.poll(() => nodeOnDisk("n6")?.timePointId).toBe("t5");
  await undoCard(page, "plan.node.move");
  await expect.poll(ORIGINAL).toEqual(original);
});

test("跨线连子树 + 改标题：原位「将挪到 北衙旧案 · 顶层」、绿影连同子节点 → 采纳，子节点也到了新线 → 撤回，回到原样", async ({ page }) => {
  test.setTimeout(180_000);
  await proposeToolRounds(world, {
    threadId: "e2e-plan-layout-line",
    chapterId: "c3",
    rounds: [
      [
        plan({ action: "relocate", id: "n3", line_id: "l2", parent_id: null, after_id: "n5" }),
        plan({ action: "set_title", id: "n1", title: "沈砚夜入巡夜司" }),
      ],
    ],
  });
  const original = ORIGINAL();
  page.on("dialog", (dialog) => void dialog.accept());
  await enterLive(page, 2);

  // —— 1/2 跨线：原位压淡 + 线名；子树跟着压淡；北衙旧案那一块绿影排在 n5 后面、说「连同 1 个子节点」 ——
  await expect(capsule(page).locator("span.tabular-nums")).toHaveText("1/2");
  await expect(row(page, "n3").locator("[data-live-move-tag]")).toHaveText("将挪到 北衙旧案 · 顶层");
  expect(await row(page, "n4").getByRole("textbox", { name: "2.1 标题" }).evaluate((node) => {
    // 子树整组压淡：量那一行算出来的有效透明度（往上乘到大纲为止）。
    let opacity = 1;
    for (let at: Element | null = node; at !== null && at.getAttribute("role") !== "tree"; at = at.parentElement) {
      opacity *= Number(getComputedStyle(at).opacity);
    }
    return opacity;
  })).toBeLessThan(0.5);
  const north = tree(page).getByRole("region", { name: "北衙旧案", exact: true });
  const ghost = north.locator('[data-live-ghost="青绫私信"]');
  await expect(ghost.getByText("连同 1 个子节点")).toBeVisible();
  await expect(tree(page).getByRole("region", { name: "主线", exact: true }).locator('[data-live-ghost="青绫私信"]')).toHaveCount(0);
  // 截图：把绿影滚到大纲中间——底下那块协作框盖着大纲的下沿，贴边滚上来它的右半截在框底下。
  await ghost.evaluate((node) => node.scrollIntoView({ block: "center" }));
  await shoot(page, "02-live-cross-line.png");
  await capsule(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect.poll(() => [nodeOnDisk("n3"), nodeOnDisk("n4")]).toMatchObject([
    { lineId: "l2", parentId: null, position: 1 },
    { lineId: "l2", parentId: "n3", position: 0 },
  ]);

  // —— 2/2 改标题：行上、详情里逐字（「夜」是新的） ——
  await expect(capsule(page).locator("span.tabular-nums")).toHaveText("2/2", { timeout: 15_000 });
  const title = row(page, "n1").locator("[data-live-title]");
  await expect(title).toBeVisible();
  expect(await marks(title, "added")).toBe("夜");
  expect(await marks(title, "removed")).toBe("");
  expect(await marks(details(page).locator("[data-live-node-title]"), "added")).toBe("夜");
  await shoot(page, "03-live-title.png");
  await capsule(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect.poll(() => nodeOnDisk("n1")?.title).toBe("沈砚夜入巡夜司");

  // —— 撤回两条：子节点跟着回主线 ——
  await page.getByRole("button", { name: "退出 live mode", exact: true }).first().click();
  /*
    退出以后等胶囊格从弹出栏里撤掉、版面停下再点卡上那几颗（第二期 2c：胶囊在输入框上面那一栏里，撤掉那一下那一栏变矮、对话那一片跟着挪；挪之前算好的落点点空了，
    探针 probe-p2 核过：「撤回」点下去 `decideCard` 一次都没叫到）。
  */
  await expect(page.getByRole("group", { name: "live mode 导航" })).toHaveCount(0);
  await expect(page.locator("[data-collab-head]")).toHaveCount(0);
  await undoCard(page, "plan.node.move");
  await expect.poll(() => [nodeOnDisk("n3")?.lineId, nodeOnDisk("n4")?.lineId]).toEqual(["l1", "l1"]);
  await undoCard(page, "plan.node.fields");
  await expect.poll(ORIGINAL).toEqual(original);
});

test("作者在提议之后又挪过它：卡上「原文已变」照给采纳（落到提议那一处）；采纳之后作者再挪一下，就撤不回了", async ({ page }) => {
  test.setTimeout(180_000);
  await proposeToolRounds(world, {
    threadId: "e2e-plan-layout-drift",
    chapterId: "c3",
    rounds: [[plan({ action: "relocate", id: "n6", line_id: "l1", parent_id: "n3", after_id: "n4" })]],
  });
  // 作者在提议之后自己把「当众揭穿」挪到了主线最前（真后端的「挪」接口，同大纲拖动那一条）。
  const moved = await fetch(`${world.baseURL}/api/plan-nodes/n6/move`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ lineId: "l1", parentId: null, afterId: null }),
  });
  expect(moved.ok).toBe(true);
  expect(nodeOnDisk("n6")).toMatchObject({ parentId: null, position: 0 });

  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const card = sidebar(page).locator('li[data-card-kind="plan.node.move"]');
  await expect(card.getByText("原文已变")).toBeVisible({ timeout: 60_000 });
  await card.getByRole("button", { name: "覆盖应用", exact: true }).click();
  await expect.poll(() => nodeOnDisk("n6")).toMatchObject({ lineId: "l1", parentId: "n3", position: 1 });
  await expect(card.getByRole("button", { name: "撤回", exact: true })).toBeVisible();

  // 采纳之后作者在大纲里把它提了一级（Shift+Tab）：书里它不在采纳那一处了。
  await page.getByRole("button", { name: "故事线", exact: true }).click();
  const field = tree(page).getByRole("region", { name: "主线", exact: true }).getByRole("textbox", { name: "2.2 标题", exact: true });
  await field.click();
  await field.press("Shift+Tab");
  await expect.poll(() => nodeOnDisk("n6")).toMatchObject({ parentId: null });
  await expect(card.getByText("已经修改，无法撤回")).toBeVisible();
  await expect(card.getByRole("button", { name: "撤回", exact: true })).toHaveCount(0);
});
