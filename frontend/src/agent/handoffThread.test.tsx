import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CollabThread } from "./CollabThread";
import { threadIdForFocus, type AgentFocus } from "./focus";
import { organizerStatus } from "../settings/organizerStatus.fixture";
import { APPROVE_BLOCKED_BY_GLOBAL_LOCK, approveHandoffText } from "../api/handoffs";

/*
  交接单卡（作者 10-26 再改：「首先打磨并呈现handoff，可以多轮细化修改，用户可以查看和编辑；接着调用正文模型进行正文撰写。这个过程可以由用户审阅并批准。」；
  单子 order-fe-writer-model「10-26 再改」）：挂在写交接单那一次调用的位置，画的是活的那一份（`GET …/handoffs`）；改了存（`PATCH` 带版本号）、409、批准（发一轮，
  `forwardedProps.approveHandoff = {id, version}`）、舍弃（~~不要了~~；`discard`）、撤回（`restore`，单子 order-handoff-undo-discard B 段）；不是待批准的没有开始撰写 /
  修改 / 舍弃，已舍弃的有「撤回」。形状照 be 单子「10-26 再改」第 5 条；真回包里有没有这几格由 e2e
  走真后端问。
*/

const FOCUS: AgentFocus = { kind: "chapter", id: "c1" };
const THREAD = threadIdForFocus(FOCUS);

const MODEL_SETTINGS = {
  models: [{ qualified: "p1:chat-big", profileId: "p1", providerName: "桩", model: "chat-big" }],
  model: "p1:chat-big",
  modelStatus: { usable: true, reason: null },
  organizerModel: null,
  organizerReasoningEffort: null,
  organizerModelStatus: { usable: false, reason: "还没指定索引模型" },
  writerModel: null,
  writerReasoningEffort: null,
  writerModelStatus: { usable: true, reason: null },
  reasoningEffort: "medium",
  configPath: null,
  profiles: [
    {
      id: "p1", name: "桩", baseUrl: "http://127.0.0.1:9/v1", apiKey: { configured: false, hint: null },
      enabledModels: ["chat-big"], availableModels: ["chat-big"], keyless: true, enabled: true, protocol: "openai",
    },
  ],
};

const SHEET = {
  action: "insert_after",
  chapter_id: "c3",
  after_paragraph: 2,
  from_paragraph: null,
  to_paragraph: null,
  head: "信是用旧年的青绫纸封的。",
  volume_id: null,
  after_id: null,
  title: null,
  goal: "沈砚拆信之前先看封口，收在他没拆",
  viewpoint: "沈砚",
  characters: ["沈砚"],
  length: 300,
  avoid: ["不写信里写了什么"],
  refs: [{ chapter_id: "c3", paragraph_start: 0, paragraph_end: 2 }],
  notes: { approach: "先写手上的动作，再写他想起北衙内库", details: ["信封是青绫纸"], open_questions: [] },
  rationale: "作者要接着写",
};

type HandoffFixture = {
  id: string;
  threadId: string;
  version: number;
  editedBy: "ai" | "author";
  status: "pending" | "writing" | "written" | "discarded";
  createdRoundId: string | null;
  updatedRoundId: string | null;
  handoff: typeof SHEET;
  proposalItemId: string | null;
  lastError: { message: string } | null;
  approvedBy: "author" | "continuous" | "auto" | null;
  unrecordedProse: string | null;
};

const HANDOFF: HandoffFixture = {
  id: "h1",
  threadId: THREAD,
  version: 2,
  editedBy: "author",
  status: "pending",
  createdRoundId: "r1",
  updatedRoundId: "r1",
  handoff: SHEET,
  proposalItemId: null,
  lastError: null,
  approvedBy: null,
  unrecordedProse: null,
};

/** 一轮：AI 写了一张交接单（`draft_handoff` 的回包 `{handoff_id, version, status, message}`），说一句话。 */
function draftRound(id: string, version: number) {
  return {
    id,
    userMessage: "接着写拆信之前那一下",
    contextText: "",
    segments: [
      { kind: "tool", name: "draft_handoff", callId: `call-${id}`, args: SHEET, result: { handoff_id: "h1", version, status: "pending", message: "交接单已经给作者看" } },
      { kind: "text", text: "交接单写好了，你看一眼。" },
    ],
    assistantText: "交接单写好了，你看一眼。",
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function sse(events: Record<string, unknown>[]): Response {
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

type Call = { url: string; method: string; body: unknown };

type Options = {
  rounds?: unknown[];
  /** `GET …/handoffs` 按次序回的那几份（发完了一直回最后一份）。 */
  lists?: HandoffFixture[][];
  patch?: (body: unknown) => Response;
  /** `POST …/restore` 回什么（缺省：待批准的那一份）。 */
  restore?: () => Response;
  /** 第 n 次真对话（不算探测）回什么；交回 `undefined` 照缺省那一轮回。 */
  chat?: (n: number) => Response | undefined;
  /** 单删一轮（`DELETE …/rounds/{id}`）以后 `GET …/handoffs` 回什么（后端把沾了那一轮的整张藏起来，be HANDOFFHIDE）。不给就不收 DELETE。 */
  listAfterDelete?: HandoffFixture[];
};

function stubBackend(options: Options = {}): Call[] {
  const calls: Call[] = [];
  let lists = options.lists ?? [[HANDOFF]];
  let read = 0;
  let chats = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = typeof init?.body === "string" && init.body !== "" ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });
      if (url.endsWith("/organizer/status")) return json(200, organizerStatus());
      if (url.includes("/settings/")) return json(200, MODEL_SETTINGS);
      if (url.endsWith("/handoffs/h1/discard") && method === "POST") return json(200, { ...HANDOFF, status: "discarded" });
      if (url.endsWith("/handoffs/h1/restore") && method === "POST") return (options.restore ?? (() => json(200, HANDOFF)))();
      if (url.endsWith("/handoffs/h1") && method === "PATCH") return (options.patch ?? (() => json(200, { ...HANDOFF, version: 3 })))(body);
      if (method === "DELETE" && /\/agent\/threads\/[^/]+\/rounds\/[^/]+$/.test(url) && options.listAfterDelete !== undefined) {
        lists = [options.listAfterDelete];
        read = 0;
        return json(200, { deletedRounds: 1, deletedItems: 0 });
      }
      if (url.endsWith("/handoffs") && method === "GET") return json(200, lists[Math.min(read++, lists.length - 1)]);
      if (url.includes("/agent/threads/")) return json(200, { threadId: THREAD, focus: FOCUS, rounds: options.rounds ?? [draftRound("r1", 1)] });
      if (url.includes("/agent/chat")) {
        if (body === undefined) return json(400, { detail: "request body must be non-empty JSON" });
        chats += 1;
        const scripted = options.chat?.(chats);
        if (scripted !== undefined) return scripted;
        return sse([
          { type: "RUN_STARTED", threadId: THREAD, runId: "run-1" },
          { type: "TEXT_MESSAGE_START", messageId: "am1", role: "assistant" },
          { type: "TEXT_MESSAGE_CONTENT", messageId: "am1", delta: "写好了。" },
          { type: "TEXT_MESSAGE_END", messageId: "am1" },
          { type: "RUN_FINISHED", threadId: THREAD, runId: "run-1" },
        ]);
      }
      throw new Error(`没有预料到的请求：${method} ${url}`);
    }),
  );
  return calls;
}

/**
 * 那一轮 500 时 runtime 把 `runAgent` 的拒绝漏成一条 unhandled rejection（`CollabThread.test.tsx` 的 `absorbRunRejection` 那一段写了为什么，不归这一块）。
 * 只把那一条接住并数清楚，别的原样交还给 vitest。
 */
function absorbRunRejection(expected: string) {
  const original = process.listeners("unhandledRejection");
  const absorbed: unknown[] = [];
  const listener = (reason: unknown, promise: Promise<unknown>) => {
    if (reason instanceof Error && reason.message === expected) {
      absorbed.push(reason);
      return;
    }
    for (const forward of original) forward(reason, promise);
  };
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", listener);
  return {
    absorbed,
    restore() {
      process.off("unhandledRejection", listener);
      for (const forward of original) process.on("unhandledRejection", forward);
    },
  };
}

function renderThread(props: Partial<Parameters<typeof CollabThread>[0]> = {}) {
  return render(
    <CollabThread
      focus={FOCUS}
      threadId={THREAD}
      contextText=""
      includeRecap
      nowTimeId={null}
      lookupChapterName={(id) => (id === "c3" ? "青绫纸" : null)}
      lookupTimePointTitle={() => null}
      lookupCardLabel={() => null}
      lookupBeatTitle={() => null}
      lookupPlanNodeDescendantCount={() => null}
      onFlushWrites={() => undefined}
      {...props}
    />,
  );
}

/** 首字缩进几个字：算出来的 `text-indent` 除以这一块算出来的字号（jsdom 把 em 折成 px）。 */
const indentEm = (element: Element): number => {
  const style = getComputedStyle(element);
  return Number.parseFloat(style.textIndent) / Number.parseFloat(style.fontSize);
};
const card = () => document.querySelector<HTMLElement>("[data-handoff-card]") as HTMLElement;
/** 交接单对话框（10-28 起几格、改、在框里批都在这里；单子 order-fe-handoff-redesign）。 */
const dialog = () => screen.getByRole("dialog", { name: "交接单" });
const writes = (calls: Call[]) => calls.filter((call) => call.method !== "GET" && !call.url.includes("/agent/chat"));

async function openCard(options: Options = {}, props: Partial<Parameters<typeof CollabThread>[0]> = {}) {
  const calls = stubBackend(options);
  const view = renderThread(props);
  await waitFor(() => expect(document.querySelector("[data-handoff-card]")).not.toBeNull());
  return { calls, view };
}

describe("卡上画的是活的那一份", () => {
  it("挂在写交接单那一次的位置；卡上是摘要（写在哪、要完成什么、要点、条数），几格照真形状在对话框里；写明第几版、待批准（回包里那一次是第 1 版，现在那一份是第 2 版）", async () => {
    await openCard();
    expect(card().getAttribute("data-handoff-status")).toBe("pending");
    expect(within(card()).getByText("待批准")).toBeInTheDocument();
    // ~~「第 2 版 · 最后是你改的」~~：作者 10-27「「最后是 AI 改的」 有什么意义吗？」——只写第几版。
    expect(card().querySelector("[data-handoff-version-line]")?.textContent).toBe("第 2 版");
    expect(card().getAttribute("aria-label")).toBe("交接单（第 2 版）");
    // 卡上（10-28 起摘要，单子 order-fe-handoff-redesign）：摘要第一行写在哪、不带段落开头（返修 fix2 说人话）；要点一行、条数一行；格子不摊在卡上。
    expect(card().querySelector("[data-handoff-place]")?.textContent).toBe("青绫纸 · 插在第 2 段之后");
    expect(card().querySelector("[data-handoff-goal]")?.textContent).toBe("沈砚拆信之前先看封口，收在他没拆");
    expect(card().querySelector("[data-handoff-points]")?.textContent).toBe("视点 沈砚 · 出场 沈砚 · 约 300 字");
    expect(card().querySelector("[data-handoff-counts]")?.textContent).toBe("不许写的 1 条 · 照应前文 1 处 · 细节 1 条");
    expect(card().querySelector("[data-handoff-row]")).toBeNull();
    fireEvent.click(within(card()).getByRole("button", { name: "放大看交接单" }));
    // 写在哪不在表头（返修 fix2），是「任务」那一组第一格：说在哪一句，段落开头那几个字下面一行小字。
    expect(dialog().querySelector("header")?.textContent).not.toContain("青绫纸");
    const rows = [...dialog().querySelectorAll("[data-handoff-row]")].map((row) => [row.getAttribute("data-handoff-row"), row.querySelector("dd")?.textContent]);
    // 四组的先后：任务（写在哪、要完成什么、字数）、人物（视点、出场的人）、约束（不许写的、要照应的前文、细节）、交接笔记（思路；拿不准的空着不出）。
    expect(rows).toEqual([
      ["place", "青绫纸 · 插在第 2 段之后第 2 段开头：「信是用旧年的青绫纸封的。」"],
      ["goal", "沈砚拆信之前先看封口，收在他没拆"],
      ["length", "约 300 字"],
      ["viewpoint", "沈砚"],
      ["characters", "沈砚"],
      ["avoid", "· 不写信里写了什么"],
      ["refs", "· 青绫纸 · 第 1–2 段"],
      ["details", "· 信封是青绫纸"],
      ["approach", "先写手上的动作，再写他想起北衙内库"],
    ]);
    expect([...dialog().querySelectorAll("[data-handoff-group]")].map((group) => group.getAttribute("aria-label"))).toEqual(["任务", "人物", "约束", "交接笔记"]);
    // 卡挂在「回复」里写交接单那一次的位置，那一轮的话照旧在。
    expect(screen.getByText("交接单写好了，你看一眼。")).toBeInTheDocument();
    expect(within(card()).getByRole("button", { name: "开始撰写" })).toBeEnabled();
    expect(within(card()).getByRole("button", { name: "舍弃" })).toBeInTheDocument();
  });

  /*
    好读一些（作者 10-27：「现在交接单太难阅读，需要1. 稍微调大字号，2. 双栏改为标题-正文式；3. 为什么内容没有换行？应该有换行。」；单子
    order-fe-handoff-card-copy）。一条一行按 `li` 数。10-28（单子 order-fe-handoff-redesign）：成段的格按 AI 的换行拆成一段一块、每块首字缩进两个字，缩进按
    算出来的 `text-indent` 断（行内样式，jsdom 算得出；类名它不认）；卡上只露「要完成什么」（最多三行），几格在对话框里。量高度、标题在上在 e2e。
  */
  it("「要完成什么」两段：卡上、对话框里都是两块、每块首字缩进两个字（卡上最多露三行）；不许写的、要照应的前文一条一行；标题在上一格、正文在下一格", async () => {
    const goal = "沈砚拆信之前先看封口\n写他认出青绫纸那一下，收在他没拆";
    await openCard({
      lists: [
        [
          {
            ...HANDOFF,
            handoff: {
              ...SHEET,
              goal,
              avoid: ["不写信里写了什么", "不写伍长", "不提北衙的人名"],
              refs: [
                { chapter_id: "c3", paragraph_start: 0, paragraph_end: 2 },
                { chapter_id: "c3", paragraph_start: 4, paragraph_end: 5 },
              ],
            },
          },
        ],
      ],
    });
    const blocks = (root: Element) => [...root.children].map((block) => [block.textContent, indentEm(block)]);
    const summary = card().querySelector("[data-handoff-goal]") as HTMLElement;
    expect(blocks(summary)).toEqual(goal.split("\n").map((text) => [text, 2]));
    expect(summary.className).toContain("line-clamp-3");
    fireEvent.click(within(card()).getByRole("button", { name: "放大看交接单" }));
    const cell = (key: string) => dialog().querySelector(`[data-handoff-row="${key}"]`) as HTMLElement;
    expect(blocks(cell("goal").querySelector("dd") as HTMLElement)).toEqual(goal.split("\n").map((text) => [text, 2]));
    // 一两个词的格不缩：视点那一格里就是字。
    expect(cell("viewpoint").querySelector("dd")?.children).toHaveLength(0);
    expect([...cell("avoid").querySelectorAll("li")].map((item) => item.textContent)).toEqual(["· 不写信里写了什么", "· 不写伍长", "· 不提北衙的人名"]);
    expect([...cell("refs").querySelectorAll("li")].map((item) => item.textContent)).toEqual(["· 青绫纸 · 第 1–2 段", "· 青绫纸 · 第 5 段"]);
    // 标题、正文各占一格，一上一下（不再是左右两栏）。
    expect([...cell("goal").children].map((child) => child.tagName)).toEqual(["DT", "DD"]);
    expect(cell("goal").querySelector("dt")?.textContent).toBe("要完成什么");
  });

  it("AI 后来又改了一版（第二轮又写了一次）：整张卡在最新那一次的位置，前面那一次只留一行「后来改过，现在第 N 版」", async () => {
    await openCard({ rounds: [draftRound("r1", 1), draftRound("r2", 2)], lists: [[{ ...HANDOFF, editedBy: "ai" }]] });
    const slots = [...document.querySelectorAll("[data-handoff-slot]")];
    expect(slots).toHaveLength(2);
    expect(slots[0].querySelector("[data-handoff-card]")).toBeNull();
    expect(slots[0].querySelector("[data-handoff-superseded]")?.textContent).toBe("这张交接单后来改过：现在是第 2 版（待批准），在第 2 轮下面。");
    expect(slots[1].querySelector("[data-handoff-card]")).not.toBeNull();
    expect(document.querySelectorAll("[data-handoff-card]")).toHaveLength(1);
    expect(card().querySelector("[data-handoff-version-line]")?.textContent).toBe("第 2 版");
  });

  it("不是待批准的没有开始撰写 / 修改 / 舍弃（~~没有按钮~~）：在写、写好了（点了到那条提议）、已舍弃（只有「撤回」）；上一次没写成写明为什么", async () => {
    for (const [status, label] of [["writing", "在写"], ["written", "写好了"], ["discarded", "已舍弃"]] as const) {
      const { view } = await openCard({ lists: [[{ ...HANDOFF, status, proposalItemId: status === "written" ? "item-9" : null }]] });
      expect(within(card()).getByText(label, { selector: "[data-handoff-status-label]" })).toBeInTheDocument();
      expect(within(card()).queryByRole("button", { name: "开始撰写" })).toBeNull();
      expect(within(card()).queryByRole("button", { name: "修改" })).toBeNull();
      expect(within(card()).queryByRole("button", { name: "舍弃" })).toBeNull();
      expect(card().querySelector("[data-handoff-reveal]") !== null).toBe(status === "written");
      expect(within(card()).queryByRole("button", { name: "撤回" }) !== null, status).toBe(status === "discarded");
      // 10-28：都有放大图标（对话框只读，返修 fix1 ~~「看交接单」~~）；已舍弃的整张收成一行。
      expect(within(card()).getByRole("button", { name: "放大看交接单" })).toBeInTheDocument();
      expect(card().querySelector("[data-handoff-collapsed]") !== null).toBe(status === "discarded");
      view.unmount();
    }
    await openCard({ lists: [[{ ...HANDOFF, lastError: { message: "正文模型那一档停用了，这一段没写。" } }]] });
    expect(card().querySelector("[data-handoff-last-error]")?.textContent).toBe("上一次没写成：正文模型那一档停用了，这一段没写。");
  });

  it("谁批的（三个模式，作者 10-26；10-27 改成只写模式名）：作者批的「你批准的」、连贯修改「连贯修改」、全自动模式「全自动模式」；还没批的不写", async () => {
    for (const [approvedBy, line] of [
      ["author", "你批准的"],
      ["continuous", "连贯修改"],
      ["auto", "全自动模式"],
    ] as const) {
      const { view } = await openCard({ lists: [[{ ...HANDOFF, status: "written", proposalItemId: "item-9", approvedBy }]] });
      const said = card().querySelector(`[data-handoff-approved-by="${approvedBy}"]`);
      expect(said?.textContent, approvedBy).toBe(line);
      // 写在抬头那一行（状态、第几版后面），不另起一块。
      expect(said?.parentElement?.contains(card().querySelector("[data-handoff-version-line]"))).toBe(true);
      view.unmount();
    }
    await openCard();
    expect(card().querySelector("[data-handoff-approved-by]")).toBeNull();
  });

  it("交接单读不到（形状认不出）：说一句，不画一张空卡", async () => {
    stubBackend({ lists: [[{ ...HANDOFF, status: "maybe" as never }]] });
    renderThread();
    await waitFor(() => expect(document.querySelector("[data-handoff-unreadable]")).not.toBeNull());
    expect(document.querySelector("[data-handoff-card]")).toBeNull();
  });

  it("列表里没有这一张（be HANDOFFHIDE：沾了单删的那一轮，后端整张藏起来）：那一格写作者 11-19 定的那一句（~~这张交接单已经不在了。~~），同一个灰、同一个字号；不画卡、没有开始撰写 / 修改 / 舍弃", async () => {
    // 列表里还有别的交接单、就是没有这一张（`h1`）：认的是 id，不是列表空不空。
    stubBackend({ lists: [[{ ...HANDOFF, id: "h2" }]] });
    renderThread();
    await waitFor(() => expect(document.querySelector("[data-handoff-hidden]")).not.toBeNull());
    const line = document.querySelector("[data-handoff-hidden]") as HTMLElement;
    expect(line.textContent).toBe("这张交接单已隐藏：相关的一轮已删除，撤回删除后会恢复。");
    // 样式照旧：同改之前那一格（也同「正在读交接单…」）一样的类。
    expect(line.className).toBe("mt-2 text-[12px] leading-5 text-(color:--c-a0958a)");
    expect(line.closest("[data-handoff-slot]")).not.toBeNull();
    expect(document.querySelector("[data-handoff-card]")).toBeNull();
    for (const name of ["开始撰写", "修改", "舍弃", "撤回"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(document.body.textContent).not.toContain("已经不在了");
  });

  it("在这里单删的是批准那一轮（这一轮里没有写交接单的调用，「最新那一次写在哪」不变）：删成了也重读一遍交接单列表，起草那一轮下面当场换成「已隐藏」那一句", async () => {
    // 第 2 轮：作者批准（那一轮里只有一句话，没有 `draft_handoff`）。
    const approved = { id: "r2", userMessage: approveHandoffText(2), contextText: "", segments: [{ kind: "text", text: "写好了。" }], assistantText: "写好了。" };
    const calls = stubBackend({ rounds: [draftRound("r1", 1), approved], listAfterDelete: [] });
    renderThread();
    await waitFor(() => expect(document.querySelector("[data-handoff-card]")).not.toBeNull());
    const roundTwo = document.querySelectorAll("article[data-round-index]")[1] as HTMLElement;
    fireEvent.click(within(roundTwo).getByRole("button", { name: "删除这一轮" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(document.querySelector("[data-handoff-hidden]")?.textContent).toBe("这张交接单已隐藏：相关的一轮已删除，撤回删除后会恢复。"));
    expect(document.querySelector("[data-handoff-card]")).toBeNull();
    // 重读是删成了以后发的：DELETE 之后还有一次 `GET …/handoffs`。
    const deletedAt = calls.findIndex((call) => call.method === "DELETE");
    expect(deletedAt).toBeGreaterThanOrEqual(0);
    expect(calls.slice(deletedAt + 1).some((call) => call.method === "GET" && call.url.endsWith("/handoffs"))).toBe(true);
  });
});

describe("开始撰写、舍弃（~~批准、不要了~~，返修 fix2 改字）", () => {
  it("「开始撰写」发一轮：作者那句是「批准交接单（第 2 版），开始写」，`forwardedProps.approveHandoff` 恰好是 `{id, version}`（照现在那一版的版本号）", async () => {
    const { calls } = await openCard();
    await act(async () => {
      fireEvent.click(within(card()).getByRole("button", { name: "开始撰写" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(calls.some((call) => call.url.includes("/agent/chat") && call.body !== undefined)).toBe(true));
    const chat = calls.filter((call) => call.url.includes("/agent/chat") && call.body !== undefined);
    expect(chat).toHaveLength(1);
    const forwarded = (chat[0].body as { forwardedProps: Record<string, unknown> }).forwardedProps;
    expect(forwarded.approveHandoff).toEqual({ id: "h1", version: 2 });
    expect(JSON.stringify(chat[0].body)).toContain(approveHandoffText(2));
    expect(await screen.findByText("批准交接单（第 2 版），开始写")).toBeInTheDocument();
  });

  /*
    EXP-BATCH3 单 13 · U6：失败的「开始撰写」那一轮点「重试」，~~只重发那句话（`send(round.question)`）——当普通聊天发、花一轮钱什么也不写~~，照原来那一次原样发：
    同一个 `approveHandoff`。这里造的是请求一上来就没回成（后端没收下这一轮，交接单还待批准）；对话模型那一步才出错的那一种（正文已经写完）在 e2e。
  */
  it("失败的「开始撰写」（请求一上来就没回成）：「重试」照原来那一次发——同一句、同一个 `approveHandoff`", async () => {
    const leak = absorbRunRejection(`HTTP 500: ${JSON.stringify({ detail: "后端那一下出错了" })}`);
    try {
      await approveThenRetry();
      await waitFor(() => expect(leak.absorbed).toHaveLength(1));
    } finally {
      leak.restore();
    }
  });

  async function approveThenRetry() {
    const { calls } = await openCard({ chat: (n) => (n === 1 ? json(500, { detail: "后端那一下出错了" }) : undefined) });
    await act(async () => {
      fireEvent.click(within(card()).getByRole("button", { name: "开始撰写" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const retry = await screen.findByRole("button", { name: "重试" });
    await act(async () => {
      fireEvent.click(retry);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(calls.filter((call) => call.url.includes("/agent/chat") && call.body !== undefined)).toHaveLength(2));
    const chat = calls.filter((call) => call.url.includes("/agent/chat") && call.body !== undefined);
    for (const one of chat) {
      expect((one.body as { forwardedProps: Record<string, unknown> }).forwardedProps.approveHandoff).toEqual({ id: "h1", version: 2 });
      expect(JSON.stringify(one.body)).toContain(approveHandoffText(2));
    }
  }

  it("普通的一轮不带 `approveHandoff`", async () => {
    const { calls } = await openCard();
    fireEvent.change(screen.getByLabelText("对这一章说点什么"), { target: { value: "再想想" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "发送" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(calls.some((call) => call.url.includes("/agent/chat") && call.body !== undefined)).toBe(true));
    const chat = calls.find((call) => call.url.includes("/agent/chat") && call.body !== undefined);
    expect("approveHandoff" in (chat?.body as { forwardedProps: Record<string, unknown> }).forwardedProps).toBe(false);
  });

  it("只读锁定（三个模式里的那一档，~~全局锁定开着~~）：「开始撰写」点不了，写明为什么、换到哪一档；不发请求", async () => {
    const { calls } = await openCard({}, { globalLock: true });
    const approve = within(card()).getByRole("button", { name: "开始撰写" });
    expect(approve).toBeDisabled();
    expect(card().querySelector("[data-handoff-approve-blocked]")?.textContent).toBe(APPROVE_BLOCKED_BY_GLOBAL_LOCK);
    expect(APPROVE_BLOCKED_BY_GLOBAL_LOCK).toBe("只读锁定中，AI 不能写正文。换到「允许修改」再开始撰写。");
    fireEvent.click(approve);
    expect(calls.filter((call) => call.url.includes("/agent/chat") && call.body !== undefined)).toEqual([]);
  });

  it("「舍弃」：`POST …/discard`，再读一遍，卡变成「已舍弃」、按钮收起", async () => {
    const { calls } = await openCard({ lists: [[HANDOFF], [{ ...HANDOFF, status: "discarded" }]] });
    await act(async () => {
      fireEvent.click(within(card()).getByRole("button", { name: "舍弃" }));
    });
    await waitFor(() => expect(card().getAttribute("data-handoff-status")).toBe("discarded"));
    expect(writes(calls).map((call) => [call.method, call.url])).toEqual([["POST", `/api/agent/threads/${encodeURIComponent(THREAD)}/handoffs/h1/discard`]]);
    expect(within(card()).queryByRole("button", { name: "开始撰写" })).toBeNull();
  });
});

describe("撤回（作者 10-28「交接单放弃后，应该支持撤回（撤回放弃）」；单子 order-handoff-undo-discard B 段）", () => {
  const restoreUrl = `/api/agent/threads/${encodeURIComponent(THREAD)}/handoffs/h1/restore`;

  it("已舍弃那一行点「撤回」：`POST …/restore`（只发这一下），卡换成回来的那一份——待批准、版本号同前、开始撰写 / 修改 / 舍弃；只读锁定时照样能撤回", async () => {
    const { calls } = await openCard({ lists: [[{ ...HANDOFF, status: "discarded" }]] }, { globalLock: true });
    expect(card().getAttribute("data-handoff-status")).toBe("discarded");
    await act(async () => {
      fireEvent.click(within(card()).getByRole("button", { name: "撤回" }));
    });
    await waitFor(() => expect(card().getAttribute("data-handoff-status")).toBe("pending"));
    expect(writes(calls).map((call) => [call.method, call.url])).toEqual([["POST", restoreUrl]]);
    expect(card().getAttribute("data-handoff-version")).toBe("2");
    expect(card().querySelector("[data-handoff-collapsed]")).toBeNull();
    expect(within(card()).getByText("待批准", { selector: "[data-handoff-status-label]" })).toBeInTheDocument();
    for (const name of ["开始撰写", "修改", "舍弃"]) expect(within(card()).getByRole("button", { name }), name).toBeInTheDocument();
    expect(within(card()).queryByRole("button", { name: "撤回" })).toBeNull();
  });

  it("舍弃时写好了还没放进提议列表的正文（后端照留）：已舍弃时不画那一块，撤回以后跟着回来、「加入提议列表」能点", async () => {
    const kept = { ...HANDOFF, unrecordedProse: "写好的一段。", lastError: { message: "那一处锁着（『青绫纸』）。" } };
    await openCard({ lists: [[{ ...kept, status: "discarded" }]], restore: () => json(200, kept) });
    fireEvent.click(card());
    try {
      expect(card().hasAttribute("data-expanded")).toBe(true);
      expect(card().querySelector("[data-handoff-unrecorded]")).toBeNull();
      await act(async () => {
        fireEvent.click(within(card()).getByRole("button", { name: "撤回" }));
      });
      await waitFor(() => expect(card().getAttribute("data-handoff-status")).toBe("pending"));
      expect(card().querySelector("[data-handoff-unrecorded-reason]")?.textContent).toBe("那一处锁着（『青绫纸』）。");
      expect(within(card()).getByRole("button", { name: "加入提议列表" })).toBeEnabled();
    } finally {
      // 展开了哪几张这一次打开里记着（`EXPANDED`，模块级）：过没过都收回去，后面几条的 h1 从收起开始——这一条中途红了不连累后面几条（刀 K1 / K2 时
      // 「撤不回（连不上）」「改一格、存」跟着红过，4a77380）。
      const fold = within(card()).queryByRole("button", { name: "收起 ▴" });
      if (fold !== null) fireEvent.click(fold);
    }
  });

  it("在框里点「撤回」：框不关，底栏换成开始撰写 / 修改 / 舍弃；接着在框里「开始撰写」发的是这一张、这一版", async () => {
    const { calls } = await openCard({ lists: [[{ ...HANDOFF, status: "discarded" }]] });
    fireEvent.click(within(card()).getByRole("button", { name: "放大看交接单" }));
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "撤回" }));
    });
    await waitFor(() => expect(dialog().getAttribute("data-handoff-status")).toBe("pending"));
    expect([...dialog().querySelectorAll("[data-handoff-dialog-actions] button")].map((button) => button.textContent)).toEqual(["开始撰写", "修改", "舍弃"]);
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "开始撰写" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(calls.some((call) => call.url.includes("/agent/chat") && call.body !== undefined)).toBe(true));
    const chat = calls.filter((call) => call.url.includes("/agent/chat") && call.body !== undefined);
    expect((chat[0].body as { forwardedProps: Record<string, unknown> }).forwardedProps.approveHandoff).toEqual({ id: "h1", version: 2 });
  });

  it("撤不回（409：别处已经撤回了）：卡换成 409 带的现在那一份（待批准），那一句写在卡上", async () => {
    const detail = "这张交接单待批准，不是放弃了的，没有可撤回的";
    await openCard({
      lists: [[{ ...HANDOFF, status: "discarded" }]],
      restore: () => json(409, { error: "handoff_conflict", detail, current: HANDOFF }),
    });
    await act(async () => {
      fireEvent.click(within(card()).getByRole("button", { name: "撤回" }));
    });
    await waitFor(() => expect(card().getAttribute("data-handoff-status")).toBe("pending"));
    expect(card().querySelector("[data-handoff-note]")?.textContent).toBe(detail);
  });

  it("撤不回（连不上）：卡照旧是已舍弃那一行，那一句写在那一行下面", async () => {
    await openCard({ lists: [[{ ...HANDOFF, status: "discarded" }]], restore: () => Promise.reject(new TypeError("fetch failed")) as never });
    await act(async () => {
      fireEvent.click(within(card()).getByRole("button", { name: "撤回" }));
    });
    await waitFor(() => expect(card().querySelector("[data-handoff-note]")?.textContent).toBe("连不上后端，没撤回。"));
    expect(card().getAttribute("data-handoff-status")).toBe("discarded");
    expect(card().querySelector("[data-handoff-collapsed]")).not.toBeNull();
  });
});

describe("作者在对话框里直接改（10-28 起原位改，单子 order-fe-handoff-redesign）", () => {
  // 卡上「修改」直接开对话框、进改的样子（返修 fix1；~~改~~，返修 fix2 改字）。
  const edit = async (field: string, value: string) => {
    fireEvent.click(within(card()).getByRole("button", { name: "修改" }));
    fireEvent.change(within(dialog()).getByLabelText(field), { target: { value } });
  };

  it("改一格、存：`PATCH` 带照着改的那一版的版本号、整份交接单（没改的格子原样）；成了换成回来的那一版", async () => {
    const saved = { ...HANDOFF, version: 3, handoff: { ...SHEET, goal: "沈砚先闻到纸上的樟脑味" } };
    const { calls } = await openCard({ patch: () => json(200, saved) });
    await edit("要完成什么", "沈砚先闻到纸上的樟脑味");
    // 改着的时候底栏是「保存」「取消」：「开始撰写」不在（交出去的会是没改的那一版）。
    expect(within(dialog()).queryByRole("button", { name: "开始撰写" })).toBeNull();
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "保存" }));
    });
    await waitFor(() => expect(card().getAttribute("data-handoff-version")).toBe("3"));
    const patches = writes(calls);
    expect(patches.map((call) => [call.method, call.url])).toEqual([["PATCH", `/api/agent/threads/${encodeURIComponent(THREAD)}/handoffs/h1`]]);
    expect(patches[0].body).toEqual({ version: 2, handoff: { ...SHEET, goal: "沈砚先闻到纸上的樟脑味" } });
    // 框收起来、回到显示；卡上的摘要跟着变。
    expect(dialog().querySelector("textarea, input")).toBeNull();
    expect(dialog().querySelector('[data-handoff-row="goal"] dd')?.textContent).toBe("沈砚先闻到纸上的樟脑味");
    expect(card().querySelector("[data-handoff-goal]")?.textContent).toBe("沈砚先闻到纸上的樟脑味");
  });

  it("一行一条的格子、出场的人、字数：拆成数组 / 数字交回去", async () => {
    const { calls } = await openCard();
    await edit("出场的人（用顿号隔开）", "沈砚、伍长");
    fireEvent.change(within(dialog()).getByLabelText("字数（大约多少字）"), { target: { value: "500" } });
    fireEvent.change(within(dialog()).getByLabelText("要保持一致的细节（一行一条）"), { target: { value: "信封是青绫纸\n\n伍长提着灯笼" } });
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "保存" }));
    });
    await waitFor(() => expect(writes(calls)).toHaveLength(1));
    const sent = (writes(calls)[0].body as { handoff: typeof SHEET }).handoff;
    expect(sent.characters).toEqual(["沈砚", "伍长"]);
    expect(sent.length).toBe(500);
    expect(sent.notes).toEqual({ ...SHEET.notes, details: ["信封是青绫纸", "伍长提着灯笼"] });
  });

  it("409（AI 刚改过）：写清楚是照第几版改的、现在是第几版；现在那一版和框里不一样的那几格框下面写出来；作者改的留在框里没丢；「照我改的存」存到现在那一版上", async () => {
    const current = { ...HANDOFF, version: 3, editedBy: "ai" as const, handoff: { ...SHEET, viewpoint: "伍长" } };
    let patched = 0;
    const { calls } = await openCard({
      patch: () =>
        ++patched === 1
          ? json(409, { error: "handoff_conflict", detail: "这张交接单现在是第 3 版，改的是第 2 版：先看一眼现在这一份", current })
          : json(200, { ...current, version: 4, editedBy: "author" }),
    });
    await edit("要完成什么", "作者自己的写法");
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "保存" }));
    });
    await waitFor(() => expect(dialog().querySelector("[data-handoff-conflict]")).not.toBeNull());
    expect(dialog().querySelector("[data-handoff-conflict]")?.textContent).toContain("你是照第 2 版改的，可它刚被改成了第 3 版");
    // 现在那一版摆出来了（AI 把视点改成了伍长）：框占着原来那一格，框下面一行；框里作者改的还在。
    expect(dialog().querySelector('[data-handoff-row="viewpoint"] [data-handoff-current]')?.textContent).toBe("现在那一版：伍长");
    expect((within(dialog()).getByLabelText("视点") as HTMLInputElement).value).toBe("沈砚");
    expect((within(dialog()).getByLabelText("要完成什么") as HTMLTextAreaElement).value).toBe("作者自己的写法");
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "照我改的存（存成第 4 版）" }));
    });
    await waitFor(() => expect(card().getAttribute("data-handoff-version")).toBe("4"));
    expect(writes(calls).map((call) => (call.body as { version: number }).version)).toEqual([2, 3]);
    expect((writes(calls)[1].body as { handoff: typeof SHEET }).handoff.goal).toBe("作者自己的写法");
  });

  it("后端不收（笔记空了）：那一句原样，框留着", async () => {
    await openCard({ patch: () => json(422, { error: "invalid_handoff", detail: "交接笔记的思路和细节都得写。" }) });
    await edit("思路", "");
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "保存" }));
    });
    expect(await within(dialog()).findByText("交接笔记的思路和细节都得写。")).toBeInTheDocument();
    expect(within(dialog()).getByLabelText("思路")).toBeInTheDocument();
  });

  it("在框里点「开始撰写」：发的就是卡上那一颗发的那一轮（`approveHandoff` 恰好是 `{id, version}`），框关上", async () => {
    const { calls } = await openCard();
    fireEvent.click(within(card()).getByRole("button", { name: "放大看交接单" }));
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "开始撰写" }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(calls.some((call) => call.url.includes("/agent/chat") && call.body !== undefined)).toBe(true));
    const chat = calls.filter((call) => call.url.includes("/agent/chat") && call.body !== undefined);
    expect(chat).toHaveLength(1);
    expect((chat[0].body as { forwardedProps: Record<string, unknown> }).forwardedProps.approveHandoff).toEqual({ id: "h1", version: 2 });
    expect(JSON.stringify(chat[0].body)).toContain(approveHandoffText(2));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
