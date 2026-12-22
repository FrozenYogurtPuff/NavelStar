import { expect, test as base, type Page } from "@playwright/test";
import { proposeTextRounds, startGatedWorld, startSampleWorld, type World } from "./lib/world";
import { previewJumps } from "./lib/cardJump";
import { enterFromDirectory } from "./lib/openThread";
import { railItem } from "./lib/nav";
import { openCapsule } from "./lib/proposalBar";

/*
  第一次进入审阅提议，胶囊停在第一条上要有批阅按钮（作者 2026-09-24：「第一次进入livemode的时候，第一条的胶囊上经常没有决策
  按钮，请核实。」）。真浏览器、真后端，五条「第一次进入」的路各走一遍：进入后 500ms 内应用 / 放弃 / 继续抽卡（~~在此基础上修改~~，作者 10-11）三颗都在。

  出事的是 c、e：进入那一刻第一条的卡还没画出来（折在合成卡里 / 那一轮切到了「过程」），它的登记晚于进入那一拍到；胶囊一直是
  进入那一拍的空手，前进后退一处才跟上（`session.tsx` 的 `liveDeck` 不在 `value` 的依赖表里）。a、b、d 是对照。
*/

function worldFixture(start: () => Promise<World>) {
  return base.extend<{ world: World }>({
    world: async ({}, use) => {
      const world = await start();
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
}
const test = worldFixture(startSampleWorld);
const gated = worldFixture(startGatedWorld);
test.use({ viewport: { width: 1440, height: 900 } });
gated.use({ viewport: { width: 1440, height: 900 } });

const A = { exact: "被潮气浸透一角", text: "被雨气浸透了半边" };
const B = { exact: "浆色也对不上", text: "浆色怎么也仿不出来" };
const C = { exact: "南市方向有火光", text: "南边坊里有火光" };
const HEAD = "第3章 青绫纸";

async function openConversation(page: Page) {
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  // 重开页面以后可能回到了原来开着的那一条（单 32）：等开页那一下落定，眼前不是目录就先点「历史」再点那一行（`lib/openThread.ts`）。
  await enterFromDirectory(page, sidebar, sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  return sidebar;
}

/** 作者说的「第一次进入」：页面刷新之后，这条对话还没进过预览。 */
async function freshConversation(page: Page, ready: (sidebar: ReturnType<Page["getByRole"]>) => Promise<void>) {
  await page.goto("/");
  await ready(await openConversation(page));
  await page.reload();
  const sidebar = await openConversation(page);
  await ready(sidebar);
  await expect(page.getByRole("group", { name: "审阅提议导航" })).toHaveCount(0);
  return sidebar;
}

/** 进入后 500ms 内，胶囊停在 `at` 上、批阅那一组三颗都在。 */
async function deckWithin500ms(page: Page, at: string) {
  const capsule = page.getByRole("group", { name: "审阅提议导航" });
  await expect(capsule.locator("span.tabular-nums")).toHaveText(at, { timeout: 500 });
  const deck = capsule.getByRole("group", { name: "批阅" });
  for (const name of ["应用", "放弃", "继续抽卡"]) {
    await expect(deck.getByRole("button", { name, exact: true })).toBeVisible({ timeout: 500 });
  }
}

const enterFromPanel = (sidebar: ReturnType<Page["getByRole"]>) =>
  sidebar.page().getByRole("button", { name: "进入审阅提议" }).click();

test("a · 卡摊着：刷新后点侧栏第一张待处理的卡卡头 ↗（~~点那张卡~~，作者 10-28 起点卡身是展开 / 收起）", async ({ page, world }) => {
  await proposeTextRounds(world, { threadId: "e2e-first-a", chapterId: "c3", rounds: [[A], [B], [C]] });
  const sidebar = await freshConversation(page, async (s) => {
    await expect(previewJumps(s, HEAD)).toHaveCount(3, { timeout: 30_000 });
  });
  await previewJumps(sidebar, HEAD).first().click();
  await deckWithin500ms(page, "1/3");
});

/*
  从目录回到这条对话，卡马上就在（上次读的清单还留着），会话那份目录却刚清空，要等重读回来才报上来。这一段里点第一张卡的 ↗：会话还不知道它
  排第几，先摆在队尾；重读回来以后它得挪回第 1 处。~~留在队尾，胶囊写 3/3、列表里排最后~~（上面 a 在门槛里偶发红过两次就是这个，12-23 查清）。
  这里把重读那一趟扣住，次次都走到。
*/
test("a2 · 从目录回到这条对话、清单还在重读就点第一张卡的 ↗：读回来以后停在 1/3，列表第一行亮着", async ({ page, world }) => {
  await proposeTextRounds(world, { threadId: "e2e-first-a2", chapterId: "c3", rounds: [[A], [B], [C]] });
  const sidebar = await freshConversation(page, async (s) => {
    await expect(previewJumps(s, HEAD)).toHaveCount(3, { timeout: 30_000 });
  });
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let holding = 0;
  await page.route(/\/change-sets\?threadId=e2e-first-a2/, async (route) => {
    holding += 1;
    await held;
    await route.continue();
  });
  await enterFromDirectory(page, sidebar, sidebar.getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  await expect.poll(() => holding, { message: "回到这条对话没有重读清单" }).toBeGreaterThan(0);
  await previewJumps(sidebar, HEAD).first().click();
  const count = page.locator("[data-live-count]");
  // 清单扣着，会话手上只有作者点的这一条：前提立住了（一上来就是 1/3 = 目录没清空，不是这一种时机）。
  await expect(count).toHaveText("1/1");
  release();
  await expect(count).toHaveText("1/3");
  await expect(page.locator('[data-live-queue-index="0"]')).toHaveAttribute("aria-current", "step");
});

test("b · 卡摊着：刷新后点胶囊条上的「进入审阅提议」", async ({ page, world }) => {
  await proposeTextRounds(world, { threadId: "e2e-first-b", chapterId: "c3", rounds: [[A], [B], [C]] });
  const sidebar = await freshConversation(page, async (s) => {
    await expect(previewJumps(s, HEAD)).toHaveCount(3, { timeout: 30_000 });
  });
  await enterFromPanel(sidebar);
  await deckWithin500ms(page, "1/3");
});

test("c · 第一条折在合成卡里（卡没画出来，只有兜底登记）：从胶囊条上进入", async ({ page, world }) => {
  await proposeTextRounds(world, { threadId: "e2e-first-c", chapterId: "c3", rounds: [[A, B], [C]] });
  const sidebar = await freshConversation(page, async (s) => {
    await expect(s.locator('[data-proposal-group="正文修改"] [data-collection-count]')).toHaveText("2", { timeout: 30_000 });
    await expect(previewJumps(s, HEAD)).toHaveCount(1, { timeout: 30_000 });
  });
  await enterFromPanel(sidebar);
  await deckWithin500ms(page, "1/3");
});

test("e · 第一条那一轮切到「过程」（卡卸掉了）：从胶囊条上进入", async ({ page, world }) => {
  await proposeTextRounds(world, { threadId: "e2e-first-e", chapterId: "c3", rounds: [[A], [B], [C]] });
  const sidebar = await freshConversation(page, async (s) => {
    await expect(previewJumps(s, HEAD)).toHaveCount(3, { timeout: 30_000 });
  });
  await sidebar.getByRole("tab", { name: /^过程 · / }).first().click();
  await expect(previewJumps(sidebar, HEAD)).toHaveCount(2);
  await enterFromPanel(sidebar);
  await deckWithin500ms(page, "1/3");
});

gated("d · AI 流式提出第一条，live 开着，自动进入预览", async ({ page, world }) => {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("请分两步处理这一段");
  await page.getByRole("button", { name: "发送" }).click();
  try {
    // 第一条落库之后闸住第二条：这一刻预览里只有它。胶囊从它流到那一刻起出现，量那之后的 500ms。
    await world.waitForGate!();
    // AI 顺势进的预览弹出栏收着（第二期 2c）：胶囊在那一栏里，先点开。（那一条上写「审阅中 1/1」；~~胶囊自己出现~~。）量的是点开以后那 500ms。
    await openCapsule(page, 15_000);
    await deckWithin500ms(page, "1/1");
  } finally {
    world.releaseGate!();
  }
});
