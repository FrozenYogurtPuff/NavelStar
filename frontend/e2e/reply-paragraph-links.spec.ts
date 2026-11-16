import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 回复里的「第N章第a—b段」点一下跳到正文那几段（作者 10-21 转来的使用意见第 7 条，单子 order-fe-reply-paragraph-links）。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`），不拦网络（README 第 1 条）。回复是本机的假服务商说的（`lib/fakeChatProvider.ts` 的 `say`）：作者
 * 照常发一句，uvicorn 照常问模型、存下这一轮，协作栏照常画——画出来的就是作者会看到的那一条。样例书两卷：卷一 c1–c6，卷二 c7、c8，所以全书第 7 章
 * 就是卷二的第 1 章。第 2 章先写长（40 段，一个换行一段），第 7 章写三段：第 3 段要滚得到视口上部才量得出「落在上部」。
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
test.use({ viewport: { width: 1440, height: 800 } });

const CHAPTER2 = Array.from({ length: 40 }, (_, at) => `第二章第 ${at + 1} 句：沈砚翻到名册那一页，灯芯又短了一截，窗外的雨声没停过。`);
const CHAPTER7 = ["卷二开头：北衙的旧档重新打开。", "沈砚把那一册搬回案上。", "灯下的字迹比记忆里淡。"];
const REPLY = "改稿意见：第2章第3—4段节奏太快；第2章第99段那一处可以删；第7章第1段开头可以更紧。";

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const link = (page: Page, name: string): Locator => sidebar(page).getByRole("button", { name, exact: true });

/** 一个换行一段：第 `n` 段在正文里从哪儿起、到哪儿止（UTF-16，同浏览器的字符串下标）。 */
function span(lines: readonly string[], from: number, to: number): string {
  const start = lines.slice(0, from - 1).reduce((sum, line) => sum + line.length + 1, 0);
  const end = lines.slice(0, to).reduce((sum, line) => sum + line.length + 1, 0) - 1;
  return `${start}:${end}`;
}

type Flash = { opacity: number; color: string; top: number; height: number; removed: boolean };

/** 记下「闪」那一层每一次出现时的样子（算出来的底色、透明度，离滚动区顶多远）和它有没有撤掉。闪只有一两秒，事后去问会问不到。 */
async function watchFlash(page: Page) {
  await page.evaluate(() => {
    const seen: Flash[] = [];
    (window as unknown as { __flash: Flash[] }).__flash = seen;
    const tracked = new Map<Element, Flash>();
    new MutationObserver(() => {
      for (const node of document.querySelectorAll("[data-paragraph-flash]")) {
        if (tracked.has(node)) continue;
        const block = node.querySelector("[data-paragraph-flash-block]");
        const scroller = document.querySelector<HTMLElement>("[data-paragraph-jump]");
        const blockRect = block?.getBoundingClientRect();
        const scrollRect = scroller?.getBoundingClientRect();
        const one: Flash = {
          opacity: Number(getComputedStyle(node).opacity),
          color: block === null ? "" : getComputedStyle(block).backgroundColor,
          top: blockRect !== undefined && scrollRect !== undefined ? blockRect.top - scrollRect.top : Number.NaN,
          height: scroller?.clientHeight ?? 0,
          removed: false,
        };
        tracked.set(node, one);
        seen.push(one);
      }
      for (const [node, one] of tracked) if (!node.isConnected) one.removed = true;
    }).observe(document.documentElement, { subtree: true, childList: true, attributes: true });
  });
}

const flashes = (page: Page) => page.evaluate(() => (window as unknown as { __flash: Flash[] }).__flash);

/** 写好第 2、7 章，开书、站到第 3 章，发一句，等假服务商那一段画出来（里头三处段号都成了链接）。 */
async function replyWithLinks(page: Page, world: World, provider: FakeChatProvider) {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  await api(world, "PUT", "/chapters/c2/text", { text: CHAPTER2.join("\n") });
  await api(world, "PUT", "/chapters/c7/text", { text: CHAPTER7.join("\n") });
  provider.say(REPLY);
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("帮我看看节奏");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(sidebar(page).getByText("改稿意见：", { exact: false }).first()).toBeVisible({ timeout: 30_000 });
  for (const name of ["第2章第3—4段", "第2章第99段", "第7章第1段"]) await expect(link(page, name)).toBeVisible();
  await watchFlash(page);
}

test("点「第2章第3—4段」：切到第 2 章，第 3 段落在视口上部，第 3—4 段闪过底色（算出来的底色变了又回去）", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  await replyWithLinks(page, world, provider);
  await link(page, "第2章第3—4段").click();

  await expect(editor(page)).toContainText(CHAPTER2[0]);
  const scroller = page.locator("[data-paragraph-jump]");
  await expect(scroller).toHaveAttribute("data-paragraph-jump", span(CHAPTER2, 3, 4));
  await expect.poll(async () => (await flashes(page)).length, { timeout: 5_000 }).toBe(1);
  const [flash] = await flashes(page);
  // 闪的时候：那一层是不透明的那一档、块是淡黄（`#f4dba4`）。
  expect(flash.color).toBe("rgb(244, 219, 164)");
  expect(flash.opacity).toBeGreaterThan(0.5);
  // 第 3 段的头一行在滚动区上部，顶上留一点边距（72px 左右）。
  expect(flash.top).toBeGreaterThan(40);
  expect(flash.top).toBeLessThan(110);
  expect(flash.top).toBeLessThan(flash.height * 0.4);
  // 放完就撤：又回到没有那一层的样子。
  await expect(page.locator("[data-paragraph-flash]")).toHaveCount(0, { timeout: 5_000 });
  expect((await flashes(page))[0].removed).toBe(true);
});

test("点「第2章第99段」（段号超出）：只切到第 2 章、停在开头，不闪", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  await replyWithLinks(page, world, provider);
  await link(page, "第2章第99段").click();

  await expect(editor(page)).toContainText(CHAPTER2[0]);
  const scroller = page.locator("[data-paragraph-jump]");
  await expect(scroller).toHaveAttribute("data-paragraph-jump", "start");
  expect(await scroller.evaluate((node) => node.scrollTop)).toBe(0);
  // 等过一个闪该放完的时长：一次都没闪过。
  await page.waitForTimeout(2_000);
  expect(await flashes(page)).toEqual([]);
});

test("两卷的书：「第7章第1段」是卷二的第 1 章（章号全书连着数，不按卷重数）", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  const work = (await api(world, "GET", "/work")) as { chapters: { id: string; volumeId: string | null; position: number }[] };
  // 样例书：c7 在卷二、卷里排第一。
  expect(work.chapters.find((one) => one.id === "c7")).toMatchObject({ volumeId: "v2", position: 0 });
  await replyWithLinks(page, world, provider);
  await link(page, "第7章第1段").click();

  await expect(editor(page)).toContainText(CHAPTER7[0]);
  await expect(page.locator("[data-paragraph-jump]")).toHaveAttribute("data-paragraph-jump", span(CHAPTER7, 1, 1));
  await expect.poll(async () => (await flashes(page)).length, { timeout: 5_000 }).toBe(1);
  expect((await flashes(page))[0].color).toBe("rgb(244, 219, 164)");
});

/*
  点一下「协作」那个标签（焦点到协作那一组）再点同一章的段落链接：正文照样跳（TABS-1-FIX5，CONTROL 11-16）。跟着会话的那一页按 `listOwner` 认（`TabsWorkbench` 的
  `TabBody`）——~~按「刚操作的那一组」认~~：协作那一组有焦点时正文那一页成了「另一组」，一次性的跳转（`manuscriptJump`）不给它，正文不动。跳到**同一章**才问得出：
  换章那一下「会话 → 标签」切到那一章的标签、焦点跟过去，上面三条照样过。
*/
const CHAPTER3 = Array.from({ length: 40 }, (_, at) => `第三章第 ${at + 1} 句：青绫纸的封口边上起了一道毛，沈砚把信翻过来又翻回去。`);

test("先点「协作」那个标签（焦点在协作那一组），再点同一章的「第3章第20—21段」：正文照样跳到那几段", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  await api(world, "PUT", "/chapters/c3/text", { text: CHAPTER3.join("\n") });
  provider.say("改稿意见：第3章第20—21段太拖了。");
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(editor(page)).toContainText(CHAPTER3[0]);
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("帮我看看节奏");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(link(page, "第3章第20—21段")).toBeVisible({ timeout: 30_000 });

  // 焦点到协作那一组：点它当前那个标签（同作者点一下）。~~第一个协作标签~~：第二期在主页上发一句，主页就地变成那条对话、左边原位补一个新主页（`homeBecame`），第一个是那个新主页，点了就切走了。
  const collabTab = page.locator('[role="tab"][data-tab-kind="collab"][aria-selected="true"]');
  await collabTab.click();
  const collabGroup = page.locator("[data-tab-group]").filter({ has: collabTab });
  await expect(collabGroup).toHaveAttribute("data-tab-focused", "");

  await link(page, "第3章第20—21段").click();
  await expect(page.locator("[data-paragraph-jump]")).toHaveAttribute("data-paragraph-jump", span(CHAPTER3, 20, 21), { timeout: 10_000 });
});
