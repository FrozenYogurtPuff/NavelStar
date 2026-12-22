import { describe, expect, it } from "vitest";
import { createPageMemory } from "../pageMemory";
import type { Tab } from "./tabModel";
import { WRITE_SPOTS_PREFIX, collectWriteSpots, loadWriteSpots, saveWriteSpots, seedWriteSpot } from "./writeSpots";

/**
 * 重开书回到上次写的地方（FINDWRITE 第 3 节）：正文标签那一份页记忆里的两格（滚到哪、光标）落到本机、重开时塞回去。整条路（刷新以后真的滚回去、光标回去）
 * 在 e2e `find-write.spec.ts`；这里管存什么、读回来认不认。
 */
const tab = (id: string, target: string | null, kind: Tab["kind"] = "write"): Tab => ({ id, kind, target });

describe("正文标签停在哪：存、读、塞回去", () => {
  it("每个正文标签存它自己那一章滚到哪、光标在哪；别的页、光标记的是别的章的不存光标", () => {
    const one = createPageMemory();
    one.scrolls.set("write:manuscript:c3", 640);
    one.values.set("write:caret", { chapterId: "c3", from: 12, to: 12 });
    const two = createPageMemory();
    two.scrolls.set("write:manuscript:c1", 80);
    two.values.set("write:caret", { chapterId: "c9", from: 1, to: 4 });
    const world = createPageMemory();
    const spots = collectWriteSpots([tab("a", "c3"), tab("b", "c1"), tab("w", "n1", "tree")], new Map([["a", one], ["b", two], ["w", world]]), {});
    expect(spots).toEqual({
      a: { chapterId: "c3", top: 640, caret: { from: 12, to: 12 } },
      b: { chapterId: "c1", top: 80, caret: null },
    });
  });

  it("这一回还没打开过的标签留着读回来的那一份；关掉的、换了章的不留", () => {
    const loaded = { a: { chapterId: "c3", top: 300, caret: null }, gone: { chapterId: "c1", top: 5, caret: null }, b: { chapterId: "c2", top: 9, caret: null } };
    expect(collectWriteSpots([tab("a", "c3"), tab("b", "c5")], new Map(), loaded)).toEqual({ a: loaded.a });
  });

  it("写进本机、按书分开；读回来认得出；一样的不重写；读不懂的那一条跳过", () => {
    const spots = { a: { chapterId: "c3", top: 640, caret: { from: 12, to: 14 } } };
    const text = saveWriteSpots("书甲", spots, null);
    expect(window.localStorage.getItem(`${WRITE_SPOTS_PREFIX}书甲`)).toBe(text);
    expect(loadWriteSpots("书甲")).toEqual(spots);
    expect(loadWriteSpots("书乙")).toEqual({});
    window.localStorage.setItem(`${WRITE_SPOTS_PREFIX}书甲`, "别的");
    expect(saveWriteSpots("书甲", spots, text)).toBe(text);
    expect(window.localStorage.getItem(`${WRITE_SPOTS_PREFIX}书甲`)).toBe("别的");
    window.localStorage.setItem(`${WRITE_SPOTS_PREFIX}书甲`, JSON.stringify({ a: spots.a, bad: { chapterId: "c1", top: -3, caret: null }, worse: 7 }));
    expect(loadWriteSpots("书甲")).toEqual(spots);
    window.localStorage.setItem(`${WRITE_SPOTS_PREFIX}书甲`, "{坏");
    expect(loadWriteSpots("书甲")).toEqual({});
  });

  it("塞回去：还是那一章才塞，塞成切标签时摆回去读的那两格", () => {
    const memory = createPageMemory();
    seedWriteSpot(tab("a", "c3"), { chapterId: "c3", top: 640, caret: { from: 12, to: 12 } }, memory);
    expect(memory.scrolls.get("write:manuscript:c3")).toBe(640);
    expect(memory.values.get("write:caret")).toEqual({ chapterId: "c3", from: 12, to: 12 });
    const other = createPageMemory();
    seedWriteSpot(tab("a", "c4"), { chapterId: "c3", top: 640, caret: { from: 12, to: 12 } }, other);
    expect(other.scrolls.size + other.values.size).toBe(0);
  });
});
