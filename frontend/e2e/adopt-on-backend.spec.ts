import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page, type Request, type Route } from "@playwright/test";
import { failedShapes, watchStatusTrail } from "./lib/statusTrail";
import { startDecideWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";
import { openCapsule } from "./lib/proposalBar";

/**
 * 采纳搬到后端 · 第 1 批（作者 11-01「按理说AI调用工具不需要走前端，你这样太耦合了」；单子 order-fe-adopt-b1，设计
 * `docs/ai-decide/design-adopt-on-backend.md`）——七类带墓碑的删除，卡上「应用」、AI 的 `decide_proposals` 都调后端那一份采纳。
 *
 * 真后端、真浏览器。后端是照作者的话拍板的确定模型（`startDecideWorld`，`backend/e2e_fixture.py` 的 `_decide_model`）：
 * - 「把「南市」这一章删掉」「把节拍「未拆的信」删掉」「把「入司」改名叫「入夜」」→ 照样书的名字提一条删章 / 删节拍 / 改章名；
 * - 「可以，就这个」→ 调 `decide_proposals` 采纳开场「还在待定的提议」里第一条：名单里的类后端在工具里就写进作品（不再等前端替它按）。
 *
 * 几条：
 * 1. AI 删章（11-01 那一种）：卡「已采纳」、章树里没了、能撤回；**这一条不挂 acceptDialogs**——监听 `dialog`，AI 那一路出现一个就红（撤回那一步的
 *    「撤回这一条？」是作者自己点的，只认那一句）。
 *    同一条路另一条：从「可以，就这个」发出去起记下卡上状态和提议列表那一行（MutationObserver），一次「失败」都不许出现——接书和清单重读之间那张卡
 *    还读成待处理、对着新书找不到「南市」，不先记成已采纳（会话的 `adoptedAhead`）就闪一下（11-02 量过，main 上没有）。
 * 2. 作者自己点删章的「应用」：弹删章影响框；按取消之后等 networkidle 再数，没有 adopt、没有 `POST /history`；按确定能删成——走的是
 *    `POST /change-items/adopt`，前端一笔 `DELETE` 都不发。
 * 3. 10.2：拦住那一笔 `PUT /chapters/c3/text` 让它停在路上，AI 删 c3，再放行——打的字在屏幕上、能选中复制，抬头那一句在，没有失败横条；那一笔回 404
 *    不重试、后面不再发。节拍那一种同理（拦 `PATCH /beats/b5`）。
 * 4. 混着一起采纳：一条删章 + 一条改章名（名单外，前端老路），胶囊上「连同前面的一起同意」→ 两条都成、「应用变更前」的点只多一个。
 *
 * 往返途中打字那一招：发一句话之前页面要等写入落定（`onFlushWrites`），保存在路上时那一句发不出去。所以先拦住 `POST /agent/chat`（这一轮还没到后端），
 * 再打字、拦住那一笔保存，再放行这一轮：AI 删的时候那一笔正停在路上，正是 10.2 说的那一种。
 *
 * 截图在仓库的 `.tmp/fe-adopt-b1/`（`VITE_AGENTATION=off`，1440 宽）。
 */
const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startDecideWorld();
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

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/fe-adopt-b1");
const UNDO_CONFIRM = "撤回这一条？作品会改回采纳之前的样子。";

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const tree = (page: Page): Locator => page.getByRole("complementary").first();
const round = (page: Page, index: number): Locator => sidebar(page).locator(`article[data-round-index="${index}"]`);
const cards = (page: Page, index: number): Locator => round(page, index).locator("[data-proposed-item-id] li[data-fold-block]");
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const saveStatus = (page: Page): Locator => page.locator("[data-book-title-row]").getByText(/^(已保存|保存中|未保存)$/);

type BookRow = {
  chapters: { id: string; volumeId: string | null; position: number; title: string; text: string; beats: { id: string; title: string }[] }[];
};
async function book(world: World): Promise<BookRow> {
  const response = await fetch(`${world.backendBase}/work`);
  expect(response.ok).toBe(true);
  return (await response.json()) as BookRow;
}
const chapterIds = async (world: World) => (await book(world)).chapters.map((one) => one.id);
async function historyCount(world: World, source: string): Promise<number> {
  const response = await fetch(`${world.backendBase}/history`);
  expect(response.ok).toBe(true);
  return ((await response.json()) as { source: string }[]).filter((one) => one.source === source).length;
}

/** 页面发出去的每一笔（方法 + 去掉主机的路径）：认「走的是哪一条路」。 */
function watchRequests(page: Page): { method: string; path: string }[] {
  const seen: { method: string; path: string }[] = [];
  page.on("request", (request: Request) => {
    const url = new URL(request.url());
    seen.push({ method: request.method(), path: url.pathname.replace(/^\/api/, "") });
  });
  return seen;
}

/** 发一句，等模型那一句收尾出来。 */
async function say(page: Page, words: string, answer: string | RegExp) {
  await composer(page).fill(words);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(sidebar(page).getByText(answer).first()).toBeVisible({ timeout: 45_000 });
}

/** 站到这一章（对话钉在它上面）。删章那几条钉在「对质」上：「名册」既是章名又是第 1 章里一个节拍的名字，章树里认出两处。 */
async function openChapter(page: Page, title: string) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await tree(page).getByText(title, { exact: true }).click();
  await expect(composer(page)).toBeVisible();
}

async function shoot(target: Page | Locator, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  const page = "page" in target ? target.page() : target;
  await page.mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("AI 删章：「可以，就这个」→ 卡「已采纳」、章树里没了，一个框都不弹；作者点「撤回」能找回来", async ({ page, world }) => {
  test.setTimeout(180_000);
  // 不挂 acceptDialogs：AI 那一路一个框都不许有。撤回那一步只认「撤回这一条？」那一句（作者自己点的）。
  const dialogs: string[] = [];
  let undoing = false;
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    if (undoing && dialog.message() === UNDO_CONFIRM) void dialog.accept();
    else void dialog.dismiss();
  });
  const sent = watchRequests(page);
  await openChapter(page, "对质");
  await say(page, "把「南市」这一章删掉", "提好了。");
  const card = cards(page, 0).first();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  expect(await chapterIds(world)).toContain("c4");
  await expect(tree(page).getByText("南市", { exact: true })).toHaveCount(1);

  await say(page, "可以，就这个", /已采纳：删掉了章节「[^」]*南市」/);
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  await expect(tree(page).getByText("南市", { exact: true })).toHaveCount(0, { timeout: 15_000 });
  expect(await chapterIds(world)).not.toContain("c4");
  expect(dialogs).toEqual([]);
  // 书是后端写的：页面一笔 DELETE、一笔记账都没发。
  expect(sent.filter((one) => one.method === "DELETE")).toEqual([]);
  expect(sent.filter((one) => one.method === "PATCH" && one.path.endsWith("/status"))).toEqual([]);
  await shoot(page, "ai-removed-chapter.png");

  undoing = true;
  await card.getByRole("button", { name: "撤回" }).click();
  await expect(tree(page).getByText("南市", { exact: true })).toHaveCount(1, { timeout: 15_000 });
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  expect(await chapterIds(world)).toContain("c4");
  expect(dialogs).toEqual([UNDO_CONFIRM]);
  expect(sent.some((one) => one.method === "POST" && /^\/change-items\/[^/]+\/undo$/.test(one.path))).toBe(true);
  expect(sent.filter((one) => one.path.endsWith("/restore-removed") || one.path.endsWith("/revert"))).toEqual([]);
});

test("AI 删章：从「可以，就这个」发出去到卡上「已采纳」，卡和提议列表那一行一次「失败」都没出现过", async ({ page }) => {
  test.setTimeout(180_000);
  await openChapter(page, "对质");
  await say(page, "把「南市」这一章删掉", "提好了。");
  const card = cards(page, 0).first();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  // live 开着、那一行在：记的是两样。AI 顺势进的预览弹出栏收着（第二期 2c）：胶囊在那一栏里，先点开。
  await openCapsule(page);
  await expect(page.locator("[data-live-panel-counts]")).toHaveText(/^待处理 1 · /);

  const trail = await watchStatusTrail(page);
  await say(page, "可以，就这个", /已采纳：删掉了章节「[^」]*南市」/);
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  await expect(tree(page).getByText("南市", { exact: true })).toHaveCount(0, { timeout: 15_000 });
  await page.waitForLoadState("networkidle");
  const seen = await trail();
  // 记的那只手接上了：头一种卡是待处理、最后一种是已采纳（没接上的话下面那一句什么都没记，空着也是绿的）。
  expect(seen[0]?.cards).toEqual(["pending"]);
  expect(seen[seen.length - 1]?.cards).toEqual(["adopted"]);
  expect(failedShapes(seen)).toEqual([]);
});

test("作者自己点删章的「应用」：弹删章影响框；按取消什么都不发（没有 adopt、没有 POST /history）；按确定能删成，走后端那一份", async ({ page, world }) => {
  test.setTimeout(180_000);
  await openChapter(page, "对质");
  await say(page, "把「南市」这一章删掉", "提好了。");
  const card = cards(page, 0).first();
  const apply = card.getByRole("button", { name: "应用" });
  await expect(apply).toBeVisible({ timeout: 15_000 });
  const pointsBefore = await historyCount(world, "before-apply");
  const sent = watchRequests(page);

  const asked: string[] = [];
  page.once("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.dismiss();
  });
  await apply.click();
  await expect.poll(() => asked.length, { timeout: 10_000 }).toBe(1);
  await page.waitForLoadState("networkidle");
  // 先断「什么都没发」，框里那几个字放后面：框挪回调后端之后再问，章已经删了、框里没有「个节拍会跟着删掉」，~~框里的字那一句排在前面~~就先红在
  // 那一句上，看不出 adopt 到底发没发（一道闸挡在另一道前面）。
  expect(sent.filter((one) => one.path === "/change-items/adopt")).toEqual([]);
  expect(sent.filter((one) => one.method === "POST" && one.path === "/history")).toEqual([]);
  expect(await historyCount(world, "before-apply")).toBe(pointsBefore);
  expect(await chapterIds(world)).toContain("c4");
  await expect(apply).toBeVisible();
  expect(asked[0]).toContain("删除「");
  expect(asked[0]).toContain("个节拍会跟着删掉");

  page.once("dialog", (dialog) => void dialog.accept());
  await apply.click();
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  await expect(tree(page).getByText("南市", { exact: true })).toHaveCount(0, { timeout: 15_000 });
  expect(await chapterIds(world)).not.toContain("c4");
  expect(sent.filter((one) => one.method === "POST" && one.path === "/change-items/adopt")).toHaveLength(1);
  expect(sent.filter((one) => one.method === "DELETE")).toEqual([]);
  expect(await historyCount(world, "before-apply")).toBe(pointsBefore + 1);
});

/** 先按住这一轮（`POST /agent/chat` 还没到后端），交回放行它的那只手。 */
async function holdRound(page: Page): Promise<{ release: () => void; held: Promise<void> }> {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let arrived: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  await page.route("**/api/agent/chat", async (route: Route) => {
    arrived();
    await gate;
    await route.continue();
  });
  return { release, held };
}

/** 拦住这一笔保存：第一笔停在路上，放行之后照常发到后端；交回发了几笔、放行的手。 */
async function holdSave(page: Page, pattern: string, method: string) {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls = { count: 0, statuses: [] as number[] };
  let arrived: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  await page.route(pattern, async (route: Route) => {
    if (route.request().method() !== method) return route.fallback();
    calls.count += 1;
    arrived();
    await gate;
    const response = await route.fetch();
    calls.statuses.push(response.status());
    await route.fulfill({ response });
  });
  return { release, held, calls };
}

/**
 * 从这一刻起页面上出现过的每一条失败横条（`role="alert"`）的字，收掉了也记着。~~到最后数 `getByRole("alert")` 是 0~~：那一笔 404 照通用失败
 * 收场时横条会挂上，可排在它后面的那一笔被「不再发出去」那一道短路当成功收了、横条跟着收掉，数的时候已经没了（刀：拿掉认 404 那一句，最后那一数照绿）。
 */
async function watchAlerts(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __alerts: string[] }).__alerts = seen;
    const note = () =>
      document.querySelectorAll('[role="alert"]').forEach((one) => {
        const text = one.textContent ?? "";
        if (!seen.includes(text)) seen.push(text);
      });
    note();
    new MutationObserver(note).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  return () => page.evaluate(() => (window as unknown as { __alerts: string[] }).__alerts);
}

test("10.2 章：AI 删掉的那一章上作者刚打、还没存的字留在屏幕上，能选中复制；抬头那一句在；那一笔回 404 不出横条、不重试", async ({ page, world }) => {
  test.setTimeout(180_000);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await openChapter(page, "青绫纸");
  await say(page, "把「青绫纸」这一章删掉", "提好了。");
  await expect(cards(page, 0).first().getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  const saved = (await book(world)).chapters.find((one) => one.id === "c3")?.text ?? "";

  const round = await holdRound(page);
  await composer(page).fill("可以，就这个");
  await page.getByRole("button", { name: "发送" }).click();
  await round.held;
  // 这一轮还没到后端：在第 3 章末尾打一句，那一笔保存拦在路上。
  const save = await holdSave(page, "**/api/chapters/c3/text", "PUT");
  // 分两截打：头一截那一笔拦在路上；第二截排在它后面（写入链一笔一笔发），删掉之后这一笔不许再发出去。
  const first = "雨又下起来了，";
  const second = "她没来得及存。";
  const typed = `${first}${second}`;
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(first);
  await save.held;
  await page.keyboard.type(second);
  const alerts = await watchAlerts(page);
  round.release();

  // AI 在后端删了 c3，页面接书：章树里没了，屏幕上留着作者那一份。
  const notice = page.locator('[data-held-chapter="c3"]');
  await expect(notice).toBeVisible({ timeout: 30_000 });
  await expect(tree(page).getByText("青绫纸", { exact: true })).toHaveCount(0);
  expect(await chapterIds(world)).not.toContain("c3");
  save.release();
  await expect.poll(() => save.calls.statuses, { timeout: 15_000 }).toEqual([404]);

  await expect(notice).toContainText("AI 照你的话删掉了");
  await expect(notice).toContainText("你在这一章刚打的字还没存进去");
  const kept = notice.locator("[data-held-text]");
  await expect(kept).toContainText(typed);
  await expect(notice.locator("[data-unsaved]")).toContainText(typed);
  // 截图在选中之前拍：这本书的选区和「没存进去」那一截是同一种黄，选中之后整框都是黄的，看不出标的是哪一截。也等顶栏那颗点落回「已保存」再拍
  // （排在后面的那一笔短路收场之前是「保存中」，截下来像是还在存）。
  await expect(saveStatus(page)).toHaveText("已保存");
  await shoot(page, "held-chapter.png");
  await shoot(notice, "held-chapter-notice.png");
  // 能选中：选那一框里的字，选区里就是它。
  await kept.selectText();
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toContain(typed);
  // 能复制：那颗复制钮把屏幕上那一份整章放进剪贴板（就是框里那一份，打的字在里面，原来存着的那几段一段不少）。
  await notice.getByRole("button", { name: "复制这一章屏幕上的全文" }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toBe(await kept.textContent());
  expect(copied).toContain(typed);
  expect(copied.replace(typed, "")).toBe(saved);
  // 没有失败横条（一闪就收的也算）；那一笔回 404 之后不再发（不重试，也没有后来那几个字的那一笔）。
  await page.waitForTimeout(1500);
  expect(await alerts()).toEqual([]);
  expect(save.calls.count).toBe(1);
  // 顶栏那颗点回到「已保存」：吞掉的那一笔、短路掉的那一笔都算收场了，不卡在「保存中」。
  await expect(saveStatus(page)).toHaveText("已保存");

  await notice.getByRole("button", { name: "知道了" }).click();
  await expect(notice).toHaveCount(0);
});

test("10.2 节拍：AI 删掉的那个节拍上作者改了还没存的名字留着，能复制；那一笔改名回 404 不出横条", async ({ page, world }) => {
  test.setTimeout(180_000);
  await openChapter(page, "青绫纸");
  await say(page, "把节拍「未拆的信」删掉", "提好了。");
  await expect(cards(page, 0).first().getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  // 那一轮提完就进了 live mode：画着影子的时候章树上改不动节拍名（`confirmRename` 那一道），先退出来。
  const exitLive = page.locator("[data-proposal-bar]").getByRole("button", { name: "退出审阅" });
  if (await exitLive.isVisible()) await exitLive.click();

  const round = await holdRound(page);
  await composer(page).fill("可以，就这个");
  await page.getByRole("button", { name: "发送" }).click();
  await round.held;
  const save = await holdSave(page, "**/api/beats/b5", "PATCH");
  // 左栏那一拍点字数那一格就是选中并改名（拍名那一格这时是「在协作栏里看提议」），回车落定（改名走合并器，停手之后发）。
  // 悬停时那颗锁压在字数那一格上（抢点击），直接派一次点击给字数那一格。
  await tree(page).getByRole("button", { name: /^节拍「未拆的信」字数/ }).dispatchEvent("click");
  const field = tree(page).getByRole("textbox", { name: "节拍「未拆的信」名称" });
  await field.fill("拆开的信");
  await field.press("Enter");
  await save.held;
  const alerts = await watchAlerts(page);
  round.release();

  const notice = page.locator('[data-held-beat="b5"]');
  await expect(notice).toBeVisible({ timeout: 30_000 });
  expect((await book(world)).chapters.flatMap((one) => one.beats.map((beat) => beat.id))).not.toContain("b5");
  save.release();
  await expect.poll(() => save.calls.statuses, { timeout: 15_000 }).toEqual([404]);
  await expect(notice).toContainText("你改的名字还没存进去");
  await expect(notice.locator("[data-held-text]")).toHaveText("拆开的信");
  await shoot(page, "held-beat.png");
  await page.waitForTimeout(1500);
  expect(await alerts()).toEqual([]);
  await expect(saveStatus(page)).toHaveText("已保存");
});

test("一起采纳：一条删章 + 一条合并章（第 6 批均已搬到后端），「连同前面的一起同意」→ 两条都走后端成、「应用变更前」的点只多一个", async ({ page, world }) => {
  test.setTimeout(180_000);
  const sent = watchRequests(page);
  await openChapter(page, "对质");
  // 第 6 批收官（单子 order-adopt-b6）：69 类全归后端采纳，删章 + 合并章同走 POST /change-items/adopt，零老路写入。
  await say(page, "把「旧档重启」这一章删掉，再把「入司」和「名册」合成一章", "提好了。");
  await expect(cards(page, 0)).toHaveCount(2, { timeout: 15_000 });
  const pointsBefore = await historyCount(world, "before-apply");

  // 那一轮提完就进了 live mode（胶囊停在第 1 处）。AI 顺势进的预览弹出栏收着（第二期 2c）：胶囊在那一栏里，先点开。
  const capsule = await openCapsule(page);
  await expect(capsule.locator("[data-live-count]")).toHaveText("1/2", { timeout: 30_000 });
  await capsule.getByRole("button", { name: "下一处", exact: true }).click();
  await expect(capsule.locator("[data-live-count]")).toHaveText("2/2");
  page.once("dialog", (dialog) => void dialog.accept());
  await capsule.getByRole("button", { name: "连同前面的一起同意", exact: true }).click();

  await expect.poll(async () => await chapterIds(world), { timeout: 30_000 }).not.toContain("c2");
  expect(await chapterIds(world)).not.toContain("c7");
  expect(await chapterIds(world)).toContain("c1");
  await expect(tree(page).locator('[data-chapter-block="c7"]')).toHaveCount(0, { timeout: 15_000 });
  await expect(tree(page).locator('[data-chapter-block="c2"]')).toHaveCount(0, { timeout: 15_000 });

  expect(await historyCount(world, "before-apply")).toBe(pointsBefore + 1);
  // 第 6 批后两条均走后端 `POST /change-items/adopt`，不再发前端 `DELETE` / `POST /chapters/merge`。
  expect(sent.filter((one) => one.method === "POST" && one.path === "/change-items/adopt")).toHaveLength(2);
  expect(sent.filter((one) => one.method === "DELETE")).toEqual([]);
  expect(sent.filter((one) => one.method === "POST" && one.path === "/chapters/merge")).toEqual([]);
  expect(sent.filter((one) => one.method === "PATCH" && one.path.endsWith("/status"))).toEqual([]);
});
