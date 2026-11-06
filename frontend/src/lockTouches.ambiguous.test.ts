import { describe, expect, it } from "vitest";
import { chainedLock } from "./chainLock";
import { anchorChoices, anchorHits, itemLock, lockStateOf, occurrenceLock, textSpans, type LockStateWork } from "./lockTouches";
import type { ChangeItemView } from "./api/writes";
import type { LockRef } from "./types";

/**
 * EXP-BATCH4 P4：锚点原文在章里不止一处时，锁**每一处各量**（exp 复现 `exp-batch4-evidence/f/vt/ambig_lock.probe.test.ts`，场景照抄）。
 * ~~退回「末段 + 章末」量~~：那一支是给不带锚点的插入用的，锁着的节拍里那一处照样「就用这一处」写进去。
 *
 * 规矩：整张卡（`itemLock`，没人指是哪一处）**每一处都锁着才算锁着**，报第一处碰到的那一样；作者指了第几处（`occurrenceLock`、`chainedLock` 第四格）
 * 就量那一处。后端 `locks.py` 同一条（be 另一笔，合同 `contracts/proposal-locks-golden.json`）。
 */

const TEXT = "甲说：走。\n乙在门外等了很久。\n甲说：走。\n丙到了。";
const MSG = "『节拍「定版的开头」』已经由作者锁定（定版），只能读，不能改；别再对它提议。";

function work(locks: LockRef[]): LockStateWork {
  return {
    volumes: [],
    chapters: [
      {
        id: "c1",
        title: "夜巡",
        volumeId: null,
        position: 0,
        text: TEXT,
        beats: [
          { id: "bx1", title: "定版的开头", position: 0, range: { start: 0, end: 5 } },
          { id: "bx2", title: "后面", position: 1, range: { start: 6, end: 18 } },
          { id: "bx3", title: "收尾", position: 2, range: { start: 18, end: TEXT.length } },
        ],
      },
    ],
    lines: [],
    nodes: [],
    timeNodes: [],
    concepts: [],
    relations: [],
    materials: [],
    locks,
  } as unknown as LockStateWork;
}
const beat = (id: string): LockRef => ({ kind: "beat", id, versionKey: null });
const item = {
  kind: "text.replace",
  target: { chapter_id: "c1", anchor: "甲说：走。" },
  payload: { text: "甲说：今晚就走。" },
};

describe("锚点不止一处：每一处各量（EXP-BATCH4 P4）", () => {
  it("找命中同判定那一层（从前往后、不重叠）：两处，0 和 16；每一处各是那一截", () => {
    expect(anchorHits(TEXT, "甲说：走。")).toEqual([0, 16]);
    expect(anchorChoices(TEXT, item.target)).toEqual([[[0, 5]], [[16, 21]]]);
    expect(textSpans(TEXT, item.target, 1)).toEqual([[16, 21]]);
    // 唯一的、说段号的：不是这一种。
    expect(anchorChoices(TEXT, { chapter_id: "c1", anchor: "丙到了" })).toBeNull();
    expect(anchorChoices(TEXT, { chapter_id: "c1", anchor: "甲说：走。", replace_from: 1, replace_to: 1 })).toBeNull();
  });

  it("只锁了第一处所在那一拍：整张卡不算锁着（作者还能指第二处）；第一处锁着、第二处放行", () => {
    const state = lockStateOf(work([beat("bx1")]))!;
    expect(itemLock(state, item)).toBeNull();
    expect(occurrenceLock(state, item, 0)).toEqual({ ref: beat("bx1"), how: "edit", message: MSG });
    expect(occurrenceLock(state, item, 1)).toBeNull();
  });

  it("两处所在的拍都锁着：整张卡锁着，报第一处碰到的那一样（同锚点唯一时锁着那样）", () => {
    const state = lockStateOf(work([beat("bx1"), beat("bx3")]))!;
    expect(itemLock(state, item)).toEqual({ ref: beat("bx1"), how: "edit", message: MSG });
    expect(occurrenceLock(state, item, 1)?.ref).toEqual(beat("bx3"));
  });

  it("第一处锁着、章末那一拍不锁：照旧不算锁着（~~按章末量~~那一支在这里碰巧也放行，判的是第二处没锁）", () => {
    const state = lockStateOf(work([beat("bx1")]))!;
    expect(itemLock(state, item)).toBeNull();
  });

  it("只锁了章末那一拍（第二处在里面）：~~按章末量判整张卡锁着~~，现在不算——第一处照样能用", () => {
    const state = lockStateOf(work([beat("bx3")]))!;
    expect(itemLock(state, item)).toBeNull();
    expect(occurrenceLock(state, item, 0)).toBeNull();
    expect(occurrenceLock(state, item, 1)?.ref).toEqual(beat("bx3"));
  });

  it("链上（`chainedLock`）：这一条自己、作者指了第几处就量那一处", () => {
    const state = lockStateOf(work([beat("bx1")]))!;
    const view = { ...item, id: "a" } as unknown as ChangeItemView;
    expect(chainedLock(state, view, undefined, 0)?.ref).toEqual(beat("bx1"));
    expect(chainedLock(state, view, undefined, 1)).toBeNull();
    expect(chainedLock(state, view, undefined)).toBeNull();
  });
});
