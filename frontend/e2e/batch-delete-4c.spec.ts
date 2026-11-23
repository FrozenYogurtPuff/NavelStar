import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/*
  BATCHDELETE 第 4 步 4c（单子 `orders/order-batch-delete-4.md`；PLAN 8.2 故事线、大纲那两行）：作者自己在故事线中间大纲树、大纲页左边章列表多选删除。
  1. 故事线大纲树：开「多选」勾两个顶层节点（一个锁着——锁只管 AI 的提议，作者照样删得掉）→ **一个**框（「删除节点」），框里的数就是这一次 `POST /deletions/impact`
     回的「计划节点」那一段（子树并集几个子节点、几处对应正文）→「删除」：一次 `POST /deletions`、两棵子树都没了、状态行「已删除 2 个计划节点」→ ⌘Z 一步整批回来，
     和删之前逐字一样（标题、摘要、上级、先后、对应正文）。
  2. 大纲页左边章列表：勾卷二那一行（= 第 7、8 章）→ 一个框（「删除章」）→「删除」→ 两章没了、底下那一行一笔「已删除 2 章」→「撤回删除」整批回来，逐字一样。
  画着影子时「多选」灰着在 vitest（`outline/outline-batch-delete.test.tsx`）。真浏览器、真后端、样书，不拦网络。截图放 `.tmp/batch-delete-4c/`（1440×900）。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/batch-delete-4c");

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

type PlanNode = { id: string; lineId: string; parentId: string | null; position: number; title: string; body: string; textRefs: { id: string }[] };
type Chapter = { id: string; title: string; text: string; volumeId: string; position: number; outline: string };
type Book = { nodes: PlanNode[]; lines: { id: string; title: string }[]; chapters: Chapter[]; volumes: { id: string; title: string }[] };

async function book(page: Page, world: World): Promise<Book> {
  const response = await page.request.get(`${world.baseURL}/api/work`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as Book;
}
async function post(page: Page, world: World, route: string, data: unknown): Promise<void> {
  const response = await page.request.post(`${world.baseURL}/api${route}`, { data });
  expect(response.ok(), `${route} → ${response.status()} ${await response.text()}`).toBe(true);
}
/** 这几个节点连子树的 id。 */
function subtreeIds(nodes: readonly PlanNode[], roots: readonly string[]): Set<string> {
  const ids = new Set(roots);
  for (let grew = true; grew; ) {
    grew = false;
    for (const node of nodes) if (node.parentId !== null && ids.has(node.parentId) && !ids.has(node.id)) (ids.add(node.id), (grew = true));
  }
  return ids;
}
const nodeShape = (node: PlanNode) => ({ ...node, textRefs: node.textRefs.map((ref) => ref.id) });
const chapterShape = (one: Chapter) => ({ id: one.id, title: one.title, text: one.text, volumeId: one.volumeId, position: one.position, outline: one.outline });

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}
const confirmDialog = (page: Page, name: string): Locator => page.locator("[data-confirm-delete]").getByRole("alertdialog", { name });

test("故事线大纲树：勾两个顶层节点（一个锁着）→ 一个框，数是这一次影响面回的 → 删除两棵子树、状态行 → ⌘Z 一步整批回来，逐字一样", async ({ page, world }) => {
  test.setTimeout(150_000);
  const before = await book(page, world);
  const line = before.lines[0];
  const top = before.nodes.filter((node) => node.lineId === line.id && node.parentId === null).sort((left, right) => left.position - right.position);
  expect(top.length, "样书主线顶层不到两个节点").toBeGreaterThanOrEqual(2);
  const [first, last] = [top[0], top[top.length - 1]];
  const doomed = subtreeIds(before.nodes, [first.id, last.id]);
  // 锁住第一个：锁只管 AI 的提议，作者自己照样勾得上、删得掉。
  await post(page, world, "/locks/toggle", { kind: "plan_node", id: first.id });

  await page.goto("/");
  await railItem(page, "故事线").click();
  const tree = page.getByRole("tree", { name: "故事线大纲" });
  await expect(tree).toBeVisible();
  await page.getByRole("toolbar", { name: "大纲编辑" }).getByRole("button", { name: "多选" }).click();
  await tree.getByRole("checkbox", { name: `选中「${first.title}」` }).click();
  await tree.getByRole("checkbox", { name: `选中「${last.title}」` }).click();
  await expect(page.getByRole("button", { name: "删除 2 项" })).toBeEnabled();
  await shoot(page, "1-故事线-多选勾了两项.png");

  const impactAsked = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/deletions/impact");
  await page.getByRole("button", { name: "删除 2 项" }).click();
  const impact = (await (await impactAsked).json()) as { sections: { kind: string; impact: Record<string, number> }[] };
  const counts = impact.sections.find((one) => one.kind === "planNode")!.impact;
  expect(counts.children).toBe(doomed.size - 2);
  const dialog = confirmDialog(page, "删除节点");
  await expect(dialog).toContainText("删除这 2 个节点？");
  await expect(dialog).toContainText(`${counts.children} 个子节点会一起删掉`);
  await expect(dialog).toContainText(`${counts.textRefs} 处对应正文会消失`);
  await shoot(page, "2-故事线-确认框.png");

  await dialog.getByRole("button", { name: "删除", exact: true }).click();
  await expect.poll(async () => (await book(page, world)).nodes.filter((node) => doomed.has(node.id)).length, { timeout: 15_000 }).toBe(0);
  await expect(page.getByText(/^已删除 2 个计划节点。按 ⌘Z 撤回删除。$/)).toBeVisible();
  await expect(tree.getByRole("checkbox", { name: /^选中「/ })).toHaveCount(0);

  // ⌘Z 一步整批回来（焦点在大纲里：删完落到了还在的那一行）。
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(async () => (await book(page, world)).nodes.filter((node) => doomed.has(node.id)).length, { timeout: 15_000 }).toBe(doomed.size);
  const after = await book(page, world);
  const shapeOf = (all: readonly PlanNode[]) => all.filter((node) => doomed.has(node.id)).map(nodeShape).sort((left, right) => left.id.localeCompare(right.id));
  expect(shapeOf(after.nodes)).toEqual(shapeOf(before.nodes));
  await expect(page.getByText(/^已撤回删除 2 个计划节点。$/)).toBeVisible();
});

test("大纲页左边章列表：勾卷二那一行（= 第 7、8 章）→ 一个框 → 删除两章、底下一笔「已删除 2 章」→ 撤回删除整批回来，逐字一样", async ({ page, world }) => {
  test.setTimeout(150_000);
  const before = await book(page, world);
  const volume = before.volumes[1];
  const doomed = before.chapters.filter((one) => one.volumeId === volume.id);
  expect(doomed.length, "样书卷二不是两章").toBe(2);

  await page.goto("/");
  await railItem(page, "大纲").click();
  const rail = page.getByRole("complementary", { name: "卷与章" });
  await expect(rail).toBeVisible();
  await rail.getByRole("button", { name: "多选" }).click();
  await rail.getByRole("checkbox", { name: `选中「${volume.title}」里的全部章` }).click();
  await expect(rail.getByRole("button", { name: "删除 2 项" })).toBeEnabled();
  await shoot(page, "3-大纲-多选勾了卷二.png");

  const impactAsked = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/deletions/impact");
  await rail.getByRole("button", { name: "删除 2 项" }).click();
  const impact = (await (await impactAsked).json()) as { sections: { kind: string; impact: Record<string, number> }[] };
  const counts = impact.sections.find((one) => one.kind === "chapter")!.impact;
  const dialog = confirmDialog(page, "删除章");
  await expect(dialog).toContainText("删除这 2 章？");
  // 整个框照这一次影响面回的数印（后端去重）。
  await expect(dialog).toContainText(`${counts.textRefs} 处对应正文会消失`);
  await expect(dialog).toContainText(`${counts.planNodes} 条计划安排会少掉它们的对应处`);
  await expect(dialog).toContainText(`${counts.beats} 个节拍会跟着删掉`);
  await expect(dialog).toContainText(`${counts.threads} 条协作脉络会失去它钉着的章`);
  await shoot(page, "4-大纲-确认框.png");

  await dialog.getByRole("button", { name: "删除", exact: true }).click();
  await expect.poll(async () => (await book(page, world)).chapters.filter((one) => one.volumeId === volume.id).length, { timeout: 15_000 }).toBe(0);
  const bar = page.locator("[data-delete-undo]");
  await expect(bar).toContainText("已删除 2 章");
  await bar.getByRole("button", { name: "撤回删除" }).click();
  await expect.poll(async () => (await book(page, world)).chapters.filter((one) => one.volumeId === volume.id).length, { timeout: 15_000 }).toBe(2);
  const after = await book(page, world);
  expect(after.chapters.filter((one) => one.volumeId === volume.id).map(chapterShape)).toEqual(doomed.map(chapterShape));
});
