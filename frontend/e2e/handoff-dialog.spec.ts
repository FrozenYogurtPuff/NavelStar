import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider, type HandoffPlan } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";
import { railItem } from "./lib/nav";

/**
 * 交接单对话框（作者 10-28：「发挥你的设计感，重新设计一下交接单卡，不局限于这几处。如果你觉得点击后打开modal显示更合适，那就改成modal」；单子
 * order-fe-handoff-redesign）：卡上抬头的放大图标打开（返修 fix1）；四组（任务 / 人物 / 约束 / 交接笔记）、成段的格每段首字缩进；原位改（标题先后不动、框不出内部滚动、
 * 存了版本加一）；有没存的改动 Esc 不关；点要照应的前文关框跳正文；在框里批准进入在写；窗口窄于 640px 铺满；已舍弃的那一张底栏「撤回」（单子
 * order-handoff-undo-discard B 段），撤回了框不关、底栏换成待批准那一套。
 *
 * 量的是真浏览器里算出来的。真浏览器、产品原样的后端（`startSampleWorld`），不拦网络；服务商是本机的假服务商（`lib/fakeChatProvider.ts` 的 `handoff`）。
 * 截图在仓库根的 `.tmp/handoff-dialog/`。
 */

const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp/handoff-dialog");
const MODELS = ["model-a"];
const GOAL = "沈砚拆信之前先看封口。\n他想起北衙内库领纸要按手印。\n收在他没拆，把信收进袖里。";
const APPROACH = "先写手上的动作，再写他想起北衙内库。\n最后停在指尖压着封口，不拆。";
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
      approach: APPROACH,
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
// 单子：对话框在 1280 宽的窗口里量。两倍像素：截图给作者看，量的是 CSS 像素。
test.use({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');
const dialogOf = (page: Page): Locator => page.getByRole("dialog", { name: "交接单" });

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

/** 这本书用假服务商、待批准那一档，打开第 3 章说一句，等卡出来、点抬头的放大图标打开对话框（返修 fix1；~~「看全文 · 改」~~）。交回卡和框。 */
async function openDialog(page: Page, world: World, provider: FakeChatProvider): Promise<{ card: Locator; dialog: Locator }> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  await api(world, "PUT", "/ai-mode", { mode: "review" });
  provider.handoff(PLAN);
  await page.goto("/");
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill("接着写拆信之前那一下");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  const card = rounds(page).first().locator("[data-handoff-card]");
  await expect(card).toHaveAttribute("data-handoff-status", "pending", { timeout: 30_000 });
  await card.getByRole("button", { name: "放大看交接单" }).click();
  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  return { card, dialog };
}

/** 一块里每一段第一个字离这一块左边多远（按字找，不按结构找：拆成一段一块也好、一整块里带换行也好，量的都是 AI 换行之后那个字）。 */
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

/** 每一格标题从上到下的先后（按标题盒子的纵坐标排）。 */
async function titleOrder(dialog: Locator): Promise<string[]> {
  const rows = await dialog.locator("[data-handoff-row]").evaluateAll((nodes) =>
    nodes.map((node) => [node.getAttribute("data-handoff-row") ?? "", (node.querySelector("dt") as HTMLElement).getBoundingClientRect().top] as const),
  );
  return [...rows].sort((a, b) => a[1] - b[1]).map(([key]) => key);
}

async function shoot(target: Locator, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("打开对话框：宽 ≥ 600、四组先后、写在哪在「任务」组第一格（表头只留抬头）、成段的格每段首字缩进两个字；底栏只有开始撰写 / 修改 / 舍弃（没有「关闭」）；点「修改」标题先后不变、框不出内部滚动；改一格存 → 版本加一；有没存的改动 Esc 不关；× / Esc 照旧关", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(150_000);
  const { card, dialog } = await openDialog(page, world, provider);
  expect((await boxOf(dialog)).width).toBeGreaterThanOrEqual(600);
  await expect(dialog.locator("[data-handoff-group]")).toHaveCount(4);
  expect(await dialog.locator("[data-handoff-group]").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label")))).toEqual([
    "任务",
    "人物",
    "约束",
    "交接笔记",
  ]);
  // 成段的两格：每一段第一个字比这一格左边多出两个字宽（按这一格算出来的字号）。
  for (const [key, text] of [
    ["goal", GOAL],
    ["approach", APPROACH],
  ] as const) {
    const body = dialog.locator(`[data-handoff-row="${key}"] dd`);
    const fontSize = await body.evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize));
    const starts = await paragraphStarts(body, text.split("\n"));
    for (const [index, start] of starts.entries()) expect(Math.abs(start - 2 * fontSize), `${key} 第 ${index + 1} 段首字离左边 ${start}`).toBeLessThanOrEqual(2);
  }
  // 表头只留抬头（返修 fix2）：写在哪挪进「任务」那一组第一格，段落开头那几个字退成下面一行小字。
  const header = (await dialog.locator("header").textContent()) ?? "";
  for (const word of ["青绫纸", "段", "插"]) expect(header, word).not.toContain(word);
  await expect(dialog.locator('[data-handoff-group="task"] [data-handoff-row]').first()).toHaveAttribute("data-handoff-row", "place");
  await expect(dialog.locator('[data-handoff-row="place"] [data-handoff-where]')).toHaveText("第3章 青绫纸 · 插在第 2 段之后");
  await expect(dialog.locator('[data-handoff-row="place"] [data-handoff-opening]')).toHaveText(/^第 2 段开头：「.+」$/);
  // 底栏只摆动作，没有「关闭」（右上 × 就够了）。
  await expect(dialog.locator("[data-handoff-dialog-actions] button")).toHaveText(["开始撰写", "修改", "舍弃"]);
  await expect(dialog.getByRole("button", { name: "关闭", exact: true })).toHaveCount(0);
  await page.mouse.move(2, 2);
  await shoot(dialog, "1-dialog.png");

  // 点「修改」：每一格就在原来的位置变成框，标题从上到下的先后不变；框跟着字长高，不出内部滚动。
  const before = await titleOrder(dialog);
  await dialog.getByRole("button", { name: "修改", exact: true }).click();
  await expect(dialog).toHaveAttribute("data-editing", "");
  expect(await titleOrder(dialog)).toEqual(before);
  const boxes = dialog.locator("textarea");
  expect(await boxes.count()).toBeGreaterThanOrEqual(6);
  for (const scroll of await boxes.evaluateAll((nodes) => nodes.map((node) => [node.getAttribute("aria-label"), node.scrollHeight, node.clientHeight] as const))) {
    expect(scroll[1], `${scroll[0]}：框里滚（scrollHeight ${scroll[1]} > clientHeight ${scroll[2]}）`).toBeLessThanOrEqual(scroll[2] + 1);
  }
  await expect(dialog.locator('[data-handoff-row="refs"] [data-handoff-row-hint]')).toHaveText("跟 AI 说才能改");
  await page.mouse.move(2, 2);
  await shoot(dialog, "2-dialog-editing.png");

  // 改一格、存：版本加一，内容是新的（库里那一份也是）。
  const NEW_GOAL = "沈砚先闻到封口上的樟脑味。\n手指压住封口，没有拆。";
  await dialog.getByLabel("要完成什么").fill(NEW_GOAL);
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(card).toHaveAttribute("data-handoff-version", "2", { timeout: 15_000 });
  await expect(dialog.locator("textarea")).toHaveCount(0);
  await expect(dialog.locator('[data-handoff-row="goal"] dd [data-handoff-paragraph]')).toHaveText(NEW_GOAL.split("\n"));

  // 有没存的改动：Esc 不关，底栏换成「有没保存的改动」；「放弃改动」才关，库里还是刚存的那一版。
  await dialog.getByRole("button", { name: "修改", exact: true }).click();
  await dialog.getByLabel("思路").fill("随手改了一句");
  await page.keyboard.press("Escape");
  await expect(dialog.locator("[data-handoff-unsaved]")).toHaveText("有没保存的改动");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "放弃改动", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(card).toHaveAttribute("data-handoff-version", "2");
  await expect(card.locator("[data-handoff-goal] [data-handoff-paragraph]")).toHaveText(NEW_GOAL.split("\n"));

  // 没有改动时 × 关、Esc 关（底栏没有「关闭」了，返修 fix2）。
  for (const close of ["×", "Escape"] as const) {
    await card.getByRole("button", { name: "放大看交接单" }).click();
    await expect(dialog).toBeVisible();
    if (close === "×") await dialog.getByRole("button", { name: "关闭交接单", exact: true }).click();
    else await page.keyboard.press("Escape");
    await expect(dialog, close).toHaveCount(0);
  }
});

test("点要照应的前文那一处：框关了，正文跳到那几段（同回复里段号链接）", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  const { dialog } = await openDialog(page, world, provider);
  await dialog.getByRole("button", { name: "第3章 青绫纸 · 第 5 段", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  // 落点同 `reply-paragraph-links.spec.ts`：滚动区记下跳到的那一段在正文里的起止（UTF-16）。
  const work = (await api(world, "GET", "/work")) as { chapters: { id: string; text: string }[] };
  const text = work.chapters.find((one) => one.id === "c3")?.text ?? "";
  let at = 0;
  const paragraphs: { start: number; end: number }[] = [];
  for (const line of text.split("\n")) {
    if (line.trim() !== "") paragraphs.push({ start: at, end: at + line.length });
    at += line.length + 1;
  }
  expect(paragraphs.length, "样本书第 3 章不到 5 段，这一条的前提不成立").toBeGreaterThanOrEqual(5);
  await expect(page.locator("[data-paragraph-jump]")).toHaveAttribute("data-paragraph-jump", `${paragraphs[4].start}:${paragraphs[4].end}`, { timeout: 10_000 });
});

test("在框里点「开始撰写」：框关上，交接单进入在写（假正文模型那一路），写完是写好了", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  const { card, dialog } = await openDialog(page, world, provider);
  provider.holdWriter();
  await dialog.getByRole("button", { name: "开始撰写", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(rounds(page).nth(1).getByText("批准交接单（第 1 版），开始写")).toBeVisible({ timeout: 15_000 });
  await expect(card).toHaveAttribute("data-handoff-status", "writing", { timeout: 30_000 });
  provider.releaseWriter();
  await expect(card).toHaveAttribute("data-handoff-status", "written", { timeout: 30_000 });
  expect(provider.writerSeen).toHaveLength(1);
});

test("框里舍弃、再撤回：已舍弃那一张底栏只有「撤回」（悬停「撤回放弃，回到待批准」）；点了框不关，抬头回到待批准、底栏换成开始撰写 / 修改 / 舍弃，卡也回到待批准", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(120_000);
  const { card, dialog } = await openDialog(page, world, provider);
  await dialog.getByRole("button", { name: "舍弃", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(card).toHaveAttribute("data-handoff-status", "discarded", { timeout: 15_000 });

  await card.getByRole("button", { name: "放大看交接单" }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("[data-handoff-status-label]")).toHaveText("已舍弃");
  const actions = dialog.locator("[data-handoff-dialog-actions] button");
  await expect(actions).toHaveText(["撤回"]);
  const restore = dialog.getByRole("button", { name: "撤回", exact: true });
  await expect(restore).toHaveAttribute("title", "撤回放弃，回到待批准");
  await page.mouse.move(2, 2);
  await shoot(dialog, "4-dialog-discarded-restore.png");

  await restore.click();
  await expect(dialog).toHaveAttribute("data-handoff-status", "pending", { timeout: 15_000 });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("[data-handoff-status-label]")).toHaveText("待批准");
  await expect(actions).toHaveText(["开始撰写", "修改", "舍弃"]);
  await expect(dialog.getByRole("button", { name: "开始撰写", exact: true })).toBeEnabled();
  await expect(dialog).toBeFocused();
  await page.mouse.move(2, 2);
  await shoot(dialog, "5-dialog-restored.png");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(card).toHaveAttribute("data-handoff-status", "pending");
  await expect(card.getByRole("button", { name: "开始撰写" })).toBeEnabled();
});

test("窗口 600 宽：对话框铺满整个窗口", async ({ page, world, provider }) => {
  test.setTimeout(120_000);
  const { dialog } = await openDialog(page, world, provider);
  await page.setViewportSize({ width: 600, height: 900 });
  await expect.poll(async () => (await boxOf(dialog)).width).toBe(600);
  const box = await boxOf(dialog);
  expect([box.x, box.y, box.height]).toEqual([0, 0, 900]);
  await page.mouse.move(2, 2);
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, "3-dialog-600.png"), animations: "disabled" });
});
