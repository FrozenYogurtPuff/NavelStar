import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * live 停在「计划节点 新增」那一条时，故事线的节点详情画**这个新节点**（作者 10-15：「这种节点的 diff 界面，故事线的节点详情仍然不会显示
 * 这个新增节点的内容，需要修复这个 bug」）。真包、真后端、真浏览器，AI 真提（`proposeToolRounds` 走 `/agent/chat`，工具是产品那一个
 * `propose_plan_node`），不拦网络（README 第 1 条）。
 *
 * 前提（走接口）：主线套一格单选「方向」。一轮两条：① 改「沈砚入巡夜司」的摘要；② 在「青绫私信」底下、「南市放火」后面新增「火班先到」，
 * 带摘要和「方向：↗ 上行」。
 *
 * 1. 进 live 停在 ①，点一下「下一处」到 ②：详情画新节点——标题、摘要整格绿，「方向」一枚绿的「↗ 上行」，上级「青绫私信」，对应时间、对应
 *    正文照新节点的样子空着；大纲那一行绿影标成选中。
 * 2. 点一下「上一处」：详情画回 ①（「沈砚入巡夜司」的摘要 diff），新节点不再画；再点一下「下一处」：又画回新节点。
 * 3. 应用 ① → 胶囊跳到 ②，详情还是新节点；应用 ② → 书里有了这个节点（就是提议铸好的那个 id），详情是真节点：标题、摘要两个框里是提议的字，
 *    「方向」选着「↗ 上行」。
 *
 * 每一步只点一下、不包重试（重试会把「要点两下」悄悄补上）。截图 `.tmp/live-plan-node-add/`。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/live-plan-node-add");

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

const TITLE = "火班先到";
const BODY = "火起之前，巡夜司的火班已经在南市候着。\n沈砚认出了领头那个人。";
const N1_BODY = "以夜试入职。\n不提北衙旧事，先查青绫纸。";
const DIRECTION = {
  id: "01JC2E00000000000000000001",
  name: "方向",
  type: "single",
  options: [
    { id: "01JC2E00000000000000000010", label: "↗ 上行" },
    { id: "01JC2E00000000000000000011", label: "↘ 下行" },
  ],
};

type DiskNode = { id: string; lineId: string; parentId: string | null; title: string; body: string; fieldValues: Record<string, unknown> };

const plan = (args: Record<string, unknown>) => ({
  tool: "propose_plan_node",
  args: { id: null, line_id: null, parent_id: null, after_id: null, title: null, body: null, rationale: "排第二卷的火案", ...args },
});

const tree = (page: Page) => page.getByRole("tree", { name: "故事线大纲" });
const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const capsule = (page: Page) => page.getByRole("group", { name: "live mode 导航" });
const position = (page: Page) => capsule(page).locator("span.tabular-nums");
const details = (page: Page) => page.getByRole("complementary", { name: "节点详情" });

async function bookNodes(page: Page): Promise<DiskNode[]> {
  const response = await page.request.get(`${world.baseURL}/api/work`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { nodes: DiskNode[] }).nodes;
}

/** 一处 diff 里绿的 / 红的那几段字。 */
async function marks(root: Locator, kind: "removed" | "added"): Promise<string> {
  return (await root.locator(`[data-diff="${kind}"]`).allTextContents()).join("");
}

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(4, 4);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 点一下胶囊上那一颗，紧接着就要到 `at`：**只点一下、不包重试**。 */
async function step(page: Page, name: "上一处" | "下一处", at: string) {
  await capsule(page).getByRole("button", { name, exact: true }).click();
  await expect(position(page)).toHaveText(at);
}

/** 详情画的是新节点那一份：抬头「主线 · 提议新增」、标题摘要整格绿、字段一枚绿的、上级、空着的两格；整份没有能打字的框。 */
async function expectProposedDetails(page: Page) {
  const panel = details(page);
  await expect(panel).toHaveAttribute("data-live-node-add", /.+/);
  await expect(panel.locator("header")).toHaveText("主线·提议新增");
  const title = panel.locator("[data-live-node-title]");
  expect(await marks(title, "added")).toBe(TITLE);
  expect(await marks(title, "removed")).toBe("");
  const body = panel.locator("[data-live-node-body]");
  await expect(body).toBeVisible();
  expect(await marks(body, "added")).toContain("火起之前，巡夜司的火班已经在南市候着。");
  expect(await marks(body, "added")).toContain("沈砚认出了领头那个人。");
  expect(await marks(body, "removed")).toBe("");
  await expect(panel.locator("[data-live-node-parent]")).toHaveText("上级青绫私信");
  await expect(panel.locator(`[data-node-field="${DIRECTION.id}"] [data-node-field-tag][data-diff="added"]`)).toHaveText(["↗ 上行"]);
  await expect(panel.getByLabel("对应时间", { exact: true })).toContainText("未指定");
  await expect(panel.getByText("还没有对应正文")).toBeVisible();
  await expect(panel.getByRole("textbox")).toHaveCount(0);
  // 大纲那一行绿影标成选中（和详情对得上）。
  await expect(tree(page).locator(`[data-live-ghost="${TITLE}"] [data-live-selected]`)).toBeVisible();
}

test("live 停在「计划节点 新增」：节点详情画这个新节点（按新加的画）→ 翻走再翻回来还在 → 采纳后详情是真节点", async ({ page }) => {
  test.setTimeout(180_000);
  expect((await page.request.patch(`${world.baseURL}/api/story-lines/l1`, { data: { fields: [DIRECTION] } })).ok()).toBe(true);
  await proposeToolRounds(world, {
    threadId: "e2e-live-plan-node-add",
    chapterId: "c3",
    rounds: [
      [
        plan({ action: "edit_body", id: "n1", body: N1_BODY }),
        plan({ action: "add", line_id: "l1", parent_id: "n3", after_id: "n4", title: TITLE, body: BODY, fields: { 方向: "↗ 上行" } }),
      ],
    ],
  });
  page.on("dialog", (dialog) => void dialog.accept());

  await page.goto(world.baseURL);
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  const panel = page.getByRole("region", { name: "提议列表" });
  await expect(panel.page().locator("[data-proposal-pending]")).toHaveText("2 条待处理", { timeout: 60_000 });
  await panel.page().getByRole("button", { name: "进入 live mode" }).click();
  await expect(position(page)).toHaveText("1/2");

  // —— 1/2 改「沈砚入巡夜司」的摘要：详情画的是 n1 ——
  await expect(details(page).locator("[data-live-node-body]")).toContainText("先查青绫纸");
  await expect(details(page)).not.toHaveAttribute("data-live-node-add", /.*/);

  // —— 点一下「下一处」→ 2/2 新增「火班先到」：详情画新节点 ——
  await step(page, "下一处", "2/2");
  await expectProposedDetails(page);
  const minted = await details(page).getAttribute("data-live-node-add");
  expect(minted).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  expect((await bookNodes(page)).some((node) => node.id === minted)).toBe(false);
  await shoot(page, "1-live-add-details.png");

  // —— 点一下「上一处」→ 1/2：详情画回 n1，新节点不再画；再点一下「下一处」→ 2/2：又画回新节点 ——
  await step(page, "上一处", "1/2");
  await expect(details(page).locator("[data-live-node-body]")).toContainText("先查青绫纸");
  await expect(details(page)).not.toHaveAttribute("data-live-node-add", /.*/);
  await expect(page.locator("[data-live-node-add]")).toHaveCount(0);
  await step(page, "下一处", "2/2");
  await expectProposedDetails(page);

  // —— 应用 ①：胶囊跳到 ②（下一条待处理的），详情还是新节点 ——
  await step(page, "上一处", "1/2");
  await expect(capsule(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
  await capsule(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect.poll(async () => (await bookNodes(page)).find((node) => node.id === "n1")?.body).toBe(N1_BODY);
  await expect(position(page)).toHaveText("2/2", { timeout: 15_000 });
  await expectProposedDetails(page);

  // —— 应用 ②：书里有了这个节点（就是提议铸好的那个 id），详情是真节点 ——
  await expect(capsule(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
  await capsule(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect
    .poll(async () => {
      const node = (await bookNodes(page)).find((one) => one.id === minted);
      return node === undefined ? null : { lineId: node.lineId, parentId: node.parentId, title: node.title, body: node.body, fieldValues: node.fieldValues };
    })
    .toEqual({ lineId: "l1", parentId: "n3", title: TITLE, body: BODY, fieldValues: { [DIRECTION.id]: DIRECTION.options[0].id } });
  await expect(page.locator("[data-live-node-add]")).toHaveCount(0);
  await expect(details(page).getByRole("textbox", { name: "节点标题" })).toHaveValue(TITLE);
  await expect(details(page).getByRole("textbox", { name: "摘要", exact: true })).toHaveValue(BODY);
  await expect(details(page).getByRole("group", { name: "字段 方向" }).getByRole("radio", { name: "↗ 上行" })).toHaveAttribute("aria-checked", "true");
  await expect(tree(page).locator(`[data-outline-row="${minted}"]`)).toBeVisible();
  await shoot(page, "2-adopted-real-details.png");
});
