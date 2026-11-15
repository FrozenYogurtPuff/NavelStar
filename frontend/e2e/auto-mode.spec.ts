import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { proposeTextRounds, startSampleWorld, type World } from "./lib/world";
import { enterFromDirectory } from "./lib/openThread";
import { railItem } from "./lib/nav";

/**
 * 自动模式（作者 10-21：开着开关写下要做成的事，AI 替作者一步步推进；单子 order-fe-auto-mode，后端 be 那一单）。10-26 起是三个模式里的「全自动模式」
 * （单子 order-fe-ai-modes 第 2 条）：~~左下角那颗开关~~换成协作框左下角那个下拉，选「全自动模式」就是原来的开着；跑着时下拉灰着，停下以后回到开跑前那一档。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`），不拦网络（README 第 1 条）。对话那几轮和替身那一次都由本机的假服务商回
 * （`lib/fakeChatProvider.ts`：对话那一次回「收到（model-a）。」，替身那一次照 `standIn` 排好的那几份回 `final_result`）——后端照常问模型、
 * 照常滤（锁着的进 `dropped`）、照常记账（`round_auto` / `auto_step`），前端照常拍板、照常发。
 *
 * 第 3 章先进库一条正文提议（`proposeTextRounds`，同 `readonly-mode.spec.ts`，不经过模型），从历史目录进这条对话。
 *
 * 锁那两条各问一道闸：
 * - 后端那一道：开跑前就锁着，替身要采纳它，后端在问模型之前读的锁，那一条进 `dropped`（前端收不到）。
 * - 前端那一道：替身还在想（假服务商按住替身那一次）的时候作者在章树上锁了这一章，后端那一刻读到的是没锁、照样交下来；前端替它按「应用」那只手
 *   这时没有入口（`lockOfItem`）。另写一条写作品的路、不过锁，红在这一条。
 */

/** 截图落在仓库的 `.tmp/auto-mode/`（同 `pane-swap.spec.ts` 那一种）：看「AI 自动」气泡和跑着时的底栏长什么样。 */
const SHOTS = resolve(dirname(fileURLToPath(import.meta.url)), "../../.tmp/auto-mode");
async function shoot(page: Page, name: string) {
  await mkdir(SHOTS, { recursive: true });
  await page.screenshot({ path: resolve(SHOTS, name) });
}

const MODELS = ["model-a"];
const THREAD = "e2e-auto-mode";
const ORIGINAL = "雨落到第三更才停";
const PROPOSED = "雨下到三更才歇";
const RUNNING_TITLE = "全自动模式进行中，可点击右下角的停止按钮停止。";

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
// 两倍像素：跑着时底栏那一行（四角星闪、下拉灰着）的截图要给作者看（单子 order-fe-mode-menu-polish）。只影响截图。
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');
const modeTrigger = (page: Page): Locator => page.getByRole("button", { name: /^AI 模式：/ }).filter({ visible: true }).first();
const stepsBox = (page: Page): Locator => page.getByRole("textbox", { name: "最大步数" }).filter({ visible: true }).first();
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
const endLine = (page: Page): Locator => sidebar(page).locator("[data-auto-end]");
const bubble = (page: Page, step: number): Locator => sidebar(page).locator(`[data-auto-bubble="${step}"]`);
const seededCard = (page: Page): Locator =>
  sidebar(page).locator('article[data-round-index="0"] [data-proposed-item-id] li[data-fold-block]').first();
const chapterLock = (page: Page): Locator => page.locator('[data-lock-target="chapter:c3"]');

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

type WorkRow = { locks: { kind: string; id: string }[]; chapters: { id: string; text: string }[] };
const work = async (world: World) => (await api(world, "GET", "/work")) as WorkRow;
const chapterText = async (world: World, id: string) => (await work(world)).chapters.find((one) => one.id === id)?.text ?? "";
const beforeAutoVersions = async (world: World) =>
  ((await api(world, "GET", "/history")) as { label: string; source: string }[]).filter((one) => one.source === "before-auto");
const storedAutos = async (world: World) =>
  ((await api(world, "GET", `/agent/threads/${THREAD}`)) as { rounds: { auto: { runId: string; step: number } | null }[] }).rounds.map(
    (one) => one.auto,
  );
/** 对话那几次（带工具的）；读章顺手写摘要那种不带工具的不算。 */
const chatAsks = (provider: FakeChatProvider) => provider.seen.filter((one) => one.tools.length > 0);

async function useFakeModel(world: World, provider: FakeChatProvider) {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
}

/** 第 3 章一条正文提议进库，开书、站到第 3 章、从历史目录进这条对话，卡流过来、还待处理。交回那一条的 id。 */
async function seedAndOpen(page: Page, world: World, provider: FakeChatProvider): Promise<string> {
  await useFakeModel(world, provider);
  const [[itemId]] = await proposeTextRounds(world, { threadId: THREAD, chapterId: "c3", rounds: [[{ exact: ORIGINAL, text: PROPOSED }]] });
  await page.goto("/");
  await openThread(page);
  await expect(seededCard(page).getByRole("button", { name: "应用", exact: true })).toBeEnabled({ timeout: 15_000 });
  return itemId;
}

async function openThread(page: Page) {
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  await expect(composer(page)).toBeVisible();
  // 刷新以后可能回到了原来开着的那一条（单 32）：等开页那一下落定，眼前不是目录就先点「历史」再点那一行（`lib/openThread.ts`）。
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /第 1 轮：请改这几处/ }).first());
  await expect(seededCard(page)).toBeVisible({ timeout: 30_000 });
}

/** 下拉里选「全自动模式」、填最大步数（空着 = 不限）、写目标、按发送。 */
async function startAuto(page: Page, goal: string, maxSteps: string) {
  await modeTrigger(page).click();
  await page.getByRole("menu", { name: "AI 模式" }).locator('[data-mode-item="auto"]').click();
  await expect(modeTrigger(page)).toHaveAttribute("data-mode-trigger", "auto");
  await expect(modeTrigger(page)).toHaveText("全自动模式");
  await stepsBox(page).fill(maxSteps);
  await composer(page).fill(goal);
  await page.getByRole("button", { name: "发送", exact: true }).click();
}

/** 在章树上锁第 3 章，等它写进书里。 */
async function lockChapter3(page: Page, world: World) {
  await chapterLock(page).click();
  await expect(chapterLock(page)).toHaveAttribute("data-lock", "own", { timeout: 10_000 });
  await expect.poll(async () => (await work(world)).locks.map((one) => `${one.kind}:${one.id}`), { timeout: 10_000 }).toContain("chapter:c3");
}

test("最大步数 2：快照多一份「全自动模式开始前」→ 第 0 步作者气泡 → 两步「AI 自动」→ 停在「到了最大步数（2 步）」；替身采纳的那条书里是新字；刷新以后还是「AI 自动」", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(180_000);
  const itemId = await seedAndOpen(page, world, provider);
  provider.standIn([
    { decisions: [{ itemId, decision: "adopt" }], next: { kind: "say", text: "第一步：照这条改，接着写巷口那人", chosenDirectionId: null } },
    { decisions: [], next: { kind: "say", text: "第二步：再收一收", chosenDirectionId: null } },
    { next: { kind: "say", text: "第三步：不该被问到" } },
  ]);
  const before = (await beforeAutoVersions(world)).length;
  expect(await chapterText(world, "c3")).toContain(ORIGINAL);
  // 左下角：下拉在模型那一格左边、落在最下面那一行（右下角那一排一个零件没挪）。没换过档的书停在「允许修改·复核」。
  // ~~和发送同一行~~——作者 11-14（单子 order-collab-layout-abcf · A）：输入框挪进 400 宽的协作栏，配好模型（「桩 · model-a」、思考深度 medium）时那一排放不进一行，
  // 折成两行：模式在下面那一行最左边，模型、思考深度、发送在上面那一行靠右（`flex-wrap-reverse`）。~~折成两行~~——作者 11-15（exp EXP-BATCH30 · 协作1）
  // 「400 宽、配了模型时必须一行」：模型名截短、右边那一条按剩下的宽度排，模式那颗又和发送同一行（长模型名那一条在 composer-foot-one-line.spec.ts）。
  await expect(modeTrigger(page)).toHaveAttribute("data-mode-trigger", "review");
  const at = async (locator: Locator) => {
    const found = await locator.boundingBox();
    if (found === null) throw new Error("量不到");
    return found;
  };
  const switchBox = await at(modeTrigger(page));
  const modelBox = await at(page.getByRole("combobox", { name: "这本书用哪个模型", exact: true }).filter({ visible: true }).first());
  const sendBox = await at(page.getByRole("button", { name: "发送", exact: true }));
  expect(switchBox.x + switchBox.width).toBeLessThan(modelBox.x);
  expect(Math.abs(switchBox.y + switchBox.height / 2 - (sendBox.y + sendBox.height / 2)), "模式那颗该和发送同一行").toBeLessThanOrEqual(4);

  await startAuto(page, "把第三章雨夜那一段收紧", "2");
  await expect(endLine(page)).toHaveText("到了最大步数（2 步）", { timeout: 90_000 });

  // 快照：多一份，标签是后端出的「全自动模式开始前」。
  const versions = await beforeAutoVersions(world);
  expect(versions.length - before).toBe(1);
  expect(versions.map((one) => one.label)).toContain("全自动模式开始前");
  // 种进来的那一轮（第 0 个）之后：第 0 步作者的气泡、两步「AI 自动」。
  await expect(rounds(page)).toHaveCount(4);
  await expect(rounds(page).nth(1)).toContainText("把第三章雨夜那一段收紧");
  await expect(rounds(page).nth(1).locator("[data-auto-bubble]")).toHaveCount(0);
  await expect(bubble(page, 1).locator("[data-auto-head]")).toHaveText("AI 自动 · 第 1 步");
  await expect(bubble(page, 1)).toContainText("第一步：照这条改，接着写巷口那人");
  await expect(bubble(page, 1).locator("[data-auto-tally]")).toHaveText("采纳了 1 条");
  await expect(bubble(page, 2).locator("[data-auto-head]")).toHaveText("AI 自动 · 第 2 步");
  // 替身只被问了两次：到了最大步数就不问第 3 步。
  expect(provider.standInSeen).toHaveLength(2);
  expect(chatAsks(provider)).toHaveLength(3);
  // 书里是新字。
  await expect.poll(() => chapterText(world, "c3"), { timeout: 10_000 }).toContain(PROPOSED);
  expect(await chapterText(world, "c3")).not.toContain(ORIGINAL);
  // 下拉回到开跑前那一档（书里存的那一档一直没动）。
  await expect(modeTrigger(page)).toHaveAttribute("data-mode-trigger", "review");
  await expect(modeTrigger(page)).toBeEnabled();
  expect(((await api(world, "GET", "/ai-mode")) as { mode: string }).mode).toBe("review");
  await bubble(page, 2).scrollIntoViewIfNeeded();
  await shoot(page, "1-two-auto-steps.png");
  // 后端记下的：种进来那一轮、作者那一句不带 auto，后两轮是同一次开跑的第 1、2 步。
  const autos = await storedAutos(world);
  expect(autos.slice(0, 2)).toEqual([null, null]);
  expect(autos[2]?.step).toBe(1);
  expect(autos[3]).toEqual({ runId: autos[2]?.runId, step: 2 });

  // 刷新：圈子不自己接着跑，两个气泡读回来还是「AI 自动」。
  await page.reload();
  await openThread(page);
  await expect(rounds(page)).toHaveCount(4);
  await expect(bubble(page, 1).locator("[data-auto-head]")).toHaveText("AI 自动 · 第 1 步");
  await expect(bubble(page, 2).locator("[data-auto-head]")).toHaveText("AI 自动 · 第 2 步");
  await expect(bubble(page, 1).locator("[data-auto-tally]")).toHaveText("采纳了 1 条");
  await expect(rounds(page).nth(1).locator("[data-auto-bubble]")).toHaveCount(0);
  await expect(modeTrigger(page)).toHaveAttribute("data-mode-trigger", "review");
  await page.waitForTimeout(1_000);
  expect(provider.standInSeen).toHaveLength(2);
});

test("替身要采纳一条锁着的（开跑前就锁着，后端那一道）：书不动，气泡里「1 条锁着，没动」", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  const itemId = await seedAndOpen(page, world, provider);
  await lockChapter3(page, world);
  provider.standIn([{ decisions: [{ itemId, decision: "adopt" }], next: { kind: "say", text: "第一步：先采纳那一条", chosenDirectionId: null } }]);
  const text = await chapterText(world, "c3");

  await startAuto(page, "把第三章雨夜那一段收紧", "1");
  await expect(endLine(page)).toHaveText("到了最大步数（1 步）", { timeout: 90_000 });
  // 书不动排在气泡那一行前面：另一条路写了书、却照样说「锁着」的，红在这一句。
  expect(await chapterText(world, "c3")).toBe(text);
  await expect(bubble(page, 1).locator("[data-auto-tally]")).toHaveText("1 条锁着，没动");
  await expect(seededCard(page).getByRole("button", { name: "应用", exact: true })).toBeDisabled();
});

test("替身还在想的时候作者锁上了这一章（前端那一道）：后端照样交下来，替它按「应用」的那只手没有入口——书不动，气泡里「1 条锁着，没动」", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(150_000);
  const itemId = await seedAndOpen(page, world, provider);
  provider.standIn([{ decisions: [{ itemId, decision: "adopt" }], next: { kind: "say", text: "第一步：先采纳那一条", chosenDirectionId: null } }]);
  provider.holdStandIn();
  const text = await chapterText(world, "c3");

  await startAuto(page, "把第三章雨夜那一段收紧", "1");
  // 第 0 步那一轮回完、替身那一次到了、停在闸上：这时锁。
  await expect.poll(() => provider.standInSeen.length, { timeout: 60_000 }).toBe(1);
  await lockChapter3(page, world);
  provider.releaseStandIn();

  await expect(endLine(page)).toHaveText("到了最大步数（1 步）", { timeout: 90_000 });
  // 书不动排在气泡那一行前面：另一条路写了书、却照样说「锁着」的，红在这一句。
  expect(await chapterText(world, "c3")).toBe(text);
  expect(await chapterText(world, "c3")).not.toContain(PROPOSED);
  await expect(bubble(page, 1).locator("[data-auto-tally]")).toHaveText("1 条锁着，没动");
});

test("跑着时输入框、「应用」、下拉都点不了；跑到一半点停止：那一轮停下，不再有下一步，底下「你停下了全自动模式」，下拉回到开跑前那一档", async ({ page, world, provider }) => {
  test.setTimeout(150_000);
  await seedAndOpen(page, world, provider);
  provider.standIn([
    { next: { kind: "say", text: "第一步：接着写", chosenDirectionId: null } },
    { next: { kind: "say", text: "第二步：不该被问到", chosenDirectionId: null } },
  ]);
  provider.holdStandIn();

  await startAuto(page, "把第三章雨夜那一段收紧", "");
  await expect.poll(() => provider.standInSeen.length, { timeout: 60_000 }).toBe(1);
  // 第 1 步那一轮：吐完头一句停在闸上（还在跑）。
  provider.hold();
  provider.releaseStandIn();
  await expect(bubble(page, 1)).toBeVisible({ timeout: 30_000 });
  await expect(rounds(page).nth(2)).toContainText("收到（model-a）", { timeout: 30_000 });
  const asksBefore = chatAsks(provider).length;

  // 跑着：输入框、卡上「应用」、下拉点不了，悬停那一句；停止能点。~~开关能点~~（没有开关了，停在发送键那个位置）。
  await expect(composer(page)).toBeDisabled();
  await expect(composer(page)).toHaveAttribute("title", RUNNING_TITLE);
  const apply = seededCard(page).getByRole("button", { name: "应用", exact: true });
  await expect(apply).toBeDisabled();
  await expect(apply).toHaveAttribute("title", RUNNING_TITLE);
  await expect(page.getByRole("button", { name: "停止回复" })).toBeEnabled();
  await expect(modeTrigger(page)).toBeDisabled();
  await expect(modeTrigger(page)).toHaveAttribute("title", RUNNING_TITLE);
  await expect(modeTrigger(page)).toHaveAttribute("data-mode-trigger", "auto");
  await shoot(page, "2-running.png");
  await modeTrigger(page).locator("xpath=../../..").screenshot({ path: resolve(SHOTS, "2-running-bar.png") });

  await page.getByRole("button", { name: "停止回复" }).click();
  await expect(endLine(page)).toHaveText("你停下了全自动模式");
  // 那一轮照「停止回复」那一套停：请求掐掉了、气泡底下「已停止」。
  await expect.poll(() => chatAsks(provider).at(-1)?.closed, { timeout: 10_000 }).toBe(true);
  await expect(rounds(page).nth(2)).toContainText("已停止", { timeout: 10_000 });
  await expect(modeTrigger(page)).toHaveAttribute("data-mode-trigger", "review");
  await expect(modeTrigger(page)).toBeEnabled();
  await expect(composer(page)).toBeEnabled();
  await expect(apply).toBeEnabled();
  // 不再有下一步：替身不再被问、不再发一轮。
  await page.waitForTimeout(3_000);
  expect(provider.standInSeen).toHaveLength(1);
  expect(chatAsks(provider)).toHaveLength(asksBefore);
  await expect(rounds(page)).toHaveCount(3);
  provider.release();
});
