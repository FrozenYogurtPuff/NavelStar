import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { readChapterTextFromDisk } from "./lib/db";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";
import { historyPage, openBookHistory, railItem } from "./lib/nav";

/** 正文选着一段时那颗复制的名字：键照这台电脑印（FINDWRITE 第 6 节，`shortcuts.ts` 的 `keysLabel`）。 */
const COPY_SELECTION = `复制选中的字（${process.platform === "darwin" ? "⌘C" : "Ctrl+C"}）`;

/**
 * 「复制全部」那一颗（作者 10-28：「所有的卡片，所有交接单，所有的用户气泡右下角，所有的AI回答右下角，所有正文工具栏，都要添加一个复制全部的icon……历史版本的
 * 卡片点击复制时，行为也要正常。如A改为B的正文，目前版本为C，点击A改B卡片显示的是A和B的diff，此时复制得到的是B。」）和提议卡点卡身改成展开 / 收起、定位挪到
 * 卡头 ↗（作者 10-28：「点击卡片的逻辑改为展开/收起。卡片原来点击会定位的行为，改为卡片右上角添加一个跳转按钮，类似 ↗」）；单子 order-fe-copy-everywhere。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`），不拦网络。回复和提议是本机的假服务商给的（`lib/fakeChatProvider.ts`：`parallelTools` 让 AI 提一条改正文，
 * `say` 是它说的那段话，带 Markdown）。剪贴板真读（Playwright 给权限）。截图在仓库根的 `.tmp/copy-everywhere/`。
 */

const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp/copy-everywhere");
const MODELS = ["model-a"];

/** 第 3 章三段；第 2 段里那半句是 A，提议改成 B，采纳以后作者又改成 C。 */
const A = "浆色也对不上";
const B = "浆色怎么也仿不出来";
const C = "浆色到底差在哪里";
const CHAPTER = ["雨停的时候，沈砚还在门洞下。", `这种纸只在北衙内库里有，外面仿得再像，${A}。`, "他把信收进袖里。"].join("\n");
const ASK = "把第二段那半句改顺一点\n别动别的";
/** AI 说的那段话：粗体、行内代码、列表、链接、小标题。复制得到的是画出来的字，记号一个不带。 */
const SAID = `**沈砚**这一句我改了：\n\n- 原来：\`${A}\`\n- 改成：[仿不出来](https://example.com/x)\n\n## 为什么\n更顺。`;
const SAID_PLAIN = `沈砚这一句我改了：\n\n• 原来：${A}\n• 改成：仿不出来 https://example.com/x\n\n为什么\n\n更顺。`;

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
// 高一点：一轮（气泡、回复、卡、用量那一行）在侧栏里截得下。两倍像素：截图给作者看。
test.use({ viewport: { width: 1440, height: 1400 }, deviceScaleFactor: 2 });

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const round = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]').first();
const card = (page: Page): Locator => sidebar(page).locator("[data-proposed-item-id] li[data-fold-block]").first();

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

const chapterText = async (world: World): Promise<string> =>
  ((await api(world, "GET", "/work")) as { chapters: { id: string; text: string }[] }).chapters.find((one) => one.id === "c3")?.text ?? "";

async function shoot(page: Page, target: Locator, name: string, hover = false): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  if (!hover) await page.mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/**
 * 点那一颗「复制」，等它换成 ✓，读剪贴板。点之前先给那一颗钉一个记号再认它：点完它的名字换成「已复制」，按名字找的那个定位器就认不出它了（1.5 秒后
 * 换回来才又认得，读到的是换回来以后的样子）。同一颗接着再点：先等它从上一次的 ✓ 回到平时，不然「换成 ✓」那一步一上来就过、读到的是还没写进去的剪贴板。
 */
async function copyBy(page: Page, button: Locator): Promise<string> {
  await page.evaluate(() => navigator.clipboard.writeText(""));
  await button.evaluate((node) => node.setAttribute("data-copy-probe", ""));
  const pinned = page.locator("[data-copy-probe]");
  try {
    await expect(pinned).toHaveAttribute("data-copy-state", "idle");
    await pinned.click();
    await expect(pinned).toHaveAttribute("data-copy-state", "copied");
    await expect(pinned).toHaveAccessibleName("已复制");
    return await page.evaluate(() => navigator.clipboard.readText());
  } finally {
    await pinned.evaluate((node) => node.removeAttribute("data-copy-probe"));
  }
}

/** 第 3 章写成那三段，AI 提一条把 A 改成 B、说那段 Markdown；开书、站到第 3 章、说那一句，等这一轮说完、卡画出来。 */
async function propose(page: Page, world: World, provider: FakeChatProvider): Promise<void> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  await api(world, "PUT", "/chapters/c3/text", { text: CHAPTER });
  provider.parallelTools(
    [{ id: "call_copy_text", name: "propose_text_change", args: { chapter_id: "c3", action: "replace_exact", exact_text: A, new_text: B, rationale: "这半句更顺" } }],
    1,
  );
  provider.say(SAID);
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(ASK);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(card(page)).toHaveAttribute("data-card-status", "pending", { timeout: 30_000 });
  await expect(round(page).locator("[data-round-usage]:not([data-round-usage-live])")).toBeVisible({ timeout: 30_000 });
}

test("提议卡：卡头「复制」「↗」；点卡身只展开 / 收起、不进 live；↗ 进 live、跳到那一处；采纳以后书里又改成 C，卡上照旧 A → B，复制得到 B", async ({
  page,
  world,
  provider,
  context,
}) => {
  test.setTimeout(180_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await propose(page, world, provider);

  const tools = card(page).locator("[data-card-tools] button");
  await expect(tools).toHaveCount(2);
  expect(await tools.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")))).toEqual(["复制这条提议", "在正文里看这一处"]);
  // 28px 见方、不悬停也看得见。
  for (const button of await tools.all()) {
    const box = await button.boundingBox();
    expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(28);
    expect(Number(await button.evaluate((node) => getComputedStyle(node).opacity))).toBe(1);
  }
  await shoot(page, card(page).locator("[data-card]"), "1-card-head.png");

  // 点卡身：展开，正文不进 live。这一轮说完时 live 可能已经开着（新提议落进来），先退出来再点，问的是「点卡身不进」。
  const exitLive = page.locator("[data-proposal-bar]").getByRole("button", { name: "退出审阅" });
  if (await exitLive.isVisible()) await exitLive.click();
  await expect(page.locator('[data-live-bar="live"]')).toHaveCount(0);
  await card(page).locator("[data-card-peek]").click();
  await expect(card(page)).toHaveAttribute("data-expanded", "");
  await expect(card(page).locator("[data-card-expand]")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator('[data-live-bar="live"]')).toHaveCount(0);
  await expect(page.getByRole("article", { name: "正文预览" })).toHaveCount(0);
  await shoot(page, card(page), "2-card-expanded.png");
  // 再点卡身：收起。
  await card(page).locator("[data-card-title]").click();
  await expect(card(page)).not.toHaveAttribute("data-expanded", "");

  // ↗：进 live、正文换成预览、改的那一处在视口里。
  await card(page).getByRole("button", { name: "在正文里看这一处" }).click();
  await expect(page.locator('[data-live-bar="live"]')).toBeVisible({ timeout: 15_000 });
  const mark = page.getByRole("article", { name: "正文预览" }).locator("[data-diff]").first();
  await expect(mark).toBeInViewport();
  await expect(card(page).getByRole("button", { name: "在正文里看这一处" })).toHaveAttribute("aria-pressed", "true");
  await expect(card(page)).not.toHaveAttribute("data-expanded", "");

  // 采纳：书里第 2 段是 B。
  await card(page).getByRole("button", { name: "应用", exact: true }).click();
  await expect(card(page)).toHaveAttribute("data-settled", "adopted", { timeout: 15_000 });
  await expect.poll(() => chapterText(world), { timeout: 15_000 }).toBe(CHAPTER.replace(A, B));

  // 作者后来又改成 C（绕过页面写进包里，刷新一下，同作者在页面上改过的样子）。
  await api(world, "PUT", "/chapters/c3/text", { text: CHAPTER.replace(A, C) });
  await page.reload();
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "章节正文" })).toContainText(C);
  const thread = sidebar(page).getByRole("button", { name: /把第二段那半句改顺一点/ });
  if (await thread.isVisible()) await thread.click();
  await expect(card(page)).toHaveAttribute("data-settled", "adopted", { timeout: 30_000 });
  // 卡上画的是它记下的 A → B（已采纳的照采纳记录画），书里是 C。
  await expect(card(page)).toContainText(B);
  await expect(card(page)).not.toContainText(C);
  // 已处理的 ↗ 是「查看历史修改」（~~「滚到这条」~~，作者 10-29：进 live 看当时的 diff，`card-jump-diff.spec.ts`）。
  await expect(card(page).locator("[data-card-jump]")).toHaveAccessibleName("查看历史修改");

  const copy = card(page).getByRole("button", { name: "复制这条提议" });
  expect(await copyBy(page, copy)).toBe(B);
  await shoot(page, card(page).locator("[data-card]"), "3-card-copied.png");
  expect(readChapterTextFromDisk(world.packagePath, "青绫纸")).toContain(C);
  // 1.5 秒后图标、名字回去。
  await expect(copy).toHaveAttribute("data-copy-state", "idle", { timeout: 5_000 });
});

test("作者气泡右下角复制原话；AI 回答右下角（和用量那一行同一排、靠右）复制画出来的纯文字，不含卡", async ({ page, world, provider, context }) => {
  test.setTimeout(150_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await propose(page, world, provider);

  const bubble = round(page).locator("[data-user-bubble]");
  const bubbleCopy = round(page).getByRole("button", { name: "复制这句话" });
  // 气泡外侧、下方靠右：上沿在气泡下沿以下，右沿贴着气泡右沿（差不过一个按钮的内边距）。
  const [bubbleBox, copyBox] = [await bubble.boundingBox(), await bubbleCopy.boundingBox()];
  expect(copyBox!.y).toBeGreaterThanOrEqual(bubbleBox!.y + bubbleBox!.height - 1);
  expect(Math.abs(copyBox!.x + copyBox!.width - (bubbleBox!.x + bubbleBox!.width))).toBeLessThanOrEqual(6);
  await shoot(page, bubble.locator(".."), "4-bubble.png");
  expect(await copyBy(page, bubbleCopy)).toBe(ASK);

  const foot = round(page).locator("[data-round-foot]");
  const replyCopy = foot.getByRole("button", { name: "复制 AI 的回答" });
  // 和用量那一行同一排、靠右：竖直方向有交叠，在它右边。
  const [usageBox, replyBox] = [await foot.locator("[data-round-usage]").boundingBox(), await replyCopy.boundingBox()];
  expect(replyBox!.y).toBeLessThan(usageBox!.y + usageBox!.height);
  expect(replyBox!.y + replyBox!.height).toBeGreaterThan(usageBox!.y);
  expect(replyBox!.x).toBeGreaterThanOrEqual(usageBox!.x + usageBox!.width - 1);
  await shoot(page, foot, "5-reply-foot.png");
  const said = await copyBy(page, replyCopy);
  expect(said).toBe(SAID_PLAIN);
  for (const mark of ["**", "`", "](", "## ", "- "]) expect(said, mark).not.toContain(mark);
  expect(said).not.toContain("这半句更顺");
  await shoot(page, foot, "6-reply-copied.png");
});

/**
 * 正文工具栏那一颗复制（作者 10-29：「合并成一个吧，但是复制和粘贴位置改到最后，icon也用新的。没有选中的时候，默认复制全部。」；单子
 * order-fe-copy-everywhere-fix2）：在正文里选一段（照浏览器里拖出来的那样落一个原生选区，正文那一层照常报上来）。
 */
async function selectInEditor(page: Page, words: string): Promise<void> {
  await page.getByRole("textbox", { name: "章节正文" }).evaluate((editor, wanted) => {
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = node.textContent?.indexOf(wanted) ?? -1;
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + wanted.length);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      return;
    }
    throw new Error(`正文里没有「${wanted}」`);
  }, words);
}

test("正文工具栏只一颗复制（在「字」后面，和粘贴一套）：选着一段复制那一段（点之前焦点去了协作栏的框也一样），没选复制编辑器里此刻的全文、含刚打的还没存下去的字；历史版本里那一处「复制」复制改完以后的样子", async ({
  page,
  world,
  context,
}) => {
  test.setTimeout(150_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await api(world, "PUT", "/chapters/c3/text", { text: CHAPTER });
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  const editor = page.getByRole("textbox", { name: "章节正文" });
  await expect(editor).toContainText(CHAPTER.split("\n")[2]);

  const toolbar = page.getByRole("toolbar", { name: "正文编辑" });
  const copy = toolbar.locator("[data-copy-button]");
  const paste = toolbar.getByRole("button", { name: "粘贴", exact: true });
  // 名字「复制」开头的只一颗，是各处那一颗；先后：…「字」、复制、粘贴，历史版本最后。「拆分章节」「合并章节」（作者自己拆合，EXP-BATCH10 单 29；11-12 重做，
  // ~~「从光标处拆成两章」~~）排在粘贴和历史版本之间
  // （`ManuscriptToolbar.tsx` 那一颗，vitest `ManuscriptToolbar.test.tsx` 逐颗核的那一条同一个先后）。
  const names = await toolbar.getByRole("button").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label") ?? ""));
  expect(names.filter((name) => name.startsWith("复制"))).toEqual(["复制本章全文"]);
  await expect(copy).toHaveCount(1);
  await expect(copy).toHaveAccessibleName("复制本章全文");
  await expect(copy).toBeEnabled();
  const at = names.indexOf("排版设置");
  // ~~「查看历史版本」~~：▤ 换成钟表图标「本章历史」（作者 11-15），还在最后一颗。它左边是「固定标题栏」那颗图钉（作者 11-19「添加pin固定钉按钮在历史按钮旁边」，
  // 单子 order-1119-layout-text C）。
  expect(names.slice(at)).toEqual(["排版设置", "复制本章全文", "粘贴", "拆分章节", "合并章节", "固定标题栏", "本章历史"]);
  // 两颗一样大、同一排（竖直中心差不过 1px），都在「字」右边；同一排别的按钮也是这么大（36px）。
  const [copyBox, pasteBox, typeBox, undoBox] = await Promise.all(
    [copy, paste, toolbar.getByRole("button", { name: "排版设置" }), toolbar.getByRole("button", { name: "撤销" })].map(async (one) => (await one.boundingBox())!),
  );
  expect([copyBox.width, copyBox.height]).toEqual([pasteBox.width, pasteBox.height]);
  expect([copyBox.width, copyBox.height]).toEqual([undoBox.width, undoBox.height]);
  expect(Math.abs(copyBox.y + copyBox.height / 2 - (pasteBox.y + pasteBox.height / 2))).toBeLessThanOrEqual(1);
  expect(copyBox.x).toBeGreaterThanOrEqual(typeBox.x + typeBox.width);
  expect(pasteBox.x).toBeGreaterThanOrEqual(copyBox.x + copyBox.width);
  await expect(paste.locator('svg[data-icon="paste"]')).toHaveCount(1);
  await shoot(page, toolbar, "7-toolbar.png");

  // 末尾打几个字，立刻复制（没选）：那一下还没存下去（存是防抖的），复制到的是编辑器里那一份。
  await editor.click();
  await page.keyboard.press("End");
  await editor.pressSequentially("他推开门。");
  await expect(copy).toHaveAccessibleName("复制本章全文");
  expect(await copyBy(page, copy)).toBe(`${CHAPTER}他推开门。`);

  // 选一段：名字换成「复制选中的字（⌘C）」（不是苹果那一边是 Ctrl+C），复制得那一段。
  const words = "沈砚还在门洞下";
  await selectInEditor(page, words);
  await expect(copy).toHaveAccessibleName(COPY_SELECTION);
  await expect(copy).toHaveAttribute("title", COPY_SELECTION);
  await copy.hover();
  const strip = (await toolbar.boundingBox())!;
  const shot = { x: strip.x, y: strip.y, width: strip.width, height: strip.height + 120 };
  await page.screenshot({ path: resolve(SHOTS, "7a-toolbar-selected-hover.png"), clip: shot, animations: "disabled" });
  expect(await copyBy(page, copy)).toBe(words);
  await page.screenshot({ path: resolve(SHOTS, "7b-toolbar-copied.png"), clip: shot, animations: "disabled" });

  // 点之前焦点去了协作栏的框（浏览器把原生选区搬进那个框）：正文那层浮层还画着那一段，名字照旧，复制的照旧是那一段——不是全文。
  await page.getByRole("textbox", { name: "对这一章说点什么" }).click();
  await expect(copy).toHaveAccessibleName(COPY_SELECTION);
  expect(await copyBy(page, copy)).toBe(words);

  // 取消选区（在正文里点一下，落一个光标）：名字回到「复制本章全文」，复制得全文、含刚打的字。
  await editor.click();
  await page.keyboard.press("End");
  await expect(copy).toHaveAccessibleName("复制本章全文");
  const copied = await copyBy(page, copy);
  expect(copied).toBe(`${CHAPTER}他推开门。`);
  await expect.poll(() => readChapterTextFromDisk(world.packagePath, "青绫纸"), { timeout: 15_000 }).toBe(copied);

  // 历史版本：「当前」自最近的版本以来的修改，展开这一章，正文那一格右上角那一颗复制的是改完以后（现在）的那一份。
  // ~~正文按钮条 ▤「查看历史版本」开面板~~：▤ 换成「本章历史」（落到单项 · 这一章，作者 11-15）；看版本列表从图标栏「历史」进「全书」。
  const history = await openBookHistory(page);
  const since = history.getByRole("region", { name: "自最近的版本以来的修改" });
  await since.getByRole("button", { name: /第3章 青绫纸/ }).click();
  const field = history.locator("[data-field-view]").first();
  const fieldCopy = field.locator("[data-copy-button]");
  await expect(fieldCopy).toHaveAccessibleName("复制正文");
  await shoot(page, history.locator("[data-entry-detail]").first(), "8-history-entry.png");
  expect(await copyBy(page, fieldCopy)).toBe(`${CHAPTER}他推开门。`);
});

test("侧栏最窄 260px：卡头「复制」「↗」、气泡、回答底下都在卡 / 气泡里，不压着别的，展开了也不横滚", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  await page.addInitScript(() => {
    window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ rightWidth: 260 }));
  });
  await propose(page, world, provider);
  expect(Math.round((await sidebar(page).boundingBox())?.width ?? 0)).toBe(260);
  const scroller = sidebar(page).locator('[data-collab-scroll="live"]');
  const noSideScroll = async () => {
    const [scrollWidth, clientWidth] = await scroller.evaluate((element) => [element.scrollWidth, element.clientWidth]);
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  };
  const inside = (inner: { x: number; y: number; width: number; height: number }, outer: { x: number; y: number; width: number; height: number }) =>
    inner.x >= outer.x - 0.5 && inner.x + inner.width <= outer.x + outer.width + 0.5;
  const overlap = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

  await noSideScroll();
  const frame = (await card(page).locator("[data-card]").boundingBox())!;
  const tools = (await card(page).locator("[data-card-tools]").boundingBox())!;
  expect(inside(tools, frame)).toBe(true);
  // 卡头那几个 badge 一个都不压在「复制」「↗」底下。
  for (const badge of await card(page).locator("[data-card-badges] > *").all()) {
    expect(overlap((await badge.boundingBox())!, tools), await badge.textContent() ?? "").toBe(false);
  }
  const roundBox = (await round(page).boundingBox())!;
  for (const button of [round(page).getByRole("button", { name: "复制这句话" }), round(page).getByRole("button", { name: "复制 AI 的回答" })]) {
    expect(inside((await button.boundingBox())!, roundBox)).toBe(true);
  }
  await shoot(page, round(page), "9-round-260.png");
  await card(page).locator("[data-card-peek]").click();
  await expect(card(page)).toHaveAttribute("data-expanded", "");
  await noSideScroll();
});
