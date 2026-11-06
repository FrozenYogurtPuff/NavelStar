import { describe, expect, it } from "vitest";
// 合同正文，不是 fixture：仓库根 contracts/ 下那两份，后端 `backend/tests/test_proposal_locks_golden.py`、`test_locks.py` 读的是同两个文件。
// `?raw` 而非 JSON import —— tsconfig 没开 resolveJsonModule（同 locks.golden.test.ts）。
import effectiveRaw from "../../contracts/effective-locks-golden.json?raw";
import goldenRaw from "../../contracts/proposal-locks-golden.json?raw";
import { effectiveLocks, lockKey } from "./locks";
import {
  anchorChoices,
  itemLock,
  LockState,
  occurrenceLock,
  lockStateOf,
  LockTree,
  PROPOSAL_TOUCH_KINDS,
  proposalLock,
  type LockStateWork,
  type LockTreeWork,
} from "./lockTouches";
import type { LockRef } from "./types";

/**
 * 锁定（作者 10-21）：一条提议动到锁着的东西回哪一句——前端这一侧。后端那一侧（`proposal_lock_message`）和这里各算一遍同一份用例，逐条比
 * `message`（null = 放行）；`tree` 那一段钉层级（登记的先后、名字、上一级、子项的先后），「头一样」是哪一样看它。每条用例单独一个 it，
 * 一次改动踩中几条时看得出是哪几条。
 */

type Case = {
  name: string;
  locks: LockRef[];
  kind: string;
  target: Record<string, unknown>;
  payload: Record<string, unknown>;
  message: string | null;
  /**
   * 锚点在章里不止一处的那几条（EXP-BATCH4 单 19 · P4，be ecab15c）：每一处各是哪一截（UTF-16）、锁没锁、锁着是哪一句（`null` = 这一处的「就用这一处」
   * 能点）。别的用例没有这一格（读作 `null`）。
   */
  occurrences?: { index: number; start: number; end: number; message: string | null }[];
};
type TreeRow = LockRef & { name: string; parent: LockRef | null };
type Golden = { work: Record<string, unknown[]>; tree: TreeRow[]; kinds: string[]; cases: Case[] };

const golden = JSON.parse(goldenRaw) as Golden;
const work = golden.work as unknown as LockTreeWork;
const withLocks = (locks: LockRef[]) => ({ ...work, locks }) as unknown as LockStateWork;

const VOLUME_ONE: LockRef = { kind: "volume", id: "v1", versionKey: null };
const BEAT_TWO: LockRef = { kind: "beat", id: "b2", versionKey: null };

describe("提议动到锁着的（contracts/proposal-locks-golden.json）", () => {
  it("kinds 和前端这张表一样多、一样的几类", () => {
    expect(new Set(PROPOSAL_TOUCH_KINDS).size).toBe(PROPOSAL_TOUCH_KINDS.length);
    expect([...PROPOSAL_TOUCH_KINDS].sort()).toEqual([...golden.kinds].sort());
  });

  it("kinds 里每一类至少一条用例，放行、挡下都有", () => {
    const covered = new Set(golden.cases.map((one) => one.kind));
    expect(golden.kinds.filter((kind) => !covered.has(kind))).toEqual([]);
    expect(golden.cases.some((one) => one.message === null)).toBe(true);
    expect(golden.cases.some((one) => one.message !== null)).toBe(true);
  });

  for (const one of golden.cases) {
    it(one.name, () => {
      const state = new LockState(withLocks(one.locks));
      expect(proposalLock(state, one.kind, one.target, one.payload)?.message ?? null).toBe(one.message);
      expect(itemLock(state, { kind: one.kind, target: one.target, payload: one.payload })?.message ?? null).toBe(one.message);
      /*
        不止一处的那几条（P4）：每一处各是哪一截、这一处锁没锁、各是哪一句（卡上「就用这一处」灰不灰照它，`occurrenceLock`）。别的正文用例这一格读作 null：
        前端也说「不是不止一处」（`anchorChoices` 回 null）。
      */
      if (one.kind !== "text.replace" && one.kind !== "text.insert") return;
      const chapter = (golden.work.chapters as { id: string; text: string }[]).find((row) => row.id === one.target.chapter_id);
      const choices = chapter === undefined ? null : anchorChoices(chapter.text, one.target);
      const item = { kind: one.kind, target: one.target, payload: one.payload };
      const rows =
        choices === null
          ? null
          : choices.map((spans, index) => ({
              index,
              start: spans[0][0],
              end: spans[0][1],
              message: occurrenceLock(state, item, index)?.message ?? null,
            }));
      expect(rows).toEqual(one.occurrences ?? null);
    });
  }

  it("不止一处的那几条里：有整条挡的、有放行的，放行的里面有一部分锁着的（卡上要灰的就是这一种）", () => {
    const ambiguous = golden.cases.filter((one) => one.occurrences !== undefined);
    expect(ambiguous.some((one) => one.message !== null)).toBe(true);
    expect(ambiguous.some((one) => one.message === null && (one.occurrences ?? []).some((row) => row.message !== null))).toBe(true);
  });

  it("回的那一样、怎么动到的：删章连带动到章里锁着的节拍", () => {
    const state = new LockState(withLocks([{ kind: "beat", id: "b3", versionKey: null }]));
    const hit = proposalLock(state, "chapter.remove", { chapterId: "c1" }, { chapterId: "c1" });
    expect(hit && { ref: lockKey(hit.ref), how: hit.how }).toEqual({ ref: "beat:b3", how: "inside" });
  });
});

describe("层级（contracts/proposal-locks-golden.json 的 tree）", () => {
  const tree = new LockTree(work);

  it("登记的每一样、先后同后端", () => {
    expect([...tree.names.keys()]).toEqual(golden.tree.map((row) => lockKey(row)));
  });

  for (const row of golden.tree) {
    it(`${lockKey(row)}：名字、上一级、子项的先后`, () => {
      expect(tree.name(row)).toBe(row.name);
      const parent = tree.parent.get(lockKey(row));
      expect(parent ? lockKey(parent) : null).toBe(row.parent ? lockKey(row.parent) : null);
      const children = golden.tree.filter((below) => below.parent && lockKey(below.parent) === lockKey(row));
      expect((tree.children.get(lockKey(row)) ?? []).map((child) => lockKey(child))).toEqual(children.map((child) => lockKey(child)));
    });
  }

  it("继承来的锁：锁卷，卷里某章的节拍是卷那一把锁着的", () => {
    const state = new LockState(withLocks([VOLUME_ONE]));
    expect(state.locked(BEAT_TWO)).toBe(true);
    const cause = state.cause(BEAT_TWO);
    expect(cause && lockKey(cause)).toBe("volume:v1");
    expect(state.tree.ancestors(BEAT_TWO).map((ref) => lockKey(ref))).toEqual(["chapter:c1", "volume:v1"]);
    expect(state.tree.name(BEAT_TWO)).toBe("节拍「承」");
    expect(cause && state.tree.name(cause)).toBe("卷「卷一」");
    expect(state.tree.descendants(VOLUME_ONE).map((ref) => lockKey(ref))).toEqual([
      "chapter:c1",
      "beat:b1",
      "beat:b2",
      "beat:b3",
      "beat:b4",
      "chapter:c2",
      "beat:b5",
    ]);
  });

  it("自己的锁是它自己；没锁的没有 cause；层级里没有的名字退回 id", () => {
    const state = new LockState(withLocks([BEAT_TWO]));
    expect(state.cause(BEAT_TWO)).toEqual(BEAT_TWO);
    expect(state.cause({ kind: "beat", id: "b1", versionKey: null })).toBeNull();
    expect(state.tree.has({ kind: "chapter", id: "gone" })).toBe(false);
    expect(state.tree.name({ kind: "chapter", id: "gone" })).toBe("gone");
  });
});

describe("LockState.effective 和 locks.ts 的 effectiveLocks 一样", () => {
  const lockSets = new Map<string, LockRef[]>();
  for (const one of golden.cases) lockSets.set(JSON.stringify(one.locks), one.locks);

  for (const locks of lockSets.values()) {
    it(`本书：${locks.map((ref) => lockKey(ref)).join("、") || "一把锁都没有"}`, () => {
      expect([...new LockState(withLocks(locks)).effective].sort()).toEqual([...effectiveLocks(work, locks)].sort());
    });
  }

  const effectiveGolden = JSON.parse(effectiveRaw) as { work: Record<string, unknown[]>; cases: { name: string; locks: LockRef[] }[] };
  const effectiveWork = effectiveGolden.work as unknown as LockTreeWork;
  for (const one of effectiveGolden.cases) {
    it(`effective-locks-golden：${one.name}`, () => {
      const state = new LockState({ ...effectiveWork, locks: one.locks } as unknown as LockStateWork);
      expect([...state.effective].sort()).toEqual([...effectiveLocks(effectiveWork, one.locks)].sort());
    });
  }
});

describe("lockStateOf", () => {
  it("没有锁的书不建；同一个作品对象只建一次", () => {
    expect(lockStateOf(withLocks([]))).toBeNull();
    const book = withLocks([VOLUME_ONE]);
    const state = lockStateOf(book);
    expect(state).toBeInstanceOf(LockState);
    expect(lockStateOf(book)).toBe(state);
    expect(lockStateOf(withLocks([VOLUME_ONE]))).not.toBe(state);
  });
});
