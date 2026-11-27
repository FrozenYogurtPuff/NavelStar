import { describe, expect, it } from "vitest";
import { parseAutoStepReply, settleAutoDecisions } from "./autoMode";
import type { LiveDeckHandle } from "./cardDecisions";

/*
  采纳搬到后端（第 1 批）：全自动替身那一步，名单里的类后端在回包之前就采纳了，回包每一条多一格 `result`（同 `POST /change-items/adopt` 的一条，
  `null` = 这一头照旧去做）。这一头认它：不再替它按，照它的结局记账；书由会话那一头接（`decideForAuto` → `landRemoteWork`）。
*/

const reply = (decisions: unknown[]) => ({
  runId: "run-1",
  step: 1,
  decisions,
  dropped: [],
  next: { kind: "stop", reason: "做完了" },
});

describe("auto-step 回包里后端已经做了的那几条", () => {
  it("认 result：采纳成了 / 没成各带上；没有这一格、是 null 的照旧由这一头去做", () => {
    const parsed = parseAutoStepReply(
      reply([
        { itemId: "a", decision: "adopt", result: { itemId: "a", outcome: "adopted", code: null, why: null, item: null } },
        { itemId: "b", decision: "adopt", result: { itemId: "b", outcome: "refused", code: "not_pending", why: "已经有结论了", item: null } },
        { itemId: "c", decision: "adopt", result: null },
        { itemId: "d", decision: "reject" },
      ]),
    );
    expect(parsed?.decisions).toEqual([
      { itemId: "a", decision: "adopt", result: { adopted: true, why: null, code: null } },
      { itemId: "b", decision: "adopt", result: { adopted: false, why: "已经有结论了", code: "not_pending" } },
      { itemId: "c", decision: "adopt" },
      { itemId: "d", decision: "reject" },
    ]);
  });

  it("记账：全部 69 类由后端采纳，前端不再替 adopt 按；成了算「采纳了」、没成按 code 分（锁着 / 只读锁定中 / 没动）；reject 仍走前端放弃", async () => {
    let adoptPressed: string[] = [];
    let rejectPressed: string[] = [];
    const handle = (itemId: string): LiveDeckHandle => ({
      itemId,
      busy: false,
      working: null,
      adopt: (onEnd) => {
        adoptPressed = [...adoptPressed, itemId];
        onEnd?.({ ok: true });
      },
      unsaved: false,
      targetLocked: false,
      lockedTitle: null,
      reject: (onEnd) => {
        rejectPressed = [...rejectPressed, itemId];
        onEnd?.({ ok: true });
      },
      revise: null,
      undo: null,
      adoptTogether: null,
    });
    const tally = await settleAutoDecisions(
      [
        { itemId: "a", decision: "adopt", result: { adopted: true, why: null } },
        { itemId: "b", decision: "adopt", result: { adopted: false, why: "已经有结论了", code: "not_pending" } },
        // 第 6 批收官（order-adopt-b6）：前端不再替 result: null 的 adopt 去点按钮，计入 other。
        { itemId: "c", decision: "adopt", result: null },
        { itemId: "d", decision: "reject" },
        // 替身想着的那一拍作者锁上了：后端采纳时撞上锁（`adopt._locked`），同这一头那只手挡下来的那两种说法（第 4 批 e2e auto-mode 那一条现形）。
        { itemId: "l", decision: "adopt", result: { adopted: false, why: "「第3章 青绫纸」已经由作者锁定", code: "locked" } },
        { itemId: "g", decision: "adopt", result: { adopted: false, why: "只读锁定中，换到「允许修改」才能应用", code: "readonly" } },
      ],
      { deckOf: (itemId) => handle(itemId), sleep: () => Promise.resolve(), now: () => 0 },
      () => false,
    );
    expect(adoptPressed).toEqual([]);
    expect(rejectPressed).toEqual(["d"]);
    expect(tally).toEqual({ adopted: 1, rejected: 1, locked: 1, globalLocked: 1, other: 2 });
  });
});
