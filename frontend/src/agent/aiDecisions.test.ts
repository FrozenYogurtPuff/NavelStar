import { describe, expect, it, vi } from "vitest";
import {
  adoptedByAi,
  AI_ADOPT_WAIT_MS,
  CANNOT_REJECT,
  NEEDS_AUTHOR,
  rejectForAi,
  type AiAdoptHands,
} from "./aiDecisions";
import { NO_TALLY, settleAutoDecisions } from "./autoMode";
import type { AdoptEnd, LiveDeckHandle } from "./cardDecisions";

/**
 * AI 照作者的话采纳 / 放弃之前的提议（第 6 批收官 order-adopt-b6）：
 * 全部 69 类提议的「采纳」已由后端 `decide_proposals` / `auto-step` 直接落盘，过渡桥（`waitingAdoptions` / `adoptForAi` / `reportUntilHeard`）已删净。
 * 这里守留下的两件事：从工具结果认出后端已采纳的条目供会话接书（`adoptedByAi`），以及全自动替身拍板放弃时替作者按卡上「放弃」（`rejectForAi` / `settleAutoDecisions`）。
 */

const call = (callId: string, args: unknown, result?: unknown) => ({
  type: "tool-call",
  toolCallId: callId,
  toolName: "decide_proposals",
  args,
  argsText: JSON.stringify(args),
  ...(result === undefined ? {} : { result }),
});

/** 一只登记上来的入口：`reject` 按下去就记一笔、照 `end` 回报（`null` = 永远不回）。 */
function handle(itemId: string, over: Partial<LiveDeckHandle> = {}, end: AdoptEnd | null = { ok: true }): LiveDeckHandle & { rejected: number } {
  const made = {
    itemId,
    busy: false,
    working: null,
    adopt: () => undefined,
    reject: (onEnd?: (end: AdoptEnd) => void) => {
      made.rejected += 1;
      if (end !== null) queueMicrotask(() => onEnd?.(end));
    },
    unsaved: false,
    targetLocked: false,
    lockedTitle: null,
    revise: null,
    undo: null,
    adoptTogether: null,
    rejected: 0,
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

describe("rejectForAi：全自动替身按下「放弃」", () => {
  it("按的是登记表里那一只，带着 onEnd；成了不报", async () => {
    const b = handle("b", { kind: "chapter.remove" });
    const h = hands((itemId) => (itemId === "b" ? b : null));
    await rejectForAi(["b"], h);
    expect(b.rejected).toBe(1);
    expect(h.reports).toEqual([]);
  });

  it("没成：把停下那一句报回去", async () => {
    const b = handle("b", {}, { ok: false, why: "放弃没记上" });
    const h = hands(() => b);
    await rejectForAi(["b"], h);
    expect(h.reports).toEqual([["b", "放弃没记上"]]);
  });

  it("作者正对这一条落定（working）：不按第二下、也不报", async () => {
    const b = handle("b", { working: "reject" });
    const h = hands(() => b);
    await rejectForAi(["b"], h);
    expect(b.rejected).toBe(0);
    expect(h.reports).toEqual([]);
  });

  it("面板正忙着别的一条（busy）：等它空出来再按", async () => {
    const b = handle("b", { busy: true });
    const h = hands(() => b);
    const done = rejectForAi(["b"], h);
    await Promise.resolve();
    await Promise.resolve();
    expect(b.rejected).toBe(0);
    b.busy = false;
    await done;
    expect(b.rejected).toBe(1);
  });

  it("卡上没有「放弃」：报 CANNOT_REJECT", async () => {
    const h = hands(() => handle("b", { reject: null }));
    await rejectForAi(["b"], h);
    expect(h.reports).toEqual([["b", CANNOT_REJECT]]);
  });

  it("登记表里一直没有它：到时就放手，不按、不报", async () => {
    const h = hands(() => null);
    await rejectForAi(["b"], h);
    expect(h.clock.now).toBeGreaterThanOrEqual(AI_ADOPT_WAIT_MS);
    expect(h.reports).toEqual([]);
  });

  it("按下去之后 onEnd 永远不来（面板卸掉了）：到时就不等了", async () => {
    const b = handle("b", {}, null);
    const h = hands(() => b);
    await rejectForAi(["b"], h);
    expect(b.rejected).toBe(1);
    expect(h.reports).toEqual([]);
  });

  it("几条按次序走：前一条落定了才按下一条", async () => {
    const order: string[] = [];
    let finishA: (end: AdoptEnd) => void = () => undefined;
    const a = handle("a", {
      reject: (onEnd) => {
        order.push("a-rejected");
        finishA = (end) => onEnd?.(end);
      },
    });
    const b = handle("b", { reject: (onEnd) => (order.push("b-rejected"), onEnd?.({ ok: true })) });
    const sleep = vi.fn(() => new Promise<void>(() => undefined));
    const done = rejectForAi(["a", "b"], { deckOf: (id) => (id === "a" ? a : b), report: () => undefined, sleep, now: () => 0 });
    await Promise.resolve();
    expect(order).toEqual(["a-rejected"]);
    finishA({ ok: true });
    await done;
    expect(order).toEqual(["a-rejected", "b-rejected"]);
  });

  it("原文已变的卡照旧允许替身按「放弃」", async () => {
    const b = handle("b", { needsAuthor: "第 3 段在提议之后改过。" });
    const h = hands(() => b);
    await rejectForAi(["b"], h);
    expect(b.rejected).toBe(1);
    expect(h.reports).toEqual([]);
    expect(NEEDS_AUTHOR).toBe("needs_author");
  });
});

describe("后端采纳结果认读与全自动记账", () => {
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

  it("全自动替身（settleAutoDecisions）：带后端 result 的采纳照 result 记账（adopted / locked / readonly / other），不带 result 的异常 adopt 不碰前端记成没动", async () => {
    const b = handle("b", { needsAuthor: "已变" });
    const h = hands(() => b);
    const tally = await settleAutoDecisions(
      [
        { itemId: "a", decision: "adopt", result: { adopted: true, why: null, code: null } },
        { itemId: "l", decision: "adopt", result: { adopted: false, why: "已锁定", code: "locked" } },
        { itemId: "r", decision: "adopt", result: { adopted: false, why: "只读", code: "readonly" } },
        { itemId: "b", decision: "adopt" },
      ],
      h,
      () => false,
    );
    expect(tally).toEqual({ ...NO_TALLY, adopted: 1, locked: 1, globalLocked: 1, other: 1 });
  });
});
