import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider, type HandoffPlan } from "./lib/fakeChatProvider";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";

/**
 * 三个模式（作者 10-26，调研 `docs/调研-正文模型与交接-20261026.md` 第十一节；单子 order-fe-ai-modes）：只读锁定 / 允许修改 › 正文需复核、连贯修改 /
 * 全自动模式，协作框左下角一个下拉。这一份走两条：
 *
 * - 先说一句（复核）→ 换到「允许修改·连贯」发一句：AI 起草交接单，**同一轮里就交给正文模型写了**，卡上写明没等你批 → 换回「复核」再起草一张：不写、
 *   等你批准 → 两次换档在对话里各一行、各在它落进的那两轮之间，每一轮抬头上标着当时那一档；刷新以后从库里读回来的一样。
 * - 下拉本身：收起时四种字、子菜单展开；左下角那张升级提示卡（`UpdateNotice`）和下拉的按钮、菜单、子菜单不压着（单子「10-27 补」第 3 条，量出来）。
 *
 * **几样都是真后端的真回包**（单子判据：夹具里有、真回包里没有的那一格，在这里红）：一轮的 `mode`（本次会话里从 `…/runs/{run_id}/meta` 来，刷新以后从
 * `GET /agent/threads/{id}` 来）、对话顶层的 `modeChanges`、交接单的 `approvedBy`。真浏览器、产品原样的后端（`startSampleWorld`），不拦网络（README
 * 第 1 条）。服务商是本机的假服务商（`lib/fakeChatProvider.ts` 的 `handoff`）：对话那一边头一次被问调一次 `draft_handoff`，正文那一边认交接单里的一条细节
 * 一块一块吐一段字；第二张换一个调用 id（`callId`），同一条对话里再起草一次。
 *
 * 截图放在仓库根的 `.tmp/ai-modes/`（门槛的「干净」不管根上那个 `.tmp/`）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/ai-modes");

const MODELS = ["model-a"];

/** 第一张：样书第 3 章「青绫纸」第 2 段后插入（开头 12 个字是后端核段号用的那一截，`TEXT_PROPOSAL_HEAD_LENGTH`）。连贯修改：起草了就写。 */
const MARKER_1 = "封口的青绫纸边上起了一道毛";
const PLAN_1: HandoffPlan = {
  args: {
    action: "insert_after",
    chapter_id: "c3",
    after_paragraph: 2,
    head: "信是用旧年的青绫纸封的。",
    goal: "沈砚拆信之前先看封口，写他认出青绫纸那一下，收在他没拆",
    viewpoint: "沈砚",
    characters: ["沈砚"],
    length: 300,
    avoid: ["不写信里写了什么"],
    refs: [{ chapter_id: "c3", paragraph_start: 0, paragraph_end: 2 }],
    notes: { approach: "先写手上的动作，再写他想起北衙内库", details: [MARKER_1], open_questions: [] },
    rationale: "作者要接着写拆信之前那一下",
  },
  marker: MARKER_1,
  prose: "沈砚把信翻过来，封口的青绫纸边上起了一道毛。\n他认得这种纸。他用指尖压住封口，没有拆。",
  pieces: 2,
  // 连贯修改：后端在同一轮里接着替它交给正文模型写，对话那一边再被问时最后一条是写的结果、不是起草的结果——说的是 `reply`，不是 `drafted`。
  reply: "交接单写好了，正文也接着写了，在清单里。",
  callId: "call-draft-handoff-1",
};

/**
 * 第二张：第 1 段（「雨落到第三更才停。……」）后插入。复核：起草了等作者批准，不写。段号是叠着这条对话里还没采纳的提议数的（同 `propose_text_change`）：
 * 第一张写出来的两段插在第 2 段后面、还没采纳，~~第 5 段「伍长应声下去」~~这时是第 7 段（fe 10-27 第一跑红在这里：后端回 `invalid_target`「第 5 段现在开头是
 * 『「大人。」值夜的伍长把灯』……先重读这一章」，没起草，第三轮没有卡）；第 1 段在那两段前面，不受它挪动。
 */
const MARKER_2 = "灯笼的纸罩上烫了一个小洞";
const PLAN_2: HandoffPlan = {
  args: {
    action: "insert_after",
    chapter_id: "c3",
    after_paragraph: 1,
    head: "雨落到第三更才停。沈砚站",
    goal: "雨停以后沈砚看了一眼廊下那盏灯笼，收在他低头看信",
    viewpoint: "沈砚",
    characters: ["沈砚"],
    length: 200,
    avoid: [],
    refs: [{ chapter_id: "c3", paragraph_start: 0, paragraph_end: 1 }],
    notes: { approach: "只写看见的东西", details: [MARKER_2], open_questions: [] },
    rationale: "作者要在雨停那一段后面补一笔灯笼",
  },
  marker: MARKER_2,
  prose: "灯笼的纸罩上烫了一个小洞，光从那里漏出来。",
  pieces: 2,
  drafted: "交接单写好了，你看一眼，没问题就批准。",
  reply: "好。",
  callId: "call-draft-handoff-2",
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
// 高一点：三轮、两张交接单卡、两行换档要在侧栏里截得下。
test.use({ viewport: { width: 1440, height: 1500 } });

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');
const modeTrigger = (page: Page): Locator => page.getByRole("button", { name: /^AI 模式：/ }).filter({ visible: true }).first();

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

const aiModeOf = async (world: World) => ((await api(world, "GET", "/ai-mode")) as { mode: string }).mode;

async function configure(world: World, provider: FakeChatProvider): Promise<void> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
}

async function openChapter(page: Page): Promise<void> {
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(page.getByRole("textbox", { name: "对这一章说点什么" })).toBeVisible();
}

async function send(page: Page, text: string): Promise<void> {
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
}

/** 这一轮收尾了：底下用量那一行不再是进行中那一份（meta 读回来了，抬头上那一档也是它带来的）。 */
async function settled(round: Locator): Promise<void> {
  await expect(round.locator("[data-round-usage]:not([data-round-usage-live])").first()).toBeVisible({ timeout: 30_000 });
  await expect(round.locator("[data-round-usage-live]")).toHaveCount(0, { timeout: 30_000 });
}

/** 下拉里点「允许修改」的 ›，再点子菜单里那一项；等它写进书里（`PUT /ai-mode` 落定）。 */
async function switchEditMode(page: Page, world: World, mode: "review" | "continuous"): Promise<void> {
  await modeTrigger(page).click();
  const menu = page.getByRole("menu", { name: "AI 模式" });
  await menu.locator('[data-mode-item="edit"] [data-mode-sub-toggle]').click();
  await page.getByRole("menu", { name: "允许修改" }).locator(`[data-mode-sub="${mode}"]`).click();
  await expect(menu).toHaveCount(0);
  await expect(modeTrigger(page)).toHaveAttribute("data-mode-trigger", mode);
  await expect.poll(() => aiModeOf(world), { timeout: 10_000 }).toBe(mode);
}

type StoredHandoff = { id: string; status: string; approvedBy: string | null; proposalItemId: string | null };
type StoredThread = {
  rounds: { id: string; mode?: unknown }[];
  handoffs: StoredHandoff[];
  modeChanges?: { at: string; from: string; to: string }[];
};

/**
 * 这条对话的真回包（`GET /agent/threads/{id}`）。对话那一行是第一轮收尾存进库时（后端 `on_complete`）才有：还没有时回空的，调用处用 `expect.poll` 等
 * （`expect.poll` 里抛错不重试、当场红）。
 */
async function storedThread(world: World): Promise<StoredThread> {
  const list = (await api(world, "GET", "/agent/threads")) as { threadId: string }[];
  if (list.length === 0) return { rounds: [], handoffs: [] };
  return (await api(world, "GET", `/agent/threads/${encodeURIComponent(list[0].threadId)}`)) as StoredThread;
}

/** 侧栏里从上到下：每一轮记成 `round:<下标>`，每一行换档记成 `change:<from>><to>`。 */
const order = (page: Page) =>
  sidebar(page)
    .locator('[data-collab-view="live"]')
    .locator("article[data-round-index], [data-mode-change]")
    .evaluateAll((nodes) =>
      nodes.map((node) =>
        node.hasAttribute("data-mode-change") ? `change:${node.getAttribute("data-mode-change")}` : `round:${node.getAttribute("data-round-index")}`,
      ),
    );

const LINES = ["从「允许修改·复核」换到「允许修改·连贯」", "从「允许修改·连贯」换到「允许修改·复核」"];
const ORDER = ["round:0", "change:review>continuous", "round:1", "change:continuous>review", "round:2"];

async function shot(page: Page, target: Locator, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await target.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await sidebar(page).screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

test("换到「允许修改·连贯」：交接单起草了就写、卡上说没等你批；换回「复核」再起草一张：不写、等你批；两次换档各一行、各在那两轮之间，抬头上标着当时那一档；刷新以后读回来的一样", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(240_000);
  await configure(world, provider);
  await page.goto("/");
  await openChapter(page);
  await expect(modeTrigger(page)).toHaveAttribute("data-mode-trigger", "review");

  // 第一轮：先说一句（复核）。换档那一行只画在两轮之间：第一轮之前换的不画（单子第 5 条），所以先有一轮。
  await send(page, "先看看这一章");
  const first = rounds(page).first();
  await expect(first.getByText("收到（model-a）。", { exact: true })).toBeVisible({ timeout: 30_000 });
  await settled(first);
  await expect(first.locator("[data-round-mode]")).toHaveText("允许修改·复核");

  // 换到连贯修改，发一句：AI 起草交接单，同一轮里就交给正文模型写了。
  await switchEditMode(page, world, "continuous");
  await expect(modeTrigger(page)).toHaveText("允许修改·连贯");
  provider.handoff(PLAN_1);
  await send(page, "接着写拆信之前那一下");
  const second = rounds(page).nth(1);
  await expect(second.getByText(PLAN_1.reply ?? "")).toBeVisible({ timeout: 30_000 });
  const card1 = second.locator("[data-handoff-card]");
  await expect(card1).toHaveAttribute("data-handoff-status", "written", { timeout: 30_000 });
  await expect(card1.locator("[data-handoff-approved-by]")).toHaveText("连贯修改：没等你批，直接写了");
  await expect(card1.locator('[data-handoff-approved-by="continuous"]')).toHaveCount(1);
  await expect(card1.getByRole("button", { name: "批准，开始写" })).toHaveCount(0);
  await expect(second.locator("[data-proposed-item-id]")).toHaveCount(1, { timeout: 15_000 });
  expect(provider.writerSeen.map((one) => one.text.includes(MARKER_1))).toEqual([true]);
  await settled(second);
  await expect(second.locator("[data-round-mode]")).toHaveText("允许修改·连贯");
  // 换档那一行：画在第一、二轮之间（本次会话里刚换的那一份，`session.modeChanges`）。
  await expect(sidebar(page).locator('[data-mode-change="review>continuous"]')).toHaveText(LINES[0]);
  await shot(page, card1.locator("[data-handoff-approved-by]"), "6-approved-by.png");

  // 换回复核，再起草一张：不写，等你批准。
  await switchEditMode(page, world, "review");
  await expect(modeTrigger(page)).toHaveText("允许修改·复核");
  provider.handoff(PLAN_2);
  await send(page, "再写伍长下去以后那一下");
  const third = rounds(page).nth(2);
  await expect(third.getByText(PLAN_2.drafted ?? "")).toBeVisible({ timeout: 30_000 });
  const card2 = third.locator("[data-handoff-card]");
  await expect(card2).toHaveAttribute("data-handoff-status", "pending", { timeout: 15_000 });
  await expect(card2.getByRole("button", { name: "批准，开始写" })).toBeEnabled();
  await expect(card2.locator("[data-handoff-approved-by]")).toHaveCount(0);
  await settled(third);
  await expect(third.locator("[data-round-mode]")).toHaveText("允许修改·复核");
  await expect(third.locator("[data-proposed-item-id]")).toHaveCount(0);
  // 正文那一边只被问过第一张那一次：第二张没写。
  expect(provider.writerSeen.map((one) => one.text.includes(MARKER_1))).toEqual([true]);
  expect(provider.writerSeen.some((one) => one.text.includes(MARKER_2))).toBe(false);

  // 两次换档各一行，各在它落进的那两轮之间。
  expect(await order(page)).toEqual(ORDER);
  await expect(sidebar(page).locator("[data-mode-change]")).toHaveText(LINES);
  await shot(page, sidebar(page).locator('[data-mode-change="continuous>review"]'), "5-change-line.png");
  await shot(page, third.locator("[data-round-head]"), "4-bubble-mode.png");

  // 库里那一份（真回包）：三轮各记着当时那一档、顶层两次换档、两张交接单一张连贯写了、一张等批准。
  await expect.poll(async () => (await storedThread(world)).rounds.length, { timeout: 15_000 }).toBe(3);
  const stored = await storedThread(world);
  expect(stored.rounds.map((one) => one.mode)).toEqual(["review", "continuous", "review"]);
  expect((stored.modeChanges ?? []).map((one) => `${one.from}>${one.to}`)).toEqual(["review>continuous", "continuous>review"]);
  expect(stored.handoffs.map((one) => [one.status, one.approvedBy])).toEqual([
    ["written", "continuous"],
    ["pending", null],
  ]);

  // 刷新、从历史目录进这条对话：读回来的一样（抬头那一档、两行换档、卡上谁批的都从库里那一份来）。
  await page.reload();
  await openChapter(page);
  await sidebar(page).getByRole("button", { name: /先看看这一章/ }).first().click();
  await expect(rounds(page)).toHaveCount(3, { timeout: 30_000 });
  await expect(rounds(page).nth(1).locator('[data-handoff-card] [data-handoff-approved-by="continuous"]')).toHaveText(
    "连贯修改：没等你批，直接写了",
    { timeout: 15_000 },
  );
  await expect(rounds(page).locator("[data-round-mode]")).toHaveText(["允许修改·复核", "允许修改·连贯", "允许修改·复核"]);
  expect(await order(page)).toEqual(ORDER);
  await expect(sidebar(page).locator("[data-mode-change]")).toHaveText(LINES);
  await expect(rounds(page).nth(2).locator("[data-handoff-card]")).toHaveAttribute("data-handoff-status", "pending");
  await expect(sidebar(page).getByText(/读不到|undefined|NaN/)).toHaveCount(0);
});

type Box = { x: number; y: number; width: number; height: number };
const apart = (a: Box, b: Box) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  expect(box, "量不到").not.toBeNull();
  return box as Box;
}

test("侧栏拖到最窄 260px：抬头上那一档折到下一行——不撑出横向滚动条，不压着前面那一段和右边的模型名", async ({ page, world }) => {
  test.setTimeout(120_000);
  // ~~档和「第 N 轮 · 时间」一起放在不折的那一格里~~：最窄时这一行撑出 30px 横向滚动条（fe 10-27 门槛 collection-stack.spec.ts 两条红）。只量「不横滚」不够：
  // 溢进右边模型名那一格时滚动宽照样正常，另量两两不相交。
  await page.addInitScript(() => {
    window.localStorage.setItem("navelstar.appearance.v1", JSON.stringify({ rightWidth: 260 }));
  });
  await proposeTextRounds(world, {
    threadId: "e2e-ai-modes-narrow",
    chapterId: "c3",
    rounds: [[{ exact: "雨落到第三更才停", text: "雨下到三更才歇" }]],
  });
  await page.goto("/");
  await openChapter(page);
  await sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first().click();
  expect(Math.round((await sidebar(page).boundingBox())?.width ?? 0)).toBe(260);
  const head = rounds(page).first().locator("[data-round-head]");
  const tag = head.locator("[data-round-mode]");
  await expect(tag).toHaveText("允许修改·复核", { timeout: 30_000 });
  const [scrollWidth, clientWidth] = await sidebar(page)
    .locator('[data-collab-scroll="live"]')
    .evaluate((element) => [element.scrollWidth, element.clientWidth]);
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth);
  const lead = await boxOf(head.locator(":scope > span").first().locator(":scope > span").first());
  expect(await head.locator(":scope > span").first().locator(":scope > span").first().textContent()).toMatch(/^第 1 轮/);
  const tagBox = await boxOf(tag);
  const headBox = await boxOf(head);
  // 折下去了：档那一格在「第 1 轮 · ……」那一段下面一行，整个在抬头这一格里。
  expect(tagBox.y).toBeGreaterThanOrEqual(lead.y + lead.height - 1);
  expect(tagBox.x + tagBox.width).toBeLessThanOrEqual(headBox.x + headBox.width + 0.5);
  expect(apart(tagBox, lead)).toBe(true);
  const model = head.locator("[data-round-model]");
  if ((await model.count()) > 0) {
    const modelBox = await boxOf(model);
    expect(apart(tagBox, modelBox), `档 ${JSON.stringify(tagBox)} 压着模型名 ${JSON.stringify(modelBox)}`).toBe(true);
    expect(apart(lead, modelBox), `「第 1 轮 ……」${JSON.stringify(lead)} 压着模型名 ${JSON.stringify(modelBox)}`).toBe(true);
  }
  await mkdir(SHOTS, { recursive: true });
  await rounds(page).first().screenshot({ path: resolve(SHOTS, "7-narrow-head.png"), animations: "disabled" });
});

/** 升级提示卡（`UpdateNotice`）要的那一份结果（照 `backend/updater.py` 的 `write_result` 那个形状，同 `update-notice.spec.ts`）。 */
async function leaveUpdateResult(world: World): Promise<void> {
  const path = resolve(world.runFolder, "data", "update-result.json");
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    JSON.stringify({ at: "2026-11-01T10:00:00+08:00", seen: false, kind: "upgraded", from: "20261026-9102391", to: "20261101-abcdef1", reason: null }),
    "utf-8",
  );
}

/** 截几样东西合起来那一块（外扩 `pad`），给作者看下拉本身；整页截图里它只占一小角。 */
async function clipShot(page: Page, parts: readonly Locator[], name: string, pad = 20): Promise<void> {
  const boxes = await Promise.all(parts.map(boxOf));
  const left = Math.max(0, Math.min(...boxes.map((box) => box.x)) - pad);
  const top = Math.max(0, Math.min(...boxes.map((box) => box.y)) - pad);
  const right = Math.max(...boxes.map((box) => box.x + box.width)) + pad;
  const bottom = Math.max(...boxes.map((box) => box.y + box.height)) + pad;
  await page.screenshot({ path: resolve(SHOTS, name), animations: "disabled", clip: { x: left, y: top, width: right - left, height: bottom - top } });
}

test.describe("下拉本身", () => {
  // 两倍像素截图：作者要先看样子（单子 order-fe-mode-menu-polish）。量的是 CSS 像素，不受它影响。
  test.use({ deviceScaleFactor: 2 });

  test("下拉：收起时四种字、子菜单展开；左下角那张升级提示卡和下拉的按钮、菜单、子菜单都不压着（宽 1440、1024 各量一次）", async ({ page, world }) => {
    test.setTimeout(150_000);
    await leaveUpdateResult(world);
    await mkdir(SHOTS, { recursive: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    const notice = page.locator("[data-update-notice]");
    await expect(notice).toBeVisible();
    const dock = page.locator("[data-collab-dock]");
    await expect(dock).toBeVisible();
    const trigger = dock.getByRole("button", { name: /^AI 模式：/ });
    await expect(trigger).toHaveText("允许修改·复核");

    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(notice).toBeVisible();
      await trigger.click();
      const menu = page.getByRole("menu", { name: "AI 模式" });
      await expect(menu).toBeVisible();
      if (width === 1440) {
        // 鼠标挪开，截的是没有悬停的那一版（焦点在现在那一档上，那一行铺着淡底）。
        await page.mouse.move(0, 0);
        await clipShot(page, [trigger, menu], "1-menu.png");
      }
      await menu.locator('[data-mode-item="edit"] [data-mode-sub-toggle]').click();
      const submenu = page.getByRole("menu", { name: "允许修改" });
      await expect(submenu).toBeVisible();
      const card = await boxOf(notice);
      for (const [name, part] of [["按钮", trigger], ["菜单", menu], ["子菜单", submenu]] as const) {
        const box = await boxOf(part);
        expect(apart(card, box), `宽 ${width}：提示卡 ${JSON.stringify(card)} 压着${name} ${JSON.stringify(box)}`).toBe(true);
        // 菜单、子菜单整个在窗口里（往上弹、往右飞出都没出框）。
        expect(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= 900, `宽 ${width}：${name}出了窗口 ${JSON.stringify(box)}`).toBe(true);
      }
      if (width === 1440) {
        // 作者 10-27：复核是笔右下角一个黄点、连贯是绿点——按浏览器算出来的 `fill` 认，一黄一绿。
        const fillOf = (sub: string) =>
          submenu.locator(`[data-mode-sub="${sub}"] [data-mode-dot]`).evaluate((dot) => getComputedStyle(dot).fill);
        expect(await fillOf("review")).toBe("rgb(226, 168, 31)");
        expect(await fillOf("continuous")).toBe("rgb(63, 154, 107)");
        await clipShot(page, [trigger, menu, submenu], "1-submenu.png");
        // 整页那一张：和改之前（上一单的 `1-submenu.png`）同一个画面，拼对比图用。
        await page.screenshot({ path: resolve(SHOTS, "1-submenu-page.png"), animations: "disabled" });
      }
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await expect(menu).toHaveCount(0);
    }

    // 收起时四种字（截输入框底栏那一整行：左边这个下拉、右边模型那两个下拉和发送键，看得出是不是一家）。
    await page.setViewportSize({ width: 1440, height: 900 });
    const row = dock.locator("[data-auto-mode-group]").locator("xpath=..");
    const pick = async (item: "readonly" | "edit" | "auto", sub?: "review" | "continuous") => {
      await trigger.click();
      const menu = page.getByRole("menu", { name: "AI 模式" });
      if (sub === undefined && item === "edit") await menu.locator('[data-mode-item="edit"]').getByText("允许修改", { exact: true }).click();
      else if (sub === undefined) await menu.locator(`[data-mode-item="${item}"]`).click();
      else {
        await menu.locator('[data-mode-item="edit"] [data-mode-sub-toggle]').click();
        await page.getByRole("menu", { name: "允许修改" }).locator(`[data-mode-sub="${sub}"]`).click();
      }
      await expect(menu).toHaveCount(0);
      await rest();
    };
    // 截「平时」的样子：鼠标挪开、焦点从按钮上拿走（选完、Esc 收起后焦点回到按钮上，键盘焦点那一圈会画出来）。
    const rest = async () => {
      await page.mouse.move(0, 0);
      await trigger.evaluate((element) => (element as HTMLElement).blur());
    };
    await rest();
    await row.screenshot({ path: resolve(SHOTS, "2-label-review.png"), animations: "disabled" });
    await trigger.hover();
    await row.screenshot({ path: resolve(SHOTS, "2-label-review-hover.png"), animations: "disabled" });
    await rest();
    await pick("readonly");
    await expect(trigger).toHaveText("只读锁定");
    await expect.poll(() => aiModeOf(world)).toBe("readonly");
    await row.screenshot({ path: resolve(SHOTS, "2-label-readonly.png"), animations: "disabled" });
    // 只读锁定时展开：按钮铺着琥珀底，菜单里只读锁定那一行打着对勾。
    await trigger.click();
    const readonlyMenu = page.getByRole("menu", { name: "AI 模式" });
    await expect(readonlyMenu.locator('[data-mode-item="readonly"] [data-mode-check]')).toHaveCount(1);
    await page.mouse.move(0, 0);
    await clipShot(page, [trigger, readonlyMenu], "3-readonly-menu.png");
    await page.keyboard.press("Escape");
    await expect(readonlyMenu).toHaveCount(0);
    await pick("edit", "continuous");
    await expect(trigger).toHaveText("允许修改·连贯");
    await expect.poll(() => aiModeOf(world)).toBe("continuous");
    await row.screenshot({ path: resolve(SHOTS, "2-label-continuous.png"), animations: "disabled" });
    // 全自动模式不存进书里：选了它，书里还是连贯；旁边出「最大步数」。
    await pick("auto");
    await expect(trigger).toHaveText("全自动模式");
    await expect(dock.getByRole("textbox", { name: "最大步数" })).toBeVisible();
    await row.screenshot({ path: resolve(SHOTS, "2-label-auto.png"), animations: "disabled" });
    expect(await aiModeOf(world)).toBe("continuous");
    // 从全自动模式直接点「允许修改」：回到上一次那一种（连贯），「最大步数」收起。
    await pick("edit");
    await expect(trigger).toHaveText("允许修改·连贯");
    await expect(dock.getByRole("textbox", { name: "最大步数" })).toHaveCount(0);
    expect(await aiModeOf(world)).toBe("continuous");
  });
});
