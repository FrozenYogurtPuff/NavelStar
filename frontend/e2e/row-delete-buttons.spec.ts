import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startSampleWorld, type World } from "./lib/world";
import { goTo } from "./lib/nav";

/*
  BATCHDELETE 第 1 步（单子 `orders/order-batch-delete.md` 的「补」与「PLAN 回复」，PLAN 第 7 节）：三处单个删除按钮，作者 11-15「统一成× 🔒↗ 吧」——
  行尾从左到右删除、锁：
  1. 时间轴每个时间点 / 文件夹那一行：×（文件夹是「连内容删除」）走详情抬头那一颗同一条路，同一个框、带墓碑、底下那一行撤回；
  2. 大纲里每个节点那一行：× 走工具栏红色「删除」那一条，非空先问同一个框（「删除节点」）；
  3. 故事线左栏每条线：指到那一行出「× 🔒」，调段头那两颗同一个处理。

  真浏览器、真后端，不拦网络。三张截图（指到那一行时那几颗的样子）放 `.tmp/fe-batch-1/`。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-batch-1");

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

type Book = { timeNodes: { id: string }[]; nodes: { id: string }[]; lines: { id: string }[] };
async function book(page: Page, world: World): Promise<Book> {
  const response = await page.request.get(`${world.baseURL}/api/work`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as Book;
}
/** 浏览器原生的确认框：记下说了什么，按 `answer` 答。 */
function answerNative(page: Page, answer: boolean): string[] {
  const said: string[] = [];
  page.on("dialog", (dialog) => {
    said.push(dialog.message());
    void (answer ? dialog.accept() : dialog.dismiss());
  });
  return said;
}
async function shoot(target: Locator, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}
const undoBar = (page: Page): Locator => page.locator("[data-delete-undo]");

test("时间点那一行：指到它出「× 🔒」；点 × 弹同详情「删除」那一个框，确定后那一刻没了，底下那一行「撤回删除」拿得回来", async ({ page, world }) => {
  test.setTimeout(120_000);
  const said = answerNative(page, true);
  await page.goto("/");
  await goTo(page, "时间轴");
  const list = page.getByLabel("筛选时间点").locator("xpath=ancestor::aside[1]");
  // 「入司之前」那个文件夹点开，露出「三年前」（t0）。
  const folderRow = page.locator('[data-row-id="sf1"]');
  await expect(folderRow).toBeVisible();
  if ((await page.locator('[data-row-id="t0"]').count()) === 0) await folderRow.locator("button").first().click();
  const row = page.locator('[data-row-id="t0"]');
  await expect(row).toBeVisible();
  const remove = page.locator('[data-time-remove="t0"]');
  await row.hover();
  await expect(remove).toHaveCSS("opacity", "1");
  await shoot(list, "1-时间点行尾-×🔒.png");

  await remove.click();
  await expect.poll(() => said.length).toBe(1);
  expect(said[0].split("\n")[0]).toBe("删除「三年前」？");
  // 删完底下那一行 5 秒后自己收（UNDOTOAST，作者 11-21），停着不收：确认框一点完就把指针停在那一行的字上，再去等盘上——
  // ~~等盘上、等那一行没了以后再停上去~~：那两步慢起来（负载高时）会超过 5 秒，那一行先收了（合 main 6926d7f 以后挪的，同 history-deletions 的 holdUndoBar）。
  await undoBar(page).locator("[data-delete-undo-note]").hover();
  await expect.poll(async () => (await book(page, world)).timeNodes.some((one) => one.id === "t0"), { timeout: 15_000 }).toBe(false);
  await expect(row).toHaveCount(0);
  await expect(undoBar(page).locator("[data-delete-undo-note]")).toHaveText("已删除「三年前」");
  await undoBar(page).getByRole("button", { name: "撤回删除「三年前」", exact: true }).click();
  await expect.poll(async () => (await book(page, world)).timeNodes.some((one) => one.id === "t0"), { timeout: 15_000 }).toBe(true);
});

test("节点那一行：指到它出「× 🔒」；点 × 弹同工具栏「删除」那一个框（连同子节点），确定后整棵子树没了", async ({ page, world }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await goTo(page, "故事线");
  const tree = page.getByRole("tree", { name: "故事线大纲" });
  const row = page.locator('[data-outline-row="n3"]');
  await expect(row).toBeVisible();
  const before = await book(page, world);
  expect(before.nodes.some((one) => one.id === "n4")).toBe(true);
  const remove = page.locator('[data-outline-remove="n3"]');
  await row.locator('[data-outline-remove="n3"]').hover();
  await expect(remove).toHaveCSS("opacity", "1");
  await shoot(tree, "2-节点行尾-×🔒.png");

  await remove.click();
  const dialog = page.getByRole("alertdialog", { name: "删除节点" });
  await expect(dialog).toContainText("连同 1 个子节点");
  await dialog.getByRole("button", { name: "删除", exact: true }).click();
  await expect.poll(async () => (await book(page, world)).nodes.some((one) => one.id === "n3" || one.id === "n4"), { timeout: 15_000 }).toBe(false);
  await expect(row).toHaveCount(0);
});

test("故事线左栏：指到一条线出「× 🔒」（盖住「N 个节点」）；× 弹段头那颗同一个框、确定后这条线没了；左栏的锁锁上，段头那颗跟着是锁着的", async ({ page, world }) => {
  test.setTimeout(120_000);
  const said = answerNative(page, true);
  await page.goto("/");
  await goTo(page, "故事线");
  const rail = page.getByRole("complementary", { name: "故事线" });
  const lineRow = rail.getByRole("button", { name: /^北衙旧案/ });
  await expect(lineRow).toBeVisible();
  await lineRow.hover();
  const actions = rail.locator('[data-rail-line-actions="l2"]');
  await expect(actions.getByRole("button", { name: "删除「北衙旧案」", exact: true })).toHaveCSS("opacity", "1");
  await expect(lineRow.locator("[data-rail-line-count]")).toHaveCSS("opacity", "0");
  await shoot(rail, "3-故事线左栏悬停-×🔒.png");

  await actions.getByRole("button", { name: "删除「北衙旧案」", exact: true }).click();
  await expect.poll(() => said.length).toBe(1);
  expect(said[0].split("\n")[0]).toBe("删除「北衙旧案」？");
  await expect.poll(async () => (await book(page, world)).lines.some((one) => one.id === "l2"), { timeout: 15_000 }).toBe(false);
  await expect(rail.getByRole("button", { name: /^北衙旧案/ })).toHaveCount(0);

  // 左栏那颗锁：锁上，大纲里段头那颗跟着是锁着的（同一个目标）。
  const mainRow = rail.getByRole("button", { name: /^主线/ });
  await mainRow.hover();
  const railLock = rail.locator('[data-rail-line-actions="l1"] [data-lock-target="story_line:l1"]');
  await railLock.click();
  await expect(page.getByRole("tree", { name: "故事线大纲" }).locator('[data-lock-target="story_line:l1"]')).toHaveAttribute("data-lock", "own", { timeout: 10_000 });
  await expect(railLock).toHaveAttribute("data-lock", "own");
});
