import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";
import { railItem, settingsArea, settingsPage } from "./lib/nav";

/**
 * 长对话第二步（EXP-BATCH13 单 33 ④ 提示、⑤ 压缩，作者 11-10 批；合同 `contracts/long-chat-2.json`；单子 `orders/order-fe-long-chat.md` 第二步）。
 *
 * 判据（方案原文 e2e 那三条 + 太长失败），真后端（样书）、脚本模型（本机的假服务商，`lib/fakeChatProvider.ts`）、三条线调小：
 * - 过提示线 → 对话底下「这条对话已经很长了，建议 （图标）压缩 或 ＋ 新对话」，两颗都是按钮；正在回答时「压缩」灰着（抬头那颗、提示条那颗）。
 * - 点「压缩」→ 分隔线「第 1–2 轮已压缩 · 查看摘要 · 撤回压缩」画在第 2 轮后面、带压那一下的用量；看摘要（只读）；撤回 → 分隔线没了、提示条回来；
 *   屏幕上全部轮次一直都在。
 * - 过自动线 → 这一轮说完后台自动压（「正在压缩前面的轮次…」，抬头那颗「正在压缩…」灰着），下一句不等它（框照样能发）；压完下一轮发给模型的
 *   历史里是摘要（第 1 句的中段不在了），不是全部。
 * - 太长失败：那句新话（不叫作者缩小范围）+「压缩」「＋ 新对话」两颗按钮；后台压成了就把那一句重发一次（只一次），重发那一轮答上来。
 *
 * 返修 a–d（`orders/order-longchat2-fix.md`，作者 11-11 批，原句照落）：
 * - a 压缩写摘要出错：「压缩未完成：模型返回错误。」，前缀只一次（假服务商 `failSummary`）。
 * - b 太长那一句换成「对话长度已超出模型的上下文窗口。请压缩之前的轮次，或新建对话继续。」（`TOO_LONG_SENTENCE`）。
 * - c 重发成了：失败的那一次收起来，原地一行「已自动压缩第 1–N 轮并重新发送」，刷新前后轮数一样；重发又失败：报错那句 + 两颗都在。
 * - d 摘要框标题下「以下内容会代替第 1–N 轮发送给 AI」，两块正文和 `GET …/summary` 逐字一样。
 *
 * **三条线按这一份书真量出来的大小放**：线是后端开机时读的环境变量（`NAVELSTAR_CHAT_LINES=提示,自动,控制`），而每一轮多大跟着后端的瘦身、校准走，
 * 写死的数会跟着漂。所以先照缺省的线说两轮，读 `GET …/length` 的 `tokens` 和每一轮多大，再带着算出来的线把后端原地起回来
 * （`world.startBackend(extraEnv)`），刷新，接着说。**`tokens` 只量能压的那几轮**（上次摘要之后重发的历史；be COMPACTFIX 8796875，单子
 * order-compaction-fix）：线拿它比，所以线也只按历史放，~~按整份请求（含系统提示、工具说明那一截）放~~。整份请求在 `requestTokens`，只有「重发的历史占
 * 那一次请求的大头」那两处（后端认「对话本身太长」那一道）拿它比。提示条照后端的 `suggestCompress`（过提示线、有能压的轮次、窗口够用）。
 *
 * 截图在仓库的 `.tmp/long-chat-compress/`：提示条、分隔线、摘要（d）、太长失败那一句（b）、正在压、重发成了（c）、压缩没成（a）。
 */

const MODELS = ["model-a"];
const RECEIVED = "收到（model-a）。";
const HINT_TEXT = "这条对话已经很长了，建议";
// 返修 b（作者批的原句，合同 run-errors.json 跟着改）；~~「这条对话已经太长了，模型接不下。压缩一下前面的轮次，或者开一个新对话接着聊。」~~
const TOO_LONG_SENTENCE = "对话长度已超出模型的上下文窗口。请压缩之前的轮次，或新建对话继续。";
const CONTEXT_ERROR = {
  status: 400,
  body: {
    error: {
      message: "This model's maximum context length is 8192 tokens. However, your messages resulted in 99999 tokens. Please reduce the length of the messages.",
      type: "invalid_request_error",
      code: "context_length_exceeded",
    },
  },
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
test.use({ viewport: { width: 1440, height: 1000 } });

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/long-chat-compress");

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page): Locator => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');
const composer = (page: Page): Locator => page.getByRole("textbox", { name: "对这一章说点什么" });
const sendButton = (page: Page): Locator => page.getByRole("button", { name: "发送", exact: true });
const headerCompress = (page: Page): Locator => sidebar(page).locator('[data-compress="header"]');
const hint = (page: Page): Locator => sidebar(page).locator("[data-long-thread-hint]");
const divider = (page: Page): Locator => sidebar(page).locator("[data-compacted-divider]");

type Length = {
  /** 能压的那几轮一共多大（上次摘要之后重发的历史）：三条线拿它比。 */
  tokens: number;
  /** 整份请求（固定那一截 + 历史）：只在「历史占不占大头」那两处用。 */
  requestTokens: number;
  roundTokens: number[];
  /** 窗口 − 固定那一截：留给历史的空间，三条线的基数。 */
  historySpace: number;
  compressibleRounds: number;
  suggestCompress: boolean;
  /** 固定那一截快把窗口占满了（留给历史的不到两成）：那一句「留给对话的空间很少」。 */
  tightWindow: { limit: number; fixed: number; limitSource: string } | null;
  lines: { prompt: number; auto: number; control: number };
  compaction: { running: boolean; active: { firstRound: number; lastRound: number } | null; last: { outcome: string; reason: string } | null };
};
type ThreadRow = { threadId: string; firstMessage: string | null };

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

async function setUp(world: World, provider: FakeChatProvider): Promise<void> {
  await api(world, "PUT", "/settings/provider", { profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
}

/** 进创作页、点开第 1 章：协作栏那个框出来。刷新以后也走这一遍。 */
async function openWrite(page: Page): Promise<void> {
  await railItem(page, "正文").click();
  await page.getByRole("complementary").first().getByText("入司", { exact: true }).click();
  await expect(composer(page)).toBeVisible();
}

/** 第 `n` 句：`chars` 个字，中间埋一个认得出的记号（压完以后看下一轮发给模型的历史里还有没有它）。 */
function longSay(n: number, chars: number): string {
  const filler = "砚在司里翻名册，看见青绫的名字被人用朱笔圈了两道，旁边还有一行小字写着入司那年的月份。";
  const half = Math.floor(chars / 2);
  const body = filler.repeat(Math.ceil(chars / filler.length) + 1);
  return `第${n}句：${body.slice(0, half)}${middleMark(n)}${body.slice(0, chars - half)}`;
}
const middleMark = (n: number): string => `【第${n}句中段】`;

/** 发出去，等这一轮答完（假服务商回「收到（model-a）。」）。 */
async function sendAndSettle(page: Page, text: string, expectRounds: number): Promise<void> {
  await composer(page).fill(text);
  await sendButton(page).click();
  await expect(rounds(page)).toHaveCount(expectRounds, { timeout: 30_000 });
  await expect(rounds(page).nth(expectRounds - 1).getByText(RECEIVED, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "停止回复" })).toHaveCount(0);
}

async function threadIdStarting(world: World, prefix: string): Promise<string> {
  const rows = (await api(world, "GET", "/agent/threads")) as ThreadRow[];
  const found = rows.find((one) => one.firstMessage?.startsWith(prefix) === true);
  expect(found, `目录里没有第一句以「${prefix}」开头的那一条`).toBeDefined();
  return (found as ThreadRow).threadId;
}

const lengthOf = async (world: World, threadId: string): Promise<Length> =>
  (await api(world, "GET", `/agent/threads/${encodeURIComponent(threadId)}/length`)) as Length;

/** 「后端记下了开着哪条」落了盘（切换那一下的 PUT 是发出去不等的），刷新以后回到这一条。 */
async function openThreadSaved(world: World, threadId: string): Promise<void> {
  await expect.poll(async () => ((await api(world, "GET", "/agent/open-thread")) as { threadId: string | null }).threadId).toBe(threadId);
}

/** 带着三条线把后端原地起回来、刷新、回到这一条（`count` 轮都在）。 */
async function restartWithLines(page: Page, world: World, lines: Length["lines"], threadId: string | null, count: number): Promise<void> {
  if (threadId !== null) await openThreadSaved(world, threadId);
  await world.stopBackend();
  await world.startBackend({ NAVELSTAR_CHAT_LINES: `${lines.prompt},${lines.auto},${lines.control}` });
  await page.reload();
  await openWrite(page);
  await expect(rounds(page)).toHaveCount(count);
  if (threadId !== null) expect((await lengthOf(world, threadId)).lines, "线没带进新起的后端").toEqual(lines);
}

async function shoot(page: Page, target: Locator, name: string): Promise<void> {
  await mkdir(SHOTS, { recursive: true });
  await page.mouse.move(2, 2);
  await target.screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

/** 说两轮（每一句 `chars` 个字），量：两轮之后的总数、第 2 轮多大。缺省的线下两轮之后还不该过提示线。 */
async function twoRoundsMeasured(page: Page, world: World, chars: number): Promise<{ threadId: string; total: number; round: number }> {
  await sendAndSettle(page, longSay(1, chars), 1);
  await sendAndSettle(page, longSay(2, chars), 2);
  const threadId = await threadIdStarting(world, "第1句：");
  const length = await lengthOf(world, threadId);
  expect(length.roundTokens).toHaveLength(2);
  expect(length.tokens, "缺省的线下两轮就过了提示线：这一份没法照「说着说着过线」测").toBeLessThan(length.lines.prompt);
  return { threadId, total: length.tokens, round: length.roundTokens[1] };
}

test("过提示线 → 提示条和两颗按钮（回答中「压缩」灰着）；点「压缩」→ 分隔线在第 2 轮后面、带用量，看摘要，撤回 → 分隔线没了、提示条回来；全部轮次一直都在", async ({ page, world, provider }) => {
  test.setTimeout(240_000);
  await setUp(world, provider);
  await page.goto("/");
  await openWrite(page);
  const { threadId, total, round } = await twoRoundsMeasured(page, world, 4000);
  // 提示线放在两轮和三轮之间；自动线够不着；控制线只留得下最新那一轮。
  const lines = { prompt: Math.round(total + round / 2), auto: Math.round(total + round * 100), control: Math.round(round * 1.2) };
  await restartWithLines(page, world, lines, threadId, 2);
  await expect(hint(page), "还没过提示线就出了提示条").toHaveCount(0);
  await expect(headerCompress(page)).toBeEnabled();

  // 第三句：回答中抬头那颗「压缩」灰着；答完过了提示线，对话底下出那一条。
  provider.hold();
  await composer(page).fill(longSay(3, 4000));
  await sendButton(page).click();
  await expect(page.getByRole("button", { name: "停止回复" })).toBeVisible();
  await expect(headerCompress(page), "正在回答时抬头那颗「压缩」没灰").toBeDisabled();
  provider.release();
  await expect(rounds(page).nth(2).getByText(RECEIVED, { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "停止回复" })).toHaveCount(0);

  await expect(hint(page)).toBeVisible({ timeout: 15_000 });
  await expect(hint(page)).toContainText(HINT_TEXT);
  await expect(hint(page).getByRole("button", { name: "压缩", exact: true })).toBeEnabled();
  await expect(hint(page).getByRole("button", { name: "＋ 新对话", exact: true })).toBeEnabled();
  await expect(hint(page)).toHaveText(/这条对话已经很长了，建议\s*压缩\s*或\s*＋ 新对话/);
  // 提示条照后端的 suggestCompress 出（单子 order-compaction-fix）：后端也说该提示、而且真有能压的轮次。
  const hinted = await lengthOf(world, threadId);
  expect(hinted.suggestCompress).toBe(true);
  expect(hinted.compressibleRounds).toBeGreaterThan(0);
  await shoot(page, sidebar(page), "1-hint.png");

  // 点「压缩」（压那一下服务商报用量：分隔线底下那一行画得出来）。
  provider.usage({ prompt_tokens: 9000, completion_tokens: 600, total_tokens: 9600, prompt_tokens_details: { cached_tokens: 8000 } });
  await hint(page).getByRole("button", { name: "压缩", exact: true }).click();
  await expect(divider(page)).toBeVisible({ timeout: 30_000 });
  provider.usage(null);
  await expect(divider(page).locator("[data-compacted-label]")).toHaveText("第 1–2 轮已压缩");
  await expect(divider(page)).toContainText("查看摘要");
  await expect(divider(page)).toContainText("撤回压缩");
  await expect(divider(page).locator("[data-compacted-usage]")).toContainText("↑ 9.0k");
  await expect(divider(page).locator("[data-compacted-usage]")).toContainText("↓ 600");
  // 全部轮次还在，分隔线在第 2 轮和第 3 轮之间；压完不过提示线了，提示条收起。
  await expect(rounds(page)).toHaveCount(3);
  const second = await rounds(page).nth(1).boundingBox();
  const third = await rounds(page).nth(2).boundingBox();
  const line = await divider(page).boundingBox();
  expect(second !== null && third !== null && line !== null).toBe(true);
  expect(line!.y).toBeGreaterThanOrEqual(second!.y + second!.height - 1);
  expect(line!.y + line!.height).toBeLessThanOrEqual(third!.y + 1);
  await expect(hint(page)).toHaveCount(0);
  await divider(page).scrollIntoViewIfNeeded();
  await shoot(page, sidebar(page), "2-divider.png");

  // 看摘要：只读，程序整理那一块里有第 1 句的开头，AI 归纳那一块是这条对话的模型写的。
  await divider(page).getByRole("button", { name: "查看摘要" }).click();
  const summary = page.getByRole("dialog", { name: "压缩摘要" });
  await expect(summary).toBeVisible();
  await expect(summary.locator('[data-summary-block="program"]')).toContainText("第1句：砚在司里翻名册");
  await expect(summary.locator('[data-summary-block="ai"]')).toContainText(RECEIVED);
  // 返修 d：标题下一行说替哪几轮（轮号同分隔线）；两块正文和 GET …/summary 逐字一样（一个字不改）。
  await expect(summary.locator("[data-summary-replaces]")).toHaveText("以下内容会代替第 1–2 轮发送给 AI");
  const stored = (await api(world, "GET", `/agent/threads/${encodeURIComponent(threadId)}/summary`)) as { programBlock: string; aiBlock: string };
  expect(await summary.locator('[data-summary-block="program"] > div').evaluate((node) => node.textContent)).toBe(stored.programBlock);
  expect(await summary.locator('[data-summary-block="ai"] > div').evaluate((node) => node.textContent)).toBe(stored.aiBlock);
  await expect(summary.locator("textarea, input, [contenteditable='true']")).toHaveCount(0);
  await shoot(page, summary, "3-summary.png");
  await summary.getByRole("button", { name: "关闭" }).click();
  await expect(summary).toHaveCount(0);

  // 撤回压缩：分隔线没了，又过提示线了，提示条回来；三轮都在。
  await divider(page).getByRole("button", { name: "撤回压缩" }).click();
  await expect(divider(page)).toHaveCount(0);
  await expect.poll(async () => (await lengthOf(world, threadId)).compaction.active).toBeNull();
  await expect(hint(page)).toBeVisible();
  await expect(rounds(page)).toHaveCount(3);

  // 再说一句：回答中提示条那颗、抬头那颗「压缩」都灰着。
  provider.hold();
  await composer(page).fill("第四句：再收紧一点");
  await sendButton(page).click();
  await expect(page.getByRole("button", { name: "停止回复" })).toBeVisible();
  await expect(headerCompress(page)).toBeDisabled();
  await expect(hint(page).getByRole("button", { name: "压缩", exact: true }), "正在回答时提示条那颗「压缩」没灰").toBeDisabled();
  provider.release();
  await expect(rounds(page).nth(3).getByText(RECEIVED, { exact: true })).toBeVisible({ timeout: 30_000 });
});

test("过自动线 → 这一轮说完后台自动压，下一句不等它；压完下一轮发给模型的是摘要 + 留下的那一轮，不是全部", async ({ page, world, provider }) => {
  test.setTimeout(240_000);
  await setUp(world, provider);
  await page.goto("/");
  await openWrite(page);
  const { threadId, total, round } = await twoRoundsMeasured(page, world, 4000);
  // 自动线放在两轮和三轮之间；提示线够不着；控制线只留得下最新那一轮。
  const lines = { prompt: Math.round(total + round * 100), auto: Math.round(total + round / 2), control: Math.round(round * 1.2) };
  await restartWithLines(page, world, lines, threadId, 2);

  // 压那一下（AI 归纳那一块）慢一点，看得见「正在压」。
  provider.pace(0, 2500);
  await sendAndSettle(page, longSay(3, 4000), 3);
  await expect(sidebar(page).locator("[data-long-thread-running]")).toBeVisible({ timeout: 15_000 });
  await expect(sidebar(page).locator("[data-long-thread-running]")).toHaveText("正在压缩前面的轮次…");
  await expect(headerCompress(page)).toBeDisabled();
  await expect(headerCompress(page)).toContainText("正在压缩…");
  // 下一句不等它：框照样能写、能发。
  await composer(page).fill("第四句：接着说");
  await expect(sendButton(page)).toBeEnabled();
  await shoot(page, sidebar(page), "5-compressing.png");

  // 压完：分隔线在第 2 轮后面（自动压的），全部轮次还在。
  await expect(divider(page)).toBeVisible({ timeout: 30_000 });
  await expect(divider(page).locator("[data-compacted-label]")).toHaveText("第 1–2 轮已压缩");
  const length = await lengthOf(world, threadId);
  expect(length.compaction.last?.reason).toBe("auto");
  expect(length.compaction.last?.outcome).toBe("replaced");
  await expect(rounds(page)).toHaveCount(3);

  provider.pace(0, 0);
  const before = provider.seen.length;
  await sendButton(page).click();
  await expect(rounds(page)).toHaveCount(4);
  await expect(rounds(page).nth(3).getByText(RECEIVED, { exact: true })).toBeVisible({ timeout: 30_000 });
  const sent = provider.seen.slice(before).filter((one) => one.tools.length > 0);
  expect(sent.length).toBeGreaterThan(0);
  expect(sent[0].userText, "压完下一轮还发了第 1 句的全文").not.toContain(middleMark(1));
  expect(sent[0].userText, "留下的那一轮（第 3 句）该整段发").toContain(middleMark(3));
  expect(sent[0].userText).toContain("第四句：接着说");
});

/** 说到「重发的历史」占大头（后端认「对话本身太长」那一道：`run_errors.THREAD_CAUSE_SHARE`），交回这一条和说了几轮。 */
async function growUntilHistoryDominates(page: Page, world: World): Promise<{ threadId: string; count: number }> {
  let threadId: string | null = null;
  for (let n = 1; n <= 8; n += 1) {
    await sendAndSettle(page, longSay(n, 12_000), n);
    threadId ??= await threadIdStarting(world, "第1句：");
    const length = await lengthOf(world, threadId);
    const history = length.roundTokens.reduce((sum, one) => sum + one, 0);
    // 比的是整份请求（`requestTokens`）：~~`tokens`~~ 现在只量历史，比它第一轮就算「占大头」。
    if (history > length.requestTokens * 0.65) return { threadId, count: n };
  }
  throw new Error("说了 8 轮，重发的历史还没占到大头");
}

test("太长失败、这次压不了：那句新话 +「压缩」「＋ 新对话」两颗按钮，不重发、不摆「重试」；「＋ 新对话」照单 32 新开", async ({ page, world, provider }) => {
  test.setTimeout(300_000);
  // 三条线都够不着：说的时候不提示、不自动压；太长那一下后台压，控制线留得下全部轮次 → 没什么可压（nothing）。
  await world.stopBackend();
  await world.startBackend({ NAVELSTAR_CHAT_LINES: "100000000,100000000,100000000" });
  await setUp(world, provider);
  await page.goto("/");
  await openWrite(page);
  const { count } = await growUntilHistoryDominates(page, world);

  provider.fail(CONTEXT_ERROR);
  const before = provider.seen.filter((one) => one.tools.length > 0).length;
  await composer(page).fill("再收紧一点");
  await sendButton(page).click();
  const failed = rounds(page).nth(count);
  await expect(failed.locator("[data-round-failure]")).toContainText(TOO_LONG_SENTENCE, { timeout: 30_000 });
  await expect(failed.locator("[data-round-failure]")).not.toContainText("缩小范围");
  const actions = sidebar(page).locator('[data-thread-too-long="gave_up"]');
  await expect(actions).toBeVisible({ timeout: 20_000 });
  await expect(actions.getByRole("button", { name: "压缩", exact: true })).toBeEnabled();
  await expect(actions.getByRole("button", { name: "＋ 新对话", exact: true })).toBeEnabled();
  await expect(failed.getByRole("button", { name: "重试", exact: true })).toHaveCount(0);
  // 没压成就不重发：对话那一次只有失败的那一下。
  await page.waitForTimeout(1500);
  expect(provider.seen.filter((one) => one.tools.length > 0).length - before).toBe(1);
  await failed.scrollIntoViewIfNeeded();
  await shoot(page, sidebar(page), "4-too-long.png");

  provider.fail(null);
  await actions.getByRole("button", { name: "＋ 新对话", exact: true }).click();
  await expect(rounds(page)).toHaveCount(0);
  await expect(composer(page)).toBeVisible();
});

/** 太长那两条（压成了）：线放好、说到重发的历史占大头，再让对话那一次报「太长」、发一句。失败那一句挂着、在压（压那一下慢一点，看得见）。 */
async function tooLongThenCompressing(page: Page, world: World, provider: FakeChatProvider): Promise<{ threadId: string; count: number; before: number }> {
  // 提示线、自动线够不着；控制线一轮 12000 字装不下两轮 → 太长那一下后台压掉最新那一轮之前的全部。
  await world.stopBackend();
  await world.startBackend({ NAVELSTAR_CHAT_LINES: "100000000,100000000,15000" });
  await setUp(world, provider);
  await page.goto("/");
  await openWrite(page);
  const { threadId, count } = await growUntilHistoryDominates(page, world);
  provider.pace(0, 2500);
  provider.fail(CONTEXT_ERROR);
  const before = provider.seen.filter((one) => one.tools.length > 0).length;
  await composer(page).fill(TIGHTEN);
  await sendButton(page).click();
  await expect(rounds(page).nth(count).locator("[data-round-failure]")).toContainText(TOO_LONG_SENTENCE, { timeout: 30_000 });
  await expect(sidebar(page).locator('[data-thread-too-long="waiting"]')).toHaveText("正在压缩前面的轮次，完成后自动重新发送。");
  return { threadId, count, before };
}
const TIGHTEN = "再收紧一点";
const chatCalls = (provider: FakeChatProvider): number => provider.seen.filter((one) => one.tools.length > 0).length;

test("太长失败、后台压成了：自动把那一句重发一次，答上来以后失败的那一次收起来，原地一行「已自动压缩第 1–N 轮并重新发送」；刷新前后轮数一样", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(300_000);
  const { threadId, count, before } = await tooLongThenCompressing(page, world, provider);
  provider.fail(null);

  // 重发的那一轮答上来了：失败的那一次不在了（同一句话只出现一次、没有报错那句），重发那一轮前面一行小字（N = 这次压到的最后一轮）。
  await expect(rounds(page).nth(count).getByText(RECEIVED, { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(rounds(page)).toHaveCount(count + 1);
  await expect(rounds(page).filter({ hasText: TIGHTEN })).toHaveCount(1);
  await expect(sidebar(page).locator("[data-round-failure]")).toHaveCount(0);
  await expect(sidebar(page).getByText(TOO_LONG_SENTENCE)).toHaveCount(0);
  const active = (await lengthOf(world, threadId)).compaction.active;
  expect(active).not.toBeNull();
  await expect(sidebar(page).locator("[data-auto-resent]")).toHaveText(`已自动压缩第 1–${active!.lastRound} 轮并重新发送`);
  await expect(sidebar(page).locator("[data-thread-too-long]")).toHaveCount(0);
  await expect(divider(page)).toBeVisible();
  // 对话那一次：失败一下、重发一下，不多。
  expect(chatCalls(provider) - before).toBe(2);
  await rounds(page).nth(count).scrollIntoViewIfNeeded();
  await shoot(page, sidebar(page), "6-resent.png");

  // 刷新：库里只有答上来的那一轮，轮数和刷新之前一样。
  await openThreadSaved(world, threadId);
  await page.reload();
  await openWrite(page);
  await expect(rounds(page)).toHaveCount(count + 1);
  await expect(rounds(page).filter({ hasText: TIGHTEN })).toHaveCount(1);
});

test("太长失败、后台压成了、重发出去又是太长：报错那句和「压缩」「＋ 新对话」两颗都在，不再重发", async ({ page, world, provider }) => {
  test.setTimeout(420_000);
  /*
    重发出去还要被后端认成「对话本身太长」（`thread_is_the_cause`：重发的历史占那一次请求的一半以上）：~~同上一条的线（控制线一轮装不下两轮）~~——
    压到只剩最新一轮以后历史不再是大头，重发那一次后端认成「这一轮带的太多」（`context_too_long`，摆「重试」），不是这一条要看的。所以先不压、
    说到历史占四分之三，再把控制线放到「留得下第 2 轮往后全部」：太长那一下只压掉第 1 轮，剩下的历史照样是大头。
  */
  await world.stopBackend();
  await world.startBackend({ NAVELSTAR_CHAT_LINES: "100000000,100000000,100000000" });
  await setUp(world, provider);
  await page.goto("/");
  await openWrite(page);
  let threadId: string | null = null;
  let count = 0;
  let length: Length | null = null;
  for (let n = 1; n <= 12; n += 1) {
    await sendAndSettle(page, longSay(n, 16_000), n);
    threadId ??= await threadIdStarting(world, "第1句：");
    length = await lengthOf(world, threadId);
    count = n;
    const history = length.roundTokens.reduce((sum, one) => sum + one, 0);
    if (n >= 3 && history >= length.requestTokens * 0.75) break;
  }
  expect(threadId).not.toBeNull();
  const keep = length!.roundTokens.slice(1).reduce((sum, one) => sum + one, 0);
  await restartWithLines(page, world, { prompt: 100000000, auto: 100000000, control: Math.round(keep * 1.05) }, threadId, count);

  // 服务商一直报太长：第一次、压完重发那一次都失败。
  provider.pace(0, 2500);
  provider.fail(CONTEXT_ERROR);
  const before = chatCalls(provider);
  await composer(page).fill(TIGHTEN);
  await sendButton(page).click();
  await expect(rounds(page).nth(count).locator("[data-round-failure]")).toContainText(TOO_LONG_SENTENCE, { timeout: 30_000 });
  const actions = sidebar(page).locator('[data-thread-too-long="gave_up"]');
  await expect(actions).toBeVisible({ timeout: 90_000 });
  // 压成了（分隔线在），重发过一次、又是太长：报错那句 + 两颗都在，失败的那一次没收、没有那一行小字。
  expect((await lengthOf(world, threadId!)).compaction.active).not.toBeNull();
  await expect(actions.getByRole("button", { name: "压缩", exact: true })).toBeVisible();
  await expect(actions.getByRole("button", { name: "＋ 新对话", exact: true })).toBeVisible();
  await expect(rounds(page)).toHaveCount(count + 2);
  await expect(rounds(page).last().locator("[data-round-failure]")).toContainText(TOO_LONG_SENTENCE);
  await expect(sidebar(page).locator("[data-auto-resent]")).toHaveCount(0);
  await page.waitForTimeout(1500);
  expect(chatCalls(provider) - before).toBe(2);
  provider.fail(null);
});

test("压缩写摘要出错：「压缩未完成：模型返回错误。」，前缀只一次", async ({ page, world, provider }) => {
  test.setTimeout(240_000);
  await setUp(world, provider);
  await page.goto("/");
  await openWrite(page);
  const { threadId, total, round } = await twoRoundsMeasured(page, world, 4000);
  // 提示线、自动线够不着；控制线只留得下最新那一轮（前面那一轮有得压，压的时候要问模型写摘要）。
  await restartWithLines(page, world, { prompt: total * 100, auto: total * 100, control: Math.round(round * 1.2) }, threadId, 2);
  provider.failSummary(true);
  await headerCompress(page).click();
  const notDone = sidebar(page).locator("[data-long-thread-not-done]");
  await expect(notDone).toHaveText("压缩未完成：模型返回错误。", { timeout: 30_000 });
  await expect(sidebar(page)).not.toContainText("压缩没做成");
  await expect(divider(page)).toHaveCount(0);
  await shoot(page, sidebar(page), "7-compress-failed.png");
  provider.failSummary(false);
});

/*
 * 压缩只按「能压的那几轮」判断（作者 11-14「只计算可压缩的轮次内容，固定使用的token不要算在压缩的判断里」，单子 order-compaction-fix；be 8796875）。
 * 截图在 `.tmp/long-chat-compress/`：cf-2 窗口太小那一句、cf-3 点「前往设置」落到的那一节、cf-4 手动压缩压不了那一句（真该压缩时的提示是上面的 1-hint）。
 */
const tightNote = (page: Page): Locator => sidebar(page).locator("[data-tight-window]");

test("4 轮普通对话（缺省的线）：不提示压缩、不出窗口太小那一句；后端也说不该提示", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  await setUp(world, provider);
  await page.goto("/");
  await openWrite(page);
  for (let n = 1; n <= 4; n += 1) await sendAndSettle(page, `第${n}句：雨夜那一场再紧一点，沈砚的话少一点。`, n);
  const threadId = await threadIdStarting(world, "第1句：");
  const length = await lengthOf(world, threadId);
  expect(length.suggestCompress).toBe(false);
  expect(length.tokens).toBeLessThan(length.lines.prompt);
  // 整份请求（含系统提示、工具说明那一截）比只量历史的 tokens 大得多：那一截不算进「对话多长」。
  expect(length.requestTokens).toBeGreaterThan(length.tokens * 2);
  await page.waitForTimeout(1000);
  await expect(hint(page)).toHaveCount(0);
  await expect(tightNote(page)).toHaveCount(0);
});

test("窗口被请求超长调低（learned）后：不提示压缩，说窗口太小那一句；点「前往设置」→ 落到这一档的「上下文窗口设置」", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  await setUp(world, provider);
  await page.goto("/");
  await openWrite(page);
  await sendAndSettle(page, "第1句：雨夜那一场再紧一点。", 1);
  // 服务商回一次「请求超长」：后端照那一次请求的大小记下这个模型的窗口（learned，比缺省的 128k 小得多），固定那一截快把它占满。
  provider.fail(CONTEXT_ERROR);
  await composer(page).fill("第2句：再收紧一点");
  await sendButton(page).click();
  await expect(rounds(page).nth(1).locator("[data-round-failure]")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "停止回复" })).toHaveCount(0);
  const threadId = await threadIdStarting(world, "第1句：");
  const length = await lengthOf(world, threadId);
  const tight = length.tightWindow;
  expect(tight).not.toBeNull();
  expect(tight!.limitSource).toBe("learned");
  expect(tight!.limit).toBeLessThan(128_000);
  expect(length.historySpace).toBeLessThan(tight!.limit * 0.2);
  expect(length.suggestCompress).toBe(false);
  // 屏幕上的写法同设置里那一格（`formatTokens`：千以上按 k、一位小数去掉末尾的 0）。
  const limitText = `${Number((tight!.limit / 1000).toFixed(1))}k`;

  // 刷新一次再看（页面读长度是一轮说完、换到这一条时）：窗口太小那一句在，提示条不在。
  await page.reload();
  await openWrite(page);
  await expect(tightNote(page)).toBeVisible({ timeout: 30_000 });
  await expect(tightNote(page)).toHaveAttribute("data-tight-window", "learned");
  const fixed = `${Math.round(tight!.fixed / 1000)}k`;
  await expect(tightNote(page)).toContainText(
    `这个模型的上下文窗口为 ${limitText}（请求超长后自动调低），每次请求固定要带约 ${fixed} 的说明，留给对话的空间很少。`,
  );
  await expect(hint(page)).toHaveCount(0);
  await shoot(page, sidebar(page), "cf-2-tight-window.png");

  await tightNote(page).getByRole("button", { name: "前往设置", exact: true }).click();
  // ~~开「项目设置」框~~：换到设置页（作者 11-15），落在「模型」那一类、滚到上下文窗口那一节。
  const settings = settingsArea(page);
  await expect(settingsPage(page)).toBeVisible();
  const section = settings.locator("[data-context-windows][data-settings-landed]");
  await expect(section).toBeVisible({ timeout: 15_000 });
  await expect(section).toBeInViewport();
  await expect(section).toContainText("上下文窗口设置");
  const row = section.locator('[data-context-window="model-a"]');
  await expect(row).toContainText(`${limitText} token`);
  await expect(row).toContainText("请求超长，已自动调低");
  await shoot(page, settingsPage(page), "cf-3-tight-window-settings.png");
});

test("手动点「压缩」、没有能压的轮次：就说「暂无可压缩的轮次：之前的对话内容还不多。」，不带「压缩未完成：」前缀、平常说明的颜色", async ({ page, world, provider }) => {
  test.setTimeout(180_000);
  await setUp(world, provider);
  await page.goto("/");
  await openWrite(page);
  await sendAndSettle(page, "第1句：雨夜那一场再紧一点。", 1);
  await expect(headerCompress(page)).toBeEnabled();
  await headerCompress(page).click();
  const notDone = sidebar(page).locator("[data-long-thread-not-done]");
  await expect(notDone).toHaveText("暂无可压缩的轮次：之前的对话内容还不多。", { timeout: 30_000 });
  await expect(notDone).toHaveAttribute("data-long-thread-not-done", "nothing");
  await expect(notDone).not.toContainText("压缩未完成");
  // 平常说明那一档灰（同「正在压缩前面的轮次…」），不是出错那一档深色。
  expect(await notDone.evaluate((element) => getComputedStyle(element).color)).toBe("rgb(160, 149, 138)");
  await expect(divider(page)).toHaveCount(0);
  await shoot(page, sidebar(page), "cf-4-nothing.png");
});
