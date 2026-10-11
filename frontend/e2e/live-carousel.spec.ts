import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Page } from "@playwright/test";
import { startCarouselWorld, type World } from "./lib/world";

/*
  live 生成时的轮播 + 对话卡片上的「应用」也跳（作者 2026-10-11）：

  - 「对话后，上面proposal轮播可以提示正在轮播中，并且没必要设置最低切换下一条的速度，只要下一条出来了就可以切换。全部都生成结束，生成完成后，
    自动跳转回第一条等待用户审批。」
  - 「ai对话页面，现在只有点击live mode上面的✅按钮才会自动跳转到下一个，而点击对话中的那个卡片上的应用或者拒绝不会自动跳转，行为不一致」

  真浏览器、真后端，模型换成一步一停的那一份（`backend/e2e_fixture.py` 的 `_carousel_model`）：一轮里流过来三条正文改写（第 3 章那三处），
  每一条之间、收尾那句话之前各停一下，用例一道道放行，看胶囊跟着切。不拦网络。
*/

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-live-carousel");

const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startCarouselWorld();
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

// 窗宽 1440：协作栏正常宽（316），live 卡的抬头一行放得下。
test.use({ viewport: { width: 1440, height: 900 } });

/**
 * 一条到了、下一条放行之前**最多等这么久**看胶囊切过去。~~最短停留 5 秒~~撤了（作者 2026-10-11），到了就切；这个数只是给真浏览器里那一趟
 * 读（面板读清单、定位）留的余量，比 5 秒短——停留要是被放回来，切过去那一下等不到这里就红。
 */
const SWITCH_MS = 3_000;

/**
 * 正文预览里**改完之后**的那一份字：删掉的那几段（`data-diff="removed"`）拿掉再读。预览把删的和加的逐字交错着画（「被潮雨气浸透一角了半边」），
 * 整段 textContent 里新句子不连着；前面走过的那几处浅影也是同一种标法，一起拿掉。
 */
async function previewAfter(page: Page): Promise<string> {
  return page.getByLabel("正文预览").evaluate((article) => {
    const copy = article.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[data-diff="removed"]').forEach((node) => node.remove());
    return copy.textContent ?? "";
  });
}

async function shot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  // 冻结过渡：胶囊换色、「轮播中」那颗点的闪都停在终态。
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("流过来三条：胶囊一条条跟着切、写着「轮播中」；生成完回到第 1 处、「轮播中」收掉；再在对话卡片上点「应用」，胶囊跳到下一处", async ({
  page,
  world,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "创作" }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("请把第三章这三处改一改");
  await page.getByRole("button", { name: "发送" }).click();

  const capsule = page.getByRole("group", { name: "live mode 导航" });
  const count = capsule.locator("[data-live-count]");
  const carousel = page.locator("[data-live-carousel]");
  const after = () => previewAfter(page);
  try {
    // 第 1 条落库、流到了（模型停在第 2 步之前）：胶囊出来，停在它身上，写着「轮播中」。
    await world.waitForStep!(2);
    await expect(count).toHaveText("1/1", { timeout: 15_000 });
    await expect(carousel).toHaveText("轮播中");
    await expect.poll(after).toContain("被雨气浸透了半边");

    // 第 2 条：一到就切过去。
    world.releaseStep!(2);
    await world.waitForStep!(3);
    await expect(count).toHaveText("2/2", { timeout: SWITCH_MS });
    await expect.poll(after).toContain("浆色怎么也仿不出来");
    await expect(carousel).toHaveText("轮播中");

    // 第 3 条。
    world.releaseStep!(3);
    await world.waitForStep!(4);
    await expect(count).toHaveText("3/3", { timeout: SWITCH_MS });
    await expect.poll(after).toContain("南边坊里有火光");
    await expect(carousel).toHaveText("轮播中");
    // 「轮播中」在 live 卡抬头下面那一格，抬头那一行没被它挤（计数、批阅那一组还在同一行上）。
    const fit = await capsule.evaluate((head) => {
      const at = head.querySelector("[data-live-count]")!.getBoundingClientRect();
      const deck = head.querySelector("[data-live-deck]")!.getBoundingClientRect();
      return { scroll: head.scrollWidth, client: head.clientWidth, countTop: Math.round(at.top), deckTop: Math.round(deck.top) };
    });
    expect(fit.scroll, JSON.stringify(fit)).toBeLessThanOrEqual(fit.client);
    expect(fit.deckTop, JSON.stringify(fit)).toBe(fit.countTop);
    await shot(page, "1-generating-carousel-3of3.png");

    // 收尾那句话放行：这一轮生成完。回到第 1 处（第一条待处理的），「轮播中」收掉。
    world.releaseStep!(4);
    await expect(page.getByText("三处都提好了。")).toBeVisible({ timeout: 15_000 });
    await expect(count).toHaveText("1/3", { timeout: SWITCH_MS });
    await expect(carousel).toHaveCount(0);
    // 回到第 1 处：画的是第一条；排在它后面的两处还没走到，不在屏幕上（浅影只画光标前面走过的）。
    await expect.poll(after).toContain("被雨气浸透了半边");
    expect(await after()).not.toContain("南边坊里有火光");
    await shot(page, "2-done-back-to-first-1of3.png");
  } finally {
    // 红在半路时模型还卡在闸上：都放掉，别让那一轮挂着。
    for (const step of [2, 3, 4]) world.releaseStep!(step);
  }

  /*
    对话里第 1 处那张卡（理由写着「轮播验收第 1 处」）上点「应用」：和胶囊上的 ✓ 一样，写成之后胶囊跳到下一条待处理的（第 2 处）。
    同一轮三条同类合成一行，光标停在第 1 处时那一行自己摊开（`ProposalGrouping.activeItemId`）。
  */
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  const first = sidebar.locator("li[data-fold-block]", { hasText: "轮播验收第 1 处" });
  await expect(first).toBeVisible();
  await first.getByRole("button", { name: "应用", exact: true }).click();
  await expect(first.locator("[data-settled-tag]")).toHaveText("已采纳", { timeout: 15_000 });
  await expect(count).toHaveText("2/3", { timeout: 15_000 });
  await expect.poll(after).toContain("浆色怎么也仿不出来");
  await shot(page, "3-card-adopt-jumped-2of3.png");
});
