import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { railItem } from "./lib/nav";
import { startSampleWorld, type World } from "./lib/world";

/*
  BATCHDELETE 第 4 步 4d（单子 `orders/order-batch-delete-4.md`；CONTROL 定「时间轴也接、『全部删除』改走批量变一笔撤回」）：时间轴左栏多选删除。
  1. 开「多选」勾两个时间点（一个锁着——锁只管 AI 的提议，作者照样删得掉）→ **一个**框（「删除时间点」，应用里的，不是浏览器的），框里的数就是这一次
     `POST /deletions/impact` 回的 →「删除」：一次 `POST /deletions`、两个都没了、底下那一行一笔「已删除 2 个时间点」→「撤回删除」整批回来，逐字一样。
  2. 「无引用 · 全部删除」：建两个没人引用的时间点 → 一个框 → 一次批量删除、底下一笔（~~浏览器确认框 + 一个一个删、各记一笔~~）。
  画着影子时灰着、筛着时文件夹那一条在 vitest（`variants/timeline-batch-delete.test.tsx`）。真浏览器、真后端、样书，不拦网络。截图放 `.tmp/batch-delete-4d/`（1440×900）。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/batch-delete-4d");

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

type TimeNode = { id: string; kind: "point" | "folder"; parentId: string | null; position: number; title: string; description: string };
type Book = { timeNodes: TimeNode[] };

async function book(page: Page, world: World): Promise<Book> {
  const response = await page.request.get(`${world.baseURL}/api/work`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as Book;
}
async function post(page: Page, world: World, route: string, data: unknown): Promise<void> {
  const response = await page.request.post(`${world.baseURL}/api${route}`, { data });
  expect(response.ok(), `${route} → ${response.status()} ${await response.text()}`).toBe(true);
}
const shape = (node: TimeNode) => ({ id: node.id, kind: node.kind, parentId: node.parentId, position: node.position, title: node.title, description: node.description });

async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}
const confirmDialog = (page: Page): Locator => page.locator("[data-confirm-delete]").getByRole("alertdialog", { name: "删除时间点" });

async function openTimeline(page: Page): Promise<Locator> {
  await page.goto("/");
  await railItem(page, "时间轴").click();
  const rail = page.getByRole("complementary").filter({ has: page.getByRole("heading", { name: "时间轴" }) });
  await expect(rail).toBeVisible();
  return rail;
}

test("勾两个时间点（一个锁着）→ 一个框，数是这一次影响面回的 → 删除两个、底下一笔 → 撤回删除整批回来，逐字一样", async ({ page, world }) => {
  test.setTimeout(150_000);
  const before = await book(page, world);
  const points = before.timeNodes.filter((node) => node.kind === "point");
  expect(points.length, "样书时间点不到两个").toBeGreaterThanOrEqual(2);
  const [first, second] = points;
  await post(page, world, "/locks/toggle", { kind: "time_point", id: first.id });
  const native: string[] = [];
  page.on("dialog", (dialog) => {
    native.push(dialog.message());
    void dialog.dismiss();
  });

  const rail = await openTimeline(page);
  await rail.getByRole("button", { name: "多选" }).click();
  await rail.getByRole("checkbox", { name: `选中「${first.title}」` }).click();
  await rail.getByRole("checkbox", { name: `选中「${second.title}」` }).click();
  await expect(rail.getByRole("button", { name: "删除 2 项" })).toBeEnabled();
  await shoot(page, "1-时间轴-多选勾了两项.png");

  const impactAsked = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/deletions/impact");
  await rail.getByRole("button", { name: "删除 2 项" }).click();
  const impact = (await (await impactAsked).json()) as { sections: { kind: string; impact: Record<string, number> }[] };
  const counts = impact.sections.find((one) => one.kind === "timePoint")!.impact;
  const dialog = confirmDialog(page);
  await expect(dialog).toContainText("删除这 2 个时间点？");
  await expect(dialog).toContainText(`「${first.title}」、「${second.title}」`);
  // 六句照这一次影响面回的数印（后端去重）。
  await expect(dialog).toContainText(`${counts.planNodes} 个计划节点的对应时间会被清空`);
  await expect(dialog).toContainText(`${counts.textRefs} 处对应正文的对应时间会被清空`);
  await expect(dialog).toContainText(`${counts.snapshots} 张设定/关系卡在这几刻的快照会被删除`);
  await shoot(page, "2-时间轴-确认框.png");

  await dialog.getByRole("button", { name: "删除", exact: true }).click();
  const doomed = new Set([first.id, second.id]);
  await expect.poll(async () => (await book(page, world)).timeNodes.filter((node) => doomed.has(node.id)).length, { timeout: 15_000 }).toBe(0);
  const bar = page.locator("[data-delete-undo]");
  await expect(bar).toContainText("已删除 2 个时间点");
  await bar.getByRole("button", { name: "撤回删除" }).click();
  await expect.poll(async () => (await book(page, world)).timeNodes.filter((node) => doomed.has(node.id)).length, { timeout: 15_000 }).toBe(2);
  const after = await book(page, world);
  expect(after.timeNodes.filter((node) => doomed.has(node.id)).map(shape)).toEqual([first, second].map(shape));
  expect(native).toEqual([]);
});

test("「无引用 · 全部删除」：两个没人引用的时间点 → 一个框、一次批量删除、底下一笔（一个浏览器确认框都不弹）", async ({ page, world }) => {
  test.setTimeout(150_000);
  const native: string[] = [];
  page.on("dialog", (dialog) => {
    native.push(dialog.message());
    void dialog.dismiss();
  });
  const rail = await openTimeline(page);
  // 先看样书里本来有几个没人引用的，再建两个。
  await rail.getByRole("button", { name: "无引用" }).click();
  const unusedBefore = await rail.locator("[data-row-id]").count();
  await rail.getByRole("button", { name: "全部" }).click();
  await page.getByRole("button", { name: "新建时间点" }).click();
  await page.getByRole("button", { name: "新建时间点" }).click();
  await rail.getByRole("button", { name: "无引用" }).click();
  await expect(rail.locator("[data-row-id]")).toHaveCount(unusedBefore + 2, { timeout: 15_000 });

  const posts: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/deletions") posts.push(request.postDataJSON());
  });
  await rail.getByRole("button", { name: "全部删除" }).click();
  const dialog = confirmDialog(page);
  await expect(dialog).toContainText(`删除这 ${unusedBefore + 2} 个时间点？`);
  await dialog.getByRole("button", { name: "删除", exact: true }).click();
  await expect(rail.getByText("没有符合的时间点。")).toBeVisible({ timeout: 15_000 });
  expect(posts).toHaveLength(1);
  await expect(page.locator("[data-delete-undo]")).toContainText(`已删除 ${unusedBefore + 2} 个时间点`);
  expect(native).toEqual([]);
});
