import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page, type Request, type Route } from "@playwright/test";
import { railItem } from "./lib/nav";
import { enterFromDirectory } from "./lib/openThread";
import { openProposalPopup, proposalBar, proposalPopup } from "./lib/proposalBar";
import { proposeToolRounds, startDecideWorld, type World } from "./lib/world";
import { WRITE_DELAY } from "../src/api/writeDelay";

/**
 * 采纳搬到后端 · 第 4 批（正文两类 `text.replace` / `text.insert`，单子 order-adopt-b4），真浏览器 + 真后端（`startDecideWorld`，照稿子的模型）：
 *
 * 1. AI 照作者的话采纳一处正文改写 → 正文里就是 AI 那一句、节拍范围跟着挪 → 点「撤回」→ 回到原样（节拍范围也回去）。AI 那一路前端一笔都不写
 *    （不发 `PUT /chapters/c3/text`、不发 `PATCH …/status`、不发 `/change-items/adopt`）。拍两张图（采纳后、撤回后）。
 * 2. 作者自己点「应用」：只发 `POST /change-items/adopt`，撤回只发 `POST …/undo`。
 * 3. **AI 采纳的那一刻作者正在这一章打字**（CONTROL 11-26 定 C：先拿 e2e 把两种时机跑实、截屏看出几句）：
 *    - 作者那一笔已经在路上（拦住 `PUT /chapters/c3/text`）；
 *    - 作者那一笔还压在防抖里、没进写入链（一直打字，每两下之间不到防抖那 300 毫秒，直到 AI 那一份接进页面）。
 *    两种都要：书里是 AI 那一份、清单上「已采纳」是真的、作者的字在屏幕上、只出 BASECHECK 那一句 + 两颗钮（「这一章在你打字时被整章换过」那一句
 *    留给拆 / 合，不出）；没选之前卡上撤回那一行不下结论（不说「已经修改，无法撤回」、不摆「撤回」，单子 order-fix-1127-be 第 2 条）；〔保留我的修改〕→ 书里是作者那一份、
 *    卡上「已经修改，无法撤回」；〔改用最新内容〕→ 屏幕换成 AI 那一份、「撤回」回来、撤回照常。
 * 4. 同一章三条「全部应用」（弹出栏多选 → 全选）：两条改的是同一段（第 1 段里的两处原文），一条按段号换第 3 段——三条都成、带同一个批号，正文是
 *    逐条写完的样子；卡上「撤回这一批」整批回来，正文和节拍范围和采纳之前一样。
 *
 * 截图在仓库 `.tmp/adopt-b4/`（1440×900，`VITE_AGENTATION=off`）。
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

test.use({ viewport: { width: 1440, height: 900 } });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/adopt-b4");
const UNDO_CONFIRM = "撤回这一条？作品会改回采纳之前的样子。";
const SENTENCE_TAIL = "在你编辑期间已被其他地方修改（可能是 AI，也可能是另一个窗口），你的修改还没有保存。";
const HELD_SENTENCE = "这一章在你打字时被整章换过";
/** 照稿子的模型在第 3 章提的那一处（`backend/e2e_fixture.py` 的 `CAROUSEL_EDITS[0]`）。 */
const OLD = "被潮气浸透一角";
const NEW = "被雨气浸透了半边";
const AI_LINE = /已采纳：改了「青绫纸」的正文：换掉了「被潮气浸透一角」那一处（能撤回）/;

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const tree = (page: Page): Locator => page.getByRole("complementary").first();
const round = (page: Page, index: number): Locator => sidebar(page).locator(`article[data-round-index="${index}"]`);
const cards = (page: Page, index: number): Locator => round(page, index).locator("[data-proposed-item-id] li[data-fold-block]");
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const banner = (page: Page): Locator => page.locator("[data-conflicts]");
const inline = (page: Page): Locator => page.locator('[data-conflict-inline="chapterText:c3"]');

type Beat = { id: string; range: { start: number; end: number } | null };
type WorkShape = { chapters: { id: string; title: string; text: string; beats: Beat[] }[] };

async function readWork(world: World): Promise<WorkShape> {
  const response = await fetch(`${world.backendBase}/work`);
  expect(response.ok).toBe(true);
  return (await response.json()) as WorkShape;
}
const chapterOf = async (world: World, id: string) => {
  const found = (await readWork(world)).chapters.find((one) => one.id === id);
  if (found === undefined) throw new Error(`样书里没有 ${id}`);
  return found;
};
const textOf = async (world: World, id: string) => (await chapterOf(world, id)).text;
const rangesOf = async (world: World, id: string) => (await chapterOf(world, id)).beats.map((beat) => ({ id: beat.id, range: beat.range }));

async function statusOf(world: World, itemId: string): Promise<string | undefined> {
  const response = await fetch(`${world.backendBase}/change-items`);
  expect(response.ok).toBe(true);
  return ((await response.json()) as { id: string; status: string }[]).find((one) => one.id === itemId)?.status;
}

function watchRequests(page: Page): { method: string; path: string; body: string | null }[] {
  const seen: { method: string; path: string; body: string | null }[] = [];
  page.on("request", (request: Request) => {
    const url = new URL(request.url());
    seen.push({ method: request.method(), path: url.pathname.replace(/^\/api/, ""), body: request.postData() });
  });
  return seen;
}
const textSaves = (sent: { method: string; path: string }[]) => sent.filter((one) => one.method === "PUT" && one.path === "/chapters/c3/text");

/** 这一页上弹过的框（AI 那一路一个都不许有）；撤回那一步的「撤回这一条？」只在 `undoing` 时点确定。 */
function watchDialogs(page: Page): { seen: string[]; undo: () => void } {
  const seen: string[] = [];
  let undoing = false;
  page.on("dialog", (dialog) => {
    seen.push(dialog.message());
    if (undoing && dialog.message() === UNDO_CONFIRM) void dialog.accept();
    else void dialog.dismiss();
  });
  return { seen, undo: () => { undoing = true; } };
}

async function openChapter(page: Page, title: string) {
  await page.goto("/");
  await railItem(page, "正文").click();
  await tree(page).getByText(title, { exact: true }).click();
  await expect(composer(page)).toBeVisible();
}

/** 提议一提完页面就进了审阅：正文那一格画的是提议的预览。作者要在正文里打字、或者看书里现在那一份，先退出审阅（同 `adopt-b3.spec.ts`）。 */
async function leaveReview(page: Page) {
  const exit = page.locator("[data-proposal-bar]").getByRole("button", { name: "退出审阅" });
  await exit.waitFor({ state: "visible", timeout: 10_000 }).catch(() => undefined);
  if (await exit.isVisible()) await exit.click();
  await expect(exit).toHaveCount(0, { timeout: 10_000 });
}

async function say(page: Page, words: string, answer: string | RegExp) {
  await composer(page).fill(words);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(sidebar(page).getByText(answer).first()).toBeVisible({ timeout: 45_000 });
}

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 先按住这一轮（`POST /agent/chat` 还没到后端），交回放行它的那只手（同 `adopt-on-backend.spec.ts`）。 */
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

/** 拦住下一笔保存：停在路上，放行时原样交给真后端（`route.continue`，一个字不改），交回那一笔的回包（同 `adopt-b3.spec.ts`）。 */
async function holdSave(page: Page, path: string, method: string) {
  let held: Route | null = null;
  let seen: (request: Request) => void = () => {};
  const arrived = new Promise<Request>((resolve) => {
    seen = resolve;
  });
  await page.route(`**/api${path}`, async (route) => {
    if (route.request().method() !== method || held !== null) return route.continue();
    held = route;
    seen(route.request());
  });
  return {
    arrived,
    release: async () => {
      const route = held as Route | null;
      if (route === null) throw new Error("那一笔还没发出来");
      const answered = page.waitForResponse((response) => response.url().endsWith(`/api${path}`) && response.request().method() === method);
      await route.continue();
      const response = await answered;
      await page.unroute(`**/api${path}`);
      return response;
    },
  };
}

/** 提一处、站在那一章正文上（退出审阅）。交回那一张卡、提议之前书里那一份正文和节拍范围。 */
async function proposeOne(page: Page, world: World) {
  const original = await textOf(world, "c3");
  const ranges = await rangesOf(world, "c3");
  expect(original).toContain(OLD);
  await openChapter(page, "青绫纸");
  await say(page, "把这一章改一处", "提好了。");
  const card = cards(page, 0).first();
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  await leaveReview(page);
  await expect(editor(page)).toContainText(OLD);
  return { card, original, ranges };
}

/** 那一处换掉以后节拍范围该是什么样：改动落在第 1 段（b4 圈着的那一段）里、多了一个字——b4 的终点往后一格，后面几拍整个往后一格。 */
function shiftedByOne(ranges: { id: string; range: { start: number; end: number } | null }[], inside: string) {
  const grown = NEW.length - OLD.length;
  let after = false;
  return ranges.map((one) => {
    if (one.range === null) return one;
    if (one.id === inside) {
      after = true;
      return { id: one.id, range: { start: one.range.start, end: one.range.end + grown } };
    }
    return after ? { id: one.id, range: { start: one.range.start + grown, end: one.range.end + grown } } : one;
  });
}

// ---------------------------------------------------------------------------
// 1. AI 采纳 → 正文里出现 → 撤回回去
// ---------------------------------------------------------------------------

test("AI 改正文（text.replace）：后端采纳后正文里就是 AI 那一句、节拍范围跟着挪（拍图）→ 点「撤回」回到原样（拍图）；前端一笔都不写", async ({ page, world }) => {
  test.setTimeout(180_000);
  const dialogs = watchDialogs(page);
  const sent = watchRequests(page);
  const { card, original, ranges } = await proposeOne(page, world);

  await say(page, "可以，就这个", AI_LINE);
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  await expect(editor(page)).toContainText(NEW, { timeout: 15_000 });
  await expect(editor(page)).not.toContainText(OLD);
  expect(await textOf(world, "c3")).toBe(original.replace(OLD, NEW));
  expect(await rangesOf(world, "c3")).toEqual(shiftedByOne(ranges, "b4"));
  expect(dialogs.seen).toEqual([]);
  expect(textSaves(sent)).toEqual([]);
  expect(sent.filter((one) => one.method === "PATCH" && one.path.endsWith("/status"))).toEqual([]);
  expect(sent.filter((one) => one.path === "/change-items/adopt")).toEqual([]);
  await shoot(page, "1-ai-text-adopted.png");

  dialogs.undo();
  await card.getByRole("button", { name: "撤回" }).click();
  await expect.poll(() => textOf(world, "c3"), { timeout: 15_000 }).toBe(original);
  await expect(editor(page)).toContainText(OLD, { timeout: 15_000 });
  await expect(editor(page)).not.toContainText(NEW);
  await expect(card.getByRole("button", { name: "应用" })).toBeVisible({ timeout: 15_000 });
  expect(await rangesOf(world, "c3")).toEqual(ranges);
  expect(sent.filter((one) => one.method === "POST" && /\/change-items\/[^/]+\/undo$/.test(one.path))).toHaveLength(1);
  expect(textSaves(sent)).toEqual([]);
  expect(sent.filter((one) => one.path.endsWith("/revert"))).toEqual([]);
  await shoot(page, "2-ai-text-undone.png");
});

// ---------------------------------------------------------------------------
// 2. 作者自己点「应用」
// ---------------------------------------------------------------------------

test("作者自己点正文那一条的「应用」：只发 POST /change-items/adopt，撤回只发 POST …/undo；不发 PUT 正文、不发 PATCH status", async ({ page, world }) => {
  test.setTimeout(150_000);
  const dialogs = watchDialogs(page);
  const sent = watchRequests(page);
  const { card, original } = await proposeOne(page, world);
  await card.getByRole("button", { name: "应用" }).click();
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  await expect.poll(() => textOf(world, "c3"), { timeout: 15_000 }).toBe(original.replace(OLD, NEW));
  await expect(editor(page)).toContainText(NEW, { timeout: 15_000 });
  const adopts = sent.filter((one) => one.method === "POST" && one.path === "/change-items/adopt");
  expect(adopts).toHaveLength(1);
  expect((JSON.parse(adopts[0].body ?? "{}") as { seen: Record<string, unknown> }).seen).toEqual({
    [String(JSON.parse(adopts[0].body ?? "{}").itemIds[0])]: { outcome: "ready" },
  });
  expect(textSaves(sent)).toEqual([]);
  expect(sent.filter((one) => one.method === "PATCH" && one.path.endsWith("/status"))).toEqual([]);
  expect(sent.filter((one) => one.method === "POST" && one.path === "/history")).toEqual([]);

  dialogs.undo();
  await card.getByRole("button", { name: "撤回" }).click();
  await expect.poll(() => textOf(world, "c3"), { timeout: 15_000 }).toBe(original);
  await expect(editor(page)).toContainText(OLD, { timeout: 15_000 });
  expect(sent.filter((one) => one.method === "POST" && /\/change-items\/[^/]+\/undo$/.test(one.path))).toHaveLength(1);
  expect(sent.filter((one) => one.path.endsWith("/revert"))).toEqual([]);
  expect(textSaves(sent)).toEqual([]);
});

// ---------------------------------------------------------------------------
// 3. AI 采纳的那一刻作者正在这一章打字（CONTROL 定 C）
// ---------------------------------------------------------------------------

/** 卡的 id（`[data-proposed-item-id]`）。 */
const itemIdOf = async (card: Locator) =>
  String(await card.locator("xpath=ancestor::*[@data-proposed-item-id][1]").getAttribute("data-proposed-item-id"));

/**
 * 没选之前卡上撤回那一行不下结论（单子 order-fix-1127-be 第 2 条）：~~「已经修改，无法撤回」~~，也不摆「撤回」——卡对着屏幕上作者那一份判，这时屏幕上不是书里那一份
 * （点「改用最新内容」以后其实又撤得回）。先等一拍：卡刚接完书、清单刚重读，那一行要是会画出来，这一会儿已经画出来了（不等的话「没有」那一句没牙）。
 */
async function undecidedOnCard(page: Page, card: Locator) {
  await expect(card).toContainText("已采纳");
  await page.waitForTimeout(1_000);
  await expect(card).not.toContainText("已经修改，无法撤回");
  await expect(card.getByRole("button", { name: "撤回" })).toHaveCount(0);
}

/** 那一刻屏幕上出了几句（BASECHECK 那一句、抬头那一句），截一张。 */
async function sentencesOnScreen(page: Page) {
  return {
    baseCheck: await page.getByText(SENTENCE_TAIL, { exact: false }).count(),
    held: await page.getByText(HELD_SENTENCE, { exact: false }).count(),
  };
}

/** 作者那一笔已经在路上（拦住）：AI 采纳、页面接书之后再放行那一笔。交回那一张卡、作者屏幕上那一份、AI 写进书的那一份。 */
async function aiAdoptsWhileSaveInFlight(page: Page, world: World) {
  world.expectBaseChanged();
  const { card, original } = await proposeOne(page, world);
  const roundHeld = await holdRound(page);
  await composer(page).fill("可以，就这个");
  await page.getByRole("button", { name: "发送" }).click();
  await roundHeld.held;
  // 这一轮还没到后端：作者在第 3 章末尾打一句，那一笔保存拦在路上（底稿是原来那一份）。
  const save = await holdSave(page, "/chapters/c3/text", "PUT");
  const typed = "作者在章末补了一句。";
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(typed);
  const request = await save.arrived;
  const sentBody = request.postDataJSON() as { text: string; base?: { text?: string } };
  expect(sentBody.base?.text).toBe(original);
  expect(sentBody.text).toContain(typed);
  roundHeld.release();
  // AI 在后端写了那一章：清单上「已采纳」，书里是 AI 那一份。
  await expect(sidebar(page).getByText(AI_LINE).first()).toBeVisible({ timeout: 45_000 });
  await expect(card).toContainText("已采纳", { timeout: 15_000 });
  const ai = original.replace(OLD, NEW);
  expect(await textOf(world, "c3")).toBe(ai);
  expect(await statusOf(world, await itemIdOf(card))).toBe("adopted");
  const answered = await save.release();
  expect(answered.status()).toBe(409);
  // 作者那一份就是撞 409 的那一笔带的正文（光标落在哪由点下去的位置定，不一定在章末）。
  return { card, mine: sentBody.text, ai, typed };
}

/**
 * 把页面里写入防抖那一下（`setTimeout(…, WRITE_DELAY)`，`api/writeQueue.ts`；全仓只有它是 300 毫秒）扣住：扣着的时候它不到点、不发，`clearTimeout` 照样撤得掉
 * （每敲一个字撤掉上一个、排一个新的）；放开时扣着的那一个当场到点。交回放开的办法。
 *
 * FINDWRITE 第 7 节：~~一直打字、每两下之间不到 300 毫秒，靠墙钟保证那一笔还在防抖里~~——机器慢过 300 毫秒，那一笔自己就发出去了，前提不成立就红
 * （GATEFAST 复核：打字途中停 400 毫秒复现）。扣住以后「还压在防抖里」由测试说了算；产品的 300 毫秒没动。
 */
async function holdWriteDebounce(page: Page): Promise<() => Promise<void>> {
  await page.evaluate((delay) => {
    type Held = { on: boolean; fns: Map<number, () => void> };
    const win = window as unknown as { __debounceHold?: Held };
    if (win.__debounceHold === undefined) {
      const hold: Held = { on: false, fns: new Map() };
      win.__debounceHold = hold;
      const realSet = window.setTimeout.bind(window);
      const realClear = window.clearTimeout.bind(window);
      let next = -1;
      window.setTimeout = ((fn: TimerHandler, ms?: number, ...args: unknown[]) => {
        if (hold.on && ms === delay && typeof fn === "function") {
          const id = next--;
          hold.fns.set(id, () => (fn as (...rest: unknown[]) => void)(...args));
          return id;
        }
        return realSet(fn, ms, ...args);
      }) as typeof window.setTimeout;
      window.clearTimeout = ((id?: number) => {
        if (id !== undefined && hold.fns.delete(id)) return;
        realClear(id);
      }) as typeof window.clearTimeout;
    }
    win.__debounceHold.on = true;
  }, WRITE_DELAY);
  return async () => {
    await page.evaluate(() => {
      const hold = (window as unknown as { __debounceHold: { on: boolean; fns: Map<number, () => void> } }).__debounceHold;
      hold.on = false;
      const due = [...hold.fns.values()];
      hold.fns.clear();
      for (const fn of due) window.setTimeout(fn, 0);
    });
  };
}

/**
 * 作者那一笔还压在防抖里（没进写入链）：一直打字，防抖那一下扣住（`holdWriteDebounce`），直到书里是 AI 那一份、而且页面接过书（清单上「已采纳」）
 * 之后再停手、放开。这一段里一笔 `PUT /chapters/c3/text` 都不许发出去——发出去了就不是这一种时机了（红在这里，不是红在后面）。放开之后那一笔照防抖发、带的是原来
 * 那一份当底稿，撞 409。
 */
async function aiAdoptsWhileTypingInDebounce(page: Page, world: World) {
  world.expectBaseChanged();
  const sent = watchRequests(page);
  const { card, original } = await proposeOne(page, world);
  const roundHeld = await holdRound(page);
  await composer(page).fill("可以，就这个");
  await page.getByRole("button", { name: "发送" }).click();
  await roundHeld.held;
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  const before = textSaves(sent).length;
  const release = await holdWriteDebounce(page);
  const answered = page.waitForResponse(
    (response) => response.url().endsWith("/api/chapters/c3/text") && response.request().method() === "PUT",
    { timeout: 60_000 },
  );
  roundHeld.release();
  const ai = original.replace(OLD, NEW);
  let typed = "";
  const deadline = Date.now() + 45_000;
  let landedAt: number | null = null;
  // 接过书再多打 1 秒：接书和清单重读的先后不定，多打这一会儿让接书那一下一定落在防抖里。
  while (landedAt === null || Date.now() - landedAt < 1_000) {
    if (Date.now() > deadline) throw new Error("45 秒里 AI 那一份没接进页面");
    const one = "字";
    await page.keyboard.type(one);
    typed += one;
    expect(textSaves(sent).length, "打字途中那一笔保存发出去了——不是「还在防抖里」这一种").toBe(before);
    if (landedAt === null && (await card.textContent())?.includes("已采纳") === true && (await textOf(world, "c3")) === ai) landedAt = Date.now();
    await page.waitForTimeout(60);
  }
  expect(await statusOf(world, await itemIdOf(card))).toBe("adopted");
  expect(textSaves(sent).length, "放开之前那一笔保存发出去了").toBe(before);
  await release();
  const response = await answered;
  expect(response.status()).toBe(409);
  const sentBody = response.request().postDataJSON() as { text: string; base?: { text?: string } };
  expect(sentBody.base?.text).toBe(original);
  expect(sentBody.text).toContain(typed);
  return { card, mine: sentBody.text, ai, typed };
}

for (const timing of [
  { name: "作者那一笔已经在路上", run: aiAdoptsWhileSaveInFlight, shot: "3-ai-text-collides-save-in-flight.png" },
  { name: "作者那一笔还压在防抖里", run: aiAdoptsWhileTypingInDebounce, shot: "4-ai-text-collides-typing-in-debounce.png" },
]) {
  test(`AI 采纳正文时作者正在这一章打字（${timing.name}）：书里是 AI 的、清单「已采纳」是真的、作者的字在屏幕上、只出 BASECHECK 那一句 + 两颗钮（拍图）；〔保留我的修改〕→ 书里是作者的，卡上「已经修改，无法撤回」`, async ({ page, world }) => {
    test.setTimeout(240_000);
    const { card, mine, ai, typed } = await timing.run(page, world);
    await expect(editor(page)).toContainText(typed);
    await expect(editor(page)).toContainText(OLD);
    await expect(banner(page)).toContainText(`「第3章 青绫纸」的正文${SENTENCE_TAIL}`, { timeout: 15_000 });
    await expect(inline(page)).toBeVisible();
    await expect(inline(page).getByRole("button", { name: "保留我的修改" })).toBeVisible();
    await expect(inline(page).getByRole("button", { name: "改用最新内容" })).toBeVisible();
    // 几句：BASECHECK 那一句（横条一句 + 正文上头一句），抬头「这一章在你打字时被整章换过」不出。
    const said = await sentencesOnScreen(page);
    expect(said.held, `出了「${HELD_SENTENCE}」`).toBe(0);
    expect(said.baseCheck).toBeGreaterThan(0);
    expect(await textOf(world, "c3")).toBe(ai);
    await undecidedOnCard(page, card);
    await shoot(page, timing.shot);

    await banner(page).getByRole("button", { name: "保留我的修改" }).click();
    await expect.poll(() => textOf(world, "c3"), { timeout: 15_000 }).toBe(mine);
    await expect(banner(page)).toHaveCount(0);
    // 选了以后照实说：书里是作者那一份，AI 那一句不在了，撤不回。
    await expect(card).toContainText("已经修改，无法撤回", { timeout: 15_000 });
    await expect(card.getByRole("button", { name: "撤回" })).toHaveCount(0);
    if (timing.run === aiAdoptsWhileSaveInFlight) await shoot(page, "8-card-after-keep-mine.png");
  });
}

test("AI 采纳正文时作者那一笔在路上：〔改用最新内容〕→ 屏幕换成 AI 那一份、作者那一份不再发；撤回照常撤得回", async ({ page, world }) => {
  test.setTimeout(240_000);
  const dialogs = watchDialogs(page);
  const sent = watchRequests(page);
  const original = await textOf(world, "c3");
  const { card, ai, typed } = await aiAdoptsWhileSaveInFlight(page, world);
  await undecidedOnCard(page, card);
  await shoot(page, "6-card-undecided.png");
  await banner(page).getByRole("button", { name: "改用最新内容" }).click();
  // 选了以后照实说：屏幕上换成书里那一份（AI 那一句），「撤回」回来。
  await expect(card.getByRole("button", { name: "撤回" })).toBeVisible({ timeout: 15_000 });
  await expect(card).not.toContainText("已经修改，无法撤回");
  await shoot(page, "7-card-after-use-latest.png");
  await expect(editor(page)).toContainText(NEW, { timeout: 15_000 });
  await expect(editor(page)).not.toContainText(typed);
  await expect(banner(page)).toHaveCount(0);
  await page.waitForTimeout(1_000);
  expect(textSaves(sent)).toHaveLength(1);
  expect(await textOf(world, "c3")).toBe(ai);
  dialogs.undo();
  await card.getByRole("button", { name: "撤回" }).click();
  await expect.poll(() => textOf(world, "c3"), { timeout: 15_000 }).toBe(original);
  await expect(editor(page)).toContainText(OLD, { timeout: 15_000 });
});

// ---------------------------------------------------------------------------
// 4. 同一章三条「全部应用」
// ---------------------------------------------------------------------------

/*
  ~~第三条按段号换第 3 段~~：夹具一轮只回一次模型（`create_tool_rounds_fixture`），段号那一路要这一轮先 `read_chapter`、读回来以后下一步才提，同一批里
  一起调提议工具回 `invalid_target`（「第 3 段这一轮你还没读过」）。段号那几种一起采纳在 `test_adopt_b4.py` 的
  `test_three_in_one_chapter_adopted_together_are_judged_one_after_another`（真提议工具、逐条判）；这里换成第 3 段里的一处原文。
*/
test("同一章三条「全部应用」：同一段里两处 + 第 3 段一处，三条都成、带同一个批号、正文是逐条写完的样子；「撤回这一批」整批回来", async ({ page, world }) => {
  test.setTimeout(240_000);
  const original = await textOf(world, "c3");
  const ranges = await rangesOf(world, "c3");
  const FIRST_OLD = "雨落到第三更才停。";
  const FIRST_NEW = "雨到三更才停。";
  const THIRD_OLD = "南市方向有火光";
  const THIRD_NEW = "南边坊里有火光";
  // 前两处在同一段（第 1 段）：后端写完第 1 条，第 2 条那一段已经变了、判成 drifted——一趟里照「drifted 也照走」写（`adoptTogether` 第 2 条起认 drifted）。
  const firstParagraph = original.split("\n")[0];
  expect(firstParagraph).toContain(FIRST_OLD);
  expect(firstParagraph).toContain(OLD);
  expect(original.split(THIRD_OLD)).toHaveLength(2);
  const ids = (
    await proposeToolRounds(world, {
      threadId: "e2e-adopt-b4-three",
      chapterId: "c3",
      rounds: [
        [
          { tool: "propose_text_change", args: { chapter_id: "c3", action: "replace_exact", exact_text: FIRST_OLD, new_text: FIRST_NEW, rationale: "开头收短" } },
          { tool: "propose_text_change", args: { chapter_id: "c3", action: "replace_exact", exact_text: OLD, new_text: NEW, rationale: "信湿得更厉害" } },
          { tool: "propose_text_change", args: { chapter_id: "c3", action: "replace_exact", exact_text: THIRD_OLD, new_text: THIRD_NEW, rationale: "火光在南边坊里" } },
        ],
      ],
    })
  ).flat();
  expect(ids).toHaveLength(3);
  const batchIds: (string | null)[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/change-items/adopt") {
      batchIds.push((request.postDataJSON() as { batchId?: string }).batchId ?? null);
    }
  });
  page.on("dialog", (native) => void native.accept());

  await page.goto("/");
  await railItem(page, "正文").click();
  await tree(page).getByText("青绫纸", { exact: true }).click();
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  await expect(proposalBar(page).locator("[data-proposal-pending]")).toHaveText("3 条待处理", { timeout: 60_000 });
  await openProposalPopup(page);
  await proposalPopup(page).getByRole("button", { name: "多选", exact: true }).click();
  await proposalPopup(page).getByRole("button", { name: "全选", exact: true }).click();
  const applyAll = proposalPopup(page).locator("[data-proposal-apply-all]");
  await expect(applyAll).toBeEnabled({ timeout: 15_000 });
  await applyAll.click();

  for (const id of ids) await expect.poll(() => statusOf(world, id), { timeout: 30_000 }).toBe("adopted");
  expect(await textOf(world, "c3")).toBe(original.replace(FIRST_OLD, FIRST_NEW).replace(OLD, NEW).replace(THIRD_OLD, THIRD_NEW));
  // 前面那一道是测试进程自己问后端（fetch /change-items）：`page.on("request")` 的事件要从浏览器传回来，可能比它晚到，听到的那一份要 poll（r2 add-chapter-rename 那一类）。
  await expect.poll(() => batchIds).toHaveLength(3);
  expect(new Set(batchIds).size).toBe(1);
  expect(batchIds[0]).not.toBeNull();
  await expect(editor(page)).toContainText(FIRST_NEW, { timeout: 15_000 });
  await expect(editor(page)).toContainText(THIRD_NEW);
  await shoot(page, "5-three-in-one-chapter-adopted.png");

  // 「撤回这一批」：收起弹出栏、把那一轮合成一行的卡展开（同 `batch-delete-undo.spec.ts`）。
  if (await proposalPopup(page).isVisible()) await proposalBar(page).locator("[data-proposal-toggle]").click();
  await expect(proposalPopup(page)).toBeHidden();
  const first = sidebar(page).locator('article[data-round-index="0"]');
  const expand = first.getByRole("button", { name: /^展开这 \d+ 条$/ });
  if ((await expand.count()) > 0) await expand.first().click();
  const undoBatch = sidebar(page).locator(`[data-proposed-item-id="${ids[0]}"]`).getByRole("button", { name: "撤回这一批" });
  await expect(undoBatch).toBeVisible({ timeout: 30_000 });
  await undoBatch.click();
  for (const id of ids) await expect.poll(() => statusOf(world, id), { timeout: 30_000 }).toBe("pending");
  expect(await textOf(world, "c3")).toBe(original);
  expect(await rangesOf(world, "c3")).toEqual(ranges);
  await expect(editor(page)).toContainText(FIRST_OLD, { timeout: 15_000 });
});
