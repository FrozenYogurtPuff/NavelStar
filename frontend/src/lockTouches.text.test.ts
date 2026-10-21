import { describe, expect, it } from "vitest";
import { itemLock, lockStateOf, type LockStateWork } from "./lockTouches";
import type { LockRef } from "./types";

/**
 * 锁定（作者 10-21）：待处理的正文提议，目标锁没锁（单子判据「提议目标认锁（正文碰锁着节拍、不碰两条）」）。卡上、胶囊上「应用」灰不灰、替 AI 按的
 * 那只手落不落空，问的都是这一句（`ChangeListPanel` 的 `lockOfItem` → `itemLock`）。口径是后端 `PROPOSAL_TOUCHES` 那一套：只锁了一个节拍时，改到
 * 它那一截的段才算碰到，改别的段放行。全部几十类在 `lockTouches.golden.test.ts` 和后端对拍；这里只摆单子点名的那两条，读得出意思。
 */

/** 一章三段，「承」那个节拍占第 2 段。 */
const TEXT = "雨落到第三更才停。\n\n沈砚提灯出门，巷口有人等他。\n\n天亮以前，他回到了巡夜司。";
const second = { start: TEXT.indexOf("沈砚"), end: TEXT.indexOf("他。") + 2 };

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
          { id: "b1", title: "起", position: 0, range: { start: 0, end: TEXT.indexOf("停。") + 2 } },
          { id: "b2", title: "承", position: 1, range: second },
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

const onlyBeat2 = lockStateOf(work([{ kind: "beat", id: "b2", versionKey: null }]));

describe("正文提议：只锁了节拍「承」", () => {
  it("改第 2 段（「承」那一截）：碰到它，锁着——回后端会说的那一句", () => {
    const item = {
      kind: "text.replace",
      target: { chapter_id: "c1", anchor: "", replace_from: 2, replace_to: 2, head: "沈砚提灯出门，巷口有人等" },
      payload: { text: "改过的一段。" },
    };
    expect(onlyBeat2).not.toBeNull();
    expect(itemLock(onlyBeat2!, item)).toEqual({
      ref: { kind: "beat", id: "b2", versionKey: null },
      how: "edit",
      message: "『节拍「承」』已经由作者锁定（定版），只能读，不能改；别再对它提议。",
    });
  });

  it("改第 3 段（不在「承」里）：不碰它，放行", () => {
    const item = {
      kind: "text.replace",
      target: { chapter_id: "c1", anchor: "", replace_from: 3, replace_to: 3, head: "天亮以前，他回到了巡夜司" },
      payload: { text: "改过的一段。" },
    };
    expect(itemLock(onlyBeat2!, item)).toBeNull();
  });

  it("书里一把锁都没有：不建锁的那一份，什么都放行", () => {
    expect(lockStateOf(work([]))).toBeNull();
  });
});
