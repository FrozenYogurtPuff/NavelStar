import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CollabRound, type RoundLookups } from "./CollabRound";
import type { Round, ToolTrace } from "./rounds";
import type { LiveWriter, RoundLive, RoundWriter } from "./roundUsage";

/*
  一轮里交出去写正文那几处（正文模型第 2 步，单子 order-fe-writer-model 第 2–4 条；调研 `docs/调研-正文模型与交接-20261026.md` 第三节）：

  - 气泡底下：这一轮的 `writer` 不为 `null` 时分两份写（对话 / 正文）；**`null` 时一个字都不变**。
  - 进行中那一行：`writer.writing` 真 / 假 / `null` 三种，正文那一份和对话那一份分开。
  - 「过程」里「交给正文模型写」那一步：成功、出错各一条。

  回包形状照 be 单子「接口形状」那一节和同日「10-26 改」（多一格 `usesChatModel`、交接笔记 `notes`）。真回包里有没有这几格，由 e2e 那一条走真后端问（夹具不许比
  真回包多一格）。
*/

/**
 * **改之前的样子**：这一单动手之前，在 `d14f2b3` 上照下面 `ROUND` / `LIVE` 那两份把这一轮画出来，原样抄下的整张卡的字和底下那一行的 HTML（一次性探针，没提交）。
 * 「`writer` 为 `null` 时一个字都不变」比的就是它们，不是改完以后的代码自己画出来的另一份。
 */
const BEFORE = {
  doneText: "第 2 轮选的 model-a · 实际 served-x问答↑ 12.3k·↓ 80·缓存 读 10.0k·4.2 s·27 tok/s",
  doneUsage:
    '<p data-round-usage="" class="mt-2 flex flex-wrap gap-x-1.5 text-[11px] leading-4 text-(color:--c-b3a89c) tabular-nums"><span class="flex gap-x-1.5"><span data-usage-cell="input" title="输入 12345 token">↑ 12.3k</span></span><span class="flex gap-x-1.5"><span aria-hidden="true">·</span><span data-usage-cell="output" title="输出 80 token">↓ 80</span></span><span class="flex gap-x-1.5"><span aria-hidden="true">·</span><span data-usage-cell="cache" title="缓存读到 10000 token">缓存 读 10.0k</span></span><span class="flex gap-x-1.5"><span aria-hidden="true">·</span><span data-usage-cell="elapsed" title="这一轮从发出到结束 4.2 s，首字 1.2 s">4.2 s</span></span><span class="flex gap-x-1.5"><span aria-hidden="true">·</span><span data-usage-cell="tps" title="输出 token ÷ 从首字到结束的时间">27 tok/s</span></span></p>',
  liveText: "第 2 轮model-a问答正在读作品…↑ 1.1M·↓ 约 1.1k·缓存 读 1.1M·1 min 40 s·约 28 tok/s",
  liveUsage:
    '<p data-round-usage="" data-round-usage-live="" class="mt-2 flex flex-wrap gap-x-1.5 text-[11px] leading-4 text-(color:--c-b3a89c) tabular-nums"><span class="flex gap-x-1.5"><span data-usage-cell="input" title="输入 1100000 token">↑ 1.1M</span></span><span class="flex gap-x-1.5"><span aria-hidden="true">·</span><span data-usage-cell="output" title="输出约 1100 token（这一步还没结束，按收到的字估的）">↓ 约 1.1k</span></span><span class="flex gap-x-1.5"><span aria-hidden="true">·</span><span data-usage-cell="cache" title="缓存读到 1100000 token">缓存 读 1.1M</span></span><span class="flex gap-x-1.5"><span aria-hidden="true">·</span><span data-usage-cell="elapsed" title="这一轮从发出到结束 1 min 40 s，首字 1 min 0 s">1 min 40 s</span></span><span class="flex gap-x-1.5"><span aria-hidden="true">·</span><span data-usage-cell="tps" title="输出 token（约）÷ 从首字到现在的时间">约 28 tok/s</span></span></p>',
};

const NO_LOOKUPS: RoundLookups = {
  lookupChapterName: () => null,
  lookupTimePointTitle: () => null,
  lookupCardLabel: () => null,
  lookupBeatTitle: () => null,
  lookupPlanNodeDescendantCount: () => null,
};

const USAGE = { requests: 2, inputTokens: 12_345, outputTokens: 80, cacheReadTokens: 10_000, cacheWriteTokens: null, elapsedMs: 4_200, firstTokenMs: 1_200, tps: 26.7 };
const MODEL = { profileName: null, model: "model-a", reasoningEffort: null, sentEfforts: [], responded: [{ name: "served-x", requests: 2 }] };
const LIVE: RoundLive = {
  seq: 1,
  usage: {
    requests: 1, inputTokens: 1_100_000, outputTokens: 1_100, cacheReadTokens: 1_100_000, cacheWriteTokens: null,
    elapsedMs: 100_000, firstTokenMs: 60_000, tps: null, outputEstimated: true,
  },
  model: { profileName: null, model: "model-a", reasoningEffort: null, sentEfforts: [], responded: [] },
  writer: null,
};

const WRITER: RoundWriter = {
  profileName: "写字那一家", model: "prose-pro", reasoningEffort: "high", usesChatModel: false, calls: 1,
  inputTokens: 14_200, outputTokens: 3_100, cacheReadTokens: 9_000, cacheWriteTokens: null, elapsedMs: 22_000,
};

const LIVE_WRITER: LiveWriter = { profileName: "写字那一家", model: "prose-pro", usesChatModel: false, writing: true, chars: 640, outputTokens: 512, outputEstimated: true };

/** 同探针那一份：问一句、答一句，没有清单、没有时间。 */
function round(over: Partial<Round> = {}): Round {
  return {
    id: "r1", question: "问", contextText: null, segments: [{ kind: "text", text: "答" }], tools: [], answer: "答",
    answerUnavailable: false, running: false, createdAt: null, focus: null, source: "stored", ...over,
  };
}

const renderRound = (value: Round, lookups: RoundLookups = NO_LOOKUPS) =>
  render(<CollabRound round={value} ordinal={2} nowTimeId={null} lookups={lookups} />);

const cellsOf = (root: Element | null) => [...(root?.querySelectorAll("[data-usage-cell]") ?? [])].map((one) => one.textContent);

describe("气泡底下：这一轮用了两个模型、各用了多少", () => {
  it("`writer` 为 `null`、老后端没这一格：和改之前一模一样（整张卡的字、底下那一行的 HTML 逐字相同），没有分两份的那一块", () => {
    for (const value of [round({ usage: USAGE, model: MODEL, writer: null }), round({ usage: USAGE, model: MODEL })]) {
      const { container, unmount } = renderRound(value);
      expect(container.textContent).toBe(BEFORE.doneText);
      expect(container.querySelector("[data-round-usage]")?.outerHTML).toBe(BEFORE.doneUsage);
      expect(container.querySelector("[data-round-usage-split]")).toBeNull();
      expect(container.querySelector("[data-round-writer-usage]")).toBeNull();
      unmount();
    }
  });

  it("交出去写过（选了正文模型）：两行——「对话 · ↑ ↓ 缓存 耗时 TPS」「正文 · prose-pro · ↑ ↓ 缓存 耗时」；对话那一行的数照旧只是对话模型的，不加正文那一份", () => {
    const { container } = renderRound(round({ usage: USAGE, model: MODEL, writer: WRITER }));
    const split = container.querySelector("[data-round-usage-split]");
    expect(split).not.toBeNull();
    const chat = split?.querySelector("[data-round-usage]") ?? null;
    const prose = split?.querySelector("[data-round-writer-usage]") ?? null;
    expect(chat?.querySelector("[data-usage-who]")?.textContent).toBe("对话");
    expect(cellsOf(chat)).toEqual(["↑ 12.3k", "↓ 80", "缓存 读 10.0k", "4.2 s", "27 tok/s"]);
    expect(prose?.querySelector("[data-usage-who]")?.textContent).toBe("正文 · prose-pro");
    expect(prose?.querySelector("[data-usage-who]")?.getAttribute("title")).toBe("正文交给正文模型写（写字那一家 · prose-pro）");
    expect(cellsOf(prose)).toEqual(["↑ 14.2k", "↓ 3.1k", "缓存 读 9.0k", "22 s"]);
    // 抬头那一格照旧是对话模型（正文模型写在底下那一行）。
    expect(container.querySelector("[data-round-model]")?.textContent).toBe("选的 model-a · 实际 served-x");
    // 原来那一行的记号只在对话那一行上：照它读 ↑ ↓ 的地方（`round-usage.spec.ts`）读不到正文那一份。
    expect(container.querySelectorAll("[data-round-usage]")).toHaveLength(1);
  });

  it("没选正文模型（交给这一轮的对话模型写，`usesChatModel`）：照样分两份写，正文那一行写「正文（用对话模型）」；交了两次写「交了 2 次」", () => {
    const { container } = renderRound(round({ usage: USAGE, model: MODEL, writer: { ...WRITER, usesChatModel: true, model: "model-a", calls: 2 } }));
    const prose = container.querySelector("[data-round-writer-usage]");
    expect(prose?.querySelector("[data-usage-who]")?.textContent).toBe("正文（用对话模型）");
    expect(cellsOf(prose)).toEqual(["↑ 14.2k", "↓ 3.1k", "缓存 读 9.0k", "22 s", "交了 2 次"]);
    expect(container.querySelector("[data-round-usage] [data-usage-who]")?.textContent).toBe("对话");
  });
});

describe("进行中那一行：正文模型在写", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const live = (writer: LiveWriter | null) => renderRound(round({ running: true, live: { ...LIVE, writer } }));

  it("`writer` 为 `null`：和改之前一模一样", () => {
    const { container } = live(null);
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(container.textContent).toBe(BEFORE.liveText);
    expect(container.querySelector("[data-round-usage]")?.outerHTML).toBe(BEFORE.liveUsage);
    expect(container.querySelector("[data-round-writer-live]")).toBeNull();
  });

  it("`writing` 为真：另起一行「正文 · prose-pro · 在写 · 已写 640 字 · ↓ 约 512」；对话那一行的 ↑ ↓ 一格不变（不混进去）", () => {
    const { container } = live(LIVE_WRITER);
    const prose = container.querySelector('[data-round-writer-live="writing"]');
    expect(prose?.querySelector("[data-usage-who]")?.textContent).toBe("正文 · prose-pro");
    expect(cellsOf(prose)).toEqual(["在写 · 已写 640 字", "↓ 约 512"]);
    const chat = container.querySelector("[data-round-usage-live]");
    expect(chat?.querySelector("[data-usage-who]")?.textContent).toBe("对话");
    expect(cellsOf(chat)).toEqual(["↑ 1.1M", "↓ 约 1.1k", "缓存 读 1.1M", "1 min 40 s", "约 28 tok/s"]);
    // 正文那一行不带对话那一行的记号：照 `data-round-usage-live` 读 ↓ 的地方只读得到一个。
    expect(container.querySelectorAll("[data-round-usage-live] [data-usage-cell='output']")).toHaveLength(1);
  });

  it("`writing` 为假（这一轮写过、这一刻没在写）：那一行还在，写「写完 · N 字」；没选正文模型写「正文（用对话模型）」", () => {
    const { container } = live({ ...LIVE_WRITER, writing: false, chars: 3_050, outputTokens: 3_100, outputEstimated: false, usesChatModel: true });
    const prose = container.querySelector('[data-round-writer-live="done"]');
    expect(prose?.querySelector("[data-usage-who]")?.textContent).toBe("正文（用对话模型）");
    expect(cellsOf(prose)).toEqual(["写完 · 3050 字", "↓ 3.1k"]);
    expect(container.querySelector('[data-round-writer-live="writing"]')).toBeNull();
  });
});

/** 「过程」里那一步。参数是交接单 + 交接笔记（be 单子第 2 节、「10-26 改」第 3 条），回包是提议改正文原样的回包加 `prose` / `writer` / `package`。 */
describe("「过程」里「交给正文模型写」那一步", () => {
  const LOOKUPS: RoundLookups = { ...NO_LOOKUPS, lookupChapterName: (id) => (id === "c3" ? "第三章 · 雨夜" : id === "c1" ? "第一章 · 入司" : null) };
  const ARGS = {
    chapter_id: "c3",
    action: "insert_after",
    after_paragraph: 5,
    head: "雨停了，沈砚推门出去",
    goal: "沈砚在门外撞见青绫，两人对一句暗语，收在他没回头",
    viewpoint: "沈砚",
    characters: ["沈砚", "青绫"],
    length: 3000,
    avoid: ["不写名册的事", "不让青绫开口说出身份"],
    refs: [{ chapter_id: "c1", paragraph_start: 2, paragraph_end: 5 }],
    rationale: "作者要接着写",
    notes: {
      approach: "先写雨后的巷子，再让两人错身，暗语放在错身那一下",
      details: ["沈砚此刻左手有伤", "青绫叫他「沈大人」"],
      open_questions: ["暗语是哪一句前文没定"],
    },
  };
  const PROSE = "雨停了。\n巷子里的水还没退。";
  const ANSWER = {
    message: "已记入清单第 4 条。提醒：这一段写到了此刻还没登场的人",
    item: { id: "item-4" },
    prose: PROSE,
    writer: { profileName: "写字那一家", model: "prose-pro", usesChatModel: false },
    package: [
      { label: "给正文模型的说明", chars: 1000 },
      { label: "写法要点", chars: 2642 },
      { label: "交接单", chars: 900 },
    ],
  };

  function handoffTool(result: unknown, extra: Partial<ToolTrace> = {}): ToolTrace {
    return {
      id: "t-prose", name: "write_prose", args: JSON.stringify(ARGS), result: JSON.stringify(result, null, 2),
      proposedItemId: null, proposedKind: null, proposedItem: null, missed: false, ...extra,
    };
  }

  function openStep(trace: ToolTrace) {
    renderRound(round({ segments: [{ kind: "tool", tool: trace }, { kind: "text", text: "写好了" }], tools: [trace] }), LOOKUPS);
    fireEvent.click(screen.getByRole("tab", { name: /^过程 · / }));
    const head = document.querySelector("[data-step-handoff]") as HTMLElement;
    const step = head.closest("li") as HTMLElement;
    return { head, step, description: step.querySelector("[data-step-description]")?.textContent ?? null };
  }

  it("写成了：抬头「交给正文模型写 · 写在哪 · 约多少字 · 记入清单」；底下谁写的、写了多少字、清单第几条、交接包各块多少字，再是交接单那几格和交接笔记", () => {
    const { head, description } = openStep(handoffTool(ANSWER, { proposedItemId: "item-4" }));
    expect(head.getAttribute("data-step-handoff")).toBe("written");
    expect(head.textContent).toBe("交给正文模型写 · 第三章 · 雨夜 · 在第 5 段后插入 · 约 3000 字 · 记入清单");
    expect(description?.split("\n")).toEqual([
      "正文模型：写字那一家 · prose-pro",
      // 字数照字数统计那一把尺（不算空白）；清单第几条取后端那一句的前半，后面的提醒不要。
      "写了 13 字 · 已记入清单第 4 条",
      "交接包：给正文模型的说明 1000 字、写法要点 2642 字、交接单 900 字，共 4542 字",
      "写在哪：第三章 · 雨夜 · 在第 5 段后插入 · 「雨停了，沈砚推门出去」",
      "要完成什么：沈砚在门外撞见青绫，两人对一句暗语，收在他没回头",
      "视点：沈砚",
      "出场的人：沈砚、青绫",
      "字数：约 3000 字",
      "不许写的：不写名册的事；不让青绫开口说出身份",
      "要照应的前文：第一章 · 入司 · 第 3–5 段",
      "思路：先写雨后的巷子，再让两人错身，暗语放在错身那一下",
      "要保持一致的细节：",
      "· 沈砚此刻左手有伤",
      "· 青绫叫他「沈大人」",
      "拿不准的：",
      "· 暗语是哪一句前文没定",
    ]);
  });

  it("没选正文模型（`usesChatModel`）：写明用的是这一轮的对话模型", () => {
    const { description } = openStep(
      handoffTool({ ...ANSWER, writer: { profileName: "桩", model: "chat-big", usesChatModel: true } }, { proposedItemId: "item-4" }),
    );
    expect(description?.split("\n")[0]).toBe("正文模型：没选，用这一轮的对话模型写（桩 · chat-big）");
  });

  it("没写成：抬头多一个「没写成」，底下第一行是后端那句人话原样；交接单、笔记照样列着（作者看得到交出去的是什么）；没有「记入清单」", () => {
    const message = "正文模型“prose-pro”所在的档案“写字那一家”已停用，这一段没写。";
    const { head, description } = openStep(handoffTool({ error: "model_unavailable", message }));
    expect(head.getAttribute("data-step-handoff")).toBe("failed");
    expect(head.textContent).toBe("交给正文模型写 · 第三章 · 雨夜 · 在第 5 段后插入 · 约 3000 字 · 没写成");
    const lines = description?.split("\n") ?? [];
    expect(lines[0]).toBe(`没写成：${message}`);
    expect(lines).toContain("要完成什么：沈砚在门外撞见青绫，两人对一句暗语，收在他没回头");
    expect(lines).toContain("思路：先写雨后的巷子，再让两人错身，暗语放在错身那一下");
    expect(lines.some((line) => line.startsWith("正文模型：") || line.startsWith("交接包："))).toBe(false);
  });

  it("写交接单（`draft_handoff`，作者 10-26 再改）那一步：抬头「写交接单 · 写在哪 · 约多少字」，给了 `handoff_id` 是「改交接单」；底下一行第几版、等你批准，再是交接单那几格（编号不印）", () => {
    const draft = (args: Record<string, unknown>): ToolTrace => ({
      ...handoffTool({ handoff_id: "01JABCDEFGHJKMNPQRSTVWXYZ0", version: 2, status: "pending", message: "交接单已经给作者看，作者批准前不要写正文" }),
      name: "draft_handoff",
      args: JSON.stringify(args),
    });
    const openDraft = (trace: ToolTrace) => {
      renderRound(round({ segments: [{ kind: "tool", tool: trace }, { kind: "text", text: "你看一眼" }], tools: [trace] }), LOOKUPS);
      fireEvent.click(screen.getByRole("tab", { name: /^过程 · / }));
      const step = document.querySelector('li[data-step-kind="tool"]') as HTMLElement;
      return { step, head: step.querySelector("[data-step-head] span[title]") as HTMLElement, description: step.querySelector("[data-step-description]")?.textContent ?? null };
    };
    const first = openDraft(draft(ARGS));
    expect(first.head.textContent).toBe("写交接单 · 第三章 · 雨夜 · 在第 5 段后插入 · 约 3000 字");
    // 不是 `write_prose` 那一步：没有「没写成 / 写好了」那个记号。
    expect(first.step.querySelector("[data-step-handoff]")).toBeNull();
    const lines = first.description?.split("\n") ?? [];
    expect(lines[0]).toBe("交接单第 2 版，等你批准");
    expect(lines).toContain("要完成什么：沈砚在门外撞见青绫，两人对一句暗语，收在他没回头");
    // 说给模型听的那一句不印。
    expect(first.description).not.toContain("作者批准前不要写正文");
    cleanup();
    const again = openDraft(draft({ ...ARGS, handoff_id: "01JABCDEFGHJKMNPQRSTVWXYZ0" }));
    expect(again.head.textContent).toBe("改交接单 · 第三章 · 雨夜 · 在第 5 段后插入 · 约 3000 字");
    expect(again.description).not.toMatch(/01JABC/);
  });

  it("新起一章（`new_chapter`）：写在哪是「新一章「标题」 · 到哪一卷 · 排在哪一章后面」", () => {
    const args = { ...ARGS, action: "new_chapter", chapter_id: undefined, after_paragraph: undefined, head: undefined, volume_id: null, after_id: "c3", title: "拆信" };
    const { head, description } = openStep({ ...handoffTool(ANSWER, { proposedItemId: "item-4" }), args: JSON.stringify(args) });
    expect(head.textContent).toBe("交给正文模型写 · 新一章「拆信」 · 到卷外 · 排在「第三章 · 雨夜」之后 · 约 3000 字 · 记入清单");
    expect(description).toContain("写在哪：新一章「拆信」 · 到卷外 · 排在「第三章 · 雨夜」之后");
  });
});
