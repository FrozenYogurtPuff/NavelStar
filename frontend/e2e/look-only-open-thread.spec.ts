import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";

/**
 * 「开着哪条对话」（`PUT /agent/open-thread`，单 32）在几个协作标签之间怎么写（NOWRITE 返工 1，CONTROL 12-25）：刷新照标签记录摆回来一笔都不写；之后点到另一个协作标签、
 * 换到另一组，那一次切换恰好写一笔、写的是那一条（「几个标签页各开各的，后切换的那一个算」）。~~每份协作格各记各的「写过了」~~：照记录开的书整场 `fromRecord`，
 * 点到才挂上的那一份把自己记成写过了，那一次切换就不写，后端记着的还是原来那一条——换一个浏览器（没有标签记录）打开这本书落在旧的那一条。
 *
 * 真后端、样书，不拦网络。两条对话直接进库（`proposeTextRounds`，同 `auto-mode.spec.ts`，不经过模型）。
 */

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

const A = "e2e-open-a";
const B = "e2e-open-b";
type Side = "left" | "right";
const group = (page: Page, side: Side): Locator => page.locator(`[data-tab-group="${side}"]`);
const collabTabs = (page: Page, side: Side): Locator => group(page, side).locator('[role="tab"][data-tab-kind="collab"]');

/** 页面发的每一笔 `PUT /agent/open-thread`（请求体原样）。 */
function watchOpenThread(page: Page) {
  const sent: { kind: string; threadId: string | null }[] = [];
  page.on("request", (request) => {
    if (request.method() === "PUT" && new URL(request.url()).pathname === "/api/agent/open-thread") sent.push(JSON.parse(request.postData() ?? "{}"));
  });
  let from = 0;
  return {
    /** 这一下以来写的那几笔。等一个更晚的信号（页面自己读一次带记号的）再取：「一笔都没写」不能拿 poll 等。 */
    async drain(): Promise<{ kind: string; threadId: string | null }[]> {
      await page.waitForTimeout(1500);
      const marker = page.waitForRequest((request) => request.url().includes("open-thread-mark"));
      await page.evaluate(() => fetch("/api/today-words?open-thread-mark=1").then(() => undefined));
      await marker;
      const mine = sent.slice(from);
      from = sent.length;
      return mine;
    },
  };
}

async function seedTwoThreads(world: World) {
  for (const threadId of [A, B]) {
    await proposeTextRounds(world, { threadId, chapterId: "c3", rounds: [[{ exact: "雨落到第三更才停", text: "雨下到三更才歇" }]] });
  }
}

/** 在 `side` 那一组新开一个协作主页、点进 `threadId` 那一条（同 `tabs-thread-twice.spec.ts`）。 */
async function openThreadTab(page: Page, side: Side, threadId: string) {
  await page.locator(`[data-tab-new="${side}"]`).click();
  await page.locator(`[data-tab-new-menu="${side}"]`).getByRole("menuitem", { name: "协作", exact: true }).click();
  const row = group(page, side).locator(`[data-thread-row="${threadId}"] > button`).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
}

test("同一组两个协作标签各开一条对话：刷新 0 笔；点另一个标签恰好一笔、带那一条；再点回来恰好一笔", async ({ page, world }) => {
  test.setTimeout(120_000);
  await seedTwoThreads(world);
  await page.goto("/");
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(collabTabs(page, "right").first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => Object.keys(window.localStorage).some((one) => one.startsWith("navelstar.tabs.v1:"))), { timeout: 15_000 }).toBe(true);
  // 标签记录里摆好右组两个协作标签：A、B，选中 B（同 `tabs-thread-twice.spec.ts` 那一种摆法；界面上第二次「＋ 协作」会接回已有的主页，开不出两个对话标签）。
  await page.evaluate(
    ({ a, b }) => {
      const key = Object.keys(window.localStorage).find((one) => one.startsWith("navelstar.tabs.v1:"));
      if (key === undefined) throw new Error("没有标签记录");
      const stored = JSON.parse(window.localStorage.getItem(key) ?? "{}") as { tabs: { right: { tabs: unknown[]; active: string | null; minimized: boolean } } };
      stored.tabs.right.tabs = [
        { id: "tla", kind: "collab", target: `thread:${a}`, label: "对话 A" },
        { id: "tlb", kind: "collab", target: `thread:${b}`, label: "对话 B" },
      ];
      stored.tabs.right.active = "tlb";
      stored.tabs.right.minimized = false;
      window.localStorage.setItem(key, JSON.stringify(stored));
    },
    { a: A, b: B },
  );
  const watcher = watchOpenThread(page);

  await page.reload();
  const tabs = collabTabs(page, "right");
  await expect(tabs).toHaveCount(2);
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
  await expect(page.locator("[data-open-thread]").first()).not.toHaveAttribute("data-open-thread", "pending");
  expect(await watcher.drain(), "刷新").toEqual([]);

  // 点 A：A 这时才挂上，恰好写一笔 A。
  await tabs.nth(0).click();
  await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
  expect((await watcher.drain()).map((one) => one.threadId)).toEqual([A]);
  // 点回 B：恰好一笔 B。
  await tabs.nth(1).click();
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  expect((await watcher.drain()).map((one) => one.threadId)).toEqual([B]);
});

test("左右两组各一个协作标签：刷新 0 笔；换到另一组恰好一笔、带那一条", async ({ page, world }) => {
  test.setTimeout(120_000);
  await seedTwoThreads(world);
  await page.goto("/");
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await openThreadTab(page, "right", B);
  await openThreadTab(page, "left", A);
  await expect(collabTabs(page, "left")).toHaveCount(1);
  const watcher = watchOpenThread(page);

  await page.reload();
  await expect(collabTabs(page, "left").first()).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
  await expect(page.locator("[data-open-thread]").first()).not.toHaveAttribute("data-open-thread", "pending");
  expect(await watcher.drain(), "刷新").toEqual([]);

  // 焦点在左组（A）；换到右组那一条（B）：恰好一笔 B。
  await collabTabs(page, "right").last().click();
  expect((await watcher.drain()).map((one) => one.threadId)).toEqual([B]);
  // 再换回左组：恰好一笔 A。
  await collabTabs(page, "left").first().click();
  expect((await watcher.drain()).map((one) => one.threadId)).toEqual([A]);
});

/**
 * 记着的那条对话在别处删了（NOWRITE 返工 3 第 1 条，CONTROL 12-25）：标签记录指着 X、X 已删 → 刷新停在目录、恰好写一笔「目录」；再从目录点开 A → 恰好一笔 A。
 * ~~挂上那一刻记死要等的那一处（X）~~：目录读回来没有 X，这个标签回到主页（id 不变、这一格不重挂），等的那一处永远等不到，这一格卸掉之前一笔都不写。
 */
test("记着的那条对话在别处删了：刷新停在目录、恰好一笔「目录」；再点开另一条恰好一笔", async ({ page, world }) => {
  test.setTimeout(120_000);
  const X = "e2e-open-x";
  await seedTwoThreads(world);
  await proposeTextRounds(world, { threadId: X, chapterId: "c3", rounds: [[{ exact: "雨落到第三更才停", text: "雨下到三更才歇" }]] });
  await page.goto("/");
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(collabTabs(page, "right").first()).toBeVisible();
  await expect.poll(() => page.evaluate(() => Object.keys(window.localStorage).some((one) => one.startsWith("navelstar.tabs.v1:"))), { timeout: 15_000 }).toBe(true);
  // 标签记录里右组只摆一个协作标签，指着 X。
  await page.evaluate((x) => {
    const key = Object.keys(window.localStorage).find((one) => one.startsWith("navelstar.tabs.v1:"));
    if (key === undefined) throw new Error("没有标签记录");
    const stored = JSON.parse(window.localStorage.getItem(key) ?? "{}") as { tabs: { right: { tabs: unknown[]; active: string | null; minimized: boolean } } };
    stored.tabs.right.tabs = [{ id: "tlx", kind: "collab", target: `thread:${x}`, label: "对话 X" }];
    stored.tabs.right.active = "tlx";
    stored.tabs.right.minimized = false;
    window.localStorage.setItem(key, JSON.stringify(stored));
  }, X);
  // X 在别处删了（另一个标签页、别的设备）。
  const removed = await fetch(`${world.backendBase}/agent/threads/${encodeURIComponent(X)}`, { method: "DELETE" });
  expect(removed.ok, `DELETE X → ${removed.status}`).toBe(true);
  const watcher = watchOpenThread(page);

  await page.reload();
  const rowA = group(page, "right").locator(`[data-thread-row="${A}"] > button`).first();
  await expect(rowA).toBeVisible({ timeout: 30_000 });
  expect(await watcher.drain(), "刷新：停在目录").toEqual([{ kind: "list" }]);

  await rowA.click();
  expect((await watcher.drain()).map((one) => one.threadId), "点开 A").toEqual([A]);
});
