import { expect, test as base, type Locator, type Page, type Request } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider, type HandoffPlan } from "./lib/fakeChatProvider";
import { enterFromDirectory } from "./lib/openThread";
import { railItem } from "./lib/nav";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";

/**
 * 只看不改，一份历史都不多（NOWRITE，作者 12-25）——锁、换档、设置、跟 AI 说话那一组。页面那一组（各页打开、打开编辑不改）在 `look-only.spec.ts`，
 * 口径同那里：真后端、样书、今天没写过字，不拦网络；每一组做完问后端历史版本、今日起点、看屏幕上有没有「今日」，页面发的每一个写请求和这一组该发的那几样比。
 *
 * 这一组的写请求都是真改了东西的（换档、锁、选模型、发一句、放弃 / 改提议、删一轮、删对话、交接单……）——它们改的是协作库、设置、锁，不是书的内容，
 * 后端不打「当天第一次改动前」的点、不记今日起点（be NOWRITE 那六条 + 之前 SETPOINT、COLLABPOINT）。本来就该存的只有一份：「全自动模式开始前」。
 * 选回同一个模型、再点一次已经是的那一档：一笔都不发。
 *
 * 服务商是本机的假服务商（`lib/fakeChatProvider.ts`）：对话那一次每一轮先提一条第 3 章的改写（`leadTools`）再回「收到（model-a）。」；交接单那一条换成
 * `handoff`；全自动那一步替身照 `standIn` 回「拒绝」。
 */

const MODELS = ["model-a", "model-b"];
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
test.use({ viewport: { width: 1440, height: 900 } });

type Sent = { method: string; path: string };
const WRITE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** 路径里的 id（ULID、UUID、`chapter:c3~…` 那种对话 id）换成 `{id}`，白名单才写得出来。 */
function shape(one: Sent): string {
  const path = decodeURIComponent(one.path.replace(/\?.*$/, ""))
    .split("/")
    .map((part) => (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(part) || /~/.test(part) || /^[0-9A-HJKMNP-TV-Z]{26}$/.test(part) ? "{id}" : part))
    .join("/");
  return `${one.method} ${path}`;
}

function watch(page: Page) {
  const sent: Sent[] = [];
  page.on("request", (request: Request) => {
    const url = new URL(request.url());
    if (!url.pathname.startsWith("/api/")) return;
    if (WRITE.has(request.method()) || url.searchParams.has("look-only-mark")) sent.push({ method: request.method(), path: url.pathname + url.search });
  });
  let mark = 0;
  let from = 0;
  return {
    /** 同 `look-only.spec.ts`：等写入链合并那一段过去，让页面读一次带记号的，看见它了，前面发的写都到了。 */
    async drain(): Promise<string[]> {
      await page.waitForTimeout(2500);
      mark += 1;
      const tag = `look-only-mark=${mark}`;
      await page.evaluate((query) => fetch(`/api/today-words?${query}`).then(() => undefined), tag);
      await expect.poll(() => sent.some((one) => one.path.endsWith(tag))).toBe(true);
      const mine = sent.slice(from).filter((one) => WRITE.has(one.method));
      from = sent.length;
      return mine.map(shape);
    },
  };
}

type Version = { source: string; label: string };
async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}
const versions = async (world: World) => ((await api(world, "GET", "/history")) as Version[]).map((one) => `${one.source}:${one.label}`);
const baseline = async (world: World) => ((await api(world, "GET", "/today-words")) as { baseline: number | null }).baseline;

/** 这一组做完：写请求就是 `expected` 那几样（先后照发出的），历史版本只有 `kept` 那几份，起点空，屏幕上没有「今日」。 */
async function onlyThese(
  page: Page,
  world: World,
  watcher: ReturnType<typeof watch>,
  group: string,
  expected: readonly string[],
  kept: readonly string[] = [],
) {
  expect(await watcher.drain(), `${group}：发出的写请求`).toEqual([...expected]);
  expect(await versions(world), `${group}：历史版本`).toEqual([...kept]);
  expect(await baseline(world), `${group}：记了今日起点`).toBeNull();
  await expect(page.locator("[data-today-words]"), `${group}：屏幕上有「今日」`).toHaveCount(0);
}

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');
const modeTrigger = (page: Page): Locator => page.getByRole("button", { name: /^AI 模式：/ }).filter({ visible: true }).first();
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
const picker = (page: Page): Locator => page.getByRole("combobox", { name: "这本书用哪个模型", exact: true }).filter({ visible: true }).first();
const chapterLock = (page: Page): Locator => page.locator('[data-lock-target="chapter:c3"]');

async function useFakeModel(world: World, provider: FakeChatProvider) {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
}

async function openChapter3(page: Page) {
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 }).first()).toHaveText("青绫纸");
  await expect(composer(page)).toBeVisible();
}

async function pickMode(page: Page, mode: "readonly" | "edit") {
  await modeTrigger(page).click();
  const menu = page.getByRole("menu", { name: "AI 模式" });
  if (mode === "readonly") await menu.locator('[data-mode-item="readonly"]').click();
  else await menu.locator('[data-mode-item="edit"]').getByText("允许修改", { exact: true }).click();
  await expect(menu).toHaveCount(0);
}

/** 发一句，等这一轮收尾（用量那一行落定）。 */
async function send(page: Page, words: string) {
  const before = await rounds(page).count();
  await composer(page).fill(words);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(rounds(page).nth(before).locator("[data-round-usage]:not([data-round-usage-live])")).toBeVisible({ timeout: 30_000 });
  return rounds(page).nth(before);
}

test("换档、锁、选模型、跟 AI 说一轮（带一条提议）、放弃、改提议、删一轮、删对话：只发真改了的那几笔，一份历史都不多", async ({ page, world, provider }) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(15_000);
  await useFakeModel(world, provider);
  provider.leadTools({
    lead: "我改一处。",
    calls: [{ id: "call-rain", name: "propose_text_change", args: { chapter_id: "c3", action: "replace_exact", exact_text: ORIGINAL, new_text: PROPOSED, rationale: "收短" } }],
  });
  const watcher = watch(page);
  await page.goto("/");
  await openChapter3(page);
  await onlyThese(page, world, watcher, "开书", []);

  // 换档：只读锁定 → 允许修改，各一笔；再点一次已经是的那一档、点开菜单按 Esc：不发。
  await pickMode(page, "readonly");
  await pickMode(page, "edit");
  await pickMode(page, "edit");
  await modeTrigger(page).click();
  await page.keyboard.press("Escape");
  await onlyThese(page, world, watcher, "换档", ["PUT /api/ai-mode", "PUT /api/ai-mode"]);

  // 点锁再点开。
  await chapterLock(page).click();
  await expect(chapterLock(page)).toHaveAttribute("data-lock", "own");
  await chapterLock(page).click();
  await expect(chapterLock(page)).not.toHaveAttribute("data-lock", "own");
  await onlyThese(page, world, watcher, "锁再解开", ["POST /api/locks/toggle", "POST /api/locks/toggle"]);

  // 改设置：这本书用哪个模型换一个、再换回来，各一笔；选回眼前这一个：不发。
  await picker(page).selectOption("p1:model-b");
  await expect(picker(page)).toHaveValue("p1:model-b");
  await picker(page).selectOption("p1:model-a");
  await picker(page).selectOption("p1:model-a");
  await onlyThese(page, world, watcher, "选模型", ["PUT /api/settings/agent", "PUT /api/settings/agent"]);

  // 跟 AI 说一轮：带读、提一条第 3 章的改写，不采纳。
  const first = await send(page, "这一句收短一点");
  const card = first.locator("[data-proposed-item-id] li[data-fold-block]").first();
  await expect(card.getByRole("button", { name: "应用", exact: true })).toBeVisible();
  await onlyThese(page, world, watcher, "说一轮", ["PUT /api/agent/open-thread", "POST /api/agent/chat"]);

  // 放弃那一条。
  await card.getByRole("button", { name: "放弃", exact: true }).click();
  await expect(card.getByRole("button", { name: "应用", exact: true })).toHaveCount(0);
  await onlyThese(page, world, watcher, "放弃提议", ["PATCH /api/change-items/{id}/status"]);

  // 再说一轮，又一条；进审阅提议，在正文预览的那一处上直接改（`inline-edit-proposal.spec.ts` 那一种），改的是提议、不是书。
  await send(page, "再改一处");
  await onlyThese(page, world, watcher, "再说一轮", ["POST /api/agent/chat"]);
  // 新提议流过来时已经在审阅里（「审阅中 1/1」）；没进去才点。
  const enter = page.getByRole("button", { name: "进入审阅提议" });
  if (await enter.isVisible()) await enter.click();
  await expect(page.getByRole("button", { name: "退出审阅" }).first()).toBeVisible();
  const added = page.getByRole("article", { name: "正文预览" }).locator('[data-diff="added"]', { hasText: "三更才歇" }).first();
  await expect(added).toBeVisible();
  const saved = page.waitForResponse((response) => /\/change-items\/[^/]+\/payload$/.test(response.url()) && response.request().method() !== "GET");
  // 光标落在「歇」后面（这一截里面）：落在句号外面打的字不收（`PreviewManuscript` 的 `accept`）。
  await added.evaluate((element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node !== null && !(node.textContent ?? "").includes("歇")) node = walker.nextNode();
    if (node === null) throw new Error("改后那一截里没有「歇」");
    const range = document.createRange();
    range.setStart(node, (node.textContent ?? "").indexOf("歇") + 1);
    range.collapse(true);
    const selection = document.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    (element.closest("[data-diff-edit]") as HTMLElement).focus({ preventScroll: true });
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.keyboard.type("了");
  expect((await saved).status()).toBe(200);
  expect(await api(world, "GET", "/work").then((work) => (work as { chapters: { id: string; text: string }[] }).chapters.find((one) => one.id === "c3")?.text)).toContain(
    ORIGINAL,
  );
  await onlyThese(page, world, watcher, "改提议内容", ["PATCH /api/change-items/{id}/payload"]);
  // 审阅着不能删轮次（「正在审阅提议，先不能删除」）：先退出审阅，这一下不写。
  await page.getByRole("button", { name: "退出审阅" }).first().click();
  await expect(page.getByRole("button", { name: "退出审阅" })).toHaveCount(0);
  await onlyThese(page, world, watcher, "退出审阅", []);

  // 删一轮（第 2 轮）、删整条对话。
  const second = rounds(page).nth(1);
  await second.hover({ position: { x: 40, y: 20 } });
  await second.getByRole("button", { name: "删除这一轮" }).click();
  await page.getByRole("alertdialog", { name: "删除这一轮" }).getByRole("button", { name: "删除" }).click();
  await expect(rounds(page)).toHaveCount(1);
  await onlyThese(page, world, watcher, "删一轮", ["DELETE /api/agent/threads/{id}/rounds/{id}"]);
  await sidebar(page).getByRole("button", { name: "列表", exact: true }).click();
  const row = sidebar(page).locator("[data-thread-row]").first();
  await row.hover();
  await row.getByRole("button", { name: "删除这条对话" }).click();
  await page.getByRole("alertdialog", { name: "删除这条对话" }).getByRole("button", { name: "删除" }).click();
  await expect(sidebar(page).locator("[data-thread-row]")).toHaveCount(0);
  await onlyThese(page, world, watcher, "删对话", ["PUT /api/agent/open-thread", "DELETE /api/agent/threads/{id}"]);
});

/** 交接单（同 `handoff-card.spec.ts` 的写法，短一些）：对话那一边调一次 `draft_handoff`，批准以后正文那一边吐一段，复核那一档进提议列表、不写书。 */
const PLAN: HandoffPlan = {
  args: {
    action: "insert_after",
    chapter_id: "c3",
    after_paragraph: 2,
    head: "信是用旧年的青绫纸封的。",
    goal: "沈砚拆信之前先看封口。",
    viewpoint: "沈砚",
    characters: ["沈砚"],
    length: 200,
    avoid: [],
    refs: [],
    notes: { approach: "先写手上的动作", details: ["封口的青绫纸边上起了一道毛"], open_questions: [] },
    rationale: "作者要接着写拆信之前那一下",
  },
  marker: "封口的青绫纸边上起了一道毛",
  prose: "沈砚把信翻过来，封口的青绫纸边上起了一道毛。",
  drafted: "交接单写好了，你看一眼。",
  reply: "正文写好了，在清单里。",
};

test("交接单舍弃、撤回、开始撰写，全自动一步只拒绝：只多「全自动模式开始前」那一份", async ({ page, world, provider }) => {
  test.setTimeout(240_000);
  page.setDefaultTimeout(15_000);
  await useFakeModel(world, provider);
  // 全自动那一步要拍板的那一条：先进库一条第 3 章的提议（同 `auto-mode.spec.ts`，不经过模型）。
  const [[itemId]] = await proposeTextRounds(world, { threadId: "e2e-look-only", chapterId: "c3", rounds: [[{ exact: ORIGINAL, text: PROPOSED }]] });
  provider.handoff(PLAN);
  const watcher = watch(page);
  await page.goto("/");
  await openChapter3(page);
  await onlyThese(page, world, watcher, "开书", []);

  // 交接单：起草（发一句）→ 舍弃 → 撤回 → 开始撰写（复核那一档：写好的正文进提议列表）。
  const round = await send(page, "接着写拆信之前那一下");
  const card = round.locator("[data-handoff-card]");
  await expect(card).toHaveAttribute("data-handoff-status", "pending", { timeout: 30_000 });
  await onlyThese(page, world, watcher, "起草交接单", ["PUT /api/agent/open-thread", "POST /api/agent/chat"]);
  await card.getByRole("button", { name: "舍弃", exact: true }).click();
  await expect(card).toHaveAttribute("data-handoff-status", "discarded", { timeout: 15_000 });
  await card.locator("[data-handoff-collapsed]").getByRole("button", { name: "撤回", exact: true }).click();
  await expect(card).toHaveAttribute("data-handoff-status", "pending", { timeout: 15_000 });
  await onlyThese(page, world, watcher, "舍弃再撤回", ["POST /api/agent/threads/{id}/handoffs/{id}/discard", "POST /api/agent/threads/{id}/handoffs/{id}/restore"]);
  await card.getByRole("button", { name: "开始撰写" }).click();
  await expect(card).toHaveAttribute("data-handoff-status", "written", { timeout: 30_000 });
  expect(provider.writerSeen).toHaveLength(1);
  // 批准是作为一轮发出去的（「批准交接单（第 1 版），开始写」那一轮走 `/agent/chat`，后端在那一轮里调批准、写好的正文记进提议列表）。
  await onlyThese(page, world, watcher, "开始撰写", ["POST /api/agent/chat"]);

  // 全自动一步：替身只拍「拒绝」那一条、接着说一句；最大 1 步。开跑前存的那一份「全自动模式开始前」本来就该有。
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  provider.standIn([{ decisions: [{ itemId, decision: "reject" }], next: { kind: "say", text: "第一步：那一条不要了", chosenDirectionId: null } }]);
  const text = ((await api(world, "GET", "/work")) as { chapters: { id: string; text: string }[] }).chapters.find((one) => one.id === "c3")?.text;
  await modeTrigger(page).click();
  await page.getByRole("menu", { name: "AI 模式" }).locator('[data-mode-item="auto"]').click();
  await page.getByRole("textbox", { name: "最大步数" }).filter({ visible: true }).first().fill("1");
  await composer(page).fill("把第三章雨夜那一段收紧");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(sidebar(page).locator("[data-auto-end]")).toHaveText("到了最大步数（1 步）", { timeout: 90_000 });
  expect(((await api(world, "GET", "/work")) as { chapters: { id: string; text: string }[] }).chapters.find((one) => one.id === "c3")?.text).toBe(text);
  const kept = await watcher.drain();
  expect(kept, "全自动一步：页面发出的写请求").toEqual(expect.arrayContaining(["POST /api/agent/chat"]));
  expect(await versions(world)).toEqual(["before-auto:全自动模式开始前"]);
  expect(await baseline(world)).toBeNull();
  await expect(page.locator("[data-today-words]")).toHaveCount(0);
});
