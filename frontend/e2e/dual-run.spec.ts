import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/*
  不同对话可以同时回答；live 跟着看得见 / 聚焦的那条对话走（作者 11-16，exp EXP-BATCH37，单子 order-dual-run 的 fe 那一节，推翻第二期 2a「同一时间只有一条对话在跑」）。

  作者原话：「同一时间只有一条对话在回答：不可以。现在在打开的标签是哪条记录，就跟随哪条的live。如果两个都是协作页面，就看现在聚焦的是哪个，就跟随哪个。如果没有开相关页面，
  则不跟随。」

  1. A 正在回答时切到 B 发一句：B 马上开始回答、A 照常答完、各在各的对话里——假服务商回话先吐「收到（model-a）」再停在闸上（`hold`），放闸才说完「。」；两条都按真后端读回来核
     （各自那一轮问的、答的），A 那一次请求没被掐断（服务商那头没见到提前断开，`seen.closed`）。
  2. live 跟哪一条（输入框上面那一条只在 live 那一份协作格里画、它的数是那一条的；正文上的预览是那一条的）：
     - 只有一个对话标签看得见：跟它；
     - 两组当前都是对话标签：跟聚焦的那一组，点另一组就换过去（左右各核一次）；
     - 一个看得见的对话标签都没有：不跟任何一条——正文上没有预览、没有提议标记（`[data-diff]` 一个都没有），那一条也不画。

  真浏览器、真后端，不拦网络。截图在 `.tmp/fe-dual-run/`：两组都是对话聚焦在左；同一画面聚焦在右；A 正在回答时切到 B。
*/

const MODELS = ["model-a"];
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-dual-run");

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

const group = (page: Page, side: "left" | "right"): Locator => page.locator(`[data-tab-group="${side}"]`);
const barIn = (page: Page, side: "left" | "right"): Locator => group(page, side).locator("[data-proposal-bar]");

/**
 * 点一组里的那条对话，让它成为刚操作的那一组：点在对话里作者那句话上（两条对话第一轮都是「第 1 轮：请改这几处」，点上去什么都不做）。~~`[data-collab-view="live"]` 的 (20, 20)~~——
 * 那一点正好是抬头上的「‹ 列表」，一点那一组退回协作主页，「点右组 / 点左组」根本没测到（exp EXP-BATCH40 量的，order-tabs2-fixups ①）。
 * 点完先核那一组还是那条对话：当前标签没换、没有主页那几行（`[data-thread-row]`）。
 */
async function clickIntoThread(page: Page, side: "left" | "right"): Promise<void> {
  // 认标签栏里那一个（对话里每一轮还有「回复 / 过程」那两个 tab，在这一组里按 role 找会找到两个）。
  const selected = page.locator(`[data-tab-bar="${side}"] [role="tab"][aria-selected="true"]`);
  const before = await selected.getAttribute("data-tab-id");
  expect(before).not.toBeNull();
  await expect(group(page, side).locator("[data-thread-row]").filter({ visible: true })).toHaveCount(0);
  await group(page, side).locator('[data-collab-view="live"] article[data-round-index]').first().getByText("第 1 轮：请改这几处", { exact: true }).click();
  await expect(selected).toHaveAttribute("data-tab-id", before!);
  await expect(selected).toHaveAttribute("aria-label", "第 1 轮：请改这几处");
  await expect(group(page, side).locator("[data-thread-row]").filter({ visible: true })).toHaveCount(0);
}
const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
/** 预览时正文那一块（换成「正文预览」，改动标记画在这里面，~~在「章节正文」那个框里~~）。 */
const preview = (page: Page): Locator => page.getByLabel("正文预览");

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

async function useFakeModel(world: World, provider: FakeChatProvider) {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
}

type Listed = { threadId: string; firstMessage: string | null };
type Stored = { rounds: { userMessage: string; assistantText: string | null }[] };
/** 后端那一条对话（按第一句找）：每一轮问的、答的。 */
async function storedRounds(world: World, first: string): Promise<{ question: string; answer: string | null }[]> {
  const listed = (await api(world, "GET", "/agent/threads")) as Listed[];
  const found = listed.find((one) => one.firstMessage === first);
  if (found === undefined) return [];
  const stored = (await api(world, "GET", `/agent/threads/${encodeURIComponent(found.threadId)}`)) as Stored;
  return stored.rounds.map((round) => ({ question: round.userMessage, answer: round.assistantText }));
}

async function shoot(page: Page, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

async function openChapter3(page: Page): Promise<void> {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "对这一章说点什么" })).toBeVisible();
}

const A_TEXT = "A：开头那两段是不是太慢了？";
const B_TEXT = "B：北衙三年前是什么样子？";

test("A 正在回答时切到 B 发一句：B 马上开始回答、A 照常答完、各在各的对话里（两条都按真后端读回来核）", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  await useFakeModel(world, provider);
  const aborted: string[] = [];
  page.on("requestfailed", (request) => {
    if (request.url().includes("/agent/chat")) aborted.push(request.failure()?.errorText ?? "");
  });
  await openChapter3(page);
  provider.hold();

  // —— A：在协作主页上发一句，开在新标签里；回话吐了头一句、停在闸上（还在答）——
  const box = page.getByRole("textbox", { name: "对这一章说点什么" });
  await box.fill(A_TEXT);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const tabA = page.getByRole("tab", { name: A_TEXT, exact: true });
  await expect(tabA).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await expect(sidebar.getByText("收到（model-a）", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "停止回复" })).toBeVisible();

  // —— 切到 B（「＋ 新对话」开一个新标签）发一句：B 马上开始答，A 还停在闸上 ——
  await sidebar.getByRole("button", { name: /新对话/ }).filter({ visible: true }).first().click();
  await expect(page.getByRole("tab", { name: "新对话", exact: true })).toHaveAttribute("aria-selected", "true");
  // ~~一页说明「另一条对话正在回答」、输入框藏起来~~：B 是完整的对话页，框照常在。
  await expect(page.locator("[data-collab-waiting]")).toHaveCount(0);
  await box.fill(B_TEXT);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.getByRole("tab", { name: B_TEXT, exact: true })).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
  await expect(sidebar.getByText("收到（model-a）", { exact: true })).toBeVisible({ timeout: 30_000 });
  // 问的那一句在对话里（抬头上也写着第一句，那一处另算）。
  await expect(sidebar.getByTestId("collab-thread").getByText(B_TEXT)).toBeVisible();
  await expect(sidebar.getByText(A_TEXT)).toHaveCount(0);
  // 服务商那头：两次对话请求都到了（先 A 后 B），A 那一次没被掐断。
  const chats = () => provider.seen.filter((one) => one.tools.length > 0);
  // 最后那条用户消息前面带着系统附上的开场上下文（盘点、清单），作者那一句在末尾：按「含着哪一句」认。
  const asked = () => chats().map((one) => [A_TEXT, B_TEXT].find((text) => one.userText.includes(text)) ?? "（都不是）");
  await expect.poll(asked).toEqual([A_TEXT, B_TEXT]);
  // ~~服务商记下的 `closed`~~：Node 读完请求体就报 close，压在闸上又照常说完的那一次也记成 closed，说明不了什么（同 collab-running U2）。掐没掐断看浏览器那头的请求失败没有、
  // 放闸以后两条各自存下整句（句号是放闸以后才吐的那一块）。
  expect(aborted).toEqual([]);
  await shoot(page, "3-A正在回答时切到B.png");

  // —— 放闸：A、B 各自答完，各在各的对话里 ——
  provider.release();
  await expect.poll(() => storedRounds(world, A_TEXT), { timeout: 30_000 }).toEqual([{ question: A_TEXT, answer: "收到（model-a）。" }]);
  await expect.poll(() => storedRounds(world, B_TEXT), { timeout: 30_000 }).toEqual([{ question: B_TEXT, answer: "收到（model-a）。" }]);
  expect(aborted).toEqual([]);
  await expect(sidebar.getByText("收到（model-a）。", { exact: true })).toBeVisible();
  /*
    切回 A：这一组三个标签（协作主页、A、B），缺省 400 宽画得下两个，A 这时挪进了「⌄ 1」（作者 11-22 起放不下的不画、不横着滚，单子 order-tab-overflow）——从「⌄」切过去，
    切过去以后它画回栏里。~~直接点栏里的 A~~。
  */
  const tabsOfB = page.locator("[data-tab-group]").filter({ has: page.getByRole("tab", { name: B_TEXT, exact: true }) });
  await expect(tabA).toHaveCount(0);
  await tabsOfB.locator("[data-tab-list]").click();
  await page.getByRole("menu", { name: "这一栏全部标签" }).getByRole("menuitem").filter({ hasText: A_TEXT }).click();
  await expect(tabA).toHaveAttribute("aria-selected", "true");
  await expect(sidebar.getByTestId("collab-thread").getByText(A_TEXT)).toBeVisible();
  await expect(sidebar.getByText("收到（model-a）。", { exact: true })).toBeVisible();
  await expect(sidebar.getByText(B_TEXT)).toHaveCount(0);
});

test("live 跟哪一条：只一个对话标签看得见跟它；两组都是对话跟聚焦的那一组（点左点右各核一次）；一个都看不见时正文上没有预览、没有提议标记", async ({ page, world }) => {
  test.setTimeout(150_000);
  const [[aItem]] = await proposeTextRounds(world, { threadId: "e2e-dual-a", chapterId: "c3", rounds: [[{ exact: "被潮气浸透一角", text: "被雨气浸透了半边" }]] });
  await proposeTextRounds(world, {
    threadId: "e2e-dual-b",
    chapterId: "c3",
    rounds: [[{ exact: "浆色也对不上", text: "浆色怎么也仿不出来" }, { exact: "南市方向有火光", text: "南边坊里有火光" }]],
  });
  expect(aItem).toBeTruthy();
  await openChapter3(page);
  // 两条对话第一句都是「第 1 轮：请改这几处」：主页上按那一行记着的对话 id 认。
  const rowOf = (side: "left" | "right", threadId: string) => group(page, side).locator(`[data-thread-row="${threadId}"] > button`).first();

  // —— 1. 只一个对话标签看得见（左组正文、右组对话 A）：跟 A ——
  const rightRows = group(page, "right").getByRole("button", { name: /第 1 轮：请改这几处/ });
  await expect(rightRows).toHaveCount(2, { timeout: 30_000 });
  await rowOf("right", "e2e-dual-a").click();
  await expect(barIn(page, "right").locator("[data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 30_000 });
  await barIn(page, "right").getByRole("button", { name: "进入审阅提议" }).click();
  await expect(preview(page).locator("[data-diff]").first()).toBeVisible({ timeout: 15_000 });
  // 新的那几个字画成「新增」（逐字对比，新旧交错着排，整句不连在一起，~~`toContainText` 整句~~）。
  await expect(preview(page).locator('[data-diff="added"]').first()).toBeVisible();

  // —— 2. 两组都是对话：左组开一个协作主页、点 B → 左组 B（聚焦）、右组 A ——
  // 让左组成为刚操作的那一组：点它当前那个标签（预览时正文换成了「正文预览」，不点在改动标记上），再用左组 [+]「协作」开一个主页。~~图标栏「协作」开在那一组~~：
  // 作者 11-21 起点图标栏按钮、协作开着（右组那一条）就切过去不新开（单子 order-copies-active「补」）。
  await group(page, "left").getByRole("tab", { name: /青绫纸/ }).click();
  await page.locator('[data-tab-new="left"]').click();
  await page.locator('[data-tab-new-menu="left"]').getByRole("menuitem", { name: "协作", exact: true }).click();
  await expect(group(page, "left").getByRole("button", { name: /第 1 轮：请改这几处/ })).toHaveCount(2, { timeout: 30_000 });
  await rowOf("left", "e2e-dual-b").click();
  await expect(page.locator('[data-tab-group="left"][data-tab-focused]')).toHaveCount(1);
  // 聚焦在左：那一条在左组（B：两条待处理），右组没有那一条。
  await expect(barIn(page, "left").locator("[data-proposal-pending]")).toHaveText("2 条待处理", { timeout: 30_000 });
  await expect(barIn(page, "right")).toHaveCount(0);
  // 两边都是完整的对话页：各有输入框。
  await expect(group(page, "left").locator("[data-collab-dock]")).toBeVisible();
  await expect(group(page, "right").locator("[data-collab-dock]")).toBeVisible();
  await shoot(page, "1-两组都是对话-聚焦在左.png");

  // 点右组：live 换到 A（右组那一条、一条待处理），左组没有那一条。点在对话里作者那句话上（`clickIntoThread`）、点完先核那一组还是那条对话。
  await clickIntoThread(page, "right");
  await expect(page.locator('[data-tab-group="right"][data-tab-focused]')).toHaveCount(1);
  await expect(barIn(page, "right").locator("[data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 15_000 });
  await expect(barIn(page, "left")).toHaveCount(0);
  await shoot(page, "2-两组都是对话-聚焦在右.png");
  // 再点回左组：又换回 B。
  await clickIntoThread(page, "left");
  await expect(page.locator('[data-tab-group="left"][data-tab-focused]')).toHaveCount(1);
  await expect(barIn(page, "left").locator("[data-proposal-pending]")).toHaveText("2 条待处理", { timeout: 15_000 });
  await expect(barIn(page, "right")).toHaveCount(0);
  await shoot(page, "2b-两组都是对话-点回左.png");

  // —— 3. 一个对话标签都看不见：左组切回正文、进 A 的预览，再把右组收起 → 正文上没有预览、没有提议标记 ——
  await group(page, "left").getByRole("tab", { name: /青绫纸/ }).click();
  await expect(editor(page)).toBeVisible();
  await expect(barIn(page, "right").locator("[data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 15_000 });
  await barIn(page, "right").getByRole("button", { name: "进入审阅提议" }).click();
  await expect(preview(page).locator("[data-diff]").first()).toBeVisible({ timeout: 15_000 });
  await page.locator('[data-tab-minimize="right"]').click();
  await expect(preview(page)).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator("[data-diff]")).toHaveCount(0);
  // 提议标记（改动、影子、页边卡，同 `card-jump-history.spec.ts` 那一组）：左组那一页上一个都没有。
  await expect(group(page, "left").locator("[data-diff], [data-live-ghost], [data-live-mark], [data-proposed-card]")).toHaveCount(0);
  await expect(editor(page)).toBeVisible();
  await expect(editor(page)).not.toContainText("被雨气浸透了半边");
  await expect(page.locator("[data-proposal-bar]")).toHaveCount(0);
});

/*
  回到协作主页就收掉（作者 11-16「回到主页就收掉」，order-tabs2-fixups ②A）：协作主页不是哪一条对话——对话里进了审阅，点「‹ 列表」回主页：主页上没有提议条、没有弹出栏，正文上没有
  改动标记，也没有「正在审阅提议」；再点回那条对话：提议条回来、不在审阅中。截图：回到主页以后的样子。
*/
test("回到协作主页就收掉 live：对话里进了审阅，点「‹ 列表」——主页上没有提议条、弹出栏，正文上没有改动标记、没有「正在审阅提议」；点回那条对话，提议条回来、不在审阅中", async ({ page, world }) => {
  test.setTimeout(150_000);
  await proposeTextRounds(world, { threadId: "e2e-dual-a", chapterId: "c3", rounds: [[{ exact: "被潮气浸透一角", text: "被雨气浸透了半边" }]] });
  await openChapter3(page);
  const right = group(page, "right");
  await right.locator('[data-thread-row="e2e-dual-a"] > button').first().click();
  await expect(barIn(page, "right").locator("[data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 30_000 });
  await barIn(page, "right").getByRole("button", { name: "进入审阅提议" }).click();
  await expect(preview(page).locator("[data-diff]").first()).toBeVisible({ timeout: 15_000 });
  await expect(right.getByText("正在审阅提议", { exact: true })).toBeVisible();

  await right.getByRole("button", { name: "列表", exact: true }).click();
  await expect(right.locator('[data-thread-row="e2e-dual-a"]')).toBeVisible();
  await expect(page.locator("[data-proposal-bar]")).toHaveCount(0);
  await expect(page.locator("[data-proposal-popup]")).toHaveCount(0);
  await expect(preview(page)).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator("[data-diff]")).toHaveCount(0);
  await expect(page.getByText("正在审阅提议")).toHaveCount(0);
  await expect(editor(page)).toBeVisible();
  await expect(editor(page)).not.toContainText("被雨气浸透了半边");
  await shoot(page, "5-回到主页以后.png");

  // 点回那条对话：提议条回来，不在审阅中（同换跟随对象时退出预览那一个规矩）。
  await right.locator('[data-thread-row="e2e-dual-a"] > button').first().click();
  await expect(barIn(page, "right").locator("[data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 15_000 });
  await expect(barIn(page, "right").locator("[data-proposal-previewing]")).toHaveCount(0);
  await expect(barIn(page, "right").getByRole("button", { name: "进入审阅提议" })).toBeVisible();
  await expect(preview(page)).toHaveCount(0);
});

/*
  一组是协作主页、另一组是对话：跟那条对话，不管聚焦在哪一组（order-tabs2-fixups ②A，同 order-dual-run「看得见的对话标签只有一个：live 跟这一条」）。左组新开一个协作主页并聚焦、
  右组开着对话 A：提议条在右组（~~两边都没有~~，exp EXP-BATCH40 核到的现状）。
*/
test("一组是协作主页（聚焦）、另一组是对话：提议条在对话那一组", async ({ page, world }) => {
  test.setTimeout(150_000);
  await proposeTextRounds(world, { threadId: "e2e-dual-a", chapterId: "c3", rounds: [[{ exact: "被潮气浸透一角", text: "被雨气浸透了半边" }]] });
  await openChapter3(page);
  await group(page, "right").locator('[data-thread-row="e2e-dual-a"] > button').first().click();
  await expect(barIn(page, "right").locator("[data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 30_000 });
  // 左组成为刚操作的那一组、在那里开一个协作主页（左组 [+]「协作」；~~图标栏「协作」开在刚操作的那一组~~——作者 11-21 起协作开着就切过去，单子 order-copies-active「补」）。
  await group(page, "left").getByRole("tab", { name: /青绫纸/ }).click();
  await page.locator('[data-tab-new="left"]').click();
  await page.locator('[data-tab-new-menu="left"]').getByRole("menuitem", { name: "协作", exact: true }).click();
  const leftHome = group(page, "left").locator('[data-thread-row="e2e-dual-a"]');
  await expect(leftHome).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-tab-group="left"][data-tab-focused]')).toHaveCount(1);
  await expect(group(page, "left").getByRole("tab", { name: "协作", exact: true })).toHaveAttribute("aria-selected", "true");
  // 跟右组那条对话：提议条在右组，左组主页上没有。
  await expect(barIn(page, "right").locator("[data-proposal-pending]")).toHaveText("1 条待处理", { timeout: 15_000 });
  await expect(barIn(page, "left")).toHaveCount(0);
  await shoot(page, "6-左组主页聚焦-跟右组对话.png");
});

/*
  关掉一个正在回答的对话标签（作者 11-16 定（丙）：「标签关掉，这条对话在后台接着答完，答完的内容在协作主页那条对话里看得到」）：那一份协作格不卸、那一次请求不断
  （一轮普通回答的停止后端认的就是回包断开，be 11-16），主页那一条写「正在回答」，答完变回平常样子；从主页点开它看到完整的内容，后端那一轮存全；live 不跟它（看不见了）。
*/
async function closeWhileAnswering(page: Page, world: World, provider: FakeChatProvider, aborted: string[]) {
  await useFakeModel(world, provider);
  page.on("requestfailed", (request) => {
    if (request.url().includes("/agent/chat")) aborted.push(request.failure()?.errorText ?? "");
  });
  await openChapter3(page);
  provider.hold();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(A_TEXT);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const tabA = page.getByRole("tab", { name: A_TEXT, exact: true });
  await expect(tabA).toHaveAttribute("aria-selected", "true", { timeout: 30_000 });
  const sidebar = page.getByRole("complementary", { name: "统一侧边栏" });
  await expect(sidebar.getByText("收到（model-a）", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "停止回复" })).toBeVisible();
  // 关掉它（标签上那颗 ×）：右组落到旁边那个主页（主页上发的那一句，主页就地变成了这一条、左边补了一个新主页）。
  await page.getByRole("button", { name: `关闭「${A_TEXT}」`, exact: true }).click();
  await expect(tabA).toHaveCount(0);
  const row = sidebar.locator("[data-thread-row]").filter({ hasText: A_TEXT });
  // 主页那一条写「正在回答」（还没进库：补上的那一行）。
  // 那一格是转圈 + 「正在回答」（转圈那一颗自带一个给读屏念的「…」，按「含着」认）。
  await expect(row.locator("[data-thread-answering]")).toContainText("正在回答", { timeout: 15_000 });
  // 看不见了，live 不跟它：正文上没有它的预览、提议标记，那一条（输入框上面那一条）不在。
  await expect(page.getByLabel("正文预览")).toHaveCount(0);
  expect(aborted).toEqual([]);
  return { sidebar, row };
}

test("关掉一个正在回答的对话标签：那一条在后台接着答完——主页那一条写「正在回答」、答完变回平常样子；点开内容完整、后端那一轮存全（作者 11-16 定（丙））", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(150_000);
  const aborted: string[] = [];
  const { sidebar, row } = await closeWhileAnswering(page, world, provider, aborted);
  await shoot(page, "4-关掉以后主页那一条正在回答.png");

  // —— 放闸：在后台答完，后端那一轮存全；主页那一条变回平常样子（重读了目录：照服务端那一份画） ——
  provider.release();
  await expect.poll(() => storedRounds(world, A_TEXT), { timeout: 30_000 }).toEqual([{ question: A_TEXT, answer: "收到（model-a）。" }]);
  await expect(row.locator("[data-thread-answering]")).toHaveCount(0, { timeout: 15_000 });
  await expect(row).toContainText("1 轮");
  expect(aborted).toEqual([]);

  // —— 点开：内容完整 ——
  await row.locator("> button").first().click();
  await expect(page.getByRole("tab", { name: A_TEXT, exact: true })).toHaveAttribute("aria-selected", "true", { timeout: 15_000 });
  await expect(sidebar.getByTestId("collab-thread").getByText(A_TEXT)).toBeVisible();
  await expect(sidebar.getByText("收到（model-a）。", { exact: true })).toBeVisible();
});

test("关掉一个正在回答的对话标签、还在答时从主页点开它：接着看到正在吐的字（接回在后台答的那一份，不是库里还没有这一轮的那一份），答完内容完整", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(150_000);
  const aborted: string[] = [];
  const { sidebar, row } = await closeWhileAnswering(page, world, provider, aborted);

  // 还在答：点开它 → 还是正在答的那一轮（吐了一半的字、「停止回复」都在）。
  await row.locator("> button").first().click();
  await expect(page.getByRole("tab", { name: A_TEXT, exact: true })).toHaveAttribute("aria-selected", "true", { timeout: 15_000 });
  await expect(sidebar.getByText("收到（model-a）", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "停止回复" })).toBeVisible();

  provider.release();
  await expect(sidebar.getByText("收到（model-a）。", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => storedRounds(world, A_TEXT), { timeout: 30_000 }).toEqual([{ question: A_TEXT, answer: "收到（model-a）。" }]);
  expect(aborted).toEqual([]);
});
