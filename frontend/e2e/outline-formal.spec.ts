import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, startSampleWorld, type World } from "./lib/world";

/**
 * 故事计划「故事线」换成正式版大纲（作者 10-06：原型第二版「没问题，可以先合并了」；横向「当前层」卡片取消）。真包、真后端、真浏览器，
 * 每一条问的都是**书里**变成了什么——乐观更新让屏幕先变，书没变的那种对不上，只有刷新 / 读库才看得出来：
 *
 * 1. 新建 + 打字 → 刷新还在；
 * 2. Tab / Shift+Tab → 刷新层级照旧（`POST /plan-nodes/{id}/move`）；
 * 3. 跨线拖 → 刷新，子节点跟着换线；
 * 4. 删一个有子节点的：确认框说「连同 N 个子节点」→ 确认 → 另开一页看书里没了 → ⌘Z 回来（墓碑复原，`POST /tombstones/{id}/restore`），
 *    刷新还在，对应正文一段没丢；
 * 5. 选中一个节点 → 协作栏「上下文」里有它（「正在参考」那一格，B9-2 起叫「上下文」）；
 * 6. 写失败（后端真停掉，不拦网络）→ 大纲回到写之前、说一句人话。
 *
 * 不拦网络（README 第 1 条）。样例书《巡夜录》：主线 = 1 沈砚入巡夜司（1.1 名册第三十七行、1.1.1 墨点是谁点的）、2 青绫私信（2.1 南市
 * 放火）、3 当众揭穿；北衙旧案 = 1 北衙抄档旧事、2 核心诡计 · 青绫辨伪。截图 `.tmp/outline-formal/`：全部、编辑中、拖动中、删除确认。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/outline-formal");

const ORIGINAL_MAIN = ["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "2:青绫私信", "2.1:南市放火", "3:当众揭穿"];
const ORIGINAL_NORTH = ["1:北衙抄档旧事", "2:核心诡计 · 青绫辨伪"];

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

type DiskNode = { id: string; lineId: string; parentId: string | null; position: number; title: string; body: string };

/** 库里的计划节点。每次重开、读完就关；只读要等锁（后端关连接那一瞬会锁一下）。 */
function nodesOnDisk(): DiskNode[] {
  const db = new DatabaseSync(join(world.packagePath, "work.sqlite3"), { readOnly: true, timeout: 5000 });
  try {
    const rows = db
      .prepare("SELECT id, line_id AS lineId, parent_id AS parentId, position, title, body FROM plan_node ORDER BY line_id, parent_id, position")
      .all() as DiskNode[];
    return rows.map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}

const nodeOnDisk = (id: string) => nodesOnDisk().find((node) => node.id === id);

function textRefIdsOnDisk(nodeId: string): string[] {
  const db = new DatabaseSync(join(world.packagePath, "work.sqlite3"), { readOnly: true, timeout: 5000 });
  try {
    return (db.prepare("SELECT id FROM text_ref WHERE node_id = ? ORDER BY position").all(nodeId) as { id: string }[]).map((row) => row.id);
  } finally {
    db.close();
  }
}

const tree = (page: Page) => page.getByRole("tree", { name: "故事线大纲" });
const lineSection = (page: Page, line: string) => tree(page).getByRole("region", { name: line, exact: true });
const titleField = (page: Page, number: string, line = "主线") => lineSection(page, line).getByRole("textbox", { name: `${number} 标题`, exact: true });
const toolbar = (page: Page) => page.getByRole("toolbar", { name: "大纲编辑" });

/** 屏幕上这条线从上到下：「编号:标题」。 */
async function titles(page: Page, line = "主线"): Promise<string[]> {
  return lineSection(page, line)
    .locator('textarea[aria-label$=" 标题"]')
    .evaluateAll((fields) =>
      fields.map((field) => `${field.getAttribute("aria-label")!.replace(/ 标题$/, "")}:${(field as HTMLTextAreaElement).value}`),
    );
}

async function goToOutline(page: Page) {
  await page.getByRole("button", { name: "故事计划", exact: true }).click();
  await page.getByRole("button", { name: "故事线", exact: true }).click();
  await expect(tree(page)).toBeVisible();
}

async function openOutline(page: Page) {
  await page.goto(world.baseURL);
  await goToOutline(page);
  await expect.poll(() => titles(page)).toEqual(ORIGINAL_MAIN);
}

/** 刷新：整页重新从书里读。刷新之后落在创作页（页面不记在地址里），再走回故事线。 */
async function refresh(page: Page) {
  await page.reload();
  await goToOutline(page);
}

/** 光标放进这个标题框，落在开头或末尾。 */
async function caretIn(field: Locator, at: "start" | "end") {
  await field.click();
  await field.press(at === "start" ? "Home" : "End");
}

async function shoot(page: Page, target: Locator, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 写入链排空：存盘那一格不再说「保存中」。 */
async function settled(page: Page) {
  await expect(page.getByTestId("save-status")).not.toContainText("保存中");
}

test("新建一个节点、打字 → 书里有它；刷新之后还在原处", async ({ page }) => {
  await openOutline(page);
  await page.mouse.move(4, 4);
  await shoot(page, page.locator("body"), "01-all.png");

  await caretIn(titleField(page, "3"), "end");
  await page.keyboard.press("Enter");
  const fresh = titleField(page, "4");
  await expect(fresh).toBeFocused();
  await page.keyboard.type("夜审");
  await expect(fresh).toHaveValue("夜审");
  await shoot(page, tree(page), "02-editing.png");

  await expect
    .poll(() => nodesOnDisk().filter((node) => node.title === "夜审").map(({ lineId, parentId, position }) => ({ lineId, parentId, position })))
    .toEqual([{ lineId: "l1", parentId: null, position: 3 }]);
  await settled(page);

  await refresh(page);
  await expect.poll(() => titles(page)).toEqual([...ORIGINAL_MAIN, "4:夜审"]);
});

test("Tab 变成上一个同级的子节点、Shift+Tab 提回来 → 书里层级跟着变，刷新之后照旧", async ({ page }) => {
  await openOutline(page);

  await caretIn(titleField(page, "3"), "start");
  await page.keyboard.press("Tab");
  await expect.poll(() => titles(page)).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "2:青绫私信", "2.1:南市放火", "2.2:当众揭穿"]);
  await expect.poll(() => nodeOnDisk("n6")).toMatchObject({ lineId: "l1", parentId: "n3", position: 1 });
  await settled(page);
  await refresh(page);
  await expect.poll(() => titles(page)).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "2:青绫私信", "2.1:南市放火", "2.2:当众揭穿"]);

  await caretIn(titleField(page, "2.2"), "start");
  await page.keyboard.press("Shift+Tab");
  await expect.poll(() => titles(page)).toEqual(ORIGINAL_MAIN);
  await expect.poll(() => nodeOnDisk("n6")).toMatchObject({ lineId: "l1", parentId: null, position: 2 });
  await settled(page);
  await refresh(page);
  await expect.poll(() => titles(page)).toEqual(ORIGINAL_MAIN);
});

test("把「青绫私信」拖到北衙旧案「北衙抄档旧事」后面 → 连子节点一起换线；刷新之后照旧", async ({ page }) => {
  // 窗口高一点：落点那一行离下沿（协作栏上面那一道）太近会触发贴边自动滚，落点跟着滚走（那是对的，只是这一条问的不是它）。
  await page.setViewportSize({ width: 1440, height: 1300 });
  await openOutline(page);

  const handle = tree(page).locator('[data-drag-handle="n3"]');
  const from = (await handle.boundingBox())!;

  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  // 先挪过起步那一点（拖起来之后被拖的那几行收起来，下面的行往上挪），再量落点那一行。
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + 12, { steps: 3 });
  const label = tree(page).locator("[data-drop-label]");
  await expect(label).toBeVisible();
  const anchorHandle = (await tree(page).locator('[data-drag-handle="n5"]').boundingBox())!;
  const anchor = (await tree(page).locator('[data-outline-row="n5"]').boundingBox())!;
  // 走到「北衙抄档旧事」那一行的下半截、左右对齐它那一层。
  await page.mouse.move(anchorHandle.x + anchorHandle.width / 2, anchor.y + anchor.height * 0.8, { steps: 12 });
  await expect(label).toHaveText("挪到「北衙旧案」，和「北衙抄档旧事」同级，排在它后面");
  await shoot(page, page.locator("body"), "03-dragging.png");
  await page.mouse.up();

  await expect.poll(() => titles(page, "北衙旧案")).toEqual(["1:北衙抄档旧事", "2:青绫私信", "2.1:南市放火", "3:核心诡计 · 青绫辨伪"]);
  await expect.poll(() => titles(page)).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "2:当众揭穿"]);
  await expect.poll(() => nodeOnDisk("n3")).toMatchObject({ lineId: "l2", parentId: null, position: 1 });
  expect(nodeOnDisk("n4")).toMatchObject({ lineId: "l2", parentId: "n3", position: 0 });
  expect(nodeOnDisk("n8")).toMatchObject({ lineId: "l2", parentId: null, position: 2 });
  expect(nodeOnDisk("n6")).toMatchObject({ lineId: "l1", parentId: null, position: 1 });
  await settled(page);

  await refresh(page);
  await expect.poll(() => titles(page, "北衙旧案")).toEqual(["1:北衙抄档旧事", "2:青绫私信", "2.1:南市放火", "3:核心诡计 · 青绫辨伪"]);
  await expect.poll(() => titles(page)).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "2:当众揭穿"]);
});

test("删「青绫私信」：确认框说「连同 1 个子节点」→ 确认 → 书里没了（另开一页也没有）→ ⌘Z 原样回来，刷新还在、对应正文一段没丢", async ({
  page,
}) => {
  await openOutline(page);
  const refsBefore = { n3: textRefIdsOnDisk("n3"), n4: textRefIdsOnDisk("n4") };
  expect(refsBefore.n3.length + refsBefore.n4.length).toBeGreaterThan(0);

  await caretIn(titleField(page, "2"), "start");
  await toolbar(page).getByRole("button", { name: "删除", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "删除节点" });
  await expect(dialog).toContainText("删除「青绫私信」，连同 1 个子节点？");
  // 只说子节点：不提对应正文、时间点（作者 10-06：听起来像要删正文）。
  await expect(dialog).not.toContainText("对应正文");
  await expect(dialog).not.toContainText("时间");
  await page.mouse.move(4, 4);
  await shoot(page, page.locator("body"), "04-delete-confirm.png");
  await dialog.getByRole("button", { name: "删除", exact: true }).click();

  await expect.poll(() => titles(page)).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "2:当众揭穿"]);
  await expect.poll(() => [nodeOnDisk("n3"), nodeOnDisk("n4")]).toEqual([undefined, undefined]);
  await settled(page);

  // 「刷新没了」：另开一页从书里读（这一页不刷——刷了撤回那一叠就没了）。
  const other = await page.context().newPage();
  await other.goto(world.baseURL);
  await other.getByRole("button", { name: "故事计划", exact: true }).click();
  await other.getByRole("button", { name: "故事线", exact: true }).click();
  await expect.poll(() => titles(other)).toEqual(["1:沈砚入巡夜司", "1.1:名册第三十七行", "1.1.1:墨点是谁点的", "2:当众揭穿"]);
  await other.close();

  await page.bringToFront();
  await titleField(page, "2").click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => titles(page)).toEqual(ORIGINAL_MAIN);
  await expect.poll(() => nodeOnDisk("n3")).toMatchObject({ lineId: "l1", parentId: null, position: 1, title: "青绫私信" });
  expect(nodeOnDisk("n4")).toMatchObject({ lineId: "l1", parentId: "n3", position: 0, title: "南市放火" });
  expect({ n3: textRefIdsOnDisk("n3"), n4: textRefIdsOnDisk("n4") }).toEqual(refsBefore);
  await settled(page);

  await refresh(page);
  await expect.poll(() => titles(page)).toEqual(ORIGINAL_MAIN);
});

test("在大纲里选中「当众揭穿」→ 协作栏「上下文」的「计划」那一段里有它；换选一个，换成那一个", async ({ page }) => {
  await openOutline(page);
  await titleField(page, "3").click();

  const card = page.getByRole("region", { name: "上下文" });
  if (!(await card.isVisible())) {
    const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
    const current = sidebar.locator('[data-collab-scroll="index"] button[aria-current="true"]');
    if ((await current.count()) > 0) await current.first().click();
    else await sidebar.getByRole("button", { name: /新对话/ }).filter({ visible: true }).first().click();
  }
  await expect(card).toBeVisible();
  const toggle = card.getByRole("button", { name: /^上下文/ });
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();

  const plan = card.getByRole("region", { name: "计划", exact: true });
  await expect(plan.locator('[data-context-entry="plan:n6"]')).toBeVisible();
  await expect(plan.locator('[data-context-entry="plan:n6"]')).toContainText("当众揭穿");

  await titleField(page, "1", "北衙旧案").click();
  await expect(plan.locator('[data-context-entry="plan:n5"]')).toBeVisible();
  await expect(plan.locator('[data-context-entry="plan:n6"]')).toHaveCount(0);
});

test("写失败（后端停了）：缩进没存住 → 大纲回到缩进之前，说一句人话；后端回来之后再缩进照常进书", async ({ page }) => {
  await openOutline(page);
  await world.stopBackend();

  await caretIn(titleField(page, "3"), "start");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("alert")).toContainText("当众揭穿");
  await expect.poll(() => titles(page)).toEqual(ORIGINAL_MAIN);

  await world.startBackend();
  await caretIn(titleField(page, "3"), "start");
  await page.keyboard.press("Tab");
  await expect.poll(() => nodeOnDisk("n6")).toMatchObject({ parentId: "n3" });
});
