import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { readChapterTextFromDisk } from "./lib/db";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";

/**
 * 外面改了正在写的这一章之后，光标在哪（单子 order-fe-editor-b2 第一条；exp 11-03 审 main b0f3444 的 W1 / H2）。
 *
 * ~~外面改字一律清选区~~：重铺以后焦点还在、选区没了，Chrome 把光标放到 0，接着打的字存在章首——长章末尾 ⌘Z 之后打的字，存下的正文以它开头。
 * 现在编辑区有焦点时光标跟过去：⌘Z / ⇧⌘Z 落在撤回 / 重做的那一处末尾；别的外面改字照原来的光标换算（改动在前面跟着挪长度差）。
 *
 * 每一条都**不点任何地方**接着打（`enter-paragraphs.spec.ts` 里 ⌘Z 之后先点一下再打的那几条照留）。真浏览器、产品原样的后端，不拦网络
 * （README 第 1 条）。外面改字那一条用一条真的外面改字：全自动模式里替身采纳第 3 章开头那一句的改写（同 `auto-mode.spec.ts`），作者那时光标停在
 * 最后一段中间。第三条是外面一次改了两处（单子 order-fe-editor-r 第二条）：光标停在两处之间没动的那一段里，照原样留在那里。
 */
const MODELS = ["model-a"];
const THREAD = "e2e-editor-outside-caret";
const ORIGINAL = "雨落到第三更才停";
const PROPOSED = "雨下到三更才歇";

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
// 高一点：样例书第 3 章整章摆得下、不压在底下浮着的协作栏后面（`clickBefore`）。
test.use({ viewport: { width: 1440, height: 1300 } });

const editor = (page: Page): Locator => page.getByRole("textbox", { name: "章节正文" });
const saveStatus = (page: Page): Locator => page.getByRole("banner").getByText(/^(已保存|保存中|未保存)$/);
const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
const modeTrigger = (page: Page): Locator => page.getByRole("button", { name: /^AI 模式：/ }).filter({ visible: true }).first();
const seededCard = (page: Page): Locator =>
  sidebar(page).locator('article[data-round-index="0"] [data-proposed-item-id] li[data-fold-block]').first();
/** mac 上撤销是 ⌘Z、重做 ⇧⌘Z，别处 Ctrl。 */
const UNDO = process.platform === "darwin" ? "Meta+z" : "Control+z";
const REDO = process.platform === "darwin" ? "Meta+Shift+z" : "Control+Shift+z";
/** 撤销那一摞按停顿合并（`draftHistory.ts` 的 `DRAFT_HISTORY_PAUSE_MS` 700ms）：停这么久，下一段字另起一格。 */
const HISTORY_PAUSE = 1_000;

/** 一章三百段（单个换行分段，同作者那本），每段几十个字：章末在一屏以外很远。 */
const LONG = Array.from({ length: 300 }, (_, index) => `第${index + 1}段，巡夜司廊下的雨一直没停，沈砚把那封信又看了一遍。`).join("\n");

async function openChapter(page: Page, title: string) {
  await page.getByRole("complementary").first().getByText(title, { exact: true }).first().click();
  await expect(editor(page)).toBeVisible();
}

/** 光标放到这一章末尾、焦点进正文，末尾滚进视野（作者正写到这里）。 */
async function caretAtEnd(page: Page) {
  await editor(page).evaluate((root) => {
    (root as HTMLElement).focus();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let last: Text | null = null;
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) last = node as Text;
    if (last === null) throw new Error("正文里一个字都没有");
    getSelection()!.collapse(last, last.data.length);
    last.parentElement?.scrollIntoView({ block: "end" });
  });
}

/**
 * 按在含 `needle` 的那个字的左半边：光标落在它前面（同 `enter-paragraphs.spec.ts`）。先把那一行滚到正文滚动区上三分之一处：底下浮着协作栏，
 * 压在正文下半截上，按在那里点到的是协作栏。按完断焦点在正文里。
 */
async function clickBefore(page: Page, needle: string) {
  const box = await editor(page).evaluate((root, needle) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = (node.textContent ?? "").indexOf(needle);
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + 1);
      let scroller = (root as HTMLElement).parentElement;
      while (scroller !== null && scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement;
      if (scroller !== null) {
        const frame = scroller.getBoundingClientRect();
        scroller.scrollTop += range.getBoundingClientRect().top - (frame.top + frame.height / 3);
      }
      const rect = [...range.getClientRects()].find((one) => one.width > 0)!;
      return { x: rect.left, y: rect.top, h: rect.height };
    }
    throw new Error(`正文里没有「${needle}」`);
  }, needle);
  await page.mouse.click(box.x + 2, box.y + box.h / 2);
  await expect(editor(page)).toBeFocused();
}

async function savedText(world: World, title: string, check: (text: string) => boolean, label: string) {
  await expect.poll(() => check(readChapterTextFromDisk(world.packagePath, title)), { timeout: 15_000, message: label }).toBe(true);
}

test("长章末尾 ⌘Z 之后不点任何地方接着打：字在章末，章首没有；⇧⌘Z 之后接着打同样在重做回来的那一截后面", async ({ page, world }) => {
  test.setTimeout(120_000);
  const put = await page.request.put(`${world.backendBase}/chapters/c4/text`, { data: { text: LONG } });
  expect(put.ok()).toBe(true);
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await openChapter(page, "南市");
  await expect(editor(page)).toContainText("第300段");

  // ⌘Z：「打错了字」撤掉，光标在「结尾这一句。」后面，接着打的「改好的字」跟在它后面。
  await caretAtEnd(page);
  await page.keyboard.insertText("结尾这一句。");
  await page.waitForTimeout(HISTORY_PAUSE);
  await page.keyboard.insertText("打错了字");
  await page.waitForTimeout(HISTORY_PAUSE);
  await page.keyboard.press(UNDO);
  await expect(editor(page)).not.toContainText("打错了字");
  await page.keyboard.insertText("改好的字");
  await savedText(world, "南市", (text) => text.endsWith("结尾这一句。改好的字"), "存下的正文以「结尾这一句。改好的字」收尾");
  const undone = readChapterTextFromDisk(world.packagePath, "南市");
  expect(undone.startsWith("第1段")).toBe(true);
  expect(undone).not.toContain("打错了字");
  expect(undone).toBe(`${LONG}结尾这一句。改好的字`);
  await expect(saveStatus(page)).toHaveText("已保存");

  // ⇧⌘Z：「再写一句。」撤掉又重做回来，光标在它后面，接着打的「接上了」跟在它后面。
  await page.waitForTimeout(HISTORY_PAUSE);
  await page.keyboard.insertText("再写一句。");
  await page.waitForTimeout(HISTORY_PAUSE);
  await page.keyboard.press(UNDO);
  await expect(editor(page)).not.toContainText("再写一句。");
  await page.keyboard.press(REDO);
  await expect(editor(page)).toContainText("再写一句。");
  await page.keyboard.insertText("接上了");
  await savedText(world, "南市", (text) => text.endsWith("改好的字再写一句。接上了"), "存下的正文以「再写一句。接上了」收尾");
  const redone = readChapterTextFromDisk(world.packagePath, "南市");
  expect(redone).toBe(`${LONG}结尾这一句。改好的字再写一句。接上了`);
  await expect(saveStatus(page)).toHaveText("已保存");
});

test("光标停在最后一段中间，全自动模式里替身采纳了第一段的改写（短一个字）：不点任何地方接着打，字落在原来那一处", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  await page.request.put(`${world.backendBase}/settings/provider`, {
    data: { profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS },
  });
  await page.request.put(`${world.backendBase}/settings/agent`, { data: { model: "p1:model-a", reasoningEffort: "medium" } });
  const [[itemId]] = await proposeTextRounds(world, { threadId: THREAD, chapterId: "c3", rounds: [[{ exact: ORIGINAL, text: PROPOSED }]] });
  provider.standIn([{ decisions: [{ itemId, decision: "adopt" }], next: { kind: "say", text: "第一步：照这条改", chosenDirectionId: null } }]);
  provider.holdStandIn();

  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await openChapter(page, "青绫纸");
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(seededCard(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 30_000 });
  await modeTrigger(page).click();
  await page.getByRole("menu", { name: "AI 模式" }).locator('[data-mode-item="auto"]').click();
  await expect(modeTrigger(page)).toHaveAttribute("data-mode-trigger", "auto");
  await page.getByRole("textbox", { name: "最大步数" }).filter({ visible: true }).first().fill("1");
  await composer(page).fill("把第三章雨夜那一段收紧");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  // 替身那一次到了、按在闸上：作者这时点进正文，光标停在最后一段「可火光 | 已经亮了。」。
  await expect.poll(() => provider.standInSeen.length, { timeout: 60_000 }).toBe(1);
  await clickBefore(page, "已经亮了");
  provider.releaseStandIn();

  // 采纳落进正在写的这一章（第一段短了一个字）。
  await expect(editor(page)).toContainText(PROPOSED, { timeout: 30_000 });
  await page.keyboard.insertText("★");
  await savedText(world, "青绫纸", (text) => text.includes("可火光★已经亮了。"), "「★」落在「可火光」后面");
  const saved = readChapterTextFromDisk(world.packagePath, "青绫纸");
  expect(saved.startsWith(`${PROPOSED}。`)).toBe(true);
  expect(saved).not.toContain(ORIGINAL);
  expect(saved.match(/★/g)).toHaveLength(1);
  await expect(saveStatus(page)).toHaveText("已保存");
});

/**
 * 外面一次改了两处（单子 order-fe-editor-r 第二条；exp 11-04 R2）：替身采纳的那一条改写从第一段一直写到第三段，只动了第一段（「雨落到第三更才停」→
 * 「雨下到三更才歇」，短一个字）和第三段（「南市方向有火光」→「南市那边起了火光」，长一个字）里的字，第二段原样。~~整章剥公共头尾当一处~~：作者停在第二段
 * 中间的光标落进「被改的那一段」，被挪到第三段新字后面，接着打的字存进了第三段。
 */
const SPAN_BEFORE =
  "雨落到第三更才停。沈砚站在巡夜司廊下，手里那封未拆的信已经被潮气浸透一角。\n\n信是用旧年的青绫纸封的。这种纸只在北衙内库里有，外面仿得再像，浆色也对不上。他本不该认得，可三年前他在北衙抄档时摸过同样的一批。\n\n「大人。」值夜的伍长把灯笼又举高了一寸，「南市方向有火光";
const SPAN_AFTER = SPAN_BEFORE.replace("雨落到第三更才停", "雨下到三更才歇").replace("南市方向有火光", "南市那边起了火光");

test("光标停在第二段中间，全自动模式里替身采纳了一条改了第一段和第三段的改写：不点任何地方接着打，字落在第二段原来那一处", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  await page.request.put(`${world.backendBase}/settings/provider`, {
    data: { profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS },
  });
  await page.request.put(`${world.backendBase}/settings/agent`, { data: { model: "p1:model-a", reasoningEffort: "medium" } });
  const [[itemId]] = await proposeTextRounds(world, {
    threadId: `${THREAD}-two-places`,
    chapterId: "c3",
    rounds: [[{ exact: SPAN_BEFORE, text: SPAN_AFTER }]],
  });
  provider.standIn([{ decisions: [{ itemId, decision: "adopt" }], next: { kind: "say", text: "第一步：照这条改", chosenDirectionId: null } }]);
  provider.holdStandIn();

  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await openChapter(page, "青绫纸");
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(seededCard(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 30_000 });
  await modeTrigger(page).click();
  await page.getByRole("menu", { name: "AI 模式" }).locator('[data-mode-item="auto"]').click();
  await expect(modeTrigger(page)).toHaveAttribute("data-mode-trigger", "auto");
  await page.getByRole("textbox", { name: "最大步数" }).filter({ visible: true }).first().fill("1");
  await composer(page).fill("把第三章开头几段收紧");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  // 替身那一次到了、按在闸上：作者这时点进正文，光标停在第二段「外面仿得再像，| 浆色也对不上。」。
  await expect.poll(() => provider.standInSeen.length, { timeout: 60_000 }).toBe(1);
  await clickBefore(page, "浆色");
  provider.releaseStandIn();

  // 采纳落进正在写的这一章：第一段、第三段都改了。
  await expect(editor(page)).toContainText("南市那边起了火光", { timeout: 30_000 });
  await expect(editor(page)).toContainText("雨下到三更才歇");
  await page.keyboard.insertText("★");
  await savedText(world, "青绫纸", (text) => text.includes("★"), "「★」存下了");
  const saved = readChapterTextFromDisk(world.packagePath, "青绫纸");
  expect(saved).toContain("外面仿得再像，★浆色也对不上。");
  expect(saved.match(/★/g)).toHaveLength(1);
  expect(saved.startsWith(SPAN_AFTER.replace("外面仿得再像，", "外面仿得再像，★"))).toBe(true);
  await expect(saveStatus(page)).toHaveText("已保存");
});
