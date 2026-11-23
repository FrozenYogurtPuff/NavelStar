import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * SENDFOLLOW（作者 11-22「现在在协作对话栏输入内容回车后页面总是跳到开始，不符合逻辑」→ 补「协作栏自己滚回对话最上面，看不见刚发的那句和回答」）。
 * SENDJUMP 九种复现里没有「回顶」，记下的是 A′：作者往上翻看过前面、再回车发一句，协作栏**停在原地**，刚发的那句和回答长在视线下面——CONTROL 判断作者
 * 遇到的就是这个（`worker-out/send-jump/report.md`）。口径同常见聊天软件（单子 order-send-follow）：
 *
 * - 作者发出一句：协作栏当场到最底下、看得见刚发的那句，回答一路往下长时跟着；
 * - 回答长的过程中作者自己往上滚：停住不跟；
 * - 滚回最底下：接着跟。
 *
 * 真浏览器、产品原样的后端，假模型（`lib/fakeChatProvider.ts`）：前几轮一整段长回答把对话撑到会滚；发的那一轮先吐「收到（…）」，再一个字一个字地吐
 * （`trickle`），协作栏窄，二十来个字折一行，回答一直在长高。量的是协作那一片（`[data-collab-scroll="live"]`）离底还差多少。
 */

const MODELS = ["model-a"];

const test = base.extend<{ world: World; provider: FakeChatProvider }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
    try {
      await use(world);
    } finally {
      await world.dispose();
    }
  },
  provider: async ({}, use) => {
    const provider = await startFakeChatProvider(MODELS);
    try {
      await use(provider);
    } finally {
      await provider.close();
    }
  },
  baseURL: async ({ world }, use) => {
    await use(world.baseURL);
  },
});
test.use({ viewport: { width: 1440, height: 900 } });

async function api(world: World, method: string, route: string, body?: unknown): Promise<void> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
}

/** 模型那一档接到假模型上。 */
async function useFakeModel(world: World, provider: FakeChatProvider): Promise<void> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1",
    name: "桩",
    baseUrl: provider.baseUrl,
    keyless: true,
    apiKey: null,
    enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
}

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
const rounds = (page: Page) => sidebar(page).locator('[data-collab-view="live"]:visible article[data-round-index]');
const pane = (page: Page) => sidebar(page).locator('[data-collab-scroll="live"]:visible');
const answering = (page: Page) => page.getByRole("button", { name: "停止回复" });

/** 协作那一片此刻多高、离底还差多少。 */
async function measure(page: Page): Promise<{ height: number; gap: number; top: number }> {
  return pane(page).evaluate((el) => ({
    height: el.scrollHeight,
    gap: el.scrollHeight - el.clientHeight - el.scrollTop,
    top: el.scrollTop,
  }));
}

/** 内容比 `from` 再长出 `grow` 以上的时候，离底不到 2px（跟着贴底）。一次量到就算：字是一块一块到的，到了那一下和贴上去那一下之间量会差一行。 */
async function followsPast(page: Page, from: number, grow: number): Promise<void> {
  await expect
    .poll(
      async () => {
        const now = await measure(page);
        return now.height > from + grow && now.gap <= 2;
      },
      { timeout: 15_000, intervals: [100] },
    )
    .toBe(true);
}

async function wheelOverPane(page: Page, deltaY: number): Promise<void> {
  const box = await pane(page).boundingBox();
  if (box === null) throw new Error("协作那一片量不到");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, deltaY);
}

async function sendAndSettle(page: Page, text: string, count: number): Promise<void> {
  await composer(page).fill(text);
  await composer(page).press("Enter");
  await expect(rounds(page)).toHaveCount(count, { timeout: 30_000 });
  await expect(answering(page)).toHaveCount(0, { timeout: 30_000 });
}

test("说过几轮、往上翻过再回车：协作栏到最底下、看得见刚发的那句，回答长时跟着；长的时候往上滚就不跟，滚回最底下接着跟", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  await useFakeModel(world, provider);
  // 前几轮一整段长回答：对话撑到要滚好几屏。
  provider.say(Array.from({ length: 14 }, (_, at) => `第${at + 1}点：这一段的节奏可以再收一收，沈砚的动机要早一点交代，青绫纸那一处的浆色前后对上。`).join("\n\n"));
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(composer(page)).toBeVisible();
  for (let n = 1; n <= 3; n += 1) await sendAndSettle(page, `第${n}句：把这一段再顺一顺，看看节奏。`, n);

  // 作者往上翻回去看前面（滚轮）。
  await wheelOverPane(page, -1600);
  await expect.poll(async () => (await measure(page)).gap, { timeout: 5_000 }).toBeGreaterThan(800);

  // 发的这一轮：先吐「收到（model-a）」，再一个字一个字地吐（约 20 秒），回答一直在长高。
  provider.say(null);
  provider.trickle(800, 25);
  const asked = "第四句：发出去以后要看得见这一句。";
  await composer(page).fill(asked);
  await composer(page).press("Enter");

  // 当场到最底下，刚发的那句在协作那一片里看得见（~~停在原地，那句长在视线下面~~）。
  await expect.poll(async () => (await measure(page)).gap, { timeout: 5_000, intervals: [50] }).toBeLessThanOrEqual(2);
  await expect(rounds(page)).toHaveCount(4);
  await expect(rounds(page).nth(3).getByText(asked)).toBeInViewport();
  await expect(answering(page)).toBeVisible();

  // 回答长出来：跟着贴底。
  await followsPast(page, (await measure(page)).height, 60);

  // 回答长着，作者往上滚：停住不跟。
  await wheelOverPane(page, -400);
  await expect.poll(async () => (await measure(page)).gap, { timeout: 5_000 }).toBeGreaterThan(200);
  await page.waitForTimeout(300);
  const stopped = await measure(page);
  await expect.poll(async () => (await measure(page)).height, { timeout: 10_000 }).toBeGreaterThan(stopped.height + 60);
  const later = await measure(page);
  expect(Math.abs(later.top - stopped.top)).toBeLessThanOrEqual(1);
  expect(later.gap).toBeGreaterThan(stopped.gap + 40);

  // 滚回最底下：接着跟。
  await wheelOverPane(page, 5000);
  await expect.poll(async () => (await measure(page)).gap, { timeout: 5_000, intervals: [50] }).toBeLessThanOrEqual(2);
  await expect(answering(page)).toBeVisible();
  await followsPast(page, (await measure(page)).height, 60);

  // 说完：停在最底下。
  await expect(answering(page)).toHaveCount(0, { timeout: 60_000 });
  await expect.poll(async () => (await measure(page)).gap, { timeout: 5_000 }).toBeLessThanOrEqual(2);
});
