import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider, type HandoffPlan } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 交接单卡好读一些（作者 10-27：「现在交接单太难阅读，需要1. 稍微调大字号，2. 双栏改为标题-正文式；3. 为什么内容没有换行？应该有换行。」；单子
 * order-fe-handoff-card-copy）。10-28 起对话里是一张摘要卡（作者：「发挥你的设计感，重新设计一下交接单卡……如果你觉得点击后打开modal显示更合适，那就改成
 * modal」；单子 order-fe-handoff-redesign）：抬头、写在哪一行、要完成什么（按段首字缩进，最多三行）、一行要点、一行条数、按钮；几格在对话框里
 * （`handoff-dialog.spec.ts`）。
 *
 * 量的是真浏览器里算出来的（盒子、字号），不看类名。真浏览器、产品原样的后端（`startSampleWorld`），不拦网络；服务商是本机的假服务商（`lib/fakeChatProvider.ts`
 * 的 `handoff`：对话那一边调一次 `draft_handoff`，参数就是下面这一份；连贯修改时正文那一边认交接笔记里那一条细节、吐一段字）。截图在仓库根的 `.tmp/handoff-card/`。
 */

const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp/handoff-card");
const MODELS = ["model-a"];

/**
 * 「要完成什么」写三行（真书两张交接单的这一格都写了好几行），「不许写的」三条、「要照应的前文」两处。前两句比一行短：换行要是被并掉，后一句打头那个字
 * 在 316 和 260 宽下都接在上一句后面、落在行中间。~~「沈砚拆信之前先看封口，认出青绫纸。」那三句~~：316 宽下每句刚好折在 AI 换行的地方，并掉了也看不出
 * （刀 H1 时这一宽度照绿，只有 260 红）。
 */
const GOAL = "沈砚拆信之前先看封口。\n他想起北衙内库领纸要按手印。\n收在他没拆，把信收进袖里。";
const MARKER = "封口的青绫纸边上起了一道毛";
const PLAN: HandoffPlan = {
  args: {
    action: "insert_after",
    chapter_id: "c3",
    after_paragraph: 2,
    head: "信是用旧年的青绫纸封的。",
    goal: GOAL,
    viewpoint: "沈砚",
    characters: ["沈砚", "伍长"],
    length: 300,
    avoid: ["不写信里写了什么", "不让伍长看见信", "不提北衙那几个人的名字"],
    refs: [
      { chapter_id: "c3", paragraph_start: 0, paragraph_end: 2 },
      { chapter_id: "c3", paragraph_start: 4, paragraph_end: 5 },
    ],
    notes: {
      approach: "先写手上的动作，再写他想起北衙内库，最后停在指尖压着封口",
      details: [MARKER, "灯笼在伍长手上"],
      open_questions: ["领纸的簿子前文没写过，先只提一句"],
    },
    rationale: "作者要接着写拆信之前那一下",
  },
  marker: MARKER,
  prose: "沈砚把信翻过来，封口的青绫纸边上起了一道毛。\n他认得这种纸。",
  pieces: 2,
  drafted: "交接单写好了，你看一眼。",
  reply: "交接单写好了，正文也接着写了，在清单里。",
};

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
// 高一点：整张卡要在侧栏顶上钉着的那两块（提议列表、上下文）下面截得下——~~1600~~ 时 260px 和写好了的那张卡上半截被上下文那一块盖住，
// 盖掉的正是抬头。两倍像素：截图给作者看，量的是 CSS 像素。
test.use({ viewport: { width: 1440, height: 2400 }, deviceScaleFactor: 2 });

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

type Box = { x: number; y: number; width: number; height: number };
async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  expect(box, "量不到").not.toBeNull();
  return box as Box;
}

/** 这本书用假服务商、（可选）换成某一档，打开第 3 章说一句，等卡出来。交回那张卡。 */
async function draft(page: Page, world: World, provider: FakeChatProvider, mode: "review" | "continuous", status: string): Promise<Locator> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  await api(world, "PUT", "/ai-mode", { mode });
  provider.handoff(PLAN);
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("接着写拆信之前那一下");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const card = rounds(page).first().locator("[data-handoff-card]");
  await expect(card).toHaveAttribute("data-handoff-status", status, { timeout: 30_000 });
  return card;
}

/**
 * 卡上要完成什么那几段：每一段第一个字离这一块左边多远（CSS 像素）。按字找、不按结构找：拆成一段一块也好、一整块里带换行也好，量的都是 AI 换行之后那个字。
 */
async function paragraphStarts(block: Locator, paragraphs: readonly string[]): Promise<number[]> {
  return block.evaluate((element, wanted) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) texts.push(node as Text);
    const left = element.getBoundingClientRect().left;
    return wanted.map((paragraph) => {
      for (const text of texts) {
        const at = text.data.indexOf(paragraph);
        if (at < 0) continue;
        const range = document.createRange();
        range.setStart(text, at);
        range.setEnd(text, at + 1);
        return Math.round(range.getClientRects()[0].left - left);
      }
      return Number.NaN;
    });
  }, paragraphs);
}

/** 单子判据那几样：要完成什么每段首字缩进两个字、最多露三行；要点、条数那两行；正文 13px。 */
async function measureCard(card: Locator) {
  const goal = card.locator("[data-handoff-goal]");
  const [fontSize, lineHeight] = await goal.evaluate((element) => {
    const style = getComputedStyle(element);
    return [Number.parseFloat(style.fontSize), Number.parseFloat(style.lineHeight)];
  });
  expect(fontSize).toBe(13);
  // 三段每一段都缩两个字（只缩第一段 = 后两段贴着左边，红）。
  const starts = await paragraphStarts(goal, GOAL.split("\n"));
  for (const [index, start] of starts.entries()) expect(Math.abs(start - 2 * fontSize), `第 ${index + 1} 段首字离左边 ${start}`).toBeLessThanOrEqual(2);
  // 最多露三行。
  expect((await boxOf(goal)).height).toBeLessThanOrEqual(3 * lineHeight + 0.5);
  await expect(card.locator("[data-handoff-points]")).toHaveText("视点 沈砚 · 出场 沈砚、伍长 · 约 300 字");
  await expect(card.locator("[data-handoff-counts]")).toHaveText("不许写的 3 条 · 照应前文 2 处 · 细节 2 条 · 拿不准 1 条");
  // 折行只折在两样之间：每一样（连着跟在后面的点）都在一行里，「约 300」「字」不分两行，点不落到下一行开头。
  for (const line of ["[data-handoff-points]", "[data-handoff-counts]"]) {
    const pieces = await card.locator(`${line} > span`).evaluateAll((nodes) => nodes.map((node) => [node.textContent, node.getClientRects().length] as const));
    expect(pieces.length, line).toBeGreaterThanOrEqual(3);
    for (const [text, rects] of pieces) expect(rects, `「${text}」折成了 ${rects} 行`).toBe(1);
  }
  await expect(card.locator("[data-handoff-place]")).toHaveText("第3章 青绫纸 · 在第 2 段后插入");
  // 格子不摊在卡上。
  await expect(card.locator("[data-handoff-row]")).toHaveCount(0);
  await expect(card.locator("[data-handoff-version-line]")).toHaveText("第 1 版");
}

async function shoot(card: Locator, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await card.evaluate((element) => element.scrollIntoView({ block: "end" }));
  await card.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("待批准的摘要卡（缺省 316 宽）：要完成什么三段每段首字缩进、最多三行；要点一行、条数一行；整张不超过 320px 高", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  const card = await draft(page, world, provider, "review", "pending");
  expect(Math.round((await sidebar(page).boundingBox())?.width ?? 0)).toBe(316);
  await measureCard(card);
  // 一张典型的（要完成什么三段、十来格）在缺省侧栏里不超过约 320px（整张摊开时一千多像素）。
  const height = (await boxOf(card)).height;
  expect(height, `卡高 ${height}`).toBeLessThanOrEqual(320);
  await expect(card.getByRole("button", { name: "批准，开始写" })).toBeEnabled();
  await expect(card.getByRole("button", { name: "看全文 · 改" })).toBeVisible();
  await expect(card.getByRole("button", { name: "不要了" })).toBeVisible();
  await page.mouse.move(2, 2);
  await shoot(card, "1-pending-316.png");
});

test("侧栏最窄 260px：卡不比气泡宽、对话那一栏不横滚；照样每段首字缩进", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ rightWidth: 260 }));
  });
  const card = await draft(page, world, provider, "review", "pending");
  expect(Math.round((await sidebar(page).boundingBox())?.width ?? 0)).toBe(260);
  await measureCard(card);
  const [cardBox, roundBox] = await Promise.all([boxOf(card), boxOf(rounds(page).first())]);
  expect(cardBox.x).toBeGreaterThanOrEqual(roundBox.x - 0.5);
  expect(cardBox.x + cardBox.width, `卡 ${JSON.stringify(cardBox)} 比气泡 ${JSON.stringify(roundBox)} 宽`).toBeLessThanOrEqual(roundBox.x + roundBox.width + 0.5);
  const [scrollWidth, clientWidth] = await sidebar(page).locator('[data-collab-scroll="live"]').evaluate((element) => [element.scrollWidth, element.clientWidth]);
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  await page.mouse.move(2, 2);
  await shoot(card, "2-pending-260.png");
});

test("连贯修改批的卡（写好了）：抬头那一句只写「连贯修改」；「看写好的那一条」+「看交接单」", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  const card = await draft(page, world, provider, "continuous", "written");
  await expect(card.locator('[data-handoff-approved-by="continuous"]')).toHaveText("连贯修改");
  await expect(card.locator("[data-handoff-version-line]")).toHaveText("第 1 版");
  await expect(card).toHaveAttribute("aria-label", "交接单（第 1 版）");
  await expect(card.locator("[data-handoff-goal]")).toHaveText(GOAL.replaceAll("\n", ""));
  await expect(card.getByRole("button", { name: "看写好的那一条" })).toBeVisible();
  await expect(card.getByRole("button", { name: "看交接单" })).toBeVisible();
  await expect(card.getByRole("button", { name: "批准，开始写" })).toHaveCount(0);
  await page.mouse.move(2, 2);
  await shoot(card, "3-written.png");
});

test("不要了：整张收成一行「交接单 · 第 1 版 · 不要了」+「看交接单」，淡色", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  const card = await draft(page, world, provider, "review", "pending");
  await card.getByRole("button", { name: "不要了" }).click();
  await expect(card).toHaveAttribute("data-handoff-status", "discarded", { timeout: 15_000 });
  await expect(card.locator("[data-handoff-collapsed]")).toHaveText("交接单 · 第 1 版 · 不要了看交接单");
  await expect(card.locator("[data-handoff-goal]")).toHaveCount(0);
  // 收成一行：一行字高，加上下内边距。
  expect((await boxOf(card)).height).toBeLessThanOrEqual(40);
  await page.mouse.move(2, 2);
  await shoot(card, "4-discarded.png");
});
