import { expect, test as base } from "@playwright/test";

import { startGatedWorld, type World } from "./lib/world";
import { railItem, railSwitchTo } from "./lib/nav";

const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startGatedWorld();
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

test("回答到一半换页，放行后第二条提议仍在同一轮", async ({ page, world }) => {
  await page.goto("/");
  await railItem(page, "正文").click();
  const composer = page.getByRole("textbox", { name: "对这一章说点什么" });
  await composer.fill("请分两步处理这一段");
  await page.getByRole("button", { name: "发送" }).click();

  await world.waitForGate!();
  /*
    ~~闸住之后点「世界观」~~：第一条（k1 的描述）落库之后 live 自己就把人带到世界观页了，这时再点「世界观」是点当前这一页、什么都没换；
    赶在 live 落点之前点到，又成了作者自己换页、本轮接手（作者 10-13「算」，`session.tsx` 的 `authorTurn`）——第一条到了不亮，下面
    「进线程时预览落在这一轮的某一条上」那一句就没了。两种结果看谁先到。先等 live 落到 k1 上，再点「创作」：每次都真换一次页。
  */
  await expect(page.locator("[data-live-card-text]")).toContainText("闸前的第一条提议。", { timeout: 30_000 });
  await railItem(page, "正文").click();
  // ~~「自动保存」~~（作者 11-15 删了那一行）：认抬头右边时间点那一行。
  await expect(page.getByRole("button", { name: /^当前故事时间：/ })).toBeVisible();
  world.releaseGate!();

  await expect.poll(async () => {
    const response = await page.request.get(`${world.baseURL}/api/change-items?threadId=chapter%3Ac1`);
    if (!response.ok()) return [];
    const items = await response.json() as Array<{ payload?: { description?: string } }>;
    return items.map((item) => item.payload?.description);
  }, { timeout: 30_000 }).toEqual([
    "闸前的第一条提议。", "放行后的第二条提议。",
  ]);

  await railItem(page, "正文").click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  /*
    ~~`sidebar.getByRole("button", { name: /当前/ })` 点进线程~~：协作栏这时本来就停在这条对话上（live 开着、不在历史列表），那个 `/当前/`
    认到的其实是上下文清单里「在上下文里查看 第1章 入司（当前章）」那一项，点它不换线程。作者 11-14（单子 order-collab-layout-abcf · B）
    上下文收成输入框上面一排标签，那一项只在展开后的卡里，这一步就没了。改成直接断：停在对话里、没退回历史列表。
  */
  await expect(sidebar.locator('[data-collab-view="live"]')).toBeVisible();
  await expect(sidebar.locator('[data-collab-scroll="index"]')).toHaveCount(0);

  /*
    两条都是「概念描述修改」（k1 沈砚、k2 巡夜司，都改初始那一份），同一轮同一类，在「回复」里合成一行、默认折着
    （`FoldedRow`）。~~设定卡描述没有类名、不合~~——作者 2026-09-23 给 30 类都起了名。合进同一行本身也说明两条
    落在同一轮（跨轮不合）。进线程时 live 开着、预览落在这一轮的某一条上，两条都在这一行里，所以这一行是**自动展开**的
    （上一单的规矩：live 预览落进哪一行，哪一行就展开），右上角那颗是「收起」。

    合成卡的抬头只有类名 + 圈数（作者 2026-09-23 晚 P2）：~~「概念描述修改：沈砚；巡夜司」~~、~~「收起这 2 条」~~。
  */
  const row = sidebar.locator('[data-proposal-group="概念描述修改"]');
  await expect(row.locator("[data-collection-name]")).toHaveText("概念描述修改");
  await expect(row.locator("[data-collection-count]")).toHaveText("2");
  const toggle = row.locator("[data-collection-toggle]");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(toggle).toHaveAccessibleName("收起");

  /*
    下面两句断的是**这一行里列着这两条**：展开之后一条一张卡，卡上那两行摘要（`data-card-peek`）就是提议改成的那句话，所以在
    `row` 里找。~~`page.getByText(…)` 全页按字找~~（CONTROL 10-13：fe-story-split 第一次门槛红在这里，strict 模式撞两处）：
    live 停在第一条上时，世界观页 k1 的描述框上面另铺着一块预览（`data-live-card-text`，改后那一段 `data-diff="added"`），同一句话
    在屏上两处。平时测试点「创作」离开了世界观页，只剩一处；前端跟得慢、live 把人带到 k1 那一下落在点「创作」之后，就撞上。

    所以先回世界观页、等那块预览真出来再断：两处一定同时在屏，全页按字找的写法每次都红，不靠时序碰。
  */
  // 回世界观页那一张卡（~~点图标栏「设定卡」：开最近看的那张~~——作者 11-20 起点了是新开一个列表页，单子 order-rail-hover 第 4 条；回到开着的那一张从悬停那张列表里点）。
  await railSwitchTo(page, "设定卡");
  await expect(page.locator("[data-live-card-text]")).toContainText("闸前的第一条提议。");
  await expect(row.getByText("闸前的第一条提议。", { exact: true })).toBeVisible();
  await expect(row.getByText("放行后的第二条提议。", { exact: true })).toBeVisible();

  const summariesResponse = await page.request.get(`${world.baseURL}/api/agent/threads`);
  expect(summariesResponse.ok()).toBe(true);
  const summaries = await summariesResponse.json() as Array<{ threadId: string }>;
  const details = await Promise.all(summaries.map(async ({ threadId }) => {
    const response = await page.request.get(`${world.baseURL}/api/agent/threads/${encodeURIComponent(threadId)}`);
    return response.ok() ? await response.json() as { rounds?: Array<{ toolCalls?: Array<{ name: string }> }> } : null;
  }));
  const round = details.flatMap((thread) => thread?.rounds ?? [])
    .find((candidate) => (candidate.toolCalls ?? []).length === 2);
  /*
    **照旧是 `toEqual` 一张定长的表**，不是「包含」或「长度是 2」：这一条钉的就是
    「闸前一条 + 放行后一条，落在**同一轮**里」——放宽成包含的话，第二条掉进新的一轮
    也照样绿，而那正是这条用例要拦的事。

    名字 2026-09-19 跟着 T7 R2 改了：`propose_description_change` 那个工具按目标拆并进
    了 `propose_card` / `propose_plan_node`（后端那个同名 Python 函数还在，但模型看见的
    工具名变了）。行为一个字没变，过期的只有这两个名字。
  */
  expect(round?.toolCalls?.map((call) => call.name)).toEqual([
    "propose_card",
    "propose_card",
  ]);
});
