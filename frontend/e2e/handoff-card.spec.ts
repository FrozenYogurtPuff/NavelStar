import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider, type HandoffPlan } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 交接单卡好读一些（作者 10-27：「现在交接单太难阅读，需要1. 稍微调大字号，2. 双栏改为标题-正文式；3. 为什么内容没有换行？应该有换行。」；单子
 * order-fe-handoff-card-copy）。10-28 起对话里是一张摘要卡（作者：「发挥你的设计感，重新设计一下交接单卡……如果你觉得点击后打开modal显示更合适，那就改成
 * modal」；单子 order-fe-handoff-redesign）：抬头、写在哪一行、要完成什么（按段首字缩进，最多三行）、一行要点、一行条数、按钮；几格在对话框里
 * （`handoff-dialog.spec.ts`）。
 *
 * 量的是真浏览器里算出来的（盒子、字号），不看类名。真浏览器、产品原样的后端（`startSampleWorld`），不拦网络；服务商是本机的假服务商（`lib/fakeChatProvider.ts`
 * 的 `handoff`：对话那一边调一次 `draft_handoff`，参数就是下面这一份；连贯修改时正文那一边认交接笔记里那一条细节、吐一段字）。截图在仓库根的 `.tmp/handoff-card/`。
 *
 * 舍弃以后能撤回（作者 10-28「交接单放弃后，应该支持撤回（撤回放弃）」；单子 order-handoff-undo-discard B 段）：收成一行的那一行行尾「撤回」，点了卡回到待批准、
 * 照常能「✓ 开始撰写」。框里那一颗在 `handoff-dialog.spec.ts`，还没放进提议列表的正文跟着回来在 `handoff-unrecorded.spec.ts`。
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
  await railItem(page, "正文").click();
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
  // 表头只留抬头（返修 fix2）：章名、段号、「插」都不在表头；写在哪是摘要第一行，说人话、不带段落开头。
  const head = (await card.locator("[data-handoff-head]").textContent()) ?? "";
  for (const word of ["青绫纸", "段", "插"]) expect(head, word).not.toContain(word);
  await expect(card.locator("[data-handoff-place]")).toHaveText("第3章 青绫纸 · 插在第 2 段之后");
  // 格子不摊在卡上。
  await expect(card.locator("[data-handoff-row]")).toHaveCount(0);
  await expect(card.locator("[data-handoff-version-line]")).toHaveText("第 1 版");
}

async function shoot(card: Locator, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await card.evaluate((element) => element.scrollIntoView({ block: "end" }));
  await card.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/**
 * 抬头那颗放大图标（返修 fix1，作者：「看全文不要做成文本按钮，做成一个可以zoom的icon」）：至少 28×28，不悬停也看得见——没被藏起来、不透明、字色不是透明。
 * `toBeVisible` 认 opacity 0 也算看得见，所以算出来的样子另量。
 */
async function expectZoomVisible(card: Locator): Promise<Locator> {
  const zoom = card.getByRole("button", { name: "放大看交接单" });
  await card.page().mouse.move(2, 2);
  await expect(zoom).toBeVisible();
  const box = await boxOf(zoom);
  expect(Math.min(box.width, box.height), `放大图标 ${JSON.stringify(box)}`).toBeGreaterThanOrEqual(28);
  const [opacity, visibility, color] = await zoom.evaluate((element) => {
    let alpha = 1;
    for (let node: Element | null = element; node !== null; node = node.parentElement) alpha *= Number.parseFloat(getComputedStyle(node).opacity);
    const style = getComputedStyle(element);
    return [alpha, style.visibility, style.color];
  });
  expect(opacity, "放大图标不悬停时透明").toBeGreaterThanOrEqual(0.9);
  expect(visibility).toBe("visible");
  expect(color).not.toMatch(/rgba\(.*,\s*0\)$|transparent/);
  return zoom;
}

/** 卡里展开以后（返修 fix1）：四组都在卡里、要完成什么每段首字缩进两个字。 */
async function measureExpanded(card: Locator): Promise<void> {
  await expect(card).toHaveAttribute("data-expanded", "");
  await expect(card.locator("[data-handoff-group]")).toHaveCount(4);
  expect(await card.locator("[data-handoff-group]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")))).toEqual([
    "任务",
    "人物",
    "约束",
    "交接笔记",
  ]);
  const goal = card.locator('[data-handoff-row="goal"] dd');
  const fontSize = await goal.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
  expect(fontSize).toBe(13);
  const starts = await paragraphStarts(goal, GOAL.split("\n"));
  for (const [index, start] of starts.entries()) expect(Math.abs(start - 2 * fontSize), `展开后第 ${index + 1} 段首字离左边 ${start}`).toBeLessThanOrEqual(2);
  // 写在哪是「任务」那一组第一格（返修 fix2）；表头那一行不再有它。
  await expect(card.locator('[data-handoff-group="task"] [data-handoff-row]').first()).toHaveAttribute("data-handoff-row", "place");
  await expect(card.locator('[data-handoff-row="place"] [data-handoff-where]')).toHaveText("第3章 青绫纸 · 插在第 2 段之后");
  await expect(card.locator("[data-handoff-place]")).toHaveCount(0);
}

/** `rgb(…)` 那一串拆成三个数。 */
const rgbOf = (value: string): number[] => (value.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number);
const luminance = (rgb: readonly number[]): number => {
  const [r, g, b] = rgb.map((value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: readonly number[], b: readonly number[]): number => {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
};

/**
 * 「✓ 开始撰写」量出来的颜色（返修 fix2）：底色绿那一族（G 分量最大、比 R、B 都大一截）、字白、对比 ≥ 4.5；悬停再深一档。回不悬停、悬停的底色。
 */
async function measureStart(start: Locator): Promise<void> {
  const look = () => start.evaluate((element) => [getComputedStyle(element).backgroundColor, getComputedStyle(element).color]);
  await start.page().mouse.move(2, 2);
  const [idle, ink] = (await look()).map(rgbOf);
  expect(idle[1] - Math.max(idle[0], idle[2]), `底色 ${idle}`).toBeGreaterThanOrEqual(30);
  expect(ink).toEqual([255, 255, 255]);
  expect(contrast(idle, ink)).toBeGreaterThanOrEqual(4.5);
  await start.hover();
  await expect.poll(async () => rgbOf((await look())[0]).join(",")).not.toBe(idle.join(","));
  const [hover] = (await look()).map(rgbOf);
  expect(hover[1] - Math.max(hover[0], hover[2]), `悬停 ${hover}`).toBeGreaterThanOrEqual(20);
  expect(luminance(hover)).toBeLessThan(luminance(idle));
  // 勾是画的，不是字符。
  await expect(start.locator('svg[data-icon="status-adopted"]')).toHaveCount(1);
  await expect(start).toHaveText("开始撰写");
}

test("待批准的摘要卡（316 宽，11-14 之前的缺省）：收起时三段每段首字缩进、最多三行、整张不超过 320px；放大图标看得见、点了开对话框；「展开全部」/ 点卡身在卡里摊开四组、不开对话框", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(150_000);
  /*
    按 316 宽量（11-14 之前的缺省）：右栏缺省 11-14 起是 400（作者，单子 order-collab-layout-abcf · A），这一条量的是这个宽度下的排法，照旧摆成 316。
    带迁移记号：没记号的 316 会被读成 400（`appearance.ts` 的 `rightWidthMigrated`）。
  */
  await page.addInitScript(() => window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ rightWidth: 316, rightWidthMigrated: true })));
  const card = await draft(page, world, provider, "review", "pending");
  expect(Math.round((await sidebar(page).boundingBox())?.width ?? 0)).toBe(316);
  await measureCard(card);
  // 一张典型的（要完成什么三段、十来格）收起时在缺省侧栏里不超过约 320px（整张摊开时一千多像素）。
  const height = (await boxOf(card)).height;
  expect(height, `卡高 ${height}`).toBeLessThanOrEqual(320);
  const start = card.getByRole("button", { name: "开始撰写" });
  await expect(start).toBeEnabled();
  await expect(card.getByRole("button", { name: "修改", exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "修改", exact: true }).locator('svg[data-icon="pen"]')).toHaveCount(1);
  await expect(card.getByRole("button", { name: "舍弃", exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: /看全文|^看交接单$/ })).toHaveCount(0);
  const zoom = await expectZoomVisible(card);
  // 「复制」整张交接单（单子 order-fe-copy-everywhere 第 2 条）：表头右侧、放大图标左边，一样大、同一条线、一直看得见。
  const copy = card.getByRole("button", { name: "复制这张交接单" });
  await expect(copy).toBeVisible();
  const [copyBox, zoomBox] = [await boxOf(copy), await boxOf(zoom)];
  expect(copyBox.x + copyBox.width).toBeLessThanOrEqual(zoomBox.x + 0.5);
  expect(Math.abs(copyBox.y - zoomBox.y)).toBeLessThanOrEqual(1);
  expect([copyBox.width, copyBox.height]).toEqual([zoomBox.width, zoomBox.height]);
  await shoot(card, "1-pending-316.png");
  await mkdir(SHOTS, { recursive: true });
  const headRow = await boxOf(card.locator("[data-handoff-head]"));
  await page.screenshot({ path: resolve(SHOTS, "12-head-copy.png"), clip: { x: headRow.x - 12, y: headRow.y - 8, width: headRow.width + 24, height: headRow.height + 16 }, animations: "disabled" });

  // 放大图标特写：不悬停、悬停各一张。
  await mkdir(SHOTS, { recursive: true });
  const head = await boxOf(zoom);
  const clip = { x: head.x - 120, y: head.y - 10, width: 160, height: head.height + 20 };
  await page.screenshot({ path: resolve(SHOTS, "5-zoom-idle.png"), clip, animations: "disabled" });
  await zoom.hover();
  await page.screenshot({ path: resolve(SHOTS, "6-zoom-hover.png"), clip, animations: "disabled" });

  // 「✓ 开始撰写」特写：量颜色，不悬停、悬停各一张（返修 fix2）。
  await measureStart(start);
  const button = await boxOf(start);
  const startClip = { x: button.x - 8, y: button.y - 8, width: button.width + 16, height: button.height + 16 };
  await page.mouse.move(2, 2);
  await page.screenshot({ path: resolve(SHOTS, "8-start-idle.png"), clip: startClip, animations: "disabled" });
  await start.hover();
  await page.screenshot({ path: resolve(SHOTS, "9-start-hover.png"), clip: startClip, animations: "disabled" });
  await page.mouse.move(2, 2);

  // 点放大图标：开对话框（看的样子）。
  await zoom.click();
  const dialog = page.getByRole("dialog", { name: "交接单" });
  await expect(dialog).toBeVisible();
  await expect(dialog).not.toHaveAttribute("data-editing", "");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // 点卡身：在卡里展开，不开对话框。
  await card.locator("[data-handoff-goal]").click();
  await expect(dialog).toHaveCount(0);
  await measureExpanded(card);
  await page.mouse.move(2, 2);
  await shoot(card, "7-expanded-316.png");
  // 再点卡身收起；「展开全部」那一条也能切。
  await card.locator('[data-handoff-row="approach"] dd').click();
  await expect(card).not.toHaveAttribute("data-expanded", "");
  await card.getByRole("button", { name: "展开全部 ▾" }).click();
  await measureExpanded(card);
  await card.getByRole("button", { name: "收起 ▴" }).click();
  await expect(card.locator("[data-handoff-group]")).toHaveCount(0);
});

test("侧栏最窄 260px：卡不比气泡宽、对话那一栏不横滚，展开了也不横滚；照样每段首字缩进", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ rightWidth: 260 }));
  });
  const card = await draft(page, world, provider, "review", "pending");
  expect(Math.round((await sidebar(page).boundingBox())?.width ?? 0)).toBe(260);
  await measureCard(card);
  await expectZoomVisible(card);
  const noSideScroll = async () => {
    const [cardBox, roundBox] = await Promise.all([boxOf(card), boxOf(rounds(page).first())]);
    expect(cardBox.x).toBeGreaterThanOrEqual(roundBox.x - 0.5);
    expect(cardBox.x + cardBox.width, `卡 ${JSON.stringify(cardBox)} 比气泡 ${JSON.stringify(roundBox)} 宽`).toBeLessThanOrEqual(roundBox.x + roundBox.width + 0.5);
    const [scrollWidth, clientWidth] = await sidebar(page).locator('[data-collab-scroll="live"]').evaluate((element) => [element.scrollWidth, element.clientWidth]);
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  };
  await noSideScroll();
  // 表头那一摞（「复制」「放大」）在卡里，不压着抬头那几个字。
  const [toolsBox, cardBox] = [await boxOf(card.locator("[data-handoff-tools]")), await boxOf(card)];
  expect(toolsBox.x + toolsBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 0.5);
  const headText = await boxOf(card.locator("[data-handoff-head] > div").first());
  expect(headText.x + headText.width).toBeLessThanOrEqual(toolsBox.x + 0.5);
  await page.mouse.move(2, 2);
  await shoot(card, "2-pending-260.png");
  await card.getByRole("button", { name: "展开全部 ▾" }).click();
  await measureExpanded(card);
  await noSideScroll();
  await page.mouse.move(2, 2);
  await shoot(card, "7b-expanded-260.png");
});

test("连贯修改批的卡（写好了）：抬头那一句只写「连贯修改」；「查看正文」；放大图标照样在", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  const card = await draft(page, world, provider, "continuous", "written");
  await expect(card.locator('[data-handoff-approved-by="continuous"]')).toHaveText("连贯修改");
  await expect(card.locator("[data-handoff-version-line]")).toHaveText("第 1 版");
  await expect(card).toHaveAttribute("aria-label", "交接单（第 1 版）");
  await expect(card.locator("[data-handoff-goal]")).toHaveText(GOAL.replaceAll("\n", ""));
  await expect(card.getByRole("button", { name: "查看正文" })).toBeVisible();
  await expect(card.getByRole("button", { name: "开始撰写" })).toHaveCount(0);
  await expectZoomVisible(card);
  await shoot(card, "3-written.png");
});

test("舍弃：整张收成一行「交接单 · 第 1 版 · 已舍弃」，淡色；行尾「撤回」，放大图标照样在", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  const card = await draft(page, world, provider, "review", "pending");
  await card.getByRole("button", { name: "舍弃", exact: true }).click();
  await expect(card).toHaveAttribute("data-handoff-status", "discarded", { timeout: 15_000 });
  await expect(card.locator("[data-handoff-collapsed-line]")).toHaveText("交接单 · 第 1 版 · 已舍弃");
  await expect(card.locator("[data-handoff-collapsed]").getByRole("button", { name: "撤回", exact: true })).toBeVisible();
  await expect(card.locator("[data-handoff-goal]")).toHaveCount(0);
  await expectZoomVisible(card);
  // 收成一行：放大图标那么高，加上下内边距。
  expect((await boxOf(card)).height).toBeLessThanOrEqual(48);
  await shoot(card, "4-discarded.png");
});

/** 这条对话的交接单（后端那一份，不经过页面）。对话那一行第一轮收尾存进库时才有（同 `writer-model.spec.ts` 的 `storedThread`）。 */
async function storedHandoffs(world: World): Promise<{ id: string; version: number; status: string }[]> {
  const list = (await api(world, "GET", "/agent/threads")) as { threadId: string }[];
  if (list.length === 0) return [];
  return (await api(world, "GET", `/agent/threads/${encodeURIComponent(list[0].threadId)}/handoffs`)) as { id: string; version: number; status: string }[];
}

test("舍弃以后「撤回」：那一行行尾一颗字按钮（12px、同「查看正文」那一种棕，悬停「撤回放弃，回到待批准」），和那一行的字、放大图标在一条线上；点了卡回到待批准（第 1 版，开始撰写 / 修改 / 舍弃），后端也是待批准；再点「✓ 开始撰写」照常写好", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(150_000);
  const card = await draft(page, world, provider, "review", "pending");
  const id = (await card.getAttribute("data-handoff-card"))!;
  await card.getByRole("button", { name: "舍弃", exact: true }).click();
  await expect(card).toHaveAttribute("data-handoff-status", "discarded", { timeout: 15_000 });
  await expect.poll(async () => (await storedHandoffs(world)).map((one) => [one.id, one.status]), { timeout: 15_000 }).toEqual([[id, "discarded"]]);

  const row = card.locator("[data-handoff-collapsed]");
  const restore = row.getByRole("button", { name: "撤回", exact: true });
  await expect(restore).toBeVisible();
  await expect(restore).toHaveAttribute("title", "撤回放弃，回到待批准");
  const [fontSize, color] = await restore.evaluate((element) => [getComputedStyle(element).fontSize, getComputedStyle(element).color]);
  expect([fontSize, color]).toEqual(["12px", "rgb(139, 87, 22)"]);
  // 一条线上：那一行的字、「撤回」、放大图标，竖直中心差不过 2px；从左到右是这个先后。
  const [line, button, zoom] = await Promise.all([
    boxOf(card.locator("[data-handoff-collapsed-line]")),
    boxOf(restore),
    boxOf(card.getByRole("button", { name: "放大看交接单" })),
  ]);
  for (const [name, box] of [["撤回", button], ["放大图标", zoom]] as const) {
    expect(Math.abs(box.y + box.height / 2 - (line.y + line.height / 2)), name).toBeLessThanOrEqual(2);
  }
  expect(line.x + line.width).toBeLessThanOrEqual(button.x + 0.5);
  expect(button.x + button.width).toBeLessThanOrEqual(zoom.x + 0.5);
  // 收成一行照旧一行高。
  expect((await boxOf(card)).height).toBeLessThanOrEqual(48);
  await page.mouse.move(2, 2);
  await shoot(card, "10-discarded-restore.png");

  await restore.click();
  await expect(card).toHaveAttribute("data-handoff-status", "pending", { timeout: 15_000 });
  await expect(card).toHaveAttribute("data-handoff-version", "1");
  await expect(row).toHaveCount(0);
  await expect(card.locator("[data-handoff-status-label]")).toHaveText("待批准");
  await expect(card.locator("[data-handoff-place]")).toHaveText("第3章 青绫纸 · 插在第 2 段之后");
  await expect(card.getByRole("button", { name: "撤回", exact: true })).toHaveCount(0);
  for (const name of ["修改", "舍弃"]) await expect(card.getByRole("button", { name, exact: true }), name).toBeVisible();
  const start = card.getByRole("button", { name: "开始撰写" });
  await expect(start).toBeEnabled();
  expect(await storedHandoffs(world)).toEqual([expect.objectContaining({ id, version: 1, status: "pending" })]);
  await page.mouse.move(2, 2);
  await shoot(card, "11-restored.png");

  await start.click();
  await expect(rounds(page).nth(1).getByText("批准交接单（第 1 版），开始写")).toBeVisible({ timeout: 15_000 });
  await expect(card).toHaveAttribute("data-handoff-status", "written", { timeout: 30_000 });
  expect(provider.writerSeen).toHaveLength(1);
});
