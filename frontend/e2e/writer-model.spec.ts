import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider, type HandoffPlan } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";
import { enterFromDirectory } from "./lib/openThread";

/**
 * 正文模型（单子 order-fe-writer-model；调研 `docs/调研-正文模型与交接-20261026.md` 第 2 步、第九节、第十节）：作者 10-26 认了，同日又改了两回——不选正文模型也走交接
 * （用这一轮的对话模型写），交接分两段（AI 先写交接单给作者看、能改，作者批准了才交出去写）。这一份走一整条：
 *
 *   设置里选正文模型 → 说一句，AI 写交接单（卡挂在那一轮）→ 作者在卡上改一格（真 PATCH）→ 批准（发一轮，`approveHandoff`）→ 正文模型写（进行中那一行「在写」）
 *   → 写好了的提议出现、卡变成「写好了」、气泡底下分两份写、「过程」里交给正文模型写那一步。
 *
 * **几样都是真后端的真回包**（夹具不许比真回包多一格：界面认的每一格真回包里都得有，解析器认不出来那一处就画不出来）。真浏览器、产品原样的后端（`startSampleWorld`），
 * 不拦网络。服务商是这条用例自己起的本机 OpenAI 兼容服务（`lib/fakeChatProvider.ts` 的 `handoff`）：对话那一边头一次被问调一次 `draft_handoff`，之后只说话；正文那一边
 * （不带工具的那一次，认交接单里一条细节）一块一块吐一段字，停在闸上时吐完第一块就停。
 *
 * 截图放在仓库根的 `.tmp/writer-model/`（门槛的「干净」不管根上那个 `.tmp/`）。
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = resolve(HERE, "../../.tmp/writer-model");

const MODELS = ["model-a", "prose-pro"];
/** 样书第 3 章「青绫纸」第 2 段开头 12 个字（后端核段号用的那一截，`TEXT_PROPOSAL_HEAD_LENGTH`）。 */
const HEAD = "信是用旧年的青绫纸封的。";
const AI_GOAL = "沈砚拆信之前先看封口，写他认出青绫纸那一下，收在他没拆";
/** 作者在卡上改成的那一句：正文模型那次请求里得原样有它（单子「10-26 再改」判据）。 */
const AUTHOR_GOAL = "沈砚先闻到封口上的樟脑味，想起北衙内库，手指压住封口没有拆";
/** 正文那一边认交接包靠它（交接笔记里的一条细节，作者不改它）。 */
const MARKER = "封口的青绫纸边上起了一道毛";
const PROSE = "沈砚把信翻过来，封口的青绫纸边上起了一道毛。\n他认得这种纸。北衙内库里一年只领两刀，领纸要在簿子上按手印。\n他用指尖压住封口，没有拆。";

const PLAN: HandoffPlan = {
  args: {
    action: "insert_after",
    chapter_id: "c3",
    after_paragraph: 2,
    head: HEAD,
    goal: AI_GOAL,
    viewpoint: "沈砚",
    characters: ["沈砚"],
    length: 300,
    avoid: ["不写信里写了什么"],
    refs: [{ chapter_id: "c3", paragraph_start: 0, paragraph_end: 2 }],
    notes: { approach: "先写手上的动作，再写他想起北衙内库，最后停在指尖压着封口", details: [MARKER, "灯笼在伍长手上"], open_questions: ["领纸的簿子前文没写过，先只提一句"] },
    rationale: "作者要接着写拆信之前那一下",
  },
  marker: MARKER,
  prose: PROSE,
  pieces: 3,
  holdAfter: 2,
  usage: { prompt_tokens: 14_200, completion_tokens: 310, total_tokens: 14_510, prompt_tokens_details: { cached_tokens: 9_000 } },
  drafted: "交接单写好了，你看一眼，没问题就批准。",
  reply: "写好了，在清单里。",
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
// 高一点：侧栏顶上钉着提议列表、上下文那两块（上下文收着也摆一段摘要），轮次在它们底下滚；截图要看得到整张交接单卡。
test.use({ viewport: { width: 1440, height: 1500 } });

const sidebar = (page: Page) => page.getByRole("complementary", { name: "统一侧边栏" });
const rounds = (page: Page) => sidebar(page).locator('[data-collab-view="live"] article[data-round-index]');
const cellsOf = (line: Locator) => line.locator("[data-usage-cell]").evaluateAll((nodes) => nodes.map((node) => node.textContent ?? ""));

/**
 * 截图：先把作品菜单那一层收起来，再把要看的那一处滚到侧栏可见那一截的底边（顶上钉着提议列表、上下文那两块，轮次从它们底下滚过去），截整条侧栏。
 */
async function shot(page: Page, target: Locator, name: string): Promise<void> {
  // 作品菜单关了设置框以后还开着（Esc 只关设置框）：再点一下那颗按钮收起来。
  if (await page.getByRole("button", { name: "项目设置" }).isVisible()) await page.getByRole("button", { name: "作品菜单" }).click();
  await expect(page.getByRole("button", { name: "项目设置" })).toBeHidden();
  await target.evaluate((element) => element.scrollIntoView({ block: "end" }));
  await sidebar(page).screenshot({ path: resolve(SHOTS, name), animations: "disabled" });
}

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

/** 一档指着这个服务商（两个模型都勾上），这本书用 model-a。 */
async function configure(world: World, provider: FakeChatProvider): Promise<void> {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
}

/** 作品菜单 →「项目设置」→ 左边「模型」，回「正文模型」那一节。 */
async function openWriterSection(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: "作品菜单" }).click();
  await page.getByRole("button", { name: "项目设置" }).click();
  const settings = page.getByRole("dialog", { name: "项目设置" });
  await settings.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "模型", exact: true }).click();
  const section = settings.locator("[data-writer-model-section]");
  await expect(section.getByLabel("正文模型")).toBeVisible();
  return section;
}

async function openChapter(page: Page): Promise<void> {
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
}

async function send(page: Page, text: string): Promise<void> {
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
}

type StoredSegment = { kind: string; name?: string; args?: unknown; result?: unknown };
type StoredRound = { id: string; userMessage: string; writer: unknown; segments: StoredSegment[] };
type StoredHandoff = { id: string; version: number; editedBy: string; status: string; handoff: { goal: string }; proposalItemId: string | null };

/**
 * 这条对话的真回包（`GET /agent/threads/{id}`）：每一轮（`writer`、段流）和顶层那一份交接单。
 * 对话那一行是第一轮收尾存进库时（后端 `on_complete`）才有：还没有时回空的，调用处用 `expect.poll` 等（`expect.poll` 里抛错不重试、当场红）。
 */
async function storedThread(world: World): Promise<{ rounds: StoredRound[]; handoffs: StoredHandoff[] }> {
  const list = (await api(world, "GET", "/agent/threads")) as { threadId: string }[];
  if (list.length === 0) return { rounds: [], handoffs: [] };
  return (await api(world, "GET", `/agent/threads/${encodeURIComponent(list[0].threadId)}`)) as { rounds: StoredRound[]; handoffs: StoredHandoff[] };
}

test("起草 → 卡上改一格 → 批准 → 正文模型写（进行中「正文 · prose-pro 在写」）→ 写好了的提议出现；正文那次请求里有作者改的那几个字、不带工具；气泡底下分两份、「过程」里交接那一步都是真回包", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(180_000);
  await configure(world, provider);
  provider.usage({ prompt_tokens: 12_345, completion_tokens: 80, total_tokens: 12_425 });
  provider.handoff(PLAN);
  // 正文那一边块与块之间停 1.1 秒：后端进行中那一行最多一秒报一次，第二块到的时候「已写 N 字」才报得出来（`holdAfter`）。
  provider.pace(0, 1_100);
  await page.goto("/");

  // 设置：选「桩 · prose-pro」——真 PUT；读回来的那一份说能用，下拉停在它上面、写明请求发往哪里。
  const section = await openWriterSection(page);
  await expect(section.getByLabel("正文模型")).toHaveValue("");
  // 下拉一选，思考深度、「正文请求发往」当场就画（`WriterSection` 的 `pending`），那时 PUT 可能还在路上：问后端之前先等它回来（存着时下拉是灰的，
  // 回来了才亮）。~~选完等那两样画出来就去 GET~~：满负载时 PUT 还没到后端，读回来是 null（CONTROL 10-27 门槛红在这一句）。
  const saved = page.waitForResponse(
    (response) => response.request().method() === "PUT" && new URL(response.url()).pathname === "/api/settings/writer",
  );
  await section.getByLabel("正文模型").selectOption("p1:prose-pro");
  expect((await saved).ok()).toBe(true);
  // 按全名认：选完以后「正文模型的思考深度」那颗按钮的名字里也有这四个字。
  await expect(section.getByLabel("正文模型", { exact: true })).toBeEnabled();
  await expect(section.getByRole("button", { name: /^正文模型的思考深度/ })).toBeVisible();
  await expect(section.getByText(`正文请求发往：${provider.baseUrl}`)).toBeVisible();
  const settings = (await api(world, "GET", "/settings/model")) as { writerModel: unknown; writerModelStatus: unknown };
  expect(settings.writerModel).toBe("p1:prose-pro");
  expect(settings.writerModelStatus).toEqual({ usable: true, reason: null });
  await expect(section.locator("[data-writer-model-line]")).toHaveCount(0);
  await section.screenshot({ path: resolve(SHOTS, "1-settings.png"), animations: "disabled" });
  // 两张卡（交接单、写好了的那条提议）的截图在下面，各自滚到侧栏中间再截。
  await page.keyboard.press("Escape");

  // 第一轮：AI 写交接单，卡挂在那一轮的「回复」里（第 1 版、AI 写的、待批准），一个正文模型请求都没有。
  await openChapter(page);
  await send(page, "接着写拆信之前那一下");
  const drafting = rounds(page).first();
  await expect(drafting.getByText(PLAN.drafted ?? "")).toBeVisible({ timeout: 30_000 });
  const card = drafting.locator("[data-handoff-card]");
  await expect(card).toHaveAttribute("data-handoff-status", "pending", { timeout: 15_000 });
  await expect(card.locator("[data-handoff-version-line]")).toHaveText("第 1 版");
  await expect(card.locator("[data-handoff-goal]")).toHaveText(AI_GOAL);
  await expect(card.locator("[data-handoff-place]")).toHaveText("第3章 青绫纸 · 插在第 2 段之后");
  // 几格在交接单对话框里（10-28 起卡上是摘要，单子 order-fe-handoff-redesign）。
  await card.getByRole("button", { name: "放大看交接单" }).click();
  const dialog = page.getByRole("dialog", { name: "交接单" });
  // 写在哪是「任务」那一组第一格（返修 fix2；~~对话框头部那一行~~），段落开头那几个字退成下面一行小字。
  await expect(dialog.locator('[data-handoff-row="place"] [data-handoff-where]')).toHaveText("第3章 青绫纸 · 插在第 2 段之后");
  await expect(dialog.locator('[data-handoff-row="place"] [data-handoff-opening]')).toHaveText(`第 2 段开头：「${HEAD}」`);
  await expect(dialog.locator('[data-handoff-row="details"] li').first()).toHaveText(`· ${MARKER}`);
  expect(provider.writerSeen).toHaveLength(0);

  // 作者在框里改一格（要完成什么），存：真 PATCH，读回来是第 2 版（卡上只写第几版，作者 10-27）；库里那一份是第 2 版、最后是作者改的。
  await dialog.getByRole("button", { name: "修改", exact: true }).click();
  await dialog.getByLabel("要完成什么").fill(AUTHOR_GOAL);
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(card.locator("[data-handoff-version-line]")).toHaveText("第 2 版");
  await expect(dialog.locator('[data-handoff-row="goal"] dd')).toHaveText(AUTHOR_GOAL);
  // 底栏没有「关闭」了（返修 fix2），右上 × 关。
  await dialog.getByRole("button", { name: "关闭交接单", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(card.locator("[data-handoff-goal]")).toHaveText(AUTHOR_GOAL);
  // 卡上「第 2 版」是 PATCH 回包画的，交接单那一行已经写了；可这条对话是第一轮收尾时才存下来的，作者改卡比它快时列表里还没有它。
  await expect
    .poll(async () => (await storedThread(world)).handoffs.map((one) => [one.version, one.editedBy, one.status, one.handoff.goal]), { timeout: 15_000 })
    .toEqual([[2, "author", "pending", AUTHOR_GOAL]]);
  await shot(page, card, "2-card.png");

  // 批准：发一轮（作者那句「批准交接单（第 2 版），开始写」）；正文那一边吐完两块就停住——进行中那一行另起一行写正文模型在写、已写多少字（不是 0），和对话那一行分开。
  provider.holdWriter();
  await card.getByRole("button", { name: "开始撰写" }).click();
  const approving = rounds(page).nth(1);
  await expect(approving.getByText("批准交接单（第 2 版），开始写")).toBeVisible({ timeout: 15_000 });
  const writing = approving.locator('[data-round-writer-live="writing"]');
  await expect(writing).toBeVisible({ timeout: 30_000 });
  await expect(writing.locator("[data-usage-who]")).toHaveText("正文 · prose-pro");
  await expect(writing.locator('[data-usage-cell="chars"]')).toHaveText(/^在写 · 已写 [1-9]\d* 字$/, { timeout: 15_000 });
  await expect(writing.locator('[data-usage-cell="output"]')).toHaveText(/^↓ 约 \d/);
  await expect(approving.locator("[data-round-usage-live] [data-usage-who]")).toHaveText("对话");
  // 卡上同一刻是「在写」。
  await expect(card).toHaveAttribute("data-handoff-status", "writing");
  await shot(page, writing, "3-live.png");
  provider.releaseWriter();

  // 写好了：批准那一轮里那条提议出现，卡变成「写好了」（点了到那条提议）；正文那次请求问的是 prose-pro、不带工具，交接包里是作者改的那一句。
  await expect(approving.getByText(PLAN.reply ?? "")).toBeVisible({ timeout: 30_000 });
  await expect(approving.locator("[data-proposed-item-id]")).toHaveCount(1, { timeout: 15_000 });
  await expect(card).toHaveAttribute("data-handoff-status", "written", { timeout: 15_000 });
  expect(provider.writerSeen).toHaveLength(1);
  const [asked] = provider.writerSeen;
  expect(asked.model).toBe("prose-pro");
  expect(asked.tools).toEqual([]);
  expect(asked.text).toContain(AUTHOR_GOAL);
  expect(asked.text).not.toContain(AI_GOAL);
  // 这一轮存进库是在它收尾那一下（后端 `on_complete`），回复的字、提议、卡上「写好了」都比它早：库里有了这两轮再读，下面拿最后一轮比 `writer`。
  await expect.poll(async () => (await storedThread(world)).rounds.length, { timeout: 15_000 }).toBe(2);
  const thread = await storedThread(world);
  const done = thread.handoffs[0];
  expect([done.status, done.version]).toEqual(["written", 2]);
  const proposalId = await approving.locator("[data-proposed-item-id]").getAttribute("data-proposed-item-id");
  expect(done.proposalItemId).toBe(proposalId);

  // 气泡底下分两份：对话那一行是对话模型那几次的数，正文那一行是正文那一边的数（桩给的用量）。
  const split = approving.locator("[data-round-usage-split]:not(:has([data-round-usage-live]))");
  await expect(split).toBeVisible({ timeout: 15_000 });
  await expect(split.locator("[data-round-usage] [data-usage-who]")).toHaveText("对话");
  const prose = split.locator("[data-round-writer-usage]");
  await expect(prose.locator("[data-usage-who]")).toHaveText("正文 · prose-pro");
  await expect.poll(() => cellsOf(prose)).toEqual(expect.arrayContaining(["↑ 14.2k", "↓ 310", "缓存 读 9.0k"]));
  const approvalRound = thread.rounds[thread.rounds.length - 1];
  expect(approvalRound.writer).toMatchObject({ profileName: "桩", model: "prose-pro", usesChatModel: false, calls: 1 });
  await shot(page, split, "4-bubble.png");

  // 「过程」里交给正文模型写那一步：谁写的、写了多少字、清单第几条、交接包各块（和真回包里的 `package` 逐块对得上）、作者改过的交接单。
  const segment = approvalRound.segments.find((one) => one.kind === "tool" && one.name === "write_prose");
  expect(segment, "批准那一轮里有 write_prose 那一段").toBeDefined();
  const result = segment?.result as { package: { label: string; chars: number }[] };
  await approving.getByRole("tab", { name: /^过程 · / }).click();
  const head = approving.locator("[data-step-handoff]");
  await expect(head).toHaveAttribute("data-step-handoff", "written");
  await expect(head).toContainText("交给正文模型写 · 第3章 青绫纸 · 在第 2 段后插入 · 约 300 字");
  const lines = ((await head.locator("xpath=ancestor::li[1]").locator("[data-step-description]").textContent()) ?? "").split("\n");
  expect(lines[0]).toBe("正文模型：桩 · prose-pro");
  expect(lines[1]).toMatch(/^写了 \d+ 字 · 已记入清单第 1 条$/);
  expect(lines[2]).toMatch(/^交接包：.+，共 .+字$/);
  for (const block of result.package) expect(lines[2]).toContain(block.label);
  expect(lines).toContain(`要完成什么：${AUTHOR_GOAL}`);
  expect(lines).toContain(`· ${MARKER}`);
  await shot(page, head, "5-process.png");
  await expect(sidebar(page).getByText(/读不到|undefined|NaN/)).toHaveCount(0);

  // 刷新：库里读回来的那两轮——卡照旧是「写好了」，底下照样分两份。
  await page.reload();
  await openChapter(page);
  // 刷新以后可能回到了原来开着的那一条（单 32）：等开页那一下落定，眼前不是目录就先点「历史」再点那一行（`lib/openThread.ts`）。
  await enterFromDirectory(page, sidebar(page), sidebar(page).getByRole("button", { name: /接着写拆信之前那一下/ }).first());
  const again = rounds(page);
  await expect(again.first().locator("[data-handoff-card]")).toHaveAttribute("data-handoff-status", "written", { timeout: 30_000 });
  await expect(again.nth(1).locator("[data-round-writer-usage] [data-usage-who]")).toHaveText("正文 · prose-pro");
  await expect.poll(() => cellsOf(again.nth(1).locator("[data-round-writer-usage]"))).toEqual(await cellsOf(prose));
});

test("没选正文模型：照样起草、批准，交给这一轮的对话模型写（model-a、不带工具）；气泡底下照样分两份，正文那一行写「正文（用对话模型）」", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(150_000);
  await configure(world, provider);
  provider.handoff(PLAN);
  await page.goto("/");
  const section = await openWriterSection(page);
  await expect(section.getByLabel("正文模型")).toHaveValue("");
  await expect(section.locator("[data-writer-model-line]")).toHaveCount(0);
  await page.keyboard.press("Escape");

  await openChapter(page);
  await send(page, "接着写拆信之前那一下");
  const card = rounds(page).first().locator("[data-handoff-card]");
  await expect(card).toHaveAttribute("data-handoff-status", "pending", { timeout: 30_000 });
  await card.getByRole("button", { name: "开始撰写" }).click();
  const approving = rounds(page).nth(1);
  await expect(approving.getByText(PLAN.reply ?? "")).toBeVisible({ timeout: 30_000 });
  const prose = approving.locator("[data-round-writer-usage]");
  await expect(prose.locator("[data-usage-who]")).toHaveText("正文（用对话模型）", { timeout: 15_000 });
  expect(provider.writerSeen.map((one) => [one.model, one.tools])).toEqual([["model-a", []]]);
  // 同上：上面等到的那一行进行中那一份里也有（`LiveWriterLine` 也画 `data-round-writer-usage`），那时这一轮还没存。
  await expect.poll(async () => (await storedThread(world)).rounds.length, { timeout: 15_000 }).toBe(2);
  const thread = await storedThread(world);
  expect(thread.rounds[thread.rounds.length - 1].writer).toMatchObject({ usesChatModel: true, calls: 1 });
  await approving.getByRole("tab", { name: /^过程 · / }).click();
  const description = approving.locator("[data-step-handoff]").locator("xpath=ancestor::li[1]").locator("[data-step-description]");
  await expect(description).toContainText("正文模型：没选，用这一轮的对话模型写（桩 · model-a）");
});
