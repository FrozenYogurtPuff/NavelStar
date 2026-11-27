import { describe, expect, it, vi } from "vitest";
import {
  adoptedByAi,
  adoptForAi,
  AI_ADOPT_WAIT_MS,
  AI_REPORT_MAX_SENDS,
  CANNOT_ADOPT,
  NEEDS_AUTHOR,
  rejectForAi,
  reportRetryDelay,
  reportUntilHeard,
  waitingAdoptions,
  type AiAdoptHands,
} from "./aiDecisions";
import { NO_TALLY, settleAutoDecisions } from "./autoMode";
import type { AdoptEnd, LiveDeckHandle } from "./cardDecisions";

/**
 * AI 照作者的话采纳之前的提议（作者 2026-10-11）——前端那一半里不碰 React 的两件事：从对话消息里认出后端正在等的那一次
 * （`waitingAdoptions`），和替 AI 按下「应用」（`adoptForAi`）。会话那一层（没包的那只手、光标不跳、兜底面板挂上又卸掉）在
 * `variants/ai-decide.test.tsx`；认段只交一次在 `CollabThread.test.tsx`。
 */

const call = (callId: string, args: unknown, result?: unknown) => ({
  type: "tool-call",
  toolCallId: callId,
  toolName: "decide_proposals",
  args,
  argsText: JSON.stringify(args),
  ...(result === undefined ? {} : { result }),
});

describe("waitingAdoptions：后端正在等的那几次、要采纳的那几条", () => {
  it("参数到齐、还没有结果的才算；只要 adopt 的、按给的先后、去重", () => {
    const messages = [
      { role: "user", content: [{ type: "text", text: "可以，就这个" }] },
      {
        role: "assistant",
        content: [
          { type: "text", text: "好。" },
          call("c1", {
            decisions: [
              { item_id: "b", decision: "adopt" },
              { item_id: "x", decision: "reject" },
              { item_id: " a ", decision: "adopt" },
              { item_id: "b", decision: "adopt" },
              { item_id: 7, decision: "adopt" },
            ],
          }),
          // 参数还在流（assistant-ui 只在整串是合法 JSON 时才解析，之前是 `{}`）：不算。
          call("c2", {}),
          // 有了结果的是历史：不算。
          call("c3", { decisions: [{ item_id: "z", decision: "adopt" }] }, { results: [] }),
          // 只拒绝：后端自己做，不交。
          call("c4", { decisions: [{ item_id: "y", decision: "reject" }] }),
          { type: "tool-call", toolCallId: "c5", toolName: "propose_card", args: { decisions: [{ item_id: "q", decision: "adopt" }] } },
        ],
      },
    ];
    expect(waitingAdoptions(messages)).toEqual([{ callId: "c1", itemIds: ["b", "a"] }]);
  });
});

/** 一只登记上来的入口：`adopt` 按下去就记一笔、照 `end` 回报（`null` = 永远不回）。 */
function handle(itemId: string, over: Partial<LiveDeckHandle> = {}, end: AdoptEnd | null = { ok: true }): LiveDeckHandle & { pressed: number } {
  const made = {
    itemId,
    busy: false,
    working: null,
    adopt: (onEnd?: (end: AdoptEnd) => void) => {
      made.pressed += 1;
      if (end !== null) queueMicrotask(() => onEnd?.(end));
    },
    reject: () => undefined,
    unsaved: false,
    targetLocked: false,
    lockedTitle: null,
    revise: null,
    undo: null,
    adoptTogether: null,
    pressed: 0,
    ...over,
  };
  return made;
}

/** 假时钟：`sleep` 当场把钟拨过去，再让出一拍。 */
function hands(deckOf: AiAdoptHands["deckOf"]): AiAdoptHands & { reports: string[][]; clock: { now: number } } {
  const clock = { now: 0 };
  const reports: string[][] = [];
  return {
    deckOf,
    // 带 code 的（`NEEDS_AUTHOR`）记三格，不带的照旧两格。
    report: (itemId, why, code) => reports.push(code === undefined ? [itemId, why] : [itemId, why, code]),
    sleep: async (ms) => {
      clock.now += ms;
      await Promise.resolve();
    },
    now: () => clock.now,
    reports,
    clock,
  };
}

describe("adoptForAi：替 AI 按下「应用」", () => {
  it("按的是登记表里那一只，带着 onEnd；成了不报", async () => {
    const b = handle("b");
    const h = hands((itemId) => (itemId === "b" ? b : null));
    await adoptForAi(["b"], h);
    expect(b.pressed).toBe(1);
    expect(h.reports).toEqual([]);
  });

  it("没成：把停下那一句报回去", async () => {
    const b = handle("b", {}, { ok: false, why: "这一步没有写进作品、也没有记成已采纳" });
    const h = hands(() => b);
    await adoptForAi(["b"], h);
    expect(h.reports).toEqual([["b", "这一步没有写进作品、也没有记成已采纳"]]);
  });

  it("作者正对这一条落定（working）：不按第二下、也不报", async () => {
    const b = handle("b", { working: "adopt" });
    const h = hands(() => b);
    await adoptForAi(["b"], h);
    expect(b.pressed).toBe(0);
    expect(h.reports).toEqual([]);
  });

  it("面板正忙着别的一条（busy）：等它空出来再按", async () => {
    const b = handle("b", { busy: true });
    const h = hands(() => b);
    const done = adoptForAi(["b"], h);
    await Promise.resolve();
    await Promise.resolve();
    expect(b.pressed).toBe(0);
    b.busy = false;
    await done;
    expect(b.pressed).toBe(1);
  });

  it("卡上没有「应用」：报 CANNOT_ADOPT", async () => {
    const h = hands(() => handle("b", { adopt: null }));
    await adoptForAi(["b"], h);
    expect(h.reports).toEqual([["b", CANNOT_ADOPT]]);
  });

  it("登记表里一直没有它：到时就放手，不按、不报（后端同一刻回「没有执行」）", async () => {
    const h = hands(() => null);
    await adoptForAi(["b"], h);
    expect(h.clock.now).toBeGreaterThanOrEqual(AI_ADOPT_WAIT_MS);
    expect(h.reports).toEqual([]);
  });

  it("按下去之后 onEnd 永远不来（面板卸掉了）：到时就不等了", async () => {
    const b = handle("b", {}, null);
    const h = hands(() => b);
    await adoptForAi(["b"], h);
    expect(b.pressed).toBe(1);
    expect(h.reports).toEqual([]);
  });

  it("几条按次序走：前一条落定了才按下一条", async () => {
    const order: string[] = [];
    let finishA: (end: AdoptEnd) => void = () => undefined;
    const a = handle("a", {
      adopt: (onEnd) => {
        order.push("a-pressed");
        finishA = (end) => onEnd?.(end);
      },
    });
    const b = handle("b", { adopt: (onEnd) => (order.push("b-pressed"), onEnd?.({ ok: true })) });
    // 睡下去就不醒：这一条只看「等落定」那一下，没有轮询可走（醒得了的话，等结局那场竞速会被它抢先）。
    const sleep = vi.fn(() => new Promise<void>(() => undefined));
    const done = adoptForAi(["a", "b"], { deckOf: (id) => (id === "a" ? a : b), report: () => undefined, sleep, now: () => 0 });
    await Promise.resolve();
    expect(order).toEqual(["a-pressed"]);
    finishA({ ok: true });
    await done;
    expect(order).toEqual(["a-pressed", "b-pressed"]);
  });
});

/*
  采纳搬到后端（第 1 批）：名单里的类 `decide_proposals` 在后端工具里就采纳了，不再等这一头；这一头不替它按、也不报，书由工具结果那一头接
  （`adoptedByAi` → 会话的 `landAiAdoptions`）。
*/
describe("名单里的类：AI 的采纳后端在工具里做了", () => {
  it("adoptForAi 不替它按、也不报（按下去就是同一条再采纳一次）", async () => {
    const removed = handle("a", { kind: "chapter.remove" });
    const moved = handle("m", { kind: "chapter.move" });
    // 名单外的例子：合并章（第 6 批；~~挪章~~第 5 批搬到了后端，~~改章名~~第 3 批搬到了后端）。
    const merged = handle("b", { kind: "chapter.merge" });
    const h = hands((itemId) => (itemId === "a" ? removed : itemId === "m" ? moved : itemId === "b" ? merged : null));
    await adoptForAi(["a", "m", "b"], h);
    expect(removed.pressed).toBe(0);
    expect(moved.pressed).toBe(0);
    expect(merged.pressed).toBe(1);
    expect(h.reports).toEqual([]);
  });

  it("放弃照旧：名单只管采纳那一侧", async () => {
    let rejected = 0;
    const removed = handle("a", { kind: "chapter.remove", reject: (onEnd) => (rejected += 1, onEnd?.({ ok: true })) });
    await rejectForAi(["a"], hands(() => removed));
    expect(rejected).toBe(1);
  });

  it("adoptedByAi：有了结果、结果里 outcome 是 adopted 的那几条；没结果的、没采纳成的、别的工具都不算", () => {
    const messages = [
      { role: "user", content: [{ type: "text", text: "可以，删掉吧" }] },
      {
        role: "assistant",
        content: [
          call("c1", { decisions: [{ item_id: "i1", decision: "adopt" }, { item_id: "i2", decision: "adopt" }] }, {
            results: [
              { item_id: "i1", title: "删章", outcome: "adopted", message: "删掉了" },
              { item_id: "i2", title: "删章", outcome: "not_adopted", message: "已经有结论了" },
            ],
          }),
          call("c2", { decisions: [{ item_id: "i3", decision: "adopt" }] }),
          call("c3", { decisions: [{ item_id: "i4", decision: "reject" }] }, { results: [{ item_id: "i4", outcome: "rejected" }] }),
          { ...call("c4", {}, { results: [{ item_id: "i5", outcome: "adopted" }] }), toolName: "propose_chapter" },
          call("c5", { decisions: [] }, { error: "no_decisions", message: "decisions 是空的" }),
        ],
      },
    ];
    expect(adoptedByAi(messages)).toEqual([{ callId: "c1", itemIds: ["i1"] }]);
  });
});

/**
 * 卡上判成「原文已变」、那一颗是「覆盖应用」的（`needsAuthor`，EXP-BATCH2 单 2 · H1 (c)）：替 AI 按的那只手不按，报回去带 `needs_author`——作者在提议之后改过
 * 这一处，要他自己看过点「覆盖应用」。所有类都一样（判成原文已变的计划节点正文、笔记、设定描述……卡上都是「覆盖应用」）；名单里的类交后端（上面那一段）。
 * ~~照样按「仍然应用」~~：作者一句「可以」，他后来改的字就被换掉了，谁都没看见（exp 11-03 审 b0f3444 第 6 节）。
 */
describe("原文已变（卡上「覆盖应用」）：替 AI 按的那只手不按，报 needs_author", () => {
  const NOTE = "第 3 段在提议之后改过。按「覆盖应用」会换掉现在的第 2–3 段，改过的字也会一起换掉。";

  it("decide_proposals 那一路：不按，报卡上那一句、带 needs_author", async () => {
    /*
      名单外的类：合并章（第 6 批）。~~改节拍范围~~第 5 批、~~正文~~第 4 批、~~计划节点正文~~第 3 批都搬到了后端（单子 order-adopt-b5 /
      order-adopt-b4 / order-adopt-b3），原文已变由后端在工具里回 needs_author，这只手对它们不按也不报（上面「名单里的类」那一段）。
    */
    const MERGE_NOTE = "已经变过 · 正文";
    const b = handle("b", { kind: "chapter.merge", needsAuthor: MERGE_NOTE });
    const h = hands(() => b);
    await adoptForAi(["b"], h);
    expect(b.pressed).toBe(0);
    expect(h.reports).toEqual([["b", MERGE_NOTE, NEEDS_AUTHOR]]);
    expect(NEEDS_AUTHOR).toBe("needs_author");
  });

  it("没判成原文已变（needsAuthor 是 null / 没这一格）：照旧按「应用」、成了不报", async () => {
    const b = handle("b", { needsAuthor: null });
    const c = handle("c");
    const h = hands((itemId) => (itemId === "b" ? b : c));
    await adoptForAi(["b", "c"], h);
    expect([b.pressed, c.pressed]).toEqual([1, 1]);
    expect(h.reports).toEqual([]);
  });

  it("放弃照旧（替身放弃一条原文已变的：照按「放弃」）", async () => {
    let rejected = 0;
    const b = handle("b", {
      needsAuthor: NOTE,
      reject: (onEnd) => {
        rejected += 1;
        queueMicrotask(() => onEnd?.({ ok: true }));
      },
    });
    const h = hands(() => b);
    await rejectForAi(["b"], h);
    expect(rejected).toBe(1);
    expect(h.reports).toEqual([]);
  });

  it("全自动替身那一路（settleAutoDecisions，同一只手）：不按，卡还待处理，记成没动", async () => {
    const b = handle("b", { needsAuthor: NOTE });
    const h = hands(() => b);
    const tally = await settleAutoDecisions([{ itemId: "b", decision: "adopt" }], h, () => false);
    expect(b.pressed).toBe(0);
    expect(tally).toEqual({ ...NO_TALLY, other: 1 });
  });
});

/**
 * 报回去那一笔报到后端收下为止（HAND30，CONTROL 11-10 查因单）：前端在参数到齐时就看见那一次调用，后端要等工具开跑才登记「在等」；报在登记之前回
 * `accepted: false`、被丢，后端白等 30 秒（be-cardtime gate-1 的 trace）。~~报一次、回包不看~~。三样任一就停：收下了、调用的结果到了、到了上限。
 */
describe("reportUntilHeard：报到后端收下为止", () => {
  /** 假时钟：`sleep` 只往前拨，不真等；`slept` 记每一拍睡了多久。 */
  const clock = () => {
    let at = 0;
    const slept: number[] = [];
    return {
      sleep: async (ms: number) => {
        slept.push(ms);
        at += ms;
      },
      now: () => at,
      at: () => at,
      slept,
    };
  };

  it("后端还没登记在等（回 false）、这一次调用还在等：隔一拍再报（100、200……），收下了就停", async () => {
    const answers = [false, false, true];
    const send = vi.fn(async () => answers.shift() ?? true);
    const time = clock();
    expect(await reportUntilHeard(send, () => true, time, AI_ADOPT_WAIT_MS)).toBe(true);
    expect(send).toHaveBeenCalledTimes(3);
    expect(time.slept).toEqual([100, 200]);
  });

  it("没送到（null）照样再报", async () => {
    // 头一下没送到（`null`），第二下收下。~~`answers.shift() ?? true`~~：`??` 把 `null` 也换成 `true`，头一下就成了「收下了」。
    const answers: (boolean | null)[] = [null, true];
    const send = vi.fn(async () => (answers.length > 0 ? (answers.shift() as boolean | null) : true));
    expect(await reportUntilHeard(send, () => true, clock(), AI_ADOPT_WAIT_MS)).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("一次就收下：只报一次、不睡", async () => {
    const send = vi.fn(async () => true);
    const time = clock();
    expect(await reportUntilHeard(send, () => true, time, AI_ADOPT_WAIT_MS)).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(time.slept).toEqual([]);
  });

  it("这一次调用的结果已经到了（不在等）：回 false 就不再报", async () => {
    const send = vi.fn(async () => false);
    expect(await reportUntilHeard(send, () => false, clock(), AI_ADOPT_WAIT_MS)).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("睡的那一拍里结果到了：睡醒不再发", async () => {
    const send = vi.fn(async () => false);
    const time = clock();
    // 报完那一下还在等；睡醒那一下结果到了。
    const answers = [true, false];
    expect(await reportUntilHeard(send, () => answers.shift() ?? false, time, AI_ADOPT_WAIT_MS)).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    expect(time.slept).toEqual([100]);
  });

  it("一直不收、一直在等：退避 100 → 200 → 400 → 800 → 每秒，下一拍落在上限后面就停——30 秒里最多报 AI_REPORT_MAX_SENDS 次，不比上限多等", async () => {
    expect([0, 1, 2, 3, 4, 9].map(reportRetryDelay)).toEqual([100, 200, 400, 800, 1000, 1000]);
    // 兜底：报到第 AI_REPORT_MAX_SENDS + 10 下就改口收下——没有上限（刀 k3）时循环也停得下来，红在下面那几句上，不是把进程撑爆。
    const send = vi.fn(async () => send.mock.calls.length > AI_REPORT_MAX_SENDS + 10);
    const time = clock();
    expect(await reportUntilHeard(send, () => true, time, AI_ADOPT_WAIT_MS)).toBe(false);
    expect(send).toHaveBeenCalledTimes(AI_REPORT_MAX_SENDS);
    expect(time.at()).toBeLessThanOrEqual(AI_ADOPT_WAIT_MS);
  });

  it("上限照调用方给的那一刻算（看见那一次调用那一刻 + 30 秒）：已经过了就只报那一下", async () => {
    // 兜底同上一条。
    const send = vi.fn(async () => send.mock.calls.length > AI_REPORT_MAX_SENDS + 10);
    const time = clock();
    expect(await reportUntilHeard(send, () => true, time, 50)).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    expect(time.slept).toEqual([]);
  });
});
