import { expect, test as base, type Locator, type Page, type Request } from "@playwright/test";
import { startFakeChatProvider, type FakeChatProvider, type HandoffPlan, type WriterSeen } from "./lib/fakeChatProvider";
import { startSampleWorld, type World } from "./lib/world";

/**
 * 作者取消勾选的守则不给 AI（EXP-BATCH4 单 16 · I2，单子 order-fe-unticked-rules；后端那一半 be-rules 4e490cf，合同 `contracts/context-ticks.json`）。
 *
 * 真浏览器、产品原样的后端（`startSampleWorld`），不拦网络；服务商是本机的假服务商（`lib/fakeChatProvider.ts`），它记下后端每一次交给模型的原文——
 * 判据落在传输层（同 exp 的 `g/probe_e2e_unticked_rule.py`）：浏览器发出去的 `/agent/chat` 请求体、后端回给模型的工具结果、交给正文模型的那一份。
 *
 * 1. 两条「设定」守则，在「上下文」卡里勾掉一条，让 AI 改设定卡（`propose_card`）、同一轮里读一次开场清单（`read_context_list`）：
 *    发出去的 `includedRuleIds` 里没有它、有勾着的那一条；改卡那一条回给模型的 `writing_rules` 里没有它、有勾着的那一条；`read_context_list` 里它
 *    `included: false`、勾着的那一条 `true`。
 * 2. 两条「全部」守则，勾掉一条，AI 起草交接单、作者「开始撰写」：批准那一轮发出去的 `includedRuleIds` 里没有它；正文模型那一份里没有它、有勾着的那一条。
 *
 * 屏幕上没有新字。
 */

const MODELS = ["model-a"];
const THREAD_HINT = "补一句沈砚";

const SET_ON = { id: "wr-set-on", text: "设定卡里不写现代用语。" };
const SET_OFF = { id: "wr-set-off", text: "设定卡描述一律不超过五十字，不写人物结局。" };
const ALL_ON = { id: "wr-all-on", text: "人名第一次出场写全名。" };
const ALL_OFF = { id: "wr-all-off", text: "每章结尾留一个钩子。" };

const CARD = {
  action: "set_description",
  id: "k1",
  at: "origin",
  description: "巡夜司夜官，沉默寡言。",
  exists_from: "unchanged",
  exists_until: "unchanged",
  rationale: "补一句",
};

/** 交接单（同 `handoff-card.spec.ts` 那一份的样子，短一点）：写在第 3 章第 2 段后面。 */
const MARKER = "封口的青绫纸边上起了一道毛";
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
    avoid: ["不写信里写了什么"],
    refs: [],
    notes: { approach: "先写手上的动作", details: [MARKER], open_questions: [] },
    rationale: "作者要接着写拆信之前那一下",
  },
  marker: MARKER,
  prose: "沈砚把信翻过来，封口的青绫纸边上起了一道毛。",
  drafted: "交接单写好了，你看一眼。",
  reply: "正文也接着写了，在清单里。",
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
test.use({ viewport: { width: 1440, height: 1600 } });

const sidebar = (page: Page): Locator => page.getByRole("complementary", { name: "统一侧边栏" });
const contextCard = (page: Page): Locator => page.getByRole("region", { name: "上下文" });

async function api(world: World, method: string, route: string, body?: unknown): Promise<unknown> {
  const response = await fetch(`${world.backendBase}${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  expect(response.ok, `${method} ${route} → ${response.status}`).toBe(true);
  return response.json();
}

async function useProvider(world: World, provider: FakeChatProvider, mode?: "review") {
  await api(world, "PUT", "/settings/provider", {
    profileId: "p1", name: "桩", baseUrl: provider.baseUrl, keyless: true, apiKey: null, enabledModels: MODELS,
  });
  await api(world, "PUT", "/settings/agent", { model: "p1:model-a", reasoningEffort: "medium" });
  if (mode !== undefined) await api(world, "PUT", "/ai-mode", { mode });
}

async function addRules(world: World, rules: readonly { id: string; text: string }[], scope: string[]) {
  for (const rule of rules) await api(world, "POST", "/writing-rules", { id: rule.id, text: rule.text, scope });
}

/** 开书、到第 3 章，摊开「上下文」卡（还没有对话时点「＋ 新对话」，同 `context-kinds.spec.ts`）。 */
async function openThirdChapter(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "创作", exact: true }).click();
  await page.getByRole("complementary").first().getByText("青绫纸", { exact: true }).click();
  if (!(await contextCard(page).isVisible())) {
    await sidebar(page).getByRole("button", { name: /新对话/ }).filter({ visible: true }).first().click();
  }
  await expect(contextCard(page)).toBeVisible();
  const toggle = contextCard(page).getByRole("button", { name: /^上下文/ });
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

/** 在「上下文」卡里勾掉一条守则（那一行的勾）。 */
async function untickRule(page: Page, ruleId: string) {
  const box = contextCard(page).locator(`[data-context-entry="rule:${ruleId}"]`).getByRole("checkbox");
  await expect(box).toBeChecked();
  await box.uncheck();
  await expect(box).not.toBeChecked();
}

type Forwarded = { contextText?: string; includedRuleIds?: unknown; contextIncluded?: unknown };
const forwardedOf = (request: Request): Forwarded =>
  (JSON.parse(request.postData() ?? "{}") as { forwardedProps?: Forwarded }).forwardedProps ?? {};

/** 发一句，交回这一轮发出去的 `forwardedProps`。 */
async function send(page: Page, text: string): Promise<Forwarded> {
  const request = page.waitForRequest((item) => item.url().includes("/api/agent/chat") && item.method() === "POST" && (item.postData() ?? "") !== "");
  await page.getByRole("textbox", { name: "对这一章说点什么" }).fill(text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  return forwardedOf(await request);
}

/** 模型收到的某一次工具结果（按调用 id 找；等它到）。 */
async function toolResult(provider: FakeChatProvider, callId: string): Promise<string> {
  let found: string | undefined;
  await expect
    .poll(
      () => {
        found = provider.seen.flatMap((one) => one.toolResults).find((one) => one.toolCallId === callId)?.content;
        return found !== undefined;
      },
      { timeout: 30_000, message: `模型一直没收到 ${callId} 的结果` },
    )
    .toBe(true);
  return found as string;
}

test("勾掉一条「设定」守则、让 AI 改设定卡：发出去的 includedRuleIds、改卡那一条回给模型的守则里都没有它；read_context_list 里它 included: false；勾着的照旧", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(120_000);
  await useProvider(world, provider);
  await addRules(world, [SET_ON, SET_OFF], ["setting"]);
  provider.parallelTools([
    { id: "call-card", name: "propose_card", args: CARD },
    { id: "call-list", name: "read_context_list", args: { chapter_id: "c3" } },
  ]);
  await openThirdChapter(page);
  await untickRule(page, SET_OFF.id);

  const forwarded = await send(page, THREAD_HINT);
  // 发出去的那一份：勾着的那一条在、勾掉的那一条不在（守则 id，不是条目 id）；开场里也没有它。
  expect(forwarded.includedRuleIds).toEqual([SET_ON.id]);
  expect(forwarded.contextText ?? "").not.toContain(SET_OFF.text);
  expect(Object.keys((forwarded.contextIncluded ?? {}) as Record<string, boolean>).length).toBeGreaterThan(0);

  // 改卡那一条回给模型的：附的是勾着的那一条，没有勾掉的那一条。
  const card = JSON.parse(await toolResult(provider, "call-card")) as { writing_rules?: unknown };
  const attached = JSON.stringify(card.writing_rules ?? "");
  expect(attached).toContain(SET_ON.text);
  expect(attached).not.toContain(SET_OFF.text);

  // 读开场清单：勾掉的那一条 included: false，勾着的照旧 true。
  const listing = JSON.parse(await toolResult(provider, "call-list")) as {
    sections: { entries: { included: boolean; detail: { kind?: string; ruleId?: string } }[] }[];
  };
  const ticks = Object.fromEntries(
    listing.sections.flatMap((section) => section.entries).filter((entry) => entry.detail.kind === "rule").map((entry) => [entry.detail.ruleId, entry.included]),
  );
  expect(ticks).toEqual({ [SET_ON.id]: true, [SET_OFF.id]: false });
});

test("勾掉一条「全部」守则、批准交接单：批准那一轮发出去的 includedRuleIds 里没有它，正文模型那一份里没有它、有勾着的那一条", async ({
  page,
  world,
  provider,
}) => {
  test.setTimeout(150_000);
  await useProvider(world, provider, "review");
  await addRules(world, [ALL_ON, ALL_OFF], []);
  provider.handoff(PLAN);
  await openThirdChapter(page);
  await untickRule(page, ALL_OFF.id);

  await send(page, "接着写拆信之前那一下");
  const handoff = sidebar(page).locator("[data-handoff-card]").first();
  await expect(handoff).toHaveAttribute("data-handoff-status", "pending", { timeout: 30_000 });

  const approving = page.waitForRequest(
    (item) => item.url().includes("/api/agent/chat") && item.method() === "POST" && (item.postData() ?? "").includes("approveHandoff"),
  );
  const writersBefore = provider.writerSeen.length;
  await handoff.getByRole("button", { name: /开始撰写/ }).click();
  const approved = forwardedOf(await approving);
  expect(approved.includedRuleIds).toEqual([ALL_ON.id]);

  // 正文模型那一次（假服务商另记在 `writerSeen`，不进 `seen`；`text` 是那一次所有消息接起来的字）：【写正文的守则】里只有勾着的那一条。
  let writer: WriterSeen | undefined;
  await expect
    .poll(
      () => {
        writer = provider.writerSeen[writersBefore];
        return writer !== undefined;
      },
      { timeout: 45_000, message: "正文模型一直没被叫到" },
    )
    .toBe(true);
  const told = (writer as WriterSeen).text;
  expect(told).toContain("写正文的守则");
  expect(told).toContain(ALL_ON.text);
  expect(told).not.toContain(ALL_OFF.text);
});
