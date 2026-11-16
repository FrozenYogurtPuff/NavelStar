import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Page } from "@playwright/test";
import { startCarousel4World, type World } from "./lib/world";
import { railItem } from "./lib/nav";
import { openCapsule } from "./lib/proposalBar";

/*
  live mode 不再自动跳（作者 2026-10-15：「live mode不自动跳转，只要用户不点击，永远停留在第一条。」）。

  ~~live 生成时的轮播（作者 2026-10-11：「对话后，上面proposal轮播可以提示正在轮播中，并且没必要设置最低切换下一条的速度，只要下一条出来了就可以
  切换。全部都生成结束，生成完成后，自动跳转回第一条等待用户审批。」）——流过来三条，胶囊一条条跟着切（1/1 → 2/2 → 3/3）、写着「轮播中」；
  生成完回到第 1 处~~：这几句都被 10-15 那一句推翻了。这一份照新规矩改了期望（文件名留着，`git log` 里查得到改之前那一版）：

  - 一轮流 4 条（模型一步一停，`backend/e2e_fixture.py` 的 `_carousel_model --four`，`startCarousel4World`）：第 1 条到了亮成 1/1；第 2、3、4 条
    到了计数变成 1/2、1/3、1/4，光标一直在第 1 条、主界面一直画第 1 条；生成完还是 1/4；页面上没有「轮播中」。
  - 作者点到第 3 条（提议列表里点那一行）：之后流进来的不把他拽走，生成完也不跳。
  - 第 1 条在胶囊上 ✓：跳到第 2 条（作者动作带出的跳转，照旧）。~~对话卡片上的「应用」也跳（作者 2026-10-11：「点击对话中的那个卡片上的应用
    或者拒绝不会自动跳转，行为不一致」）~~ 照旧成立，第一条里接着问。

  光标什么时候自己动是 CONTROL 10-15 定的（`liveMode.ts` 文件头）：只在光标还没停在一条待处理的上面时，新到的第一条亮起来。状态机那一层的判据在
  `liveMode.test.ts`「不自动跳（作者 2026-10-15）」。真浏览器、真后端，不拦网络。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-capsule-to-top");

const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startCarousel4World();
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

/** 四处改完之后的字（`backend/e2e_fixture.py` 的 `CAROUSEL_EDITS` + `CAROUSEL_FOURTH`）。 */
const AFTER = ["被雨气浸透了半边", "浆色怎么也仿不出来", "南边坊里有火光", "远处一阵紧过一阵的铜铃声"];

/** 一条到了以后，给真浏览器里那一趟读（面板读清单、定位）留的余量：计数要在这么久里变过去。 */
const SETTLE_MS = 15_000;

/**
 * 正文预览里**改完之后**的那一份字：删掉的那几段（`data-diff="removed"`）拿掉再读。预览把删的和加的逐字交错着画（「被潮雨气浸透一角了半边」），
 * 整段 textContent 里新句子不连着。
 */
async function previewAfter(page: Page): Promise<string> {
  return page.getByLabel("正文预览").evaluate((article) => {
    const copy = article.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[data-diff="removed"]').forEach((node) => node.remove());
    return copy.textContent ?? "";
  });
}

/**
 * 主界面此刻画的是哪一处：四处改完的那一句里，正文预览里画成「改完」的是哪一句（光标停着的那一处画得最实；前面走过的画浅影，
 * 这一份里只有从第 1 处起光标停过的那几处）。
 */
async function painted(page: Page): Promise<string[]> {
  const text = await previewAfter(page);
  return AFTER.filter((one) => text.includes(one));
}

async function shot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 这一刻起记下胶囊计数**出现过**的每一个值（瞬态用 MutationObserver：一拍跳过去又跳回来，按终态断看不见）。 */
async function recordCounts(page: Page) {
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __counts: string[] }).__counts = seen;
    const look = () => {
      const count = document.querySelector("[data-live-count]")?.textContent ?? null;
      if (count !== null && seen[seen.length - 1] !== count) seen.push(count);
    };
    look();
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
}
const counts = (page: Page) => page.evaluate(() => (window as unknown as { __counts: string[] }).__counts);

async function send(page: Page) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("请把第三章这四处改一改");
  await page.getByRole("button", { name: "发送" }).click();
}

const capsule = (page: Page) => page.getByRole("group", { name: "live mode 导航" });

test("流过来四条：第 1 条亮成 1/1，之后只排队（1/2、1/3、1/4），光标和主界面一直在第 1 条，没有「轮播中」；生成完还是 1/4；对话卡片上点「应用」照旧跳到下一处", async ({
  page,
  world,
}) => {
  await send(page);
  const count = capsule(page).locator("[data-live-count]");
  try {
    // 第 1 条落库、流到了（模型停在第 2 步之前）：光标空着，它亮起来。
    await world.waitForStep!(2);
    // AI 顺势进的预览弹出栏收着（第二期 2c）：胶囊在那一栏里，先点开。
    await openCapsule(page, SETTLE_MS);
    await expect(count).toHaveText("1/1", { timeout: SETTLE_MS });
    await expect.poll(() => painted(page)).toEqual([AFTER[0]]);
    await recordCounts(page);

    for (const step of [2, 3, 4]) {
      world.releaseStep!(step);
      await world.waitForStep!(step + 1);
      await expect(count).toHaveText(`1/${step}`, { timeout: SETTLE_MS });
      // 光标一直在第 1 条：主界面画的还是第 1 处，后到的那几处一处都没画上去。
      expect(await painted(page)).toEqual([AFTER[0]]);
      // 「轮播中」不再有（作者 10-15；补充单一说它跟着胶囊条走，作废）。
      await expect(page.locator("[data-live-carousel]")).toHaveCount(0);
      await expect(page.getByText("轮播中")).toHaveCount(0);
    }
    await shot(page, "noautojump-1-streaming-1of4.png");

    // 收尾那句话放行：这一轮生成完。不跳，还是 1/4、还画第 1 处。
    world.releaseStep!(5);
    await expect(page.getByText("四处都提好了。")).toBeVisible({ timeout: SETTLE_MS });
    await page.waitForLoadState("networkidle");
    await expect(count).toHaveText("1/4");
    expect(await painted(page)).toEqual([AFTER[0]]);
    await expect(page.getByText("轮播中")).toHaveCount(0);
    // 一路上计数只换总数，一次都没离开过第 1 处。变异点：恢复 `advance`（流进来一条就跳），这里有 2/2、3/3、4/4。
    expect(await counts(page)).toEqual(["1/1", "1/2", "1/3", "1/4"]);
    await shot(page, "noautojump-2-done-still-1of4.png");
  } finally {
    // 红在半路时模型还卡在闸上：都放掉，别让那一轮挂着。
    for (const step of [2, 3, 4, 5]) world.releaseStep!(step);
  }

  /*
    对话里第 1 处那张卡（理由写着「轮播验收第 1 处」）上点「应用」：和胶囊上的 ✓ 一样，写成之后胶囊跳到下一条待处理的（第 2 处）——作者按了才有
    的跳转，照旧（作者 2026-10-11：「点击对话中的那个卡片上的应用或者拒绝不会自动跳转，行为不一致」）。同一轮四条同类合成一行，光标停在第 1 处
    时那一行自己摊开。
  */
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  const first = sidebar.locator("li[data-fold-block]", { hasText: "轮播验收第 1 处" });
  await expect(first).toBeVisible();
  await first.getByRole("button", { name: "应用", exact: true }).click();
  await expect(first.locator("[data-settled-tag]")).toHaveText("已采纳", { timeout: SETTLE_MS });
  await expect.poll(() => previewAfter(page), { timeout: SETTLE_MS }).toContain(AFTER[1]);
  await expect(count).toHaveText(/^2\/4$|^1\/3$/);
  await shot(page, "noautojump-3-card-adopt-jumped.png");
});

test("作者点到第 3 条：之后流进来的不把他拽走，生成完也不跳", async ({ page, world }) => {
  await send(page);
  const count = capsule(page).locator("[data-live-count]");
  try {
    await world.waitForStep!(2);
    // AI 顺势进的预览弹出栏收着（第二期 2c）：胶囊在那一栏里，先点开。
    await openCapsule(page, SETTLE_MS);
    await expect(count).toHaveText("1/1", { timeout: SETTLE_MS });
    world.releaseStep!(2);
    await world.waitForStep!(3);
    await expect(count).toHaveText("1/2", { timeout: SETTLE_MS });
    world.releaseStep!(3);
    await world.waitForStep!(4);
    await expect(count).toHaveText("1/3", { timeout: SETTLE_MS });

    // 提议列表里点第 3 处那一行：光标走到 3/3，画的是第 3 处。
    const card = page.getByRole("complementary", { name: "统一侧边栏" }).getByRole("region", { name: "提议列表" });
    await card.locator("[data-live-queue-row]").nth(2).click();
    await expect(count).toHaveText("3/3");
    await expect.poll(() => previewAfter(page)).toContain(AFTER[2]);
    await recordCounts(page);

    // 第 4 条流进来：计数只换总数，光标留在第 3 处。
    world.releaseStep!(4);
    await world.waitForStep!(5);
    await expect(count).toHaveText("3/4", { timeout: SETTLE_MS });
    expect(await previewAfter(page)).not.toContain(AFTER[3]);

    // 生成完：不跳回第 1 条。
    world.releaseStep!(5);
    await expect(page.getByText("四处都提好了。")).toBeVisible({ timeout: SETTLE_MS });
    await page.waitForLoadState("networkidle");
    await expect(count).toHaveText("3/4");
    // 变异点：恢复「生成完跳回第一条」（`roundEnd` 那一跳），这里多一个 1/4。
    expect(await counts(page)).toEqual(["3/3", "3/4"]);
    await shot(page, "noautojump-4-author-on-3rd-stays.png");
  } finally {
    for (const step of [2, 3, 4, 5]) world.releaseStep!(step);
  }
});

test("第 1 条在胶囊上 ✓ 以后跳到第 2 条（作者动作带出的，照旧）", async ({ page, world }) => {
  await send(page);
  const count = capsule(page).locator("[data-live-count]");
  try {
    await world.waitForStep!(2);
    // AI 顺势进的预览弹出栏收着（第二期 2c）：胶囊在那一栏里，先点开。
    await openCapsule(page, SETTLE_MS);
    await expect(count).toHaveText("1/1", { timeout: SETTLE_MS });
    world.releaseStep!(2);
    await world.waitForStep!(3);
    await expect(count).toHaveText("1/2", { timeout: SETTLE_MS });
  } finally {
    for (const step of [2, 3, 4, 5]) world.releaseStep!(step);
  }
  await expect(page.getByText("四处都提好了。")).toBeVisible({ timeout: SETTLE_MS });
  await page.waitForLoadState("networkidle");
  await expect(count).toHaveText("1/4");
  const deck = capsule(page).getByRole("group", { name: "批阅" });
  await expect(deck.getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: SETTLE_MS });
  await deck.getByRole("button", { name: "应用", exact: true }).click();
  // 写成之后跳到下一条待处理的：画的是第 2 处。
  await expect.poll(() => previewAfter(page), { timeout: SETTLE_MS }).toContain(AFTER[1]);
  await expect(count).toHaveText(/^2\/4$|^1\/3$/);
});
