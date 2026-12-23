import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * SENDTOP（作者 11-22「现在在协作对话栏输入内容回车后页面总是跳到开始，不符合逻辑」→ 补「协作栏自己滚回对话最上面，看不见刚发的那句和回答」）。
 * SENDJUMP 九种复现里没有「回顶」，记下的是 A′：作者往上翻看过前面、再回车发一句，协作栏**停在原地**，刚发的那句和回答长在视线下面——CONTROL 判断作者
 * 遇到的就是这个（`worker-out/send-jump/report.md`）。
 *
 * 口径（作者 11-23「我改主意了。应该在最下面一条的顶端，不跟随」，单子 order-send-follow 末尾「作者改主意」）：作者发出一句 → 协作栏停在**最新那一轮的顶端**，
 * 那一轮顶端放到可视区顶端下方 10px；那一轮还没一屏高就停在最底下、不垫空白；回答长到够得着了停在那儿，**不再跟着往下滚**。
 * ~~到最底下、一直跟着回答长~~（SENDFOLLOW f1e5952，作者先选了又推翻，没合；那一版的 e2e 是 `send-follow.spec.ts`，跟着拆了）。
 *
 * 真浏览器、产品原样的后端，假模型（`lib/fakeChatProvider.ts`）：前几轮一整段长回答把对话撑到会滚；发的那一轮先吐「收到（…）」，再一个字一个字地吐
 * （`trickle`），协作栏窄，二十来个字折一行，回答一直在长高、几秒以后长过一屏。量的是协作那一片（`[data-collab-scroll="live"]`）和新那一轮的卡。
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

/** 协作那一片此刻多高、滚到哪、离底还差多少；最后一轮的卡顶离可视区顶多远（`offset`）。 */
async function measure(page: Page): Promise<{ height: number; top: number; gap: number; offset: number }> {
  return pane(page).evaluate((el) => {
    const cards = el.querySelectorAll<HTMLElement>("article[data-round-index]");
    const last = cards[cards.length - 1];
    return {
      height: el.scrollHeight,
      top: el.scrollTop,
      gap: el.scrollHeight - el.clientHeight - el.scrollTop,
      offset: last === undefined ? Number.NaN : last.getBoundingClientRect().top - el.getBoundingClientRect().top,
    };
  });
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

test("说过几轮、往上翻过再回车：新那一轮还没一屏高停在最底下，长过一屏停在它顶端下方 10px，之后回答再长也不跟着滚", async ({ page, world, provider }) => {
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

  // 发的这一轮：先吐「收到（model-a）」，再一个字一个字地吐（约 20 秒），几秒以后长过一屏。
  provider.say(null);
  provider.trickle(2000, 10);
  const asked = "第四句：发出去以后要看得见这一句。";
  await composer(page).fill(asked);
  await composer(page).press("Enter");

  // 新那一轮还没一屏高：停在最底下（~~停在原地，那句长在视线下面~~），刚发的那句看得见。
  await expect(rounds(page)).toHaveCount(4, { timeout: 10_000 });
  await expect.poll(async () => (await measure(page)).gap, { timeout: 5_000, intervals: [50] }).toBeLessThanOrEqual(2);
  await expect(rounds(page).nth(3).getByText(asked)).toBeInViewport();
  await expect(answering(page)).toBeVisible();

  // 回答长过一屏：新那一轮的卡顶停在可视区顶端下方 10px。
  await expect
    .poll(async () => Math.abs((await measure(page)).offset - 10), { timeout: 30_000, intervals: [100] })
    .toBeLessThanOrEqual(2);
  await expect(answering(page)).toBeVisible();
  const landed = await measure(page);

  // 回答接着长（再长 300px 以上）：卡顶还在那儿（~~跟着往下滚~~）。
  // 量卡顶离可视区顶多远，~~量 `scrollTop` 变没变~~：上面几轮抬头的「刚刚」过一会儿变成「1 分钟前」，第 1 轮那一行在窄栏里放不下、折成两行
  // （16 → 34px），浏览器的滚动锚定跟着把 `scrollTop` 补 18，屏幕上一个像素没动（CONTROL 12-23，SWITCHPOINT 那一轮门槛跑得慢才撞上：`Received: 18`）。
  await expect.poll(async () => (await measure(page)).height, { timeout: 20_000 }).toBeGreaterThan(landed.height + 300);
  const later = await measure(page);
  expect(Math.abs(later.offset - 10)).toBeLessThanOrEqual(2);
  expect(later.gap).toBeGreaterThan(300);

  // 说完：还停在那儿。
  await expect(answering(page)).toHaveCount(0, { timeout: 60_000 });
  const done = await measure(page);
  expect(Math.abs(done.offset - 10)).toBeLessThanOrEqual(2);
  expect(done.gap).toBeGreaterThan(300);
});
