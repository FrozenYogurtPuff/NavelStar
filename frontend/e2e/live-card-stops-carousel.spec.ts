import { expect, test as base, type Page } from "@playwright/test";
import { startCarousel4World, type World } from "./lib/world";

/*
  生成中点了某一张提议卡，这一轮的「轮播」就停（作者 2026-10-14：「点击具体卡片时，停止 live mode 轮播」）。效果同按一下胶囊 ‹ ›：「轮播中」收掉、
  之后流过来的照样排队不自动亮、生成完不跳回第一条待处理的。

  真浏览器、真后端，模型换成一步一停、一轮流四条的那一份（`backend/e2e_fixture.py` 的 `_carousel_model(four=True)`）。每一条都先让轮播跟到第 3 条
  （已经自动跳过两次），再在协作历史里对一张卡动手，然后放第 4 条过来、再放收尾那句。三条路各一条：

  - 点另一张卡的卡身（`picked`）；
  - 卡上「放弃」另一张卡（`cardHands.discard` → `onCardTouched` → `touched`）；
  - 再点亮着的那张熄掉（`dismiss` 带 `card`）。

  **对照**（同一份流不动手：一到就切过去、生成完回到第 1 处）是 `live-carousel.spec.ts`。状态机那一下在 `src/liveMode.test.ts`。
  元素一律按 data 属性 / aria 找，不按「在协作栏那张卡里」找：胶囊会挪到页面顶上（另一单）。
*/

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

// 同 `live-carousel.spec.ts`：窗宽 1440，协作栏正常宽，live 卡的抬头一行放得下。
test.use({ viewport: { width: 1440, height: 900 } });

/** 同 `live-carousel.spec.ts`：一条到了、下一条放行之前最多等这么久看胶囊切过去。 */
const SWITCH_MS = 3_000;

/** 四条提议改成的字（`CAROUSEL_EDITS` + `CAROUSEL_FOURTH`）。 */
const NEW_TEXT = ["被雨气浸透了半边", "浆色怎么也仿不出来", "南边坊里有火光", "远处一阵紧过一阵的铜铃声"] as const;

/** 同 `live-carousel.spec.ts`：正文预览里改完之后的那一份字（删掉的那几段拿掉再读）。预览收了（没有光标）是空串。 */
async function previewAfter(page: Page): Promise<string> {
  const article = page.getByLabel("正文预览");
  if ((await article.count()) === 0) return "";
  return article.evaluate((node) => {
    const copy = node.cloneNode(true) as HTMLElement;
    copy.querySelectorAll('[data-diff="removed"]').forEach((one) => one.remove());
    return copy.textContent ?? "";
  });
}

/** 协作历史里第 `n` 处那张提议卡（理由写着「轮播验收第 n 处」）。 */
const card = (page: Page, n: number) => page.locator("li[data-fold-block]", { hasText: `轮播验收第 ${n} 处` });

/**
 * 从这一刻起记下胶囊计数**出现过**的每一个值（同 `live-page-switch.spec.ts` 的 `record`）：被拽到第 4 条、生成完又跳回第 1 处，中间那一下
 * 可能只停一两帧，按终态断看不见。
 */
async function record(page: Page) {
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

/** 发话，放前三条过来：轮播一条条跟到第 3 条（自动跳过两次），写着「轮播中」。模型停在第 4 条之前。 */
async function followToThird(page: Page, world: World) {
  const count = page.locator("[data-live-count]");
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("请把第三章这四处改一改");
  await page.getByRole("button", { name: "发送" }).click();
  await world.waitForStep!(2);
  await expect(count).toHaveText("1/1", { timeout: 15_000 });
  world.releaseStep!(2);
  await world.waitForStep!(3);
  await expect(count).toHaveText("2/2", { timeout: SWITCH_MS });
  world.releaseStep!(3);
  await world.waitForStep!(4);
  await expect(count).toHaveText("3/3", { timeout: SWITCH_MS });
  await expect(page.locator("[data-live-carousel]")).toHaveText("轮播中");
  await expect.poll(() => previewAfter(page)).toContain(NEW_TEXT[2]);
}

/**
 * 动手之后：放第 4 条过来，它排进队列（总数 4）但不亮、不把主界面拽走；再放收尾那句，生成完光标不跳回第一条待处理的。`stay` 是动手之后胶囊
 * 该一直停着的那个计数（总数换成 4），`showing` 是主界面该一直画着的那一处（`null` = 没有光标，不画）。
 */
async function restStays(page: Page, world: World, stay: (total: number) => string, showing: number | null) {
  const count = page.locator("[data-live-count]");
  const carousel = page.locator("[data-live-carousel]");
  await record(page);

  world.releaseStep!(4);
  await world.waitForStep!(5);
  await expect(count).toHaveText(stay(4), { timeout: 15_000 });
  await expect(carousel).toHaveCount(0);
  const after = await previewAfter(page);
  expect(after).not.toContain(NEW_TEXT[3]);
  if (showing !== null) expect(after).toContain(NEW_TEXT[showing - 1]);

  world.releaseStep!(5);
  await expect(page.getByText("四处都提好了。")).toBeVisible({ timeout: 15_000 });
  // 生成完那一下要等这一轮流过来的都读到才送（`session.tsx` 的 `roundArrivalsRef`）：等面板那一趟读落定再断。
  await page.waitForLoadState("networkidle");
  await expect(count).toHaveText(stay(4));
  await expect(carousel).toHaveCount(0);
  if (showing !== null) await expect.poll(() => previewAfter(page)).toContain(NEW_TEXT[showing - 1]);
  // 一路上没被拽到第 4 条、生成完也没跳回第 1 处：胶囊计数只换过总数。
  expect(await counts(page)).toEqual([stay(3), stay(4)]);
}

test("点另一张卡的卡身：「轮播中」当场收掉；第 4 条流过来不亮、主界面还停在点的那一条；生成完不跳回第 1 处", async ({ page, world }) => {
  try {
    await followToThird(page, world);
    await card(page, 2).locator("[data-card-title]").click();
    await expect(page.locator("[data-live-count]")).toHaveText("2/3");
    await expect.poll(() => previewAfter(page)).toContain(NEW_TEXT[1]);
    // 还在生成（模型停在第 4 条之前）：「轮播中」已经收了——作者接手了本轮。
    await expect(page.locator("[data-live-carousel]")).toHaveCount(0);
    await restStays(page, world, (total) => `2/${total}`, 2);
  } finally {
    for (const step of [2, 3, 4, 5]) world.releaseStep!(step);
  }
});

test("卡上「放弃」另一张卡：「轮播中」当场收掉；第 4 条流过来不亮、主界面还停在原来那一条；生成完不跳回第一条待处理的", async ({ page, world }) => {
  try {
    await followToThird(page, world);
    const first = card(page, 1);
    await first.getByRole("button", { name: "放弃", exact: true }).click();
    await expect(first.locator("[data-settled-tag]")).toHaveText("已拒绝", { timeout: 15_000 });
    // 放弃的不是光标那一条：光标照旧停在第 3 处（光标那一条还待处理，`landAfterDecision` 不往下跳）。
    await expect(page.locator("[data-live-count]")).toHaveText("3/3");
    await expect(page.locator("[data-live-carousel]")).toHaveCount(0);
    // 第一条待处理的现在是第 2 处：生成完要是跳回去，就跳到 2/4。
    await restStays(page, world, (total) => `3/${total}`, 3);
  } finally {
    for (const step of [2, 3, 4, 5]) world.releaseStep!(step);
  }
});

test("再点亮着的那张熄掉：「轮播中」当场收掉；第 4 条流过来不亮；生成完不跳回第 1 处", async ({ page, world }) => {
  try {
    await followToThird(page, world);
    const third = card(page, 3).locator("[data-card-title]");
    await expect(third).toHaveAttribute("aria-pressed", "true");
    await third.click();
    await expect(third).toHaveAttribute("aria-pressed", "false");
    // 没有光标了：胶囊只报总数。
    await expect(page.locator("[data-live-count]")).toHaveText("共 3 处");
    await expect(page.locator("[data-live-carousel]")).toHaveCount(0);
    await restStays(page, world, (total) => `共 ${total} 处`, null);
  } finally {
    for (const step of [2, 3, 4, 5]) world.releaseStep!(step);
  }
});
