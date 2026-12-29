import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { withIndent, withoutEachLine } from "./lib/browserFallbacks";
import { proposeToolRounds, startSampleWorld, type World } from "./lib/world";
import { enterFromDirectory } from "./lib/openThread";
import { openChapterInTree, railItem } from "./lib/nav";

/**
 * 在 diff 上直接改提议、逐处撤销（作者 10-15 第 4 条）：「diff 界面可以直接修改，当前提议卡片除了保留原本 ai 提议的原始内容备份外，用户可以直接在上面
 * 修改提议文本，这个会做持久化；用户点击采纳时会直接采纳用户改过的版本进行应用。对于红项、绿项以及红绿混项，移动到上方时还会显示弹窗 tooltip，有
 * 撤销按钮……」
 *
 * 真包、真后端、真浏览器，AI 真提（`proposeToolRounds` 走 `/agent/chat`），不拦网络（README 第 1 条）。每一步问两样：屏幕上（真浏览器排出来的字，
 * `innerText`）和后台记下的那一份（`GET /change-items`、`GET /work`）。
 *
 * 1. 正文那一条（第三章「手里那封未拆的信已经被潮气浸透一角」→ AI「手里那封撕开的信已经被潮气浸透半边」）：在 diff 上打字 → 存上 → 刷新还在、卡上
 *    「作者已改」→ 移到 AI 改的一处「撤销这一处」→ 那一处回到书里的字、别处不动 → 刷新还是这样 → 恢复 AI 原稿 → 回到 AI 那一份 → 再改一处 → 采纳 →
 *    书里是改过的那一份 → 撤回 → 回到原样。
 * 2. 设定卡「沈砚」的描述：改了、刷新还在、采纳是改过的。
 * 3. 改的字还没存上时「应用」「一次同意」按不下去（`ChangeListPanel` 的 `unsavedEdits` 那两道、`LiveHead` 的 ✓✓ 那一道）：那一趟存被拖住
 *    （`world.pauseBackend()`，不拦网络）时卡上、胶囊上的「应用」和 ✓✓ 都灰掉、悬停说为什么（CONTROL 10-16：~~胶囊上那颗不摆~~），胶囊条上的按钮
 *    不挪；书里一个字没变、条目还是待处理 → 存上了再应用，写的是改过的那一份。✓✓ 点下去之后书里写了什么另起一条问（`adopt()` 里那道兜底）。
 * 4. 正文那一种只收这一条管的那一截（`PreviewManuscript` 的 `accept`）：光标落在那一截外面打字、全选连外面一起删，都不收、照原样重画、不存；在那一截里
 *    打一个字照常存，那一趟是唯一一趟。
 * 5. 改章名、改节拍标题（作者 10-16：「它改了什么用户就也能在 diff 界面改什么」）：新名字在它能放下光标的那一处直接改（章名在正文抬头、节拍名在左栏
 *    那一拍那一行；侧栏章那一行照旧只读，一个名字只有一处能改）→ 存上 → 刷新还在、卡上「作者已改」→ 采纳：书里是改过的名字 → 撤回：回到原名。
 * 6. 采纳时会规整的名字（`proposalEdits.ts` 的 `NORMALIZED_TEXT`）：两头打了空格停手 → 不冒「没存上」、存进去的是去掉空格的、屏幕上那一格里打的字不动
 *    （空格还在、光标没跳）→ 采纳 → 撤回能回原名（章名那一条、分类改名那一条）。
 *
 * 截图 `.tmp/inline-edit-proposal/`。
 */

const test = base.extend<{ world: World }>({
  world: async ({}, use) => {
    const world = await startSampleWorld();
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
const SHOTS = resolve(HERE, "../../.tmp/inline-edit-proposal");

const BOOK_SENTENCE = "手里那封未拆的信已经被潮气浸透一角";
const AI_SENTENCE = "手里那封撕开的信已经被潮气浸透半边";

type Item = { id: string; status: string; editedByAuthor: boolean; payload: Record<string, unknown>; originalPayload?: Record<string, unknown> | null };

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const capsule = (page: Page) => page.getByRole("group", { name: "审阅提议导航" });
const manuscript = (page: Page) => page.getByRole("article", { name: "正文预览" });
const card = (page: Page, itemId: string) => sidebar(page).locator(`[data-proposed-item-id="${itemId}"] li[data-fold-block]`);

async function itemOf(page: Page, world: World, itemId: string): Promise<Item> {
  const response = await page.request.get(`${world.baseURL}/api/change-items`);
  expect(response.ok()).toBe(true);
  const found = ((await response.json()) as Item[]).find((one) => one.id === itemId);
  expect(found).toBeDefined();
  return found!;
}

type Book = {
  chapters: { id: string; title: string; text: string; beats: { id: string; title: string }[] }[];
  concepts: { id: string; description: string }[];
};

async function bookOf(page: Page, world: World): Promise<Book> {
  const response = await page.request.get(`${world.baseURL}/api/work`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as Book;
}

/** 浏览器真排出来的字（`innerText`：藏起来的、删掉的那几截照样在 DOM 里，不算）——只取「改后」那一侧：删掉的那几片（`data-edit-skip`）不读。 */
async function shownAfter(root: Locator): Promise<string> {
  return root.evaluate((element) => {
    const clone = element.cloneNode(true) as HTMLElement;
    clone.querySelectorAll("[data-edit-skip]").forEach((one) => one.remove());
    document.body.appendChild(clone);
    const text = clone.innerText;
    clone.remove();
    return text.replaceAll(String.fromCharCode(0x200b), "");
  });
}

async function enterLive(page: Page, count: number) {
  await page.goto("/");
  await railItem(page, "正文").click();
  // 重开以后标签页摆回的就是第 3 章：已经在这一章就不点（点当前章那一行是收起节拍，`openChapterInTree`）。
  await openChapterInTree(page, "青绫纸");
  // 重开页面以后可能回到了原来开着的那一条（单 32）：等开页那一下落定，眼前不是目录就先点「历史」再点那一行（`lib/openThread.ts`）。
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  const panel = page.getByRole("region", { name: "提议列表" });
  await expect(panel.page().getByText(`${count} 条待处理`, { exact: true })).toBeVisible({ timeout: 60_000 });
  await panel.page().getByRole("button", { name: "进入审阅提议" }).click();
  await expect(capsule(page)).toBeVisible();
}

/** 在 `mark` 这一块的末尾落光标（能改的那一块拿到焦点）。 */
async function caretAtEnd(mark: Locator) {
  await mark.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(false);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    (element.closest("[data-diff-edit]") as HTMLElement).focus({ preventScroll: true });
    selection.removeAllRanges();
    selection.addRange(range);
  });
}

/** 在 `mark` 这一块的末尾落光标、打字（真键盘），等那一趟 PATCH（或恢复原稿那一趟）回来。 */
async function typeAtEnd(page: Page, mark: Locator, text: string, itemId: string) {
  const saved = page.waitForResponse(
    (response) => response.url().includes(`/change-items/${itemId}/payload`) && response.request().method() !== "GET",
    { timeout: 20_000 },
  );
  await caretAtEnd(mark);
  await page.keyboard.type(text);
  expect((await saved).status()).toBe(200);
}

type Sent = { method: string; path: string; body: unknown };

/**
 * 从这一刻起页面往外发的每一笔写（GET 以外的 `/api/` 请求），只听不拦。**开页的请求落定之后再开始记**（开页探模型那一趟会晚到，见
 * `float-window` 那一回）。
 */
async function recordWrites(page: Page): Promise<Sent[]> {
  await page.waitForLoadState("networkidle");
  const sent: Sent[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() !== "GET" && url.pathname.startsWith("/api/")) sent.push({ method: request.method(), path: url.pathname, body: request.postDataJSON() });
  });
  return sent;
}

/** 这一条的「存」（PATCH payload / 恢复原稿）那几趟。 */
const savesOf = (sent: readonly Sent[], itemId: string) => sent.filter((one) => one.path.startsWith(`/api/change-items/${itemId}/payload`));

/**
 * 每一次 `input` 那一拍、产品还没读回去之前，能改的那一块里浏览器排着的是什么字（document 上挂捕获阶段，先于 React 的那一个）：问的是「浏览器真把字
 * 改到外面去了」——没改到，「不收」那一道就没被问到。
 */
async function recordInputs(page: Page) {
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __inputs: string[] }).__inputs = seen;
    document.addEventListener("input", (event) => seen.push((event.target as HTMLElement).textContent ?? ""), true);
  });
  return () => page.evaluate(() => (window as unknown as { __inputs: string[] }).__inputs.slice());
}

const proposeChapterThree = (world: World, threadId: string) =>
  proposeToolRounds(world, {
    threadId,
    chapterId: "c3",
    rounds: [[{ tool: "propose_text_change", args: { chapter_id: "c3", action: "replace_exact", exact_text: BOOK_SENTENCE, new_text: AI_SENTENCE, rationale: "正文一处" } }]],
  });

/**
 * 「不收」之后的落标：在这一条管的那一截里（「半边」后面）打一个「了」，等这一趟存回来——它得是从记起那一刻到现在**唯一**的一趟存，带的只有这一个字。
 * ~~等一拍再数「0 趟」~~：停手 600ms 才存，空等多久都是赌；拿一趟必然发出去的存收尾，前面要是漏收了一笔，要么多一趟，要么并进这一趟、带的字不对。
 */
async function onlySaveIsTheLandmark(page: Page, world: World, itemId: string, sent: readonly Sent[]) {
  await typeAtEnd(page, manuscript(page).locator('[data-diff="added"]', { hasText: "半边" }), "了", itemId);
  const saves = savesOf(sent, itemId);
  expect(saves.map((one) => one.method)).toEqual(["PATCH"]);
  expect((saves[0].body as { payload: { text: string } }).payload.text).toBe("手里那封撕开的信已经被潮气浸透半边了");
  await expect.poll(async () => (await itemOf(page, world, itemId)).payload.text).toBe("手里那封撕开的信已经被潮气浸透半边了");
}

async function shoot(page: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  await page.mouse.move(4, 4);
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/*
  第二遍：首行缩进 2 字、浏览器不认 `each-line`（Chrome 146 / Firefox 121 之前，`docs/spec/frontend/browser-support.md`）——正文预览里每段
  开头多了缩进的占位（`PlainTextManuscript` 的 `paragraphIndentStyle`），在 diff 上打字、撤销一处、采纳、撤回，落进提议和书里的字照样一个不差。
*/
for (const fallback of [false, true]) {
  test(`正文那一条：直接改、刷新还在 → 撤销 AI 的一处 → 恢复 AI 原稿 → 再改、采纳写的是改过的 → 撤回回到原样${fallback ? "（首行缩进 2 字、不认 each-line 的兜底）" : ""}`, async ({ page, world }) => {
    test.setTimeout(180_000);
    if (fallback) {
      await withIndent(page, 2);
      await withoutEachLine(page);
    }
    const [[itemId]] = await proposeToolRounds(world, {
      threadId: "e2e-inline-edit-text",
      chapterId: "c3",
      rounds: [[{ tool: "propose_text_change", args: { chapter_id: "c3", action: "replace_exact", exact_text: BOOK_SENTENCE, new_text: AI_SENTENCE, rationale: "正文一处" } }]],
    });
    page.on("dialog", (dialog) => void dialog.accept());
    await enterLive(page, 1);

    // —— 正文预览是能改的那一块；AI 的两处改动（「未拆」→「撕开」、「一角」→「半边」）各是一处 ——
    const article = manuscript(page);
    await expect(article).toHaveAttribute("contenteditable", "true");
    expect(await shownAfter(article)).toContain(AI_SENTENCE);
    const added = article.locator('[data-diff="added"]');
    await expect(added).toHaveText(["撕开", "半边"]);
    // 兜底那一遍：正文预览里每段开头那个缩进的占位真在（兜底真走到了），预览里没写 each-line；原样那一遍一个占位都没有。
    const indents = await article.locator("[data-paragraph-indent]").count();
    if (fallback) expect(indents).toBeGreaterThan(0);
    else expect(indents).toBe(0);
    expect(await article.evaluate((node) => getComputedStyle(node).textIndent)).toBe(fallback ? "40px" : "0px");
    if (!fallback) await shoot(page, "1-ai-proposal.png");

    // —— 在「半边」后面打字：存上（PATCH 200）、后台那一份是改过的、AI 原稿留着 ——
    await typeAtEnd(page, added.nth(1), "了", itemId);
    await expect.poll(async () => (await itemOf(page, world, itemId)).payload.text).toBe("手里那封撕开的信已经被潮气浸透半边了");
    const edited = await itemOf(page, world, itemId);
    expect(edited.editedByAuthor).toBe(true);
    expect(edited.originalPayload?.text).toBe(AI_SENTENCE);
    // 作者自己打的那个字原位标绿（不另起一块）：「半边了」一整块绿。
    await expect(article.locator('[data-diff="added"]')).toHaveText(["撕开", "半边了"]);
    await expect(card(page, itemId).locator("[data-author-edited]")).toBeVisible();
    if (!fallback) await shoot(page, "2-author-typed.png");

    // —— 刷新：改的字还在 ——
    await page.reload();
    await enterLive(page, 1);
    expect(await shownAfter(manuscript(page))).toContain("手里那封撕开的信已经被潮气浸透半边了");
    await expect(card(page, itemId).locator("[data-author-edited]")).toBeVisible();

    // —— 移到 AI 改的那一处「撕开」：气泡「撤销这一处」→ 那一处回到书里的「未拆」，「半边了」不动 ——
    const first = manuscript(page).locator('[data-diff="added"]', { hasText: "撕开" });
    await first.hover();
    const bubble = page.getByRole("tooltip");
    await expect(bubble.getByRole("button", { name: "撤销这一处" })).toBeVisible();
    if (!fallback) {
      await shoot(page, "3-undo-bubble.png");
      /*
        `shoot` 先把鼠标挪到角上（截图不带悬停态），离开那一处 220 ms 气泡就收起（`variants/diffEditing.tsx` 的 `hideSoon`）：截图慢过 220 ms 时
        气泡已经没了，下面那一下点空、一直等到超时（gate-2 @f400cea：截图那一步 0.3 s，红在 :245）。截完移回那一处、等气泡出来再点。
      */
      await first.hover();
      await expect(bubble.getByRole("button", { name: "撤销这一处" })).toBeVisible();
    }
    const undone = page.waitForResponse((response) => response.url().includes(`/change-items/${itemId}/payload`) && response.request().method() === "PATCH");
    await bubble.getByRole("button", { name: "撤销这一处" }).click();
    expect((await undone).status()).toBe(200);
    await expect.poll(async () => (await itemOf(page, world, itemId)).payload.text).toBe("手里那封未拆的信已经被潮气浸透半边了");
    expect(await shownAfter(manuscript(page))).toContain("手里那封未拆的信已经被潮气浸透半边了");
    await expect(manuscript(page).locator('[data-diff="added"]')).toHaveText(["半边了"]);

    // 刷新还是这样。
    await page.reload();
    await enterLive(page, 1);
    expect(await shownAfter(manuscript(page))).toContain("手里那封未拆的信已经被潮气浸透半边了");

    // —— 卡上「看 AI 原稿」：对照的是 AI 那一份；「恢复 AI 原稿」→ 后台、屏幕都回到 AI 那一份，「作者已改」没了 ——
    const row = card(page, itemId).locator("[data-author-edit-row]");
    await row.getByRole("button", { name: "看 AI 原稿" }).click();
    await expect(card(page, itemId).locator("[data-ai-original]")).toContainText("撕开");
    const reset = page.waitForResponse((response) => response.url().includes(`/change-items/${itemId}/payload/reset`));
    await row.getByRole("button", { name: "恢复 AI 原稿" }).click();
    expect((await reset).status()).toBe(200);
    await expect.poll(async () => (await itemOf(page, world, itemId)).payload.text).toBe(AI_SENTENCE);
    expect((await itemOf(page, world, itemId)).editedByAuthor).toBe(false);
    await expect.poll(async () => shownAfter(manuscript(page))).toContain(AI_SENTENCE);
    await expect(card(page, itemId).locator("[data-author-edited]")).toHaveCount(0);

    // —— 再改一处（「半边」后面加「了」）→ 采纳：书里是改过的那一份 ——
    await typeAtEnd(page, manuscript(page).locator('[data-diff="added"]', { hasText: "半边" }), "了", itemId);
    await expect.poll(async () => (await itemOf(page, world, itemId)).payload.text).toBe("手里那封撕开的信已经被潮气浸透半边了");
    await expect(capsule(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
    await capsule(page).getByRole("button", { name: "应用", exact: true }).click();
    await expect.poll(async () => (await bookOf(page, world)).chapters.find((one) => one.id === "c3")?.text ?? "").toContain("手里那封撕开的信已经被潮气浸透半边了。");
    // 书先写进去，「已采纳」那一笔随后才记（采纳链：写书、等落定、记状态）。
    await expect.poll(async () => (await itemOf(page, world, itemId)).status, { timeout: 15_000 }).toBe("adopted");

    // —— 撤回：书里回到原样 ——
    await card(page, itemId).getByRole("button", { name: "撤回", exact: true }).click();
    await expect.poll(async () => (await bookOf(page, world)).chapters.find((one) => one.id === "c3")?.text ?? "").toContain(`${BOOK_SENTENCE}。`);
  });
}

test("设定卡描述：直接改、刷新还在、采纳写的是改过的", async ({ page, world }) => {
  test.setTimeout(180_000);
  const [[itemId]] = await proposeToolRounds(world, {
    threadId: "e2e-inline-edit-card",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_card",
          args: {
            action: "set_description",
            id: "k1",
            at: "origin",
            title: null,
            card_type: null,
            description: "巡夜司夜官。三年前曾在北衙抄档，肩上带伤。",
            exists_from: null,
            exists_until: null,
            rationale: "设定卡一格",
          },
        },
      ],
    ],
  });
  await enterLive(page, 1);
  const cell = page.locator("[data-live-card-text] [data-diff-edit]");
  await expect(cell).toHaveAttribute("contenteditable", "true");
  await typeAtEnd(page, cell.locator('[data-diff="added"]').last(), "从不提起", itemId);
  await expect.poll(async () => (await itemOf(page, world, itemId)).payload.description).toBe("巡夜司夜官。三年前曾在北衙抄档，肩上带伤。从不提起");
  await shoot(page, "4-card-typed.png");

  await page.reload();
  await enterLive(page, 1);
  expect(await shownAfter(page.locator("[data-live-card-text] [data-diff-edit]"))).toContain("肩上带伤。从不提起");
  await expect(card(page, itemId).locator("[data-author-edited]")).toBeVisible();

  await expect(capsule(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
  await capsule(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect
    .poll(async () => (await bookOf(page, world)).concepts.find((one) => one.id === "k1")?.description)
    .toBe("巡夜司夜官。三年前曾在北衙抄档，肩上带伤。从不提起");
});

const STILL_SAVING = "改的字还在存，存好再应用";

/**
 * 后端停住（README 第 1 条：不拦网络，只让回包晚到），在「半边」后面打一个字，等停手之后那一趟存**发出去**——它回不来，字就一直「还在存」。交回
 * 等它回来的那一个（`resumeBackend()` 之后才等得到）。**装在对象里交回**：async 函数直接 return 一个 Promise 会被摊平，`await` 这个函数就成了等
 * 那一趟回来——后端还停着，等到超时。
 */
async function typeWhileBackendPaused(page: Page, world: World, itemId: string) {
  world.pauseBackend();
  const saving = page.waitForRequest((request) => request.url().includes(`/change-items/${itemId}/payload`) && request.method() === "PATCH");
  await caretAtEnd(manuscript(page).locator('[data-diff="added"]', { hasText: "半边" }));
  await page.keyboard.type("了");
  await saving;
  return {
    saved: page.waitForResponse((response) => response.url().includes(`/change-items/${itemId}/payload`) && response.request().method() === "PATCH", {
      timeout: 30_000,
    }),
  };
}

test("改的字还没存上时「应用」「一次同意」都按不下去：那一趟存被拖住时卡上、胶囊上的「应用」和胶囊上的 ✓✓ 都灰掉、说为什么，胶囊条上的按钮不挪，书里一个字没变；存上了再应用，写的是改过的", async ({
  page,
  world,
}) => {
  test.setTimeout(180_000);
  const [[itemId]] = await proposeChapterThree(world, "e2e-inline-edit-unsaved");
  await enterLive(page, 1);
  const cardApply = card(page, itemId).getByRole("button", { name: "应用", exact: true });
  const deckApply = capsule(page).getByRole("button", { name: "应用", exact: true });
  const checkAll = capsule(page).getByRole("button", { name: "连同前面的一起同意", exact: true });
  // 三颗本来都按得下去：不然下面「按不下去」问不到那几道闸门。
  await expect(cardApply).toBeEnabled({ timeout: 15_000 });
  await expect(deckApply).toBeEnabled();
  await expect(checkAll).toBeEnabled();
  const checkAllTitle = await checkAll.getAttribute("title");
  expect(checkAllTitle).toBe("同意第 1 处里还待处理的 1 条");
  const checkAllAt = (await checkAll.boundingBox())?.x;
  expect(checkAllAt).toBeDefined();
  const sent = await recordWrites(page);

  const { saved } = await typeWhileBackendPaused(page, world, itemId);

  // 卡上那颗：灰掉，悬停说为什么；硬点一下（灰掉的按钮浏览器不派 click）。
  await expect(cardApply).toBeDisabled();
  await expect(cardApply).toHaveAttribute("title", STILL_SAVING);
  await cardApply.click({ force: true });
  // 胶囊上那颗：照样摆着，灰掉、说同一句（~~不摆~~：作者一边打字它一边忽隐忽现）；硬点一下。
  await expect(deckApply).toBeDisabled();
  await expect(deckApply).toHaveAttribute("title", STILL_SAVING);
  await deckApply.click({ force: true });
  // 胶囊上的 ✓✓：要同意的这一条字还没存上，灰掉、说同一句。点下去会怎样问的是下一条。
  await expect(checkAll).toBeDisabled();
  await expect(checkAll).toHaveAttribute("title", STILL_SAVING);
  // 胶囊条上的按钮不挪：「应用」还在原处，排在它后面的 ✓✓ 也就没有往前挤。
  expect((await checkAll.boundingBox())?.x).toBe(checkAllAt);
  await shoot(page, "5-unsaved-apply-locked.png");
  // 这一段里页面只发了那一趟存：没有写书，没有记「已采纳」。
  expect(sent.map((one) => `${one.method} ${one.path}`)).toEqual([`PATCH /api/change-items/${itemId}/payload`]);

  // —— 续上：那一趟存回来；书里一个字没变，条目还是待处理，存下的是改过的那一份 ——
  world.resumeBackend();
  expect((await saved).status()).toBe(200);
  expect((await bookOf(page, world)).chapters.find((one) => one.id === "c3")?.text ?? "").toContain(`${BOOK_SENTENCE}。`);
  const pending = await itemOf(page, world, itemId);
  expect(pending.status).toBe("pending");
  expect(pending.payload.text).toBe("手里那封撕开的信已经被潮气浸透半边了");

  // —— 存上了：三颗都按得下去，不再说「还在存」→ 点卡上「应用」：书里是改过的那一份 ——
  await expect(deckApply).toBeEnabled({ timeout: 15_000 });
  await expect(deckApply).toHaveAttribute("title", "应用");
  await expect(checkAll).toBeEnabled();
  await expect(checkAll).toHaveAttribute("title", checkAllTitle!);
  await expect(cardApply).toBeEnabled();
  await expect(cardApply).not.toHaveAttribute("title");
  await cardApply.click();
  await expect.poll(async () => (await bookOf(page, world)).chapters.find((one) => one.id === "c3")?.text ?? "").toContain("手里那封撕开的信已经被潮气浸透半边了。");
  await expect.poll(async () => (await itemOf(page, world, itemId)).status, { timeout: 15_000 }).toBe("adopted");
});

/*
  ✓✓ 灰没灰问的是上一条；这一条问点下去之后书里写了什么，所以**不先断它灰着**：灰掉那一道和 `adopt()` 里那道兜底各守一层，兜底那一层得单独
  问得到——两道都拆掉时，红要红在「书里是 AI 原稿」这一句上，不是红在上一条的「没灰」上。
*/
test("一次同意（✓✓）：字没存上时点下去，书里一个字不动、条目照旧待处理；存上了照常能用，写进书的是改过的那一份", async ({ page, world }) => {
  test.setTimeout(180_000);
  const [[itemId]] = await proposeChapterThree(world, "e2e-inline-edit-unsaved-check-all");
  await enterLive(page, 1);
  const checkAll = capsule(page).getByRole("button", { name: "连同前面的一起同意", exact: true });
  await expect(checkAll).toBeEnabled({ timeout: 15_000 });

  const { saved } = await typeWhileBackendPaused(page, world, itemId);
  // 硬点一下：灰着就什么都不发生；万一按得下去，采纳那几笔排在停住的后端上，续上之后才落。
  await checkAll.click({ force: true });

  world.resumeBackend();
  expect((await saved).status()).toBe(200);
  // 落标：真开跑了的话，胶囊下面「正在应用 0 / 1」一直挂到那一趟走完（点下去那一拍就画上了）；没开跑，这一句本来就不在。
  await expect(page.getByText(/正在应用 \d+ \/ \d+/)).toHaveCount(0, { timeout: 15_000 });
  // 书里一个字不动（不是 AI 原稿），条目照旧待处理，存下的是改过的那一份。
  expect((await bookOf(page, world)).chapters.find((one) => one.id === "c3")?.text ?? "").toContain(`${BOOK_SENTENCE}。`);
  const pending = await itemOf(page, world, itemId);
  expect(pending.status).toBe("pending");
  expect(pending.payload.text).toBe("手里那封撕开的信已经被潮气浸透半边了");

  // —— 存上了：✓✓ 照常能用 → 写进书的是改过的那一份 ——
  await expect(checkAll).toBeEnabled({ timeout: 15_000 });
  await checkAll.click();
  await expect.poll(async () => (await bookOf(page, world)).chapters.find((one) => one.id === "c3")?.text ?? "").toContain("手里那封撕开的信已经被潮气浸透半边了。");
  await expect.poll(async () => (await itemOf(page, world, itemId)).status, { timeout: 15_000 }).toBe("adopted");
});

/**
 * 存上之后那一趟清单重读**晚到**（CONTROL 10-20 返修：改了提议、存上了马上点「应用」，书里写的是 AI 原稿——采纳拿的是清单里那一条，要等重读回来才是新的）。
 *
 * 这一处用了 `page.route`：README 第 1 条不许拦网络，这一张返修单点名要这样拉开那个窗口（「route 截住、晚一点再放，别拦 PATCH 本身」）。守着那一条的意思：
 * 只截写 payload 那一趟（存的 PATCH、恢复原稿的 POST）发出去之后的清单重读（`GET /change-sets?…&includeItems=true`，组和条目一趟读完；~~`GET /change-sets/{id}/items`~~：12-29 起不再逐组读），写的那一趟不碰；当场 `route.fetch()` 问后端，回包原样、是那一刻的，只是扣 `ms` 毫秒
 * （或者等「应用」那一下点完）再交——~~扣着请求晚些再 `continue()`~~：那时后端早写下了，拿回来的已经是新的，拉不出这个窗口（memory「偶发红先拉长那一步」）。
 * `holds()`：真扣到过几趟（扣不到，这一条就没问到那个窗口）。
 *
 * `stop()`：放行，并且**撤掉这一截**（`unrouteAll({ behavior: "wait" })`：等在路上那一趟交完再撤），之后的请求一趟都不再截。~~放行了就留着~~：撤回带出来的
 * 那几趟重读照样被它截，测试走完、页面关掉那一刻正好有一趟在半路，`fulfill` 落在关掉的页面上（`Fetch response has been disposed`），算成这一条红——
 * 5b970d0 的门槛里 ✓✓ 那一遍红过一次。
 */
async function holdListReadsAfterSave(page: Page, itemId: string, ms = 2_000) {
  let armed = false;
  let holds = 0;
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  page.on("request", (request) => {
    if (request.method() !== "GET" && request.url().includes(`/change-items/${itemId}/payload`)) armed = true;
  });
  await page.route(/\/api\/change-sets\?(?:.*&)?includeItems=true/, async (route) => {
    if (!armed || route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    holds += 1;
    await Promise.race([gate, new Promise((resolve) => setTimeout(resolve, ms))]);
    await route.fulfill({ response });
  });
  return {
    holds: () => holds,
    stop: async () => {
      release();
      await page.unrouteAll({ behavior: "wait" });
    },
  };
}

/*
  存上了、清单还没读到那一份：「应用」/ ✓✓ **一能按就点**（`click` 自己等到按得下去的那一刻）。拖住的那一趟重读 2 秒以后才交：修好的话那 2 秒里按不下去，读到了
  才放开，写进书的是改过的那一份；没修的话 PATCH 一回来就按得下去，点下去写进书的是 AI 原稿（CONTROL 那次门槛就红在这里）。之后撤回，书里回到原文。
*/
for (const [via, button] of [
  ["胶囊上的「应用」", "应用"],
  ["胶囊上的 ✓✓「连同前面的一起同意」", "连同前面的一起同意"],
] as const) {
  test(`存上了、清单重读还没回来时${via}一能按就点：写进书的是改过的那一份、记成已采纳，撤回回到原文`, async ({ page, world }) => {
    test.setTimeout(180_000);
    const [[itemId]] = await proposeChapterThree(world, `e2e-inline-edit-stale-${button === "应用" ? "apply" : "check-all"}`);
    page.on("dialog", (dialog) => void dialog.accept());
    await enterLive(page, 1);
    const press = capsule(page).getByRole("button", { name: button, exact: true });
    await expect(press).toBeEnabled({ timeout: 15_000 });
    const hold = await holdListReadsAfterSave(page, itemId);

    // 在「半边」后面打「了」，等那一趟存回来（PATCH 200）；存上之后那一趟重读被扣着。
    await typeAtEnd(page, manuscript(page).locator('[data-diff="added"]', { hasText: "半边" }), "了", itemId);
    await expect.poll(async () => (await itemOf(page, world, itemId)).payload.text).toBe("手里那封撕开的信已经被潮气浸透半边了");
    await press.click({ timeout: 15_000 });
    await hold.stop();
    expect(hold.holds()).toBeGreaterThan(0);

    await expect.poll(async () => (await bookOf(page, world)).chapters.find((one) => one.id === "c3")?.text ?? "", { timeout: 20_000 }).toContain(
      "手里那封撕开的信已经被潮气浸透半边了。",
    );
    await expect.poll(async () => (await itemOf(page, world, itemId)).status, { timeout: 15_000 }).toBe("adopted");

    // 撤回：采纳记录和写进书的是同一份，撤得回，书里回到原文、条目回到待处理（撤回之后能再采纳）。
    await card(page, itemId).getByRole("button", { name: "撤回", exact: true }).click();
    await expect.poll(async () => (await bookOf(page, world)).chapters.find((one) => one.id === "c3")?.text ?? "").toContain(`${BOOK_SENTENCE}。`);
    await expect.poll(async () => (await itemOf(page, world, itemId)).status).toBe("pending");
  });
}

/*
  恢复 AI 原稿那一路同一个窗口：恢复那一趟在路上、回来了清单还没读到 AI 那一份之前，「应用」按不下去。没守的话按下去写进书的是作者改过的那一份——作者刚说了
  「不要我改的了」。
*/
test("恢复 AI 原稿之后、清单重读还没回来时胶囊上的「应用」一能按就点：写进书的是 AI 原稿，不是改过的那一份", async ({ page, world }) => {
  test.setTimeout(180_000);
  const [[itemId]] = await proposeChapterThree(world, "e2e-inline-edit-stale-reset");
  await enterLive(page, 1);
  const press = capsule(page).getByRole("button", { name: "应用", exact: true });
  // 先改一处、存上、清单读到改过的那一份（「应用」放开了）。
  await typeAtEnd(page, manuscript(page).locator('[data-diff="added"]', { hasText: "半边" }), "了", itemId);
  await expect(press).toBeEnabled({ timeout: 15_000 });
  await expect(card(page, itemId).locator("[data-author-edited]")).toBeVisible();

  const hold = await holdListReadsAfterSave(page, itemId);
  const row = card(page, itemId).locator("[data-author-edit-row]");
  await row.getByRole("button", { name: "看 AI 原稿" }).click();
  await row.getByRole("button", { name: "恢复 AI 原稿" }).click();
  await press.click({ timeout: 15_000 });
  await hold.stop();
  expect(hold.holds()).toBeGreaterThan(0);

  await expect.poll(async () => (await bookOf(page, world)).chapters.find((one) => one.id === "c3")?.text ?? "", { timeout: 20_000 }).toContain(`${AI_SENTENCE}。`);
  expect((await bookOf(page, world)).chapters.find((one) => one.id === "c3")?.text ?? "").not.toContain("半边了");
  await expect.poll(async () => (await itemOf(page, world, itemId)).status, { timeout: 15_000 }).toBe("adopted");
});

test("正文那一种只收这一条管的那一截①：光标落在那一截外面（整章最前头）打字——不收、照原样重画、不存", async ({ page, world }) => {
  test.setTimeout(180_000);
  const [[itemId]] = await proposeChapterThree(world, "e2e-inline-edit-outside-type");
  await enterLive(page, 1);
  const article = manuscript(page);
  await expect(article).toHaveAttribute("contenteditable", "true");
  // 整章最前头那一片锁着（这一条管的那一截在第三章中间）：夹具得真有「外面」，不然问不到。
  await expect(article.locator(":scope > [data-edit-locked]").first()).toBeAttached();
  const shown = await shownAfter(article);
  expect(shown).toContain(AI_SENTENCE);
  const sent = await recordWrites(page);
  const inputs = await recordInputs(page);

  await article.evaluate((element) => {
    element.focus({ preventScroll: true });
    const range = document.createRange();
    range.setStart(element, 0);
    range.collapse(true);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.keyboard.type("某");
  // 浏览器真把「某」排在了整章最前头（锁着的那一片前面）。
  await expect.poll(async () => (await inputs()).at(0)?.startsWith("某")).toBe(true);
  // 不收：照原样重画（「某」没了，一字不差）。
  await expect.poll(async () => shownAfter(manuscript(page))).toBe(shown);
  await onlySaveIsTheLandmark(page, world, itemId, sent);
});

test("正文那一种只收这一条管的那一截②：全选连那一截外面一起删——不收、照原样重画、不存", async ({ page, world }) => {
  test.setTimeout(180_000);
  const [[itemId]] = await proposeChapterThree(world, "e2e-inline-edit-outside-delete");
  await enterLive(page, 1);
  const article = manuscript(page);
  await expect(article).toHaveAttribute("contenteditable", "true");
  const shown = await shownAfter(article);
  expect(shown).toContain(AI_SENTENCE);
  const chapterHead = shown.slice(0, 8);
  const sent = await recordWrites(page);
  const inputs = await recordInputs(page);

  await caretAtEnd(article.locator('[data-diff="added"]', { hasText: "半边" }));
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.press("Backspace");
  // 浏览器真把锁着的那几片一起删了（整章开头那几个字不在了）。
  await expect.poll(async () => (await inputs()).at(0)?.includes(chapterHead)).toBe(false);
  // 不收：照原样重画。
  await expect.poll(async () => shownAfter(manuscript(page))).toBe(shown);
  await onlySaveIsTheLandmark(page, world, itemId, sent);
});

/** 第三章「青绫纸」改名：AI 给「青绫信笺」。 */
const CHAPTER_AI_TITLE = "青绫信笺";
/** 第三章第一拍「雨停」（b4）改名：AI 给「雨歇」。 */
const BEAT_AI_TITLE = "雨歇";

const chapterOf = (book: Book, chapterId: string) => book.chapters.find((one) => one.id === chapterId);
const beatTitleOf = (book: Book, beatId: string) => book.chapters.flatMap((one) => one.beats).find((one) => one.id === beatId)?.title;

/** 能改的那一块里作者手上的字（删掉的那几截不算）：`textContent`，行尾的空格浏览器存成不换行空格，`innerText` 会把普通空格折掉。 */
async function typedText(host: Locator): Promise<string> {
  return host.evaluate((element) => {
    const clone = element.cloneNode(true) as HTMLElement;
    clone.querySelectorAll("[data-edit-skip]").forEach((one) => one.remove());
    return (clone.textContent ?? "").replaceAll(String.fromCharCode(0x200b), "");
  });
}

/** 光标是不是停在能改的那一块最末尾（光标前面的字 = 整块的字）。 */
async function caretAtTail(host: Locator): Promise<boolean> {
  return host.evaluate((element) => {
    const selection = document.getSelection();
    if (selection === null || selection.focusNode === null || !element.contains(selection.focusNode)) return false;
    const range = document.createRange();
    range.setStart(element, 0);
    range.setEnd(selection.focusNode, selection.focusOffset);
    const before = document.createElement("div");
    before.append(range.cloneContents());
    before.querySelectorAll("[data-edit-skip]").forEach((one) => one.remove());
    const whole = element.cloneNode(true) as HTMLElement;
    whole.querySelectorAll("[data-edit-skip]").forEach((one) => one.remove());
    return (before.textContent ?? "") === (whole.textContent ?? "");
  });
}

/**
 * 在能改的那一块最前头 / 最末尾落光标、打字（真键盘），等那一趟存回来。~~落在最后一块新增的字后面~~（`typeAtEnd`）：逐字 diff 的最后一块新增不一定在
 * 名字末尾（「物件 → 器物」是增「器」、留「物」、删「件」），打出来就插在了中间。
 */
async function typeAtEdge(page: Page, host: Locator, edge: "start" | "end", text: string, itemId: string) {
  const saved = page.waitForResponse(
    (response) => response.url().includes(`/change-items/${itemId}/payload`) && response.request().method() !== "GET",
    { timeout: 20_000 },
  );
  await host.evaluate((element, atEnd) => {
    (element as HTMLElement).focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(element);
    range.collapse(!atEnd);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  }, edge === "end");
  await page.keyboard.type(text);
  expect((await saved).status()).toBe(200);
}

test("改章名：新章名在正文抬头那一处直接改（末尾打了空格停手：不冒「没存上」、存进去的去掉空格）→ 存上、刷新还在 → 采纳写进书的是改过的名字 → 撤回回到原名（侧栏章那一行照旧只读）", async ({
  page,
  world,
}) => {
  test.setTimeout(180_000);
  const [[itemId]] = await proposeToolRounds(world, {
    threadId: "e2e-inline-edit-chapter-title",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_chapter",
          args: { action: "rename", id: "c3", volume_id: null, after_id: null, title: CHAPTER_AI_TITLE, text: null, outline: null, rationale: "章名" },
        },
      ],
    ],
  });
  page.on("dialog", (dialog) => void dialog.accept());
  await enterLive(page, 1);

  // —— 抬头那一处能改；侧栏章那一行（选章的按钮）照旧只读：一个名字只开一处 ——
  const heading = () => page.getByRole("heading", { level: 1 }).locator("[data-live-chapter-title]");
  const cell = heading().locator("[data-diff-edit]");
  await expect(cell).toHaveAttribute("contenteditable", "true");
  expect(await shownAfter(cell)).toBe(CHAPTER_AI_TITLE);
  await expect(page.locator('[data-tree-row="c3"] [data-diff="added"]').first()).toBeVisible();
  await expect(page.locator('[data-tree-row="c3"] [data-diff-edit]')).toHaveCount(0);

  // —— 在新名字末尾打「残页」和一个空格、停手：存上（不是 422「没存上」），后台那一份是去掉空格的、AI 原稿留着；屏幕上那个空格还在、光标没跳 ——
  await typeAtEnd(page, cell.locator('[data-diff="added"]').last(), "残页 ", itemId);
  await expect(page.locator("[data-edit-failure]")).toHaveCount(0);
  await expect.poll(async () => (await itemOf(page, world, itemId)).payload.title).toBe("青绫信笺残页");
  expect(await typedText(cell)).toMatch(/^青绫信笺残页[ \u00a0]$/);
  expect(await caretAtTail(cell)).toBe(true);
  const edited = await itemOf(page, world, itemId);
  expect(edited.editedByAuthor).toBe(true);
  expect(edited.originalPayload?.title).toBe(CHAPTER_AI_TITLE);
  await expect(card(page, itemId).locator("[data-author-edited]")).toBeVisible();
  await shoot(page, "6-chapter-title-typed.png");

  // —— 刷新：改的名字还在 ——
  await page.reload();
  await enterLive(page, 1);
  expect(await shownAfter(heading().locator("[data-diff-edit]"))).toBe("青绫信笺残页");
  await expect(card(page, itemId).locator("[data-author-edited]")).toBeVisible();

  // —— 采纳：书里章名是改过的那一个 ——
  await expect(capsule(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
  await capsule(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect.poll(async () => chapterOf(await bookOf(page, world), "c3")?.title).toBe("青绫信笺残页");
  await expect.poll(async () => (await itemOf(page, world, itemId)).status, { timeout: 15_000 }).toBe("adopted");

  // —— 撤回：回到原名 ——
  await card(page, itemId).getByRole("button", { name: "撤回", exact: true }).click();
  await expect.poll(async () => chapterOf(await bookOf(page, world), "c3")?.title).toBe("青绫纸");
});

test("改节拍标题：新名字在左栏那一拍那一行直接改 → 存上、刷新还在 → 采纳写进书的是改过的名字 → 撤回回到原名", async ({ page, world }) => {
  test.setTimeout(180_000);
  const [[itemId]] = await proposeToolRounds(world, {
    threadId: "e2e-inline-edit-beat-title",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_beat",
          args: {
            action: "rename",
            id: "b4",
            chapter_id: null,
            after_id: null,
            title: BEAT_AI_TITLE,
            range_text: null,
            color: null,
            tail_following: null,
            rationale: "节拍名",
          },
        },
      ],
    ],
  });
  page.on("dialog", (dialog) => void dialog.accept());
  await enterLive(page, 1);

  // —— 那一拍那一行的名字能改（只有名字那一格；这一行其余的地方照旧点了选这一拍）——
  const cell = () => page.locator('[data-beat-row="b4"] [data-live-beat-title] [data-diff-edit]');
  await expect(cell()).toHaveAttribute("contenteditable", "true");
  expect(await shownAfter(cell())).toBe(BEAT_AI_TITLE);

  // —— 在新名字末尾打字：存上，后台那一份是改过的、AI 原稿留着 ——
  await typeAtEnd(page, cell().locator('[data-diff="added"]').last(), "之夜", itemId);
  await expect.poll(async () => ((await itemOf(page, world, itemId)).payload.after as { title: string }).title).toBe("雨歇之夜");
  const edited = await itemOf(page, world, itemId);
  expect(edited.editedByAuthor).toBe(true);
  expect((edited.originalPayload?.after as { title: string }).title).toBe(BEAT_AI_TITLE);
  // 点在名字上是落光标，不是选这一拍、开那一行自己的改名框。
  await expect(page.locator('[data-beat-row="b4"] input')).toHaveCount(0);
  await expect(card(page, itemId).locator("[data-author-edited]")).toBeVisible();
  await shoot(page, "7-beat-title-typed.png");

  // —— 刷新：改的名字还在 ——
  await page.reload();
  await enterLive(page, 1);
  expect(await shownAfter(cell())).toBe("雨歇之夜");

  // —— 采纳：书里这一拍叫改过的那个名字 ——
  await expect(capsule(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
  await capsule(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect.poll(async () => beatTitleOf(await bookOf(page, world), "b4")).toBe("雨歇之夜");
  await expect.poll(async () => (await itemOf(page, world, itemId)).status, { timeout: 15_000 }).toBe("adopted");

  // —— 撤回：回到原名 ——
  await card(page, itemId).getByRole("button", { name: "撤回", exact: true }).click();
  await expect.poll(async () => beatTitleOf(await bookOf(page, world), "b4")).toBe("雨停");
});

test("改分类名：两头打了空格停手 → 不冒「没存上」、存进去的是去掉空格的、屏幕上的字不动 → 采纳写进书的是改过的名字 → 撤回回到原名", async ({ page, world }) => {
  test.setTimeout(180_000);
  const categories = async () =>
    ((await (await page.request.get(`${world.baseURL}/api/card-categories`)).json()) as { cardCategories: { id: string; kind: string; name: string }[] }).cardCategories;
  const objectsId = (await categories()).find((one) => one.kind === "concept" && one.name === "物件")?.id;
  expect(objectsId).toBeDefined();
  const nameOf = async () => (await categories()).find((one) => one.id === objectsId)?.name;
  const [[itemId]] = await proposeToolRounds(world, {
    threadId: "e2e-inline-edit-category-name",
    chapterId: "c3",
    rounds: [
      [
        {
          tool: "propose_card_category",
          args: { action: "rename", kind: null, id: objectsId, name: "器物", after_id: null, description: null, template: null, fields: null, rationale: "分类名" },
        },
      ],
    ],
  });
  page.on("dialog", (dialog) => void dialog.accept());
  await enterLive(page, 1);

  const cell = page.locator("[data-live-category-name] [data-diff-edit]");
  await expect(cell).toHaveAttribute("contenteditable", "true");
  expect(await typedText(cell)).toBe("器物");

  // —— 末尾打「志」和一个空格、最前头打一个空格，各停一次手：两趟都存上（不是 422）；屏幕上两头的空格都还在。存进去的是什么放到最后问（见那里）——
  await typeAtEdge(page, cell, "end", "志 ", itemId);
  await typeAtEdge(page, cell, "start", " ", itemId);
  await expect(page.locator("[data-edit-failure]")).toHaveCount(0);
  expect(await typedText(cell)).toMatch(/^[ \u00a0]器物志[ \u00a0]$/);
  await shoot(page, "8-category-name-spaces.png");

  // —— 采纳：书里分类叫「器物志」 ——
  await expect(capsule(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
  await capsule(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect.poll(nameOf).toBe("器物志");
  await expect.poll(async () => (await itemOf(page, world, itemId)).status, { timeout: 15_000 }).toBe("adopted");

  // —— 撤回：回到原名（存进去的要是带着空格，书里写的是去掉空格的，撤回判它「被改过了」、撤不回） ——
  await card(page, itemId).getByRole("button", { name: "撤回", exact: true }).click();
  await expect.poll(nameOf).toBe("物件");
  /*
    存进去的是去掉空格的「器物志」（撤回不动存下的那一份）。**放在最后问**：前后两道（前端存之前规整、后端拒没规整的）都拆掉时，单子要红的是作者真撞上的
    那一下——撤回撤不回；这一句放在前面，那一种红在这里，撤回那一步就没被问到。
  */
  expect((await itemOf(page, world, itemId)).payload.name).toBe("器物志");
});
