import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider, type TitlePlan, type TitleSeen } from "./lib/fakeChatProvider";
import { clickRailPage, railItem } from "./lib/nav";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";

/*
  协作对话的名字改成 AI 起的标题（作者 11-18，exp EXP-BATCH41 / 42，单子 order-ai-thread-title 的 fe 那一节 + 末尾两次「补」；后端接口 `worker-out/thread-title-be/iface.md`）。

  作者原话：「协作的当前会话自动使用AI生成和维护标题，每轮之后要求AI重写标题或维持原状……协作的列表前端原来第一轮的部分现在被标题替代，最下面最新一轮仍然保留，但是前面不再带
  第XX轮：的前缀。任务栏标题也改为AI标题。」「标题修改的时候标题栏可以加个高斯模糊，改的时候也是打字效果修改标题」。

  真浏览器、真后端、假服务商（`fake.title(...)`：起标题那一次怎么回；`holdTitle` / `releaseTitle`：让标题晚到）。不拦网络。
  1. 新对话发第一句：标签、对话页抬头先写第一句；标题回来，三处（对话页抬头、标签栏上那个协作标签、另一组开着的协作主页那一条）先糊后一个个打出标题、打完不糊；
     主页那一条第二行写那一句、不带「最新：」（只有 1 轮也写）；刷新以后还是标题、不动；管理页按标题搜得到；调试页那一轮多一段「标题」。
  2. 第二轮 AI 换了标题：对话在右组、主页在左组，三处当场都换（都动）；回「保持」：不动；回坏格式：标题不变、没有弹错；对话挪进浮窗再换一次：浮窗那个标签、主页那一条都换。
  3. 减少动态效果：直接是新标题，不经过模糊。
  4. 动到一半又来一个新标题：最后是后来那个、不糊；动的过程中「‹ 列表」「＋ 新对话」点得了（只糊标题那几个字）。
  5. 老对话（从没起过标题）：第一行是第一轮作者的话；两轮的第二行是最新那一句、不带「最新：」。
  6. 列表比「问标题那一条」先回来、已经带着新标题（那一条在浏览器这一头压住）：三处停在旧标题，等它回来再动。

  「动到一半」那几处拿 Playwright 的时钟停住页面里的定时器（`page.clock.pauseAt`）：动效的每一步是 `setTimeout` 排的，停住了就一直停在那一拍上，量完再放。

  截图在 `.tmp/fe-thread-title/`：主页列表、标签栏、协作对话管理、调试页那一段、对话页抬头。
*/

const MODELS = ["model-a"];
const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-thread-title");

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

type Side = "left" | "right";

const Q1 = "开头那两段是不是太慢了？青绫纸那封信要不要提前";
const Q2 = "第二句：拆信那一下再往后挪一点";
const Q3 = "第三句：保持现在这样就好";
const Q4 = "第四句：结尾那一句再收紧";
const Q5 = "第五句：北衙那一段要不要删";
const TITLE1 = "雨夜来信与青绫纸";
const TITLE2 = "拆信的时机";
const TITLE3 = "北衙旧案重启";
const TITLE4 = "青绫的来历";

const group = (page: Page, side: Side): Locator => page.locator(`[data-tab-group="${side}"]`);
const bar = (page: Page, side: Side): Locator => page.locator(`[data-tab-bar="${side}"]`);
const composerIn = (scope: Locator): Locator => scope.getByRole("textbox", { name: "对这一章说点什么" });
/** 那一组对话页抬头那几个字（看得见的那一份）。 */
const headerIn = (scope: Locator): Locator => scope.locator('[data-collab-view="live"]:not([hidden]) [data-collab-title]');
const headerButton = (scope: Locator, name: string): Locator => scope.locator('[data-collab-view="live"]:not([hidden]) header').getByRole("button", { name, exact: true });
/** 协作主页那一条的第一行 / 第二行。 */
const rowFirst = (scope: Locator, threadId: string): Locator => scope.locator(`[data-thread-row="${threadId}"] [data-thread-first]`);
const rowLatest = (scope: Locator, threadId: string): Locator => scope.locator(`[data-thread-row="${threadId}"] [data-thread-latest]`);
/** 标签栏上那个标签（按 id 认：名字会换）的那几个字。 */
const chipName = (page: Page, tabId: string): Locator => page.locator(`[role="tab"][data-tab-id="${tabId}"] [data-tab-name]`);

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

type Listed = { threadId: string; firstMessage: string | null; lastMessage?: string | null; title?: string | null };
/** 后端那一条对话（按第一句找）。 */
async function listed(world: World, first: string): Promise<Listed | undefined> {
  return ((await api(world, "GET", "/agent/threads")) as Listed[]).find((one) => one.firstMessage === first);
}

async function shoot(target: Page | Locator, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  const page = "page" in target ? target.page() : target;
  await page.mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 开第 3 章（青绫纸）：左组正文、右组协作主页。 */
async function openChapter3(page: Page): Promise<void> {
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(composerIn(group(page, "right"))).toBeVisible();
}

/**
 * 左组也开一个协作主页（点左组当前那个标签让它成为刚操作的那一组，再点左组 [+]「协作」）。~~再点图标栏「协作」~~：作者 11-21 起协作开着（右组那一个）就切过去不新开
 * （单子 order-copies-active「补」）。
 */
async function homeOnLeft(page: Page): Promise<void> {
  await group(page, "left").getByRole("tab", { name: /青绫纸/ }).click();
  await page.locator('[data-tab-new="left"]').click();
  await page.locator('[data-tab-new-menu="left"]').getByRole("menuitem", { name: "协作", exact: true }).click();
  await expect(group(page, "left").getByRole("tab", { name: "协作", exact: true, selected: true })).toBeVisible();
}

/** 在那一块（右组、浮窗）发一句，等这一轮说完：多出一轮、那一轮里有回答、「停止回复」没了。在主页上发第一句时手上还没有对话（0 轮）。 */
async function say(scope: Locator, text: string): Promise<void> {
  const roundsIn = scope.locator('[data-collab-view="live"]:not([hidden]) article[data-round-index]');
  const before = await roundsIn.count();
  await composerIn(scope).fill(text);
  await scope.getByRole("button", { name: "发送", exact: true }).click();
  await expect(roundsIn).toHaveCount(before + 1, { timeout: 30_000 });
  await expect(roundsIn.last().getByText("收到（model-a）。", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(scope.getByRole("button", { name: "停止回复" })).toHaveCount(0, { timeout: 30_000 });
}

/** 起标题那一次照作者这一轮说的话回（连着几轮各回各的）。 */
function titlesBySaid(plans: readonly (readonly [string, TitlePlan])[]): (asked: TitleSeen) => TitlePlan {
  return (asked) => plans.find(([said]) => asked.said.includes(said))?.[1] ?? { keep: true };
}

/*
  页面里记下每一次「换标题的动效」（`TitleText` 的 `data-title-anim` 从无到 blur）是哪一处、换成什么，和打字那一段每一步的字（`data-title-typed` 每变一次记一笔）。
  挂在 init script 上：刷新以后照样记，开页那一下动没动也看得见。
*/
type AnimLog = { starts: { place: string; to: string }[]; typed: { place: string; text: string }[]; ends: { place: string; text: string }[] };
async function recordAnims(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const log = { starts: [] as { place: string; to: string }[], typed: [] as { place: string; text: string }[], ends: [] as { place: string; text: string }[] };
    (window as unknown as { __titleAnims: typeof log }).__titleAnims = log;
    const placeOf = (el: Element): string =>
      el.hasAttribute("data-collab-title")
        ? "header"
        : el.hasAttribute("data-tab-name")
          ? "tab"
          : el.hasAttribute("data-thread-first")
            ? "home"
            : el.hasAttribute("data-manage-title")
              ? "manage"
              : "other";
    new MutationObserver((records) => {
      for (const record of records) {
        const el = record.target as Element;
        /*
          按每一条记录认，不按回调那一刻的值认：动效一开始就被当场落下（同一拍加上又拿掉）时，回调那一刻属性已经没了，~~读当前值是 blur 才算开始~~ 就漏掉了
          （刀 k3 第一遍 @2456f04：减少动态效果那一道只拿掉一半，加上又拿掉，这里没看见）。属性从没有到有 = 开始了一次（开始总是 blur）。
        */
        if (record.attributeName === "data-title-anim") {
          if (record.oldValue === null) log.starts.push({ place: placeOf(el), to: el.querySelector(".sr-only")?.textContent ?? el.textContent ?? "" });
          if (el.getAttribute("data-title-anim") === null && record.oldValue !== null) log.ends.push({ place: placeOf(el), text: el.textContent ?? "" });
        }
        if (record.attributeName === "data-title-typed") {
          const owner = el.closest("[data-title-anim]");
          if (owner !== null) log.typed.push({ place: placeOf(owner), text: el.textContent ?? "" });
        }
      }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-title-anim", "data-title-typed"], attributeOldValue: true });
  });
}
const anims = (page: Page): Promise<AnimLog> => page.evaluate(() => JSON.parse(JSON.stringify((window as unknown as { __titleAnims: AnimLog }).__titleAnims)) as AnimLog);
const clearAnims = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const log = (window as unknown as { __titleAnims: AnimLog }).__titleAnims;
    log.starts.length = 0;
    log.typed.length = 0;
    log.ends.length = 0;
  });

/**
 * 那一处落定在 `text` 上：字对、动效收完、再看一遍字。~~只等 `toHaveText`~~：打字那一段刚开始时看得见的字是空的、读屏那一格是最终标题，整块的字正好等于最终标题，
 * 动效还在半路就过了——接着发下一轮，下一次换标题落在半路上，照「动到一半又换了直接落下」就不动了（第二条 @0caed9c 红在这一拍）。
 */
async function landed(place: Locator, text: string): Promise<void> {
  await expect(place).toHaveText(text, { timeout: 30_000 });
  await expect(place).not.toHaveAttribute("data-title-anim");
  await expect(place).toHaveText(text);
}

/** 那几个字（和里头）一处糊的都没有。 */
const crisp = (target: Locator): Promise<boolean> => target.evaluate((el) => [el, ...el.querySelectorAll("*")].every((one) => getComputedStyle(one).filter === "none"));
/** 正在动的那一块里看得见的那几个字（`data-title-shown`）现在的 filter。 */
const shownFilter = (target: Locator): Promise<string> => target.evaluate((el) => getComputedStyle(el.querySelector("[data-title-shown]") ?? el).filter);
/** 那颗按钮：本身不糊、按钮正中点下去落在它身上（没有被糊着的那一块盖住）。 */
const reachable = (button: Locator): Promise<boolean> =>
  button.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return getComputedStyle(el).filter === "none" && hit !== null && (hit === el || el.contains(hit));
  });

/**
 * 停住页面里的定时器（动效那几步都是 `setTimeout` 排的）。之前要先 `page.clock.install()`（开页之前）。
 *
 * 不能「读页面里的时间、再 `pauseAt(读到的 + 20)`」：`install()` 以后页面里的时间跟着真时间走，`pauseAt` 要先在后台登记一段开页脚本、再到页面里停，
 * 读和停之间隔着几次往返；机器忙的时候过了 20 ms，要停的那一刻已经过去，Playwright 抛「Cannot fast-forward to the past」（TTFLAKE，main 上 10 遍红 2 遍）。
 * 现在先 `setFixedTime` 把页面里的时间定在一个时刻（定时器照走），再 `pauseAt` 同一个时刻——这时页面里的时间不再往前走，要往前拨的是 0 ms，不管隔了多久都落不到过去；
 * 停住以后 `setSystemTime` 解开「定住」，时钟还停着，`resume()` 以后照常跟着真时间走。停住以后同原来：定时器不再走，`Date.now()` 是读到的那一刻往后 20 ms；
 * 只差一处：原来往前拨那不到 20 ms 里到点的定时器会先跑掉，现在留到 `resume()` 以后（停的地方都是标题还压着、页面上没有在动的东西）。
 */
async function pauseTimers(page: Page): Promise<void> {
  const at = (await page.evaluate(() => Date.now())) + 20;
  await page.clock.setFixedTime(at);
  await page.clock.pauseAt(at);
  await page.clock.setSystemTime(at);
}

/** 有没有冒出报错的那几种东西（弹窗、横幅、「无响应」）。 */
async function noErrorShown(page: Page): Promise<void> {
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.locator('[role="alert"]').filter({ visible: true })).toHaveCount(0);
  await expect(page.getByText(/无响应|标题.*(失败|出错)/)).toHaveCount(0);
}

test("新对话发第一句：标签、抬头先写第一句；标题回来三处先糊后一个个打出标题、打完不糊，第二行写那一句不带「最新：」；刷新以后还是标题、不动；管理页按标题搜得到；调试页多一段「标题」", async ({ page, world, provider }) => {
  test.setTimeout(240_000);
  await useFakeModel(world, provider);
  await page.addInitScript(() => window.localStorage.setItem("navelstar.developer.v1", JSON.stringify({ on: true })));
  await recordAnims(page);
  await page.clock.install();
  provider.title({ keep: false, title: TITLE1 });
  provider.holdTitle();
  await openChapter3(page);
  const right = group(page, "right");
  const left = group(page, "left");

  // —— 发第一句：右组那个主页就地变成这条对话，标签、抬头写第一句；这一轮说完，标题还没回来 ——
  await say(right, Q1);
  const chip = bar(page, "right").getByRole("tab", { name: Q1, exact: true });
  await expect(chip).toHaveAttribute("aria-selected", "true");
  const tabId = (await chip.getAttribute("data-tab-id"))!;
  await expect(headerIn(right)).toHaveText(Q1);
  await expect.poll(() => provider.titleSeen.length, { timeout: 30_000 }).toBe(1);
  expect(provider.titleSeen[0]).toMatchObject({ current: null, model: "model-a" });
  expect(provider.titleSeen[0].said).toContain(Q1);
  const thread = (await listed(world, Q1))!;
  expect(thread.title ?? null).toBeNull();

  // 左组开着主页：这一条第一行是第一句；只说过一轮、还没有标题，第二行就是同一句，不写。
  await homeOnLeft(page);
  await expect(rowFirst(left, thread.threadId)).toHaveText(Q1);
  await expect(rowLatest(left, thread.threadId)).toHaveText("");
  await expect(chipName(page, tabId)).toHaveText(Q1);
  await expect(headerIn(right)).toHaveText(Q1);
  await clearAnims(page);

  // —— 标题回来：先停住定时器，三处都停在「糊着的旧字」那一拍 ——
  await pauseTimers(page);
  provider.releaseTitle();
  const header = headerIn(right);
  const tab = chipName(page, tabId);
  const home = rowFirst(left, thread.threadId);
  for (const place of [header, tab, home]) {
    await expect(place).toHaveAttribute("data-title-anim", "blur", { timeout: 30_000 });
    await expect(place.locator("[data-title-shown]")).toHaveText(Q1);
    // 糊（CSS 动画走真时间，160ms 以后停在糊着的那一档）。
    await expect.poll(() => shownFilter(place)).toMatch(/blur\(\d/);
  }
  // 读屏：那几个字 aria-hidden，读的是最终标题；标签的名字已经是标题。
  await expect(header.locator("[data-title-shown]")).toHaveAttribute("aria-hidden", "true");
  await expect(header.locator(".sr-only")).toHaveText(TITLE1);
  await expect(bar(page, "right").getByRole("tab", { name: TITLE1, exact: true })).toHaveAttribute("data-tab-id", tabId);
  // 只糊那几个字：抬头上「‹ 列表」「＋ 新对话」不糊、点下去落在按钮上。
  expect(await reachable(headerButton(right, "列表"))).toBe(true);
  expect(await reachable(headerButton(right, "＋ 新对话"))).toBe(true);
  await shoot(page, "动效-糊着的那一拍.png");

  // —— 放开定时器：一个个打出来，打完三处都是标题、不糊 ——
  await page.clock.resume();
  for (const place of [header, tab, home]) {
    await expect(place).not.toHaveAttribute("data-title-anim");
    await expect(place).toHaveText(TITLE1);
    expect(await crisp(place)).toBe(true);
  }
  const log = await anims(page);
  expect(new Set(log.starts.map((one) => one.place))).toEqual(new Set(["header", "tab", "home"]));
  expect(log.starts.every((one) => one.to === TITLE1)).toBe(true);
  // 抬头那一处打字那一段：每一步多一个字（前缀一个比一个长），最后是整个标题。
  const typed = log.typed.filter((one) => one.place === "header").map((one) => one.text);
  const chars = Array.from(TITLE1);
  expect(typed.length).toBeGreaterThanOrEqual(chars.length - 1);
  for (const [index, text] of typed.entries()) {
    expect(TITLE1.startsWith(text), `第 ${index + 1} 步「${text}」`).toBe(true);
    if (index > 0) expect(Array.from(text).length).toBeGreaterThanOrEqual(Array.from(typed[index - 1]).length);
  }
  expect(new Set(typed).size).toBeGreaterThanOrEqual(chars.length - 1);
  // 后端那一份也是它；主页那一条第二行写第一轮那句话、不带「最新：」（只有 1 轮也写）。
  await expect.poll(async () => (await listed(world, Q1))?.title).toBe(TITLE1);
  await expect(rowLatest(left, thread.threadId)).toHaveText(Q1);
  await expect(left.locator(`[data-thread-row="${thread.threadId}"]`)).not.toContainText("最新：");

  // 截图：标签栏、对话页抬头、主页列表。
  await shoot(bar(page, "right"), "2-标签栏.png");
  await shoot(right.locator('[data-collab-view="live"] header'), "5-对话页抬头.png");
  await shoot(left, "1-主页列表.png");

  // —— 刷新：标签、抬头、主页那一条还是标题，开页那一下不动 ——
  await page.reload();
  await expect(bar(page, "right").getByRole("tab", { name: TITLE1, exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(headerIn(group(page, "right"))).toHaveText(TITLE1, { timeout: 30_000 });
  await expect(rowFirst(group(page, "left"), thread.threadId)).toHaveText(TITLE1, { timeout: 30_000 });
  // 从主页点进来（左组主页点这一条：它开在右组，一条对话只开一份、切到右组那一个，不挪——作者 11-19「取消之前的移动策略」；~~照「只有一份」挪到左组~~）也不动。
  await rowFirst(group(page, "left"), thread.threadId).click();
  await expect(bar(page, "right").locator('[role="tab"][aria-selected="true"]')).toHaveAttribute("data-tab-id", tabId);
  await expect(page.locator('[data-collab-view="live"]:not([hidden]) [data-collab-title]').filter({ visible: true })).toHaveText([TITLE1]);
  expect((await anims(page)).starts).toEqual([]);

  // —— 管理页：按标题搜得到；那一行标题是 AI 起的、小字是那一句（左组还是主页，~~这条对话刚挪到了左组：先「‹ 列表」回主页~~）——
  await group(page, "left").getByRole("button", { name: "打开协作对话管理" }).click();
  const manage = page.getByRole("dialog", { name: "协作对话管理" });
  await expect(manage).toBeVisible();
  await manage.getByRole("searchbox", { name: "搜索对话" }).fill("青绫纸");
  const managed = manage.locator(`[data-manage-thread="${thread.threadId}"]`);
  await expect(managed.locator("[data-manage-title]")).toHaveText(TITLE1);
  await expect(managed.locator("[data-manage-subtitle]")).toHaveText(Q1);
  await manage.getByRole("searchbox", { name: "搜索对话" }).fill("雨夜来信");
  await expect(manage.locator("[data-manage-thread]")).toHaveCount(1);
  await expect(managed.locator("[data-manage-title]")).toHaveText(TITLE1);
  await shoot(manage, "3-协作对话管理.png");
  await manage.getByRole("button", { name: "关闭协作对话管理" }).click();

  // —— 调试页：这一轮多一段「标题」（已更换、原来没有标题、现在是这个，发出去的两段和模型回的原文）——
  await clickRailPage(page, "调试");
  const debug = page.locator('[data-page="debug"]');
  const section = debug.locator('[data-debug-section="title"]');
  await expect(section).toBeVisible({ timeout: 30_000 });
  await expect(section.locator("[data-debug-size]")).toContainText("已更换");
  await section.locator("h2 button").click();
  await expect(section.locator('[data-debug-title-row="outcome"]')).toHaveText("已更换");
  await expect(section.locator('[data-debug-title-row="previous"]')).toHaveText("（没有标题）");
  await expect(section.locator('[data-debug-title-row="new"]')).toHaveText(TITLE1);
  // 起标题那一次固定最浅的思考深度（be 521cf6e）：服务商收到的是 low，调试页写的是真发出去的那一档。
  expect(provider.titleSeen[0].effort).toBe("low");
  await expect(section.locator('[data-debug-title-row="model"]')).toHaveText("桩 · model-a · 思考深度 low");
  await expect(section).toContainText("【现在的标题】");
  await expect(section).toContainText(Q1);
  // 模型回的原文（假服务商照 `JSON.stringify` 回，没有空格）。
  await expect(section).toContainText(`"title":"${TITLE1}"`);
  // 那一段比 900 高：窗口拉高再截，「模型返回的原文」那一块也在图里（最后一步，不用拉回去）。
  await page.setViewportSize({ width: 1440, height: 1600 });
  await section.scrollIntoViewIfNeeded();
  await shoot(section, "4-调试页-标题那一段.png");
});

test("第二轮 AI 换了标题：对话在右组、主页在左组，三处当场换（都动）；回「保持」不动；回坏格式标题不变、没有弹错；对话挪进浮窗再换：浮窗那个标签、主页那一条都换", async ({ page, world, provider }) => {
  test.setTimeout(240_000);
  await useFakeModel(world, provider);
  await recordAnims(page);
  provider.title(
    titlesBySaid([
      [Q1, { keep: false, title: TITLE1 }],
      [Q2, { keep: false, title: TITLE2 }],
      [Q3, { keep: true }],
      [Q4, { raw: "标题：随便起一个" }],
      [Q5, { keep: false, title: TITLE3 }],
    ]),
  );
  await openChapter3(page);
  const right = group(page, "right");
  const left = group(page, "left");
  await say(right, Q1);
  await landed(headerIn(right), TITLE1);
  const chip = bar(page, "right").getByRole("tab", { name: TITLE1, exact: true });
  const tabId = (await chip.getAttribute("data-tab-id"))!;
  await landed(chipName(page, tabId), TITLE1);
  const thread = (await listed(world, Q1))!;
  await homeOnLeft(page);
  await landed(rowFirst(left, thread.threadId), TITLE1);
  await clearAnims(page);

  // —— 第二轮换了标题：三处当场换、都动，动完不糊 ——
  await say(right, Q2);
  for (const place of [headerIn(right), chipName(page, tabId), rowFirst(left, thread.threadId)]) {
    await landed(place, TITLE2);
    expect(await crisp(place)).toBe(true);
  }
  expect(new Set((await anims(page)).starts.map((one) => one.place))).toEqual(new Set(["header", "tab", "home"]));
  // 第二行是最新一轮那句话，不带「最新：」。
  await expect(rowLatest(left, thread.threadId)).toHaveText(Q2);
  await clearAnims(page);

  // —— 回「保持」：问回来了、不动 ——
  const asked = (): Promise<unknown> => page.waitForResponse((response) => /\/runs\/[^/]+\/title$/.test(new URL(response.url()).pathname), { timeout: 60_000 });
  let answered = asked();
  await say(right, Q3);
  await answered;
  await expect.poll(() => provider.titleSeen.length).toBe(3);
  await expect(rowLatest(left, thread.threadId)).toHaveText(Q3, { timeout: 30_000 });
  for (const place of [headerIn(right), chipName(page, tabId), rowFirst(left, thread.threadId)]) await expect(place).toHaveText(TITLE2);
  expect((await anims(page)).starts).toEqual([]);

  // —— 回坏格式：标题不变、不动、没有弹错 ——
  answered = asked();
  await say(right, Q4);
  await answered;
  await expect.poll(() => provider.titleSeen.length).toBe(4);
  await expect(rowLatest(left, thread.threadId)).toHaveText(Q4, { timeout: 30_000 });
  for (const place of [headerIn(right), chipName(page, tabId), rowFirst(left, thread.threadId)]) await expect(place).toHaveText(TITLE2);
  expect((await anims(page)).starts).toEqual([]);
  await noErrorShown(page);
  expect((await listed(world, Q1))?.title).toBe(TITLE2);

  // —— 挪进浮窗（标签拖到左组正中），在浮窗里接着说一句：浮窗那个标签、浮窗里的抬头、左组主页那一条都换成新标题 ——
  const start = (await page.locator(`[role="tab"][data-tab-id="${tabId}"]`).boundingBox())!;
  const leftBox = (await left.boundingBox())!;
  await page.mouse.move(start.x + 8, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(start.x + 18, start.y + start.height / 2 + 2, { steps: 2 });
  await page.mouse.move(leftBox.x + leftBox.width / 2, leftBox.y + leftBox.height / 2, { steps: 10 });
  await page.mouse.up();
  const win = page.locator("[data-float-window]").first();
  await expect(win.locator('[data-float-page-kind="collab"]')).toBeVisible();
  await expect(win.getByRole("tab", { name: TITLE2, exact: true })).toBeVisible();
  await clearAnims(page);
  await say(win, Q5);
  await expect(win.getByRole("tab", { name: TITLE3, exact: true })).toBeVisible({ timeout: 30_000 });
  await landed(headerIn(win), TITLE3);
  await landed(rowFirst(left, thread.threadId), TITLE3);
  expect(await crisp(headerIn(win))).toBe(true);
  expect(new Set((await anims(page)).starts.map((one) => one.place))).toEqual(new Set(["header", "home"]));
});

/*
  一轮结束那一下，列表可能比「问标题那一条」先回来、已经带着新标题（后端起完标题、问的那一条还在路上）。这时三处要停在旧标题上，等问的那一条回来再先糊后打字——
  先换上了，那一条回来就没得动（`threadTitles.ts` 头上「问着的时候列表读到的不算数」）。问的那一条在浏览器这一头压住：后端那一份照常回（`route.fetch`），放了才交给页面。
*/
test("列表比问标题那一条先回来（那一条压在路上）：三处停在旧标题，等它回来再先糊后打字", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  await useFakeModel(world, provider);
  await recordAnims(page);
  provider.title(titlesBySaid([[Q1, { keep: false, title: TITLE1 }], [Q2, { keep: false, title: TITLE2 }]]));
  let holding = false;
  let releaseAsk: () => void = () => undefined;
  const askReleased = new Promise<void>((done) => {
    releaseAsk = done;
  });
  await page.route("**/runs/*/title", async (route) => {
    const response = await route.fetch();
    if (holding) await askReleased;
    await route.fulfill({ response });
  });
  await openChapter3(page);
  const right = group(page, "right");
  const left = group(page, "left");
  await say(right, Q1);
  await landed(headerIn(right), TITLE1);
  const tabId = (await bar(page, "right").getByRole("tab", { name: TITLE1, exact: true }).getAttribute("data-tab-id"))!;
  await landed(chipName(page, tabId), TITLE1);
  const thread = (await listed(world, Q1))!;

  // 第二轮：后端起完了标题（读后端那一份已经是 TITLE2），问的那一条压在路上；这时左组开主页，列表读回来就是 TITLE2。
  holding = true;
  await say(right, Q2);
  await expect.poll(async () => (await listed(world, Q1))?.title, { timeout: 30_000 }).toBe(TITLE2);
  await homeOnLeft(page);
  await expect(left.locator(`[data-thread-row="${thread.threadId}"]`)).toBeVisible();
  await clearAnims(page);
  for (const place of [headerIn(right), chipName(page, tabId), rowFirst(left, thread.threadId)]) await expect(place).toHaveText(TITLE1);

  // 放那一条：三处这时才换、都动。
  releaseAsk();
  for (const place of [headerIn(right), chipName(page, tabId), rowFirst(left, thread.threadId)]) {
    await landed(place, TITLE2);
    expect(await crisp(place)).toBe(true);
  }
  expect(new Set((await anims(page)).starts.map((one) => one.place))).toEqual(new Set(["header", "tab", "home"]));
});

test("减少动态效果：标题回来直接是新标题——三处都不经过模糊、不打字", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await useFakeModel(world, provider);
  await recordAnims(page);
  provider.title({ keep: false, title: TITLE1 });
  provider.holdTitle();
  await openChapter3(page);
  const right = group(page, "right");
  const left = group(page, "left");
  await say(right, Q1);
  const tabId = (await bar(page, "right").getByRole("tab", { name: Q1, exact: true }).getAttribute("data-tab-id"))!;
  await expect.poll(() => provider.titleSeen.length, { timeout: 30_000 }).toBe(1);
  const thread = (await listed(world, Q1))!;
  await homeOnLeft(page);
  await expect(rowFirst(left, thread.threadId)).toHaveText(Q1);
  await clearAnims(page);
  provider.releaseTitle();
  for (const place of [headerIn(right), chipName(page, tabId), rowFirst(left, thread.threadId)]) {
    await expect(place).toHaveText(TITLE1, { timeout: 30_000 });
    expect(await crisp(place)).toBe(true);
  }
  const log = await anims(page);
  expect(log.starts).toEqual([]);
  expect(log.typed).toEqual([]);
});

test("动到一半又来一个新标题：落到后来那个、不糊；动的过程中「‹ 列表」「＋ 新对话」点得了", async ({ page, world, provider }) => {
  test.setTimeout(240_000);
  await useFakeModel(world, provider);
  await recordAnims(page);
  await page.clock.install();
  provider.title(
    titlesBySaid([
      [Q1, { keep: false, title: TITLE1 }],
      [Q2, { keep: false, title: TITLE2 }],
      [Q3, { keep: false, title: TITLE3 }],
      [Q4, { keep: false, title: TITLE4 }],
    ]),
  );
  await openChapter3(page);
  const right = group(page, "right");
  const left = group(page, "left");
  await say(right, Q1);
  await landed(headerIn(right), TITLE1);
  const tabId = (await bar(page, "right").getByRole("tab", { name: TITLE1, exact: true }).getAttribute("data-tab-id"))!;
  await landed(chipName(page, tabId), TITLE1);
  const thread = (await listed(world, Q1))!;
  await homeOnLeft(page);

  // 第二、三轮连着说完，两次标题都压着：第二轮那一次停在服务商的闸上，第三轮那一次后端排在它后面。
  provider.holdTitle();
  await say(right, Q2);
  await expect.poll(() => provider.titleSeen.length, { timeout: 30_000 }).toBe(2);
  await say(right, Q3);
  await clearAnims(page);

  // 停住定时器，放第二轮那一次：三处停在「糊着、要换成 TITLE2」那一拍；第三轮那一次再压住。
  await pauseTimers(page);
  provider.releaseTitle();
  provider.holdTitle();
  const header = headerIn(right);
  await expect(header).toHaveAttribute("data-title-anim", "blur", { timeout: 30_000 });
  await expect(header.locator(".sr-only")).toHaveText(TITLE2);
  await expect(rowFirst(left, thread.threadId)).toHaveAttribute("data-title-anim", "blur");
  await expect.poll(() => shownFilter(header)).toMatch(/blur\(\d/);

  // 动的过程中按钮点得了：「＋ 新对话」不糊、点下去落在它身上；「‹ 列表」真点一下——这个标签回到主页（那一条在主页里）。
  expect(await reachable(headerButton(right, "＋ 新对话"))).toBe(true);
  expect(await reachable(headerButton(right, "列表"))).toBe(true);
  await headerButton(right, "列表").click();
  await expect(right.locator(`[data-thread-row="${thread.threadId}"]`)).toBeVisible();

  /*
    第三轮那一次回来（定时器还停着、左组那一条的动效还在半路）：直接落到 TITLE3，不糊、没有半截字。~~右组刚回到的主页那一条也一起查~~：它是在 TITLE2 那一下之后才挂上的，
    TITLE3 对它是一次新的换，照样动（定时器停着就停在糊着那一拍），放开定时器以后再看它落定。
  */
  await expect.poll(() => provider.titleSeen.length, { timeout: 30_000 }).toBe(3);
  provider.releaseTitle();
  const midway = rowFirst(left, thread.threadId);
  await expect(midway).toHaveText(TITLE3, { timeout: 30_000 });
  await expect(midway).not.toHaveAttribute("data-title-anim");
  expect(await crisp(midway)).toBe(true);
  await page.clock.resume();
  await landed(rowFirst(right, thread.threadId), TITLE3);
  expect(await crisp(rowFirst(right, thread.threadId))).toBe(true);
  // 点回这一条：抬头是 TITLE3、不糊，进来那一下不动。
  await clearAnims(page);
  await rowFirst(right, thread.threadId).click();
  await landed(headerIn(right), TITLE3);
  expect(await crisp(headerIn(right))).toBe(true);
  expect((await anims(page)).starts).toEqual([]);

  // —— 再换一次（第四轮）：动的过程中真点「＋ 新对话」——开出一个新对话标签；这条对话那个标签落到 TITLE4、不糊 ——
  /*
    右组缺省 400 宽画得下两个标签（作者 11-22 起放不下的挪进「⌄ N」、不横着滚，单子 order-tab-overflow）：右组这时是 [协作主页, 这条对话]，再开一个新对话就是三个，
    这条对话那个标签挪进「⌄」、量不到它上面的字。先关掉开头那个协作主页（中键），开了新对话以后栏里是 [这条对话, 新对话]。
  */
  await bar(page, "right").getByRole("tab", { name: "协作", exact: true }).click({ button: "middle" });
  await expect(bar(page, "right").getByRole("tab", { name: "协作", exact: true })).toHaveCount(0);
  provider.holdTitle();
  await say(right, Q4);
  await expect.poll(() => provider.titleSeen.length, { timeout: 30_000 }).toBe(4);
  const chip = bar(page, "right").locator(`[role="tab"][data-tab-id]`).filter({ has: page.locator("[data-tab-name]", { hasText: TITLE3 }) });
  const fourthTab = (await chip.getAttribute("data-tab-id"))!;
  await pauseTimers(page);
  provider.releaseTitle();
  await expect(headerIn(right)).toHaveAttribute("data-title-anim", "blur", { timeout: 30_000 });
  expect(await reachable(headerButton(right, "＋ 新对话"))).toBe(true);
  await headerButton(right, "＋ 新对话").click();
  await expect(bar(page, "right").getByRole("tab", { name: "新对话", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.clock.resume();
  await landed(chipName(page, fourthTab), TITLE4);
  expect(await crisp(chipName(page, fourthTab))).toBe(true);
  expect(tabId).not.toBe("");
});

test("老对话（从没起过标题）：第一行是第一轮作者的话；两轮的第二行是最新那一句、不带「最新：」，一轮的第二行不写同一句", async ({ page, world }) => {
  test.setTimeout(150_000);
  await proposeTextRounds(world, { threadId: "e2e-title-old-two", chapterId: "c3", rounds: [[{ exact: "被潮气浸透一角", text: "被雨气浸透了半边" }], [{ exact: "浆色也对不上", text: "浆色怎么也仿不出来" }]] });
  await proposeTextRounds(world, { threadId: "e2e-title-old-one", chapterId: "c3", rounds: [[{ exact: "南市方向有火光", text: "南边坊里有火光" }]] });
  await openChapter3(page);
  const right = group(page, "right");
  await expect(rowFirst(right, "e2e-title-old-two")).toHaveText("第 1 轮：请改这几处", { timeout: 30_000 });
  await expect(rowLatest(right, "e2e-title-old-two")).toHaveText("第 2 轮：请改这几处");
  await expect(right.locator('[data-thread-row="e2e-title-old-two"]')).not.toContainText("最新：");
  await expect(rowFirst(right, "e2e-title-old-one")).toHaveText("第 1 轮：请改这几处");
  await expect(rowLatest(right, "e2e-title-old-one")).toHaveText("");
  // 点进去：标签、抬头也是第一句。
  await right.locator('[data-thread-row="e2e-title-old-two"] > button').first().click();
  await expect(headerIn(right)).toHaveText("第 1 轮：请改这几处", { timeout: 30_000 });
  await expect(bar(page, "right").getByRole("tab", { name: "第 1 轮：请改这几处", exact: true })).toHaveAttribute("aria-selected", "true");
});
