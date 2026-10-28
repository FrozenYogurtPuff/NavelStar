import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "./api/writes";
import type { WorkText } from "./changeList";
import { chainedLock } from "./chainLock";
import { itemLock, LockState, type LockStateWork } from "./lockTouches";
import type { PlanChain } from "./planChain";
import type { Work } from "./types";
import { lockWorkOf } from "./variants/VariantAWrite";

/*
  段号链上那一块的锁（单子 order-fe-chain-lock-grey；CONTROL 10-27 记下的疑点）。走真后端的两组在 e2e `chain-lock.spec.ts`；这里钉住换算本身。

  一章五段（每段三个字、段间空一行），三拍：bA 第 1 段、bB 第 2 段、bC 第 3–5 段。第一块插在第 1 段后面（两段）；第二块接在它后面，段号叠着第一块数
  （`after_paragraph: 3`）——换算回书里，两块都落在第 1、2 段之间。
*/

const BOOK = "甲一。\n\n乙二。\n\n丙三。\n\n丁四。\n\n戊五。";
/** 第一块落下之后：第 1 段后面多了两段。 */
const OVERLAID = "甲一。\n\n新一。\n\n新二。\n\n乙二。\n\n丙三。\n\n丁四。\n\n戊五。";
const BEATS = [
  { id: "bA", range: { start: 0, end: 3 } },
  { id: "bB", range: { start: 5, end: 8 } },
  { id: "bC", range: { start: 10, end: 23 } },
];

function stateLocking(...beatIds: string[]): LockState {
  const work = {
    volumes: [],
    chapters: [{ id: "c3", volumeId: null, position: 0, text: BOOK, beats: BEATS }],
    lines: [],
    nodes: [],
    timeNodes: [],
    concepts: [],
    relations: [],
    materials: [],
    locks: beatIds.map((id) => ({ kind: "beat", id, versionKey: null })),
  } as unknown as LockStateWork;
  return new LockState(work);
}

const item = (id: string, afterParagraph: number): ChangeItemView =>
  ({ id, kind: "text.insert", target: { chapter_id: "c3", after_paragraph: afterParagraph }, payload: { text: "新" } }) as unknown as ChangeItemView;

const FIRST = item("i1", 1);
const SECOND = item("i2", 3);
const textWork = (text: string) => ({ chapters: { c3: text } }) as unknown as WorkText;
const CHAIN: PlanChain = { of: "needs", itemIds: ["i1"], hint: "接在上一步后面", work: textWork(OVERLAID), steps: [{ itemId: "i1", item: FIRST, work: textWork(BOOK) }] };

const direct = (state: LockState, one: ChangeItemView) => itemLock(state, { kind: one.kind, target: one.target, payload: one.payload });

describe("段号链上那一块：换算回书里再量", () => {
  it("锁的那一拍和两块落点都不相交（bC 第 3–5 段）：不灰——对着书直接量会量到第 3、4 段、错灰", () => {
    const state = stateLocking("bC");
    expect(chainedLock(state, SECOND, CHAIN)).toBeNull();
    expect(chainedLock(state, FIRST, undefined)).toBeNull();
    // 为什么要换算：叠着数的第 3 段对着书就是书里的第 3 段，在 bC 里。
    expect(direct(state, SECOND)?.ref).toEqual({ kind: "beat", id: "bC", versionKey: null });
  });

  it("锁的那一拍正好盖住落点（bB 第 2 段）：灰——对着书直接量反而碰不到它", () => {
    const state = stateLocking("bB");
    expect(chainedLock(state, SECOND, CHAIN)?.ref).toEqual({ kind: "beat", id: "bB", versionKey: null });
    expect(direct(state, SECOND)).toBeNull();
  });

  it("这一块自己碰不到、前面那一块锁着（bA 第 1 段：第一块插在第 1 段后面，碰到它）：也算锁着——「连同……」会连带采纳前面那一块", () => {
    const state = stateLocking("bA");
    // 挡住的是第一块：它插在第 1 段后面，碰到第 1 段（bA）。第二块换算回书里落在第 2 段开头那一点和第 2 段，自己碰不到 bA（上一条 bB 那一组量过落点）。
    expect(direct(state, FIRST)?.ref).toEqual({ kind: "beat", id: "bA", versionKey: null });
    expect(chainedLock(state, SECOND, CHAIN)?.ref).toEqual({ kind: "beat", id: "bA", versionKey: null });
  });

  it("不是 `needs` 的链（没链、断了）：照旧对着书量这一条自己", () => {
    const state = stateLocking("bC");
    expect(chainedLock(state, SECOND, undefined)?.ref).toEqual({ kind: "beat", id: "bC", versionKey: null });
    expect(chainedLock(state, SECOND, { of: "blocked", why: "接在已拒绝的那一条后面", work: textWork(BOOK) })?.ref).toEqual({ kind: "beat", id: "bC", versionKey: null });
  });
});

describe("量锁那一份作品用屏幕上的正文", () => {
  const planWork = {
    chapters: [
      { id: "c1", text: "载入时的正文" },
      { id: "c2", text: "没改过" },
    ],
  } as unknown as Work;

  it("本次会话里改过字的章换成屏幕上那一份（节拍范围已经跟着它换算过），没改过的章原样", () => {
    const out = lockWorkOf(planWork, { c1: "屏幕上的正文", c2: "没改过" });
    expect(out.chapters.map((one) => one.text)).toEqual(["屏幕上的正文", "没改过"]);
    expect(out.chapters[1]).toBe(planWork.chapters[1]);
  });

  it("一章都没改过：原样交回同一个对象（`lockStateOf` 按对象认、只建一次）", () => {
    expect(lockWorkOf(planWork, { c1: "载入时的正文", c2: "没改过" })).toBe(planWork);
    expect(lockWorkOf(planWork, {})).toBe(planWork);
  });
});
