import { expect, test as base, type CDPSession, type Locator, type Page } from "@playwright/test";
import { readChapterTextFromDisk } from "./lib/db";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 拼字（输入法）中途正文被外面改了（单子 order-fe-editor-b2 第二条；exp 11-03 审 main b0f3444 的 W2 / H4）。
 *
 * ~~外面一改就重铺~~：重铺把组字所在的节点删掉，Chromium 丢掉这次组字、**不发 `compositionend`**，编辑区那一格「正在组字」就卡在真上——之后打的
 * 标点、数字不存，顶栏却是「已保存」；拼出来的字落在章首；下一次真的组字上屏才把整块存下去，连章首那个错字一起。
 *
 * 输入法用 CDP 发（`Input.imeSetComposition` 组字、`Input.insertText` 上屏），次序照 exp 的 `probe-ime-external.mjs`。真浏览器、产品原样的后端，不拦网络
 * （README 第 1 条）。外面改字用一条真的：全自动模式里替身采纳第 3 章开头那一句的改写（同 `auto-mode.spec.ts`）。
 *
 * 三条：
 * 1. 拼字中途外面改了：组到一半的字一直在屏幕上、`compositionend` 照常来；上屏以后存下的字 = 屏幕上的字，外面那一笔、拼出来的字都在，章首没有它；接着打
 *    「，2026年」存下。（守「拼字中不重铺」：重铺的话组到一半的字当场没了、`compositionend` 不来。）
 * 2. 拼字中途按 ⌘Z：什么都不撤，拼字照常上屏、存下。（守 ⌘Z 那条键盘路认 `isComposing`。）
 * 3. 拼字中途换了章（不经焦点，同快捷键）：组字所在的节点跟着整章换掉，浏览器照样不发 `compositionend`。第 1 条那一手（拼字中不重铺）在这里走不到——
 *    换章总得铺；只有「重铺 / 来了不是组字的 input 时把那一格放下」挡得住：换过去以后打的字照样存。
 */
const MODELS = ["model-a"];
const THREAD = "e2e-editor-ime-outside";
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
const saveStatus = (page: Page): Locator => page.locator("[data-book-title-row]").getByText(/^(已保存|保存中|未保存)$/);
const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
const modeTrigger = (page: Page): Locator => page.getByRole("button", { name: /^AI 模式：/ }).filter({ visible: true }).first();
const seededCard = (page: Page): Locator =>
  sidebar(page).locator('article[data-round-index="0"] [data-proposed-item-id] li[data-fold-block]').first();
const UNDO = process.platform === "darwin" ? "Meta+z" : "Control+z";
const HISTORY_PAUSE = 1_000;

async function openChapter(page: Page, title: string) {
  await page.getByRole("complementary").first().getByText(title, { exact: true }).first().click();
  await expect(editor(page)).toBeVisible();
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

/** 从现在起记下正文收到的组字事件（`compositionstart` / `compositionend` 带上屏的字）。交回读它的那只手。 */
async function watchComposition(page: Page): Promise<() => Promise<string[]>> {
  await editor(page).evaluate((root) => {
    const seen: string[] = [];
    for (const type of ["compositionstart", "compositionend"]) {
      root.addEventListener(type, (event) => seen.push(`${type}:${(event as CompositionEvent).data}`), true);
    }
    (window as unknown as { __composition: string[] }).__composition = seen;
  });
  return () => page.evaluate(() => [...(window as unknown as { __composition: string[] }).__composition]);
}

/** 屏幕上这一章的字（同编辑区存字的取法：`innerText`，不换行的空格换回空格）。 */
const screenText = (page: Page) => editor(page).evaluate((root) => (root as HTMLElement).innerText.replaceAll(" ", " "));

/** 章树上这一章那一行的字数（`CHARACTER_COUNT_RULE` 那一格）。 */
const chapterCount = (page: Page, title: string) =>
  page
    .getByRole("complementary")
    .first()
    .getByRole("button")
    .filter({ hasText: title })
    .first()
    .locator('span[title^="按字符数"]')
    .textContent()
    .then((text) => Number(text));

async function compose(cdp: CDPSession, text: string) {
  await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
}

test("拼字中途全自动模式采纳了这一章开头那一句：组到一半的字一直在、compositionend 照常来；上屏后存下的 = 屏幕上的，章首没有拼出来的字；接着打「，2026年」存下", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(150_000);
  await page.request.put(`${world.backendBase}/settings/provider`, {
    data: { profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS },
  });
  await page.request.put(`${world.backendBase}/settings/agent`, { data: { model: "p1:model-a", reasoningEffort: "medium" } });
  const [[itemId]] = await proposeTextRounds(world, { threadId: THREAD, chapterId: "c3", rounds: [[{ exact: ORIGINAL, text: PROPOSED }]] });
  provider.standIn([{ decisions: [{ itemId, decision: "adopt" }], next: { kind: "say", text: "第一步：照这条改", chosenDirectionId: null } }]);
  provider.holdStandIn();

  await page.goto("/");
  await railItem(page, "正文").click();
  await openChapter(page, "青绫纸");
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  await expect(seededCard(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 30_000 });
  await modeTrigger(page).click();
  await page.getByRole("menu", { name: "AI 模式" }).locator('[data-mode-item="auto"]').click();
  await page.getByRole("textbox", { name: "最大步数" }).filter({ visible: true }).first().fill("1");
  await composer(page).fill("把第三章雨夜那一段收紧");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(() => provider.standInSeen.length, { timeout: 60_000 }).toBe(1);

  // 作者在最后一段「可火光 | 已经亮了。」那里拼「深」，拼到一半（shen）的时候替身那一步放行：采纳落进这一章。
  await clickBefore(page, "已经亮了");
  const composition = await watchComposition(page);
  const cdp = await page.context().newCDPSession(page);
  await compose(cdp, "shen");
  await expect(editor(page)).toContainText("可火光shen已经亮了");
  provider.releaseStandIn();
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, "青绫纸").startsWith(PROPOSED), { timeout: 30_000 }).toBe(true);
  await expect(seededCard(page)).toHaveAttribute("data-card-status", "adopted", { timeout: 30_000 });
  /*
    页面接过书了才上屏（FINDWRITE 第 8 节）。~~盘上是 AI 那一份、卡上「已采纳」就上屏~~：那两样都不等于页面接过书——全自动替身回包一到，卡先照已采纳画
    （`landAiAdoptions` 的 `adoptedAhead`），书要等 `GET /work` 读回来才接。打包版快，接书之前就上屏了：上屏那一笔带着原来那一份当底稿，到后端撞 409
    `base_changed`，出「两边都改了」那一句、两颗钮，字没丢（GATEFAST built-w6 红的那一次；拉长「读回书」那一步每次都这样，报告 worker-out/findwrite/report.md
    第 8 节）——那是「作者那一笔已经在路上」那一种时机（adopt-b4），这一条问的是「拼字中途外面改了」。判据：章树上这一章的字数换成书里那一份的
    （拼着的字不进字数；接书之前是原来那一份的，原来那一句比 AI 那一句多一个字）。
  */
  const landed = readChapterTextFromDisk(world.packagePath, "青绫纸").replace(/\s/g, "").length;
  await expect.poll(() => chapterCount(page, "青绫纸"), { timeout: 30_000 }).toBe(landed);
  // 组到一半的字还在屏幕上，没被重铺冲掉；这次组字也没被浏览器丢掉。
  await expect(editor(page)).toContainText("可火光shen已经亮了");
  expect(await composition()).toEqual(["compositionstart:"]);

  // 上屏「深」：compositionend 来了；外面那一笔、拼出来的字都在，存下的 = 屏幕上的；章首没有「深」。
  await cdp.send("Input.insertText", { text: "深" });
  await expect.poll(composition).toEqual(["compositionstart:", "compositionend:深"]);
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, "青绫纸").includes("可火光深已经亮了。"), { timeout: 15_000 }).toBe(true);
  const committed = readChapterTextFromDisk(world.packagePath, "青绫纸");
  expect(committed).toBe(await screenText(page));
  expect(committed.startsWith(`${PROPOSED}。`)).toBe(true);
  expect(committed).not.toContain(ORIGINAL);
  expect(committed.match(/深/g)).toHaveLength(1);
  await expect(saveStatus(page)).toHaveText("已保存");

  // 接着打标点和数字（不经组字）：存下。
  await cdp.send("Input.insertText", { text: "，2026年" });
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, "青绫纸").includes("可火光深，2026年已经亮了。"), { timeout: 15_000 }).toBe(true);
  expect(readChapterTextFromDisk(world.packagePath, "青绫纸")).toBe(await screenText(page));
  await expect(saveStatus(page)).toHaveText("已保存");
});

test("拼字中途按 ⌘Z：什么都不撤，拼字照常上屏、存下", async ({ page, world }) => {
  test.setTimeout(90_000);
  await page.goto("/");
  await railItem(page, "正文").click();
  await openChapter(page, "青绫纸");
  const before = readChapterTextFromDisk(world.packagePath, "青绫纸");

  // 先写一句（撤销那一摞里有东西可撤），停够一拍。
  await clickBefore(page, "已经亮了");
  await page.keyboard.insertText("雨停了，");
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, "青绫纸").includes("可火光雨停了，已经亮了。"), { timeout: 15_000 }).toBe(true);
  await page.waitForTimeout(HISTORY_PAUSE);

  const composition = await watchComposition(page);
  const cdp = await page.context().newCDPSession(page);
  await compose(cdp, "shen");
  await page.keyboard.press(UNDO);
  await expect(editor(page)).toContainText("可火光雨停了，shen已经亮了");
  await cdp.send("Input.insertText", { text: "深" });
  await expect.poll(composition).toEqual(["compositionstart:", "compositionend:深"]);
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, "青绫纸").includes("可火光雨停了，深已经亮了。"), { timeout: 15_000 }).toBe(true);
  const saved = readChapterTextFromDisk(world.packagePath, "青绫纸");
  expect(saved).toBe(before.replace("可火光已经亮了。", "可火光雨停了，深已经亮了。"));
  expect(saved).toBe(await screenText(page));
  await expect(saveStatus(page)).toHaveText("已保存");
});

test("拼字中途换了章（不经焦点）：浏览器丢掉这次组字、不发 compositionend；换过去以后打的字照样存下、顶栏不假说「已保存」", async ({ page, world }) => {
  test.setTimeout(90_000);
  await page.goto("/");
  await railItem(page, "正文").click();
  await openChapter(page, "青绫纸");
  const before = readChapterTextFromDisk(world.packagePath, "青绫纸");

  await clickBefore(page, "已经亮了");
  const composition = await watchComposition(page);
  const cdp = await page.context().newCDPSession(page);
  await compose(cdp, "shen");
  await expect(editor(page)).toContainText("可火光shen已经亮了");
  // 换章不经焦点（同一个快捷键、一条落定换走了这一章）：只派一次点击，焦点留在正文里。
  await page.getByRole("complementary").first().getByText("南市", { exact: true }).first().dispatchEvent("click");
  await expect(editor(page)).not.toContainText("可火光");
  await expect(editor(page)).toBeFocused();
  expect(await composition()).toEqual(["compositionstart:"]);

  // 南市是空章：光标放进去接着打（标点、数字，不经组字）。
  await editor(page).evaluate((root) => getSelection()!.collapse(root, 0));
  await cdp.send("Input.insertText", { text: "，2026年" });
  await expect(editor(page)).toContainText("，2026年");
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, "南市"), { timeout: 15_000 }).toBe("，2026年");
  expect(await screenText(page)).toBe("，2026年");
  await expect(saveStatus(page)).toHaveText("已保存");
  // 换走的那一章一个字没动（组到一半的「shen」没有落进去）。
  expect(readChapterTextFromDisk(world.packagePath, "青绫纸")).toBe(before);
});
