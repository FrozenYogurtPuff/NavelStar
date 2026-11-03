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
      { itemId: "a", decision: "adopt", result: { adopted: true, why: null } },
      { itemId: "b", decision: "adopt", result: { adopted: false, why: "已经有结论了" } },
      { itemId: "c", decision: "adopt" },
      { itemId: "d", decision: "reject" },
    ]);
  });

  it("记账：后端做了的那几条不替它按，成了算「采纳了」、没成算「没动」；result 是 null 的照旧按", async () => {
    let pressed: string[] = [];
    const handle = (itemId: string): LiveDeckHandle => ({
      itemId,
      busy: false,
      working: null,
      adopt: (onEnd) => {
        pressed = [...pressed, itemId];
        onEnd?.({ ok: true });
      },
      unsaved: false,
      targetLocked: false,
      lockedTitle: null,
      reject: null,
      revise: null,
      undo: null,
      adoptTogether: null,
    });
    const tally = await settleAutoDecisions(
      [
        { itemId: "a", decision: "adopt", result: { adopted: true, why: null } },
        { itemId: "b", decision: "adopt", result: { adopted: false, why: "已经有结论了" } },
        { itemId: "c", decision: "adopt", result: null },
      ],
      { deckOf: (itemId) => handle(itemId), sleep: () => Promise.resolve(), now: () => 0 },
      () => false,
    );
    expect(pressed).toEqual(["c"]);
    expect(tally).toEqual({ adopted: 2, rejected: 0, locked: 0, globalLocked: 0, other: 1 });
  });
});
