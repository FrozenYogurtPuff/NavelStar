import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Locator, type Page } from "@playwright/test";
import { disposeAllWorlds, proposeTextRounds, startSampleEchoWorld, startSampleWorld } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 作者 2026-10-11 那一单（fe-reroll-reject）里要真浏览器才答得出的两件事：
 *
 * - **卡上「继续抽卡」不写字直接发**（「改一改」「在此基础上修改」合并成它，「点击时输入可选文本框」）：发出去的是 CONTROL 定的那一句
 *   `换一种写法，重新出一版。`，对话里新那一轮出现这一句、气泡顶上照样是「卡片：<标题>」（真后端、回声模型）。
 * - **胶囊 ✓ 之后协作历史跟着滚到下一张卡**（「livemode胶囊上点击采纳，跳转到下一条的时候，下方协作历史也应该移动到下一条所在的位置」）：
 *   把协作历史滚到最上面、下一张卡不在视野里，按 ✓，**量**那张卡落在滚动容器的可视范围里（不只断「调过定位」）。
 *
 * 截图在仓库根的 `.tmp/fe-reroll-reject/`。不拦网络（README 第 1 条）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-reroll-reject");

test.beforeAll(async () => {
  await mkdir(SHOTS, { recursive: true });
});

test.afterAll(async () => {
  await disposeAllWorlds();
});

test.use({ viewport: { width: 1440, height: 900 } });

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page) => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');
const pane = (page: Page) => sidebar(page).locator('[data-collab-scroll="live"]');
const liveCard = (page: Page) => sidebar(page).getByRole("region", { name: "提议列表" });
const head = (page: Page) => page.getByRole("group", { name: "live mode 导航" });
const count = (page: Page) => head(page).locator("[data-live-count]");
const proposed = (page: Page, itemId: string) => sidebar(page).locator(`[data-proposed-item-id="${itemId}"]`);

/** 到创作页第 3 章、从历史目录进这段对话，等第 1 轮出来。 */
async function openConversation(page: Page) {
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(rounds(page).first()).toBeVisible({ timeout: 30_000 });
}

/**
 * 截一块，上下左右留一点边。鼠标先挪开；过渡冻住（`animations: "disabled"`），要留闪光那一张另外先把动画停在亮着的那一刻
 * （`freezeFlash`），那时不再传 `disabled`（它会把有限的动画直接跳到末尾——光晕就没了）。
 */
async function shoot(page: Page, target: Locator, name: string, options: { pad?: number; keepAnimations?: boolean } = {}) {
  const pad = options.pad ?? 12;
  // 框开出来之后卡变高、底下那截可能在视口外面（截图只截得到视口里的）：先滚进来。
  await target.scrollIntoViewIfNeeded();
  await page.mouse.move(2, 2);
  const box = await target.boundingBox();
  if (box === null) throw new Error(`量不到 ${name}`);
  await page.screenshot({
    path: resolve(SHOTS, name),
    animations: options.keepAnimations === true ? "allow" : "disabled",
    clip: { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + pad * 2, height: box.height + pad * 2 },
  });
}

/** 把页面上正在跑的动画（卡上那一圈闪光）停在开头那一段满亮的地方（光晕 1.2 秒，前 0.36 秒是满的）。 */
async function freezeFlash(page: Page) {
  await page.evaluate(() => {
    for (const animation of document.getAnimations()) {
      animation.pause();
      animation.currentTime = 150;
    }
  });
}

/** 这张卡在协作历史那个滚动容器里看不看得全：卡的上下沿都落在容器可视范围里（差 1px 以内）。 */
/**
 * 卡落在对话那个滚动区看得见的那一截里：量卡头那一截（最多 40px，同 `lib/landing.ts` 量改动开头那一截）。~~整张卡都在里面~~——输入框挪进
 * 协作栏最底下以后（作者 11-14，单子 order-collab-layout-abcf · A），预览中、样书又没配模型（框里多一张停用告示）时，对话那一片只剩一百
 * 多像素，比一张提议卡矮；跟着滚落的是卡头（`revealProposedItem` 把卡顶摆到可视区顶上），整张装不下不等于没跟。
 */
async function inPane(page: Page, card: Locator) {
  const paneBox = await pane(page).boundingBox();
  const cardBox = await card.boundingBox();
  if (paneBox === null || cardBox === null) return { inside: false, paneBox, cardBox };
  const head = Math.min(cardBox.height, 40);
  const inside = cardBox.y >= paneBox.y - 1 && cardBox.y + head <= paneBox.y + paneBox.height + 1;
  return { inside, paneBox, cardBox };
}

test("卡上「继续抽卡」不写字直接发：对话里新那一轮是那一句（换一种写法，重新出一版。），气泡顶上「卡片：第3章 青绫纸」", async ({ page }) => {
  test.setTimeout(120_000);
  const world = await startSampleEchoWorld();
  try {
    const [[itemId]] = await proposeTextRounds(world, {
      threadId: "e2e-reroll-empty",
      chapterId: "c3",
      rounds: [[{ exact: "浆色也对不上", text: "浆色怎么也仿不出来" }]],
    });
    expect(itemId).toBeTruthy();
    await page.goto(world.baseURL);
    await openConversation(page);
    const card = proposed(page, itemId);
    await expect(card.locator("[data-card-title]")).toHaveText("第3章 青绫纸", { timeout: 30_000 });

    // 卡上那一排：应用 / 放弃 / 继续抽卡，~~改一改、在此基础上修改~~。
    const row = card.getByRole("button", { name: "应用", exact: true }).locator("xpath=..");
    await expect(row.getByRole("button")).toHaveText(["应用", "放弃", "继续抽卡"]);
    await shoot(page, card, "1-card-buttons.png");

    await card.getByRole("button", { name: "继续抽卡", exact: true }).click();
    const box = card.getByRole("textbox", { name: "继续抽卡" });
    await expect(box).toBeVisible();
    await expect(box).toHaveAttribute("placeholder", "想让它怎么改？可以不写，直接再抽一版");
    await shoot(page, card, "2-card-reroll-box.png");

    // 不写字，直接按框里那颗「继续抽卡」。
    await card.getByRole("button", { name: "继续抽卡", exact: true }).click();
    await expect(box).toHaveCount(0);
    const sent = rounds(page).nth(1);
    await expect(sent.getByText("收到：换一种写法，重新出一版。", { exact: false })).toBeVisible({ timeout: 30_000 });
    await expect(sent.locator("[data-round-quote]")).toHaveText("卡片：第3章 青绫纸");
    await expect(sent.locator("[data-round-quote]").locator("xpath=..")).toHaveText("卡片：第3章 青绫纸换一种写法，重新出一版。");
    await shoot(page, sent.locator("[data-round-quote]").locator("xpath=../.."), "3-reroll-empty-bubble.png");
  } finally {
    await world.dispose();
  }
});

test("胶囊 ✓ 之后跳到下一条：协作历史从最上面滚到那张卡（量的是卡落在滚动容器的可视范围里），闪一下", async ({ page }) => {
  test.setTimeout(180_000);
  const world = await startSampleWorld();
  try {
    // 第 1 轮一条、中间八轮空话垫高、第 10 轮一条：滚到最上面时第 10 轮那张卡在视野外面。
    const filler = Array.from({ length: 8 }, () => [] as { exact: string; text: string }[]);
    const made = await proposeTextRounds(world, {
      threadId: "e2e-reroll-follow",
      chapterId: "c3",
      rounds: [
        [{ exact: "被潮气浸透一角", text: "被雨气浸透了半边" }],
        ...filler,
        [{ exact: "南市方向有火光", text: "南边坊里有火光" }],
      ],
    });
    const first = made[0]?.[0];
    const last = made[9]?.[0];
    if (first === undefined || last === undefined) throw new Error(`夹具没造齐：${JSON.stringify(made)}`);
    await page.goto(world.baseURL);
    await openConversation(page);
    await expect(rounds(page)).toHaveCount(10);
    await expect(liveCard(page).page().locator("[data-proposal-pending]")).toHaveText("2 条待处理", { timeout: 30_000 });

    await liveCard(page).page().getByRole("button", { name: "进入 live mode" }).click();
    await expect(count(page)).toHaveText("1/2");
    await expect(head(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
    // 胶囊上那一排：✓ ✓✓ ✕ 继续抽卡（重试那个环，~~✎~~）。
    const reroll = head(page).getByRole("button", { name: "继续抽卡", exact: true });
    await expect(reroll.locator('svg[data-icon="reroll"]')).toHaveCount(1);
    await expect(head(page)).not.toContainText("✎");
    await shoot(page, head(page), "4a-head-reroll.png", { pad: 6 });

    // 把协作历史滚到最上面：第 10 轮那张卡不在视野里。
    await pane(page).evaluate((node) => {
      node.scrollTop = 0;
    });
    await expect.poll(async () => (await inPane(page, proposed(page, last))).inside).toBe(false);

    await head(page).getByRole("button", { name: "应用", exact: true }).click();
    // ~~「2/2」~~：第 1 处是第 1 轮的、最近一轮是第 10 轮，采纳之后从队列里拿掉（作者 2026-10-12），只剩第 10 轮那一处。
    await expect(count(page)).toHaveText("1/1", { timeout: 15_000 });
    // 变异「拿掉跟着滚那一句」：卡一直在视野外面，这一句等到超时红。
    await expect.poll(async () => inPane(page, proposed(page, last)), { timeout: 10_000 }).toMatchObject({ inside: true });
    await freezeFlash(page);
    await shoot(page, sidebar(page), "5-after-check-history-on-next-card-flash.png", { pad: 0, keepAnimations: true });

    /*
      已应用的那一处，胶囊上是「撤销」那一颗（往左的钩），和上面「继续抽卡」那一颗（整个环）不是一个样子。~~第 1 处已应用：退回去看~~——
      它已经拿掉了（作者 2026-10-12）；第 10 轮那一处是最近一轮的，应用之后留在原位、光标停在它身上（没有下一条了）。
    */
    await page.evaluate(() => {
      for (const animation of document.getAnimations()) animation.finish();
    });
    await expect(head(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
    await head(page).getByRole("button", { name: "应用", exact: true }).click();
    await expect(count(page)).toHaveText("1/1");
    const undo = head(page).getByRole("button", { name: "撤销", exact: true });
    await expect(undo).toBeVisible({ timeout: 15_000 });
    await expect(undo.locator('svg[data-icon="undo"]')).toHaveCount(1);
    await shoot(page, head(page), "4b-head-undo.png", { pad: 6 });
  } finally {
    await world.dispose();
  }
});
