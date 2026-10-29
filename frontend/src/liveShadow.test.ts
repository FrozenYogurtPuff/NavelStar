import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "./api/writes";
import { beatStructureNow, chapterStructureNow } from "./manuscriptStructure";
import {
  chapterStructureOf,
  manuscriptOf,
  plannedBeatMerge,
  plannedBeatSplit,
  plannedChapterMerge,
  plannedChapterSplit,
  splitBook,
} from "./structureSplit.testkit";
import type {
  BeatNow,
  ChapterNow,
  MaterialNow,
  PlanNodeNow,
  RelationNow,
  TimePointNow,
  VolumeNow,
  WorkText,
} from "./changeList";
import {
  ghostsAfter,
  liveBandsOf,
  liveBeatAnchorOf,
  liveBeatLabelsOf,
  liveCardOf,
  liveFieldsOf,
  liveShadowOf,
  liveValueOf,
  NO_SHADOW,
  type LiveGroup,
  type LiveLayer,
  type LiveShadow,
} from "./liveShadow";
import { isUnlocatable, liveTargetOf, type LiveSpan, type LiveTarget } from "./liveTarget";
import { fieldLiveDiffs, fieldLiveKey } from "./variants/CardFieldValues";
import { liveMarkLabel } from "./variants/liveShadowUi";

/* ==========================================================================
 * 夹具：照 `liveTarget.test.ts` 那一份，同一本书
 * ========================================================================== */

function item(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return {
    id: "i1",
    versionRootId: "i1",
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind: "text.replace",
    target: {},
    payload: {},
    rationale: "因为",
    base: {},
    variantGroup: "g1",
    variantIndex: 1,
    editedByAuthor: false,
    status: "pending",
    ...overrides,
  };
}

function work(overrides: Partial<WorkText> = {}): WorkText {
  return {
    chapters: {},
    nodeBodies: {},
    cardTextAt: () => undefined,
    timePoint: () => undefined,
    cardExistence: () => undefined,
    planNode: () => undefined,
    relation: () => undefined,
    storyLine: () => undefined,
    concept: () => undefined,
    chapter: () => undefined,
    beat: () => undefined,
    material: () => undefined,
    writingRule: () => undefined,
    volume: () => undefined,
    manuscript: { chapters: [], chapterTexts: {}, nodes: [] },
    ...overrides,
  };
}

function chapterNow(one: Partial<ChapterNow> & { id: string; title: string }): ChapterNow {
  return {
    volumeId: null,
    afterId: null,
    siblings: [one.id],
    hasBeats: false,
    hasTextRefs: false,
    beats: [],
    outline: "",
    ...one,
  };
}

function volumeNow(id: string): VolumeNow | undefined {
  const table: Record<string, string> = { v1: "卷一 · 青绫", v2: "卷二 · 未名" };
  const title = table[id];
  if (title === undefined) return undefined;
  const order = Object.keys(table);
  const at = order.indexOf(id);
  return { id, title, outline: "", afterId: at <= 0 ? null : order[at - 1], siblings: order, chapterCount: 0 };
}

const CHAPTER_TITLES: Record<string, string> = {
  c1: "入司",
  c2: "名册",
  c3: "青绫纸",
  c7: "旧档重启",
  c8: "认纸",
};

/** 两卷：卷一 [c1 入司, c2 名册, c3 青绫纸]，卷二 [c7 旧档重启, c8 认纸]。 */
function chapterWork(overrides: Partial<WorkText> = {}): WorkText {
  const layout: Record<string, string[]> = { v1: ["c1", "c2", "c3"], v2: ["c7", "c8"] };
  const table: Record<string, ChapterNow> = {};
  for (const [volumeId, order] of Object.entries(layout)) {
    order.forEach((id, index) => {
      table[id] = chapterNow({
        id,
        title: CHAPTER_TITLES[id],
        volumeId,
        afterId: index === 0 ? null : order[index - 1],
        siblings: order,
      });
    });
  }
  return work({ volume: volumeNow, chapter: (id) => table[id], ...overrides });
}

const BEAT_TEXT =
  "雨落到第三更才停。\n\n信是用旧年的青绫纸封的。这种纸只在北衙内库里有。\n\n可火光已经亮了。";

function beatNow(one: Partial<BeatNow> & { id: string; title: string }): BeatNow {
  return {
    chapterId: "c3",
    rangeStart: null,
    rangeEnd: null,
    color: "#64748b",
    tailFollowing: false,
    afterId: null,
    siblings: ["b4", "b5"],
    ...one,
  };
}

const BEAT_TITLES: Record<string, string> = { b4: "雨停", b5: "未拆的信" };

/** 「青绫纸」那一章两个节拍：`b4` 压第一段 [0,9)、`b5` 压第二段 [11,35)。 */
function beatWork(overrides: Partial<WorkText> = {}): WorkText {
  const table: Record<string, BeatNow> = {
    b4: beatNow({ id: "b4", title: "雨停", rangeStart: 0, rangeEnd: 9 }),
    b5: beatNow({ id: "b5", title: "未拆的信", rangeStart: 11, rangeEnd: 35, afterId: "b4" }),
  };
  return work({
    chapters: { c3: BEAT_TEXT },
    chapter: (id) =>
      id === "c3"
        ? chapterNow({ id: "c3", title: "青绫纸", hasBeats: true, beats: ["b4", "b5"] })
        : undefined,
    beat: (id) => table[id],
    ...overrides,
  });
}

/* ---- 拆 / 合那本书 ---- */

const splitBookNow = splitBook();

function splitWork(): WorkText {
  const manuscript = manuscriptOf(splitBookNow);
  return work({
    chapters: { ...manuscript.chapterTexts },
    chapter: (id) => {
      const one = splitBookNow.chapters.find((chapter) => chapter.id === id);
      if (one === undefined) return undefined;
      const siblings = splitBookNow.chapters
        .filter((chapter) => chapter.volumeId === one.volumeId)
        .sort((a, b) => a.position - b.position)
        .map((chapter) => chapter.id);
      return chapterNow({
        id: one.id,
        title: one.title,
        volumeId: one.volumeId,
        siblings,
        hasBeats: one.beats.length > 0,
        beats: one.beats.map((beat) => beat.id),
      });
    },
    beat: (id) => {
      const holder = splitBookNow.chapters.find((chapter) =>
        chapter.beats.some((beat) => beat.id === id),
      );
      const one = holder?.beats.find((beat) => beat.id === id);
      if (holder === undefined || one === undefined) return undefined;
      return beatNow({
        id: one.id,
        chapterId: holder.id,
        title: one.title,
        rangeStart: one.range?.start ?? null,
        rangeEnd: one.range?.end ?? null,
        siblings: holder.beats.map((beat) => beat.id),
      });
    },
    manuscript,
  });
}

/** 拆 / 合那本书里章、节拍现在叫什么。 */
function splitNameOf(id: string): string | undefined {
  const chapter = splitBookNow.chapters.find((one) => one.id === id);
  if (chapter !== undefined) return chapter.title;
  for (const one of splitBookNow.chapters) {
    const beat = one.beats.find((each) => each.id === id);
    if (beat !== undefined) return beat.title;
  }
  return undefined;
}

function splitChapterItem(): ChangeItemView {
  const before = chapterStructureOf(splitBookNow, "sA");
  const after = plannedChapterSplit(before, 11, "sN", "火起");
  return item({
    id: "cs1",
    kind: "chapter.split",
    target: { chapterId: "sA" },
    payload: { chapterId: "sA", newChapterId: "sN", offset: 11, newTitle: "火起", preview: { before, after } },
    base: before,
  });
}

function mergeChapterItem(): ChangeItemView {
  const before = chapterStructureNow(manuscriptOf(splitBookNow), ["sA", "sB"]);
  if (before === null) throw new Error("fixture broken: 现算不出 sA、sB 的结构");
  const after = plannedChapterMerge(before, ["sA", "sB"], "sA");
  return item({
    id: "cm1",
    kind: "chapter.merge",
    target: { chapterIds: ["sA", "sB"] },
    payload: { chapterIds: ["sA", "sB"], keepChapterId: "sA", preview: { before, after } },
    base: before,
  });
}

function splitBeatItem(): ChangeItemView {
  const before = beatStructureNow(manuscriptOf(splitBookNow), "sB", ["bB1"]);
  if (before === null) throw new Error("fixture broken: 现算不出 sB 的节拍结构");
  const after = plannedBeatSplit(before, "bB1", 5, "bBn", "二段");
  return item({
    id: "bs1",
    kind: "beat.split",
    target: { beatId: "bB1" },
    payload: { beatId: "bB1", newBeatId: "bBn", offset: 5, newTitle: "二段", preview: { before, after } },
    base: before,
  });
}

function mergeBeatItem(): ChangeItemView {
  const before = beatStructureNow(manuscriptOf(splitBookNow), "sA", ["bA2", "bA3"]);
  if (before === null) throw new Error("fixture broken: 现算不出 sA 的节拍结构");
  const after = plannedBeatMerge(before, ["bA2", "bA3"], "bA2");
  return item({
    id: "bm1",
    kind: "beat.merge",
    target: { beatIds: ["bA2", "bA3"] },
    payload: { beatIds: ["bA2", "bA3"], keepBeatId: "bA2", preview: { before, after } },
    base: before,
  });
}

/* ==========================================================================
 * 跑一条提议：判定 → 落点 → 影子
 * ========================================================================== */

function targetOf(one: ChangeItemView, where: WorkText): LiveTarget {
  const target = liveTargetOf(one, where);
  if (isUnlocatable(target)) throw new Error(`夹具坏了：这一条定位不住（${target.unlocatable}）`);
  return target;
}

/** 章那一族现在叫什么。 */
const chapterNameOf = (id: string): string | undefined => CHAPTER_TITLES[id];
const beatNameOf = (id: string): string | undefined => BEAT_TITLES[id];

/**
 * 某一拍现在压在正文哪一段（`liveBandsOf` 的 `rangeOf`）。**两本夹具书合起来查**——
 * 认章那一道闸要真的有东西可挡，就不能只喂当前这一章的那几拍。
 */
const beatSpanOf = (beatId: string): LiveSpan | null => {
  const inBeatBook: Record<string, LiveSpan> = {
    b4: { chapterId: "c3", start: 0, end: 9 },
    b5: { chapterId: "c3", start: 11, end: 35 },
  };
  if (inBeatBook[beatId] !== undefined) return inBeatBook[beatId];
  for (const one of splitBookNow.chapters) {
    const beat = one.beats.find((each) => each.id === beatId);
    if (beat === undefined) continue;
    const range = beat.range;
    return range === null || range === undefined
      ? null
      : { chapterId: one.id, start: range.start, end: range.end };
  }
  return null;
};

const inVolume = (volumeId: string | null): LiveGroup => ({ in: "chapters", volumeId });
const inChapter = (chapterId: string): LiveGroup => ({ in: "beats", chapterId });

/* ==========================================================================
 * 章那六类
 * ========================================================================== */

/**
 * 把一条落点包成**一层**：这一族多数用例问的是「一条提议该画什么」，那就是
 * 「正看着的这一条」（`faint: false`）。叠加本身由「叠加：前面走过的那几处留在屏幕上」
 * 那一组专门问，那里自己拼多层。
 */
function shown(target: LiveTarget | null): readonly LiveLayer[] {
  return target === null ? [] : [{ target, faint: false }];
}

describe("章节列表六类", () => {
  it("改名：那一行上逐字 diff，不动位置", () => {
    const target = targetOf(
      item({
        kind: "chapter.rename",
        target: { chapterId: "c1" },
        payload: { chapterId: "c1", title: "夜巡" },
        base: { title: "入司" },
      }),
      chapterWork(),
    );
    const shadow = liveShadowOf(shown(target), inVolume("v1"), chapterNameOf);
    expect(shadow.ghosts).toEqual([]);
    expect(shadow.rows["c1"]).toEqual({
      faint: false,
      of: "changed",
      fields: [{ key: "title", label: "名字", before: "入司", after: "夜巡" }],
    });
  });

  it("新添：落点后面一行绿影，原有的行一个记号都不加", () => {
    const target = targetOf(
      item({
        kind: "chapter.add",
        target: { volumeId: "v2", afterId: "c7" },
        payload: {
          chapterId: "c9",
          volumeId: "v2",
          afterId: "c7",
          title: "过渡",
          text: "夜里没有人说话。",
          outline: "把南市那条线收一收。",
        },
      }),
      chapterWork(),
    );
    const shadow = liveShadowOf(shown(target), inVolume("v2"), chapterNameOf);
    expect(shadow.rows).toEqual({});
    // 书里还没有 c9，名字只能从提议那一格来。新添的一章带上它自己的 id 和章纲（大纲页总览、单编画章纲绿字，作者 10-05）。
    expect(shadow.ghosts).toEqual([
      { afterId: "c7", title: "过渡", note: "", moved: false, faint: false, add: { id: "c9", outline: "把南市那条线收一收。" } },
    ]);
  });

  it("新添：id 撞上书里已有的一章，绿影上仍是提议里那个名字", () => {
    /*
      新添那几类**不查 id 撞没撞**（`assessChapterAdd` 判的是卷在不在、落点在不在，
      `chapterId` 在不在书里一个字都没问），所以撞得上。撞上时先去书里查名字，屏幕上
      就会多出一行叫「青绫纸」的新章——而提议说的是新添一章「过渡」。
    */
    const target = targetOf(
      item({
        kind: "chapter.add",
        target: { volumeId: "v2", afterId: "c7" },
        payload: {
          chapterId: "c3",
          volumeId: "v2",
          afterId: "c7",
          title: "过渡",
          text: "夜里没有人说话。",
          outline: "把南市那条线收一收。",
        },
      }),
      chapterWork(),
    );
    const shadow = liveShadowOf(shown(target), inVolume("v2"), chapterNameOf);
    expect(chapterNameOf("c3")).toBe("青绫纸");
    expect(shadow.ghosts).toEqual([
      { afterId: "c7", title: "过渡", note: "", moved: false, faint: false, add: { id: "c3", outline: "把南市那条线收一收。" } },
    ]);
  });

  it("删除：原行红影，不从列表里拿掉，也不画绿影", () => {
    const target = targetOf(
      item({
        kind: "chapter.remove",
        target: { chapterId: "c3" },
        payload: { chapterId: "c3" },
        base: { title: "青绫纸", volumeId: "v1" },
      }),
      chapterWork(),
    );
    const shadow = liveShadowOf(shown(target), inVolume("v1"), chapterNameOf);
    expect(shadow.rows).toEqual({ c3: { of: "removed", into: null, moved: false, faint: false } });
    expect(shadow.ghosts).toEqual([]);
  });

  it("挪动：原位置红影 + 新位置绿影，绿影上是这一章现在的名字", () => {
    const target = targetOf(
      item({
        kind: "chapter.move",
        target: { chapterId: "c3" },
        payload: { chapterId: "c3", volumeId: "v2", afterId: "c7" },
        base: { volumeId: "v1", siblings: ["c1", "c2", "c3"] },
      }),
      chapterWork(),
    );
    const from = liveShadowOf(shown(target), inVolume("v1"), chapterNameOf);
    // 挪动：两头都有位置，所以是「挪走」，不是「删掉」——下游那句话按它分。
    expect(from.rows).toEqual({ c3: { of: "removed", into: null, moved: true, faint: false } });
    expect(from.ghosts).toEqual([]);

    const to = liveShadowOf(shown(target), inVolume("v2"), chapterNameOf);
    expect(to.ghosts).toEqual([{ afterId: "c7", title: "青绫纸", note: "", moved: true, faint: false }]);
    // 红影按行 id 发，卷二这一组里没有 c3 这一行，画不到它头上。
    expect(to.rows).toEqual({ c3: { of: "removed", into: null, moved: true, faint: false } });
  });

  it("挪动：作者刚给这一章改过名，绿影上是新名字——提议里根本没有名字这一格", () => {
    /*
      「绿影上写谁的名字」那一支（`ghostTitle`）分岔看的是挪动还是新添，不是「谁先查
      得到」。守住挪动那一半的是**下面第二条断言**：挪动那几类的判定结果里压根没有名字
      这一格，所以提议里没有第二份名字可抄。把这条断言删掉，`ghostTitle` 里两项的先后
      就变成一个没人守的巧合——那时再往挪动那一族塞一格 `title`（比如照 `base` 摆一行
      「名字」），绿影上就会出现作者已经改掉的旧名字，而一条测试都不会红。
    */
    const renamed = (id: string): string | undefined => (id === "c3" ? "甲" : CHAPTER_TITLES[id]);
    const target = targetOf(
      item({
        kind: "chapter.move",
        target: { chapterId: "c3" },
        payload: { chapterId: "c3", volumeId: "v2", afterId: "c7" },
        // 提议那一刻它还叫「乙」——作者之后改成了「甲」。
        base: { volumeId: "v1", siblings: ["c1", "c2", "c3"], title: "乙" },
      }),
      chapterWork(),
    );
    if (target.paint.of !== "fields") throw new Error("夹具坏了：挪章该是字段族");
    expect(Object.keys(target.paint.after)).toEqual(["volumeId", "afterId"]);

    const to = liveShadowOf(shown(target), inVolume("v2"), renamed);
    expect(to.ghosts).toEqual([{ afterId: "c7", title: "甲", note: "", moved: true, faint: false }]);
  });

  it("拆：被拆的那一行标出来，切出来的新行排在它后面画绿影", () => {
    const target = targetOf(splitChapterItem(), splitWork());
    const shadow = liveShadowOf(shown(target), inVolume(null), splitNameOf);
    expect(shadow.rows["sA"]).toEqual({ of: "focus", faint: false });
    expect(shadow.ghosts).toHaveLength(1);
    expect(shadow.ghosts[0].afterId).toBe("sA");
    expect(shadow.ghosts[0].title).toBe("火起");
  });

  it("合：被并掉的那一行红影并说去了哪儿，留下的那一行标出来", () => {
    const target = targetOf(mergeChapterItem(), splitWork());
    const shadow = liveShadowOf(shown(target), inVolume(null), splitNameOf);
    expect(shadow.ghosts).toEqual([]);
    expect(shadow.rows["sA"]).toEqual({ of: "focus", faint: false });
    expect(shadow.rows["sB"]).toMatchObject({ of: "removed" });
    expect(shadow.rows["sB"]).not.toEqual({ of: "removed", into: null, moved: false, faint: false });
  });
});

/* ==========================================================================
 * 节拍那六类
 * ========================================================================== */

describe("节拍六类", () => {
  it("新添：落点后面一行绿影", () => {
    const target = targetOf(
      item({
        kind: "beat.add",
        target: { chapterId: "c3", afterId: "b5" },
        payload: {
          beatId: "b9",
          chapterId: "c3",
          afterId: "b5",
          title: "火光",
          rangeStart: 37,
          rangeEnd: 45,
          color: "#64748b",
          tailFollowing: false,
        },
        base: {},
      }),
      beatWork(),
    );
    const shadow = liveShadowOf(shown(target), inChapter("c3"), beatNameOf);
    expect(shadow.rows).toEqual({});
    expect(shadow.ghosts).toEqual([{ afterId: "b5", title: "火光", note: "", moved: false, faint: false }]);
  });

  it("删除：原行红影", () => {
    const target = targetOf(
      item({
        kind: "beat.remove",
        target: { beatId: "b5" },
        payload: { beatId: "b5" },
        base: { chapterId: "c3", title: "未拆的信" },
      }),
      beatWork(),
    );
    const shadow = liveShadowOf(shown(target), inChapter("c3"), beatNameOf);
    expect(shadow.rows).toEqual({ b5: { of: "removed", into: null, moved: false, faint: false } });
    expect(shadow.ghosts).toEqual([]);
  });

  it("挪动没定范围的那一拍：原位置红影 + 新位置绿影", () => {
    const unplaced: Record<string, BeatNow> = {
      b4: beatNow({ id: "b4", title: "雨停", rangeStart: null, rangeEnd: null }),
      b5: beatNow({ id: "b5", title: "未拆的信", rangeStart: 11, rangeEnd: 35, afterId: "b4" }),
    };
    const target = targetOf(
      item({
        kind: "beat.move",
        target: { beatId: "b4" },
        payload: { beatId: "b4", chapterId: "c3", afterId: "b5" },
        base: { chapterId: "c3", siblings: ["b4", "b5"] },
      }),
      beatWork({ beat: (id) => unplaced[id] }),
    );
    const shadow = liveShadowOf(shown(target), inChapter("c3"), beatNameOf);
    expect(shadow.rows).toEqual({ b4: { of: "removed", into: null, moved: true, faint: false } });
    expect(shadow.ghosts).toEqual([{ afterId: "b5", title: "雨停", note: "", moved: true, faint: false }]);
  });

  it("挪动有范围的那一拍（调度员 09-27）：它按正文位置排、采纳完不会挪——不画原位红 + 新位置绿，只标出是哪一行", () => {
    const target = targetOf(
      item({
        kind: "beat.move",
        target: { beatId: "b4" },
        payload: { beatId: "b4", chapterId: "c3", afterId: "b5" },
        base: { chapterId: "c3", siblings: ["b4", "b5"] },
      }),
      beatWork(),
    );
    const shadow = liveShadowOf(shown(target), inChapter("c3"), beatNameOf);
    expect(shadow.rows).toEqual({ b4: { of: "focus", faint: false } });
    expect(shadow.ghosts).toEqual([]);
    // 别的章那一组什么都不画。
    expect(liveShadowOf(shown(target), inChapter("c1"), beatNameOf)).toEqual({ rows: {}, ghosts: [] });
  });

  it("改范围：那一行上逐字 diff，位置不动", () => {
    const target = targetOf(
      item({
        kind: "beat.range",
        target: { beatId: "b5" },
        payload: { beatId: "b5", rangeStart: 37, rangeEnd: 45 },
        base: { chapterId: "c3", rangeStart: 11, rangeEnd: 35 },
      }),
      beatWork(),
    );
    const shadow = liveShadowOf(shown(target), inChapter("c3"), beatNameOf);
    expect(shadow.ghosts).toEqual([]);
    const mark = shadow.rows["b5"];
    expect(mark?.of).toBe("changed");
    if (mark?.of !== "changed") throw new Error("上一条断言该拦住这里");
    expect(mark.fields).toHaveLength(1);
    // 改范围给的是 `range` 那一格，不是 `title`——画在行上的位置跟着它分。
    expect(mark.fields[0].key).toBe("range");
    expect(mark.fields[0].before).not.toBe(mark.fields[0].after);
  });

  it("拆：被拆的那一拍标出来，切出来的新拍排在它后面", () => {
    const target = targetOf(splitBeatItem(), splitWork());
    const shadow = liveShadowOf(shown(target), inChapter("sB"), splitNameOf);
    expect(shadow.rows["bB1"]).toEqual({ of: "focus", faint: false });
    expect(shadow.ghosts).toHaveLength(1);
    expect(shadow.ghosts[0].afterId).toBe("bB1");
    expect(shadow.ghosts[0].title).toBe("二段");
  });

  it("合：被并掉的那一拍红影，留下的那一拍标出来", () => {
    const target = targetOf(mergeBeatItem(), splitWork());
    const shadow = liveShadowOf(shown(target), inChapter("sA"), splitNameOf);
    expect(shadow.ghosts).toEqual([]);
    expect(shadow.rows["bA2"]).toEqual({ of: "focus", faint: false });
    expect(shadow.rows["bA3"]).toMatchObject({ of: "removed" });
  });
});

/* ==========================================================================
 * 只画该画的那一组
 * ========================================================================== */

describe("组", () => {
  it("挪到卷二：卷一那一组不画绿影", () => {
    const target = targetOf(
      item({
        kind: "chapter.move",
        target: { chapterId: "c3" },
        payload: { chapterId: "c3", volumeId: "v2", afterId: "c7" },
        base: { volumeId: "v1", siblings: ["c1", "c2", "c3"] },
      }),
      chapterWork(),
    );
    expect(liveShadowOf(shown(target), inVolume("v1"), chapterNameOf).ghosts).toEqual([]);
    expect(liveShadowOf(shown(target), inVolume(null), chapterNameOf).ghosts).toEqual([]);
    expect(liveShadowOf(shown(target), inVolume("v2"), chapterNameOf).ghosts).toHaveLength(1);
  });

  it("节拍那一族的绿影不画到章那一组上，反过来也一样", () => {
    const beatAdd = targetOf(
      item({
        kind: "beat.add",
        target: { chapterId: "c3", afterId: "b5" },
        payload: {
          beatId: "b9",
          chapterId: "c3",
          afterId: "b5",
          title: "火光",
          rangeStart: 37,
          rangeEnd: 45,
          color: "#64748b",
          tailFollowing: false,
        },
        base: {},
      }),
      beatWork(),
    );
    expect(liveShadowOf(shown(beatAdd), inVolume("v1"), beatNameOf).ghosts).toEqual([]);
    // 「c3」既是章 id 也是节拍那一组的组名，正好试一下两边没串。
    expect(liveShadowOf(shown(beatAdd), inVolume(null), beatNameOf).ghosts).toEqual([]);
  });

  it("拆节拍那一份不画到章那一棵树上（量词对不上）", () => {
    const target = targetOf(splitBeatItem(), splitWork());
    expect(liveShadowOf(shown(target), inVolume(null), splitNameOf)).toEqual(NO_SHADOW);
    expect(liveShadowOf(shown(target), inChapter("sB"), splitNameOf).ghosts).toHaveLength(1);
  });

  it("拆章那一份不画到节拍那一截上", () => {
    const target = targetOf(splitChapterItem(), splitWork());
    expect(liveShadowOf(shown(target), inChapter("sA"), splitNameOf)).toEqual(NO_SHADOW);
  });
});

/* ==========================================================================
 * 不该画的时候不画
 * ========================================================================== */

describe("不画", () => {
  it("没在看任何一条：什么都不画", () => {
    expect(liveShadowOf(shown(null), inVolume("v1"), chapterNameOf)).toEqual(NO_SHADOW);
  });

  it("正文那两类不落在列表上", () => {
    const text = "第一段。\n第二段有锚点在这里，收尾。\n第三段。";
    const target = targetOf(
      item({
        kind: "text.replace",
        target: { chapter_id: "c1", anchor: "锚点在这里" },
        payload: { text: "换成这一句" },
        base: { exists: true, chapter_id: "c1", text },
      }),
      work({ chapters: { c1: text } }),
    );
    expect(liveShadowOf(shown(target), inVolume("v1"), chapterNameOf)).toEqual(NO_SHADOW);
    expect(liveShadowOf(shown(target), inChapter("c1"), chapterNameOf)).toEqual(NO_SHADOW);
  });
});

/* ==========================================================================
 * 绿影摆在哪一行后面
 * ========================================================================== */

describe("ghostsAfter", () => {
  // `faint` 这一族不关心，一律给「正看着的那一层」。
  const shadow: LiveShadow = {
    rows: {},
    ghosts: [
      { afterId: "c7", title: "甲", note: "", moved: false, faint: false },
      { afterId: null, title: "乙", note: "", moved: false, faint: false },
      { afterId: "c7", title: "丙", note: "", moved: false, faint: false },
    ],
  };

  it("按「排在谁后面」分，顺序照原样", () => {
    expect(ghostsAfter(shadow, "c7").map((one) => one.title)).toEqual(["甲", "丙"]);
  });

  it("null 问的是这一组最前面那几行", () => {
    expect(ghostsAfter(shadow, null).map((one) => one.title)).toEqual(["乙"]);
  });

  it("不认识的行后面什么都没有", () => {
    expect(ghostsAfter(shadow, "c1")).toEqual([]);
  });
});

/* ==========================================================================
 * 正文色带上的候选范围（L4b）
 * ========================================================================== */

describe("正文候选范围", () => {
  /** 「青绫纸」那一章：b4 压第一段 [0,9)、b5 压第二段 [11,35)。 */
  const rangeItem = (rangeStart: number, rangeEnd: number) =>
    item({
      kind: "beat.range",
      target: { beatId: "b4" },
      payload: { beatId: "b4", rangeStart, rangeEnd },
      base: { beatId: "b4", chapterId: "c3", rangeStart: 0, rangeEnd: 9 },
    });

  it("改范围：旧范围红、新范围绿，红在前", () => {
    const target = targetOf(rangeItem(0, 5), beatWork());
    /*
      红在前是**这一层给渲染的承诺**，不是巧合：两段叠着时绿画在红上面，露出来的那截
      红正好是「要让出去的那一段」。倒过来摆，屏幕上就只剩一片红。
    */
    expect(liveBandsOf(shown(target), "c3", beatSpanOf)).toEqual([
      { of: "removed", start: 0, end: 9, faint: false },
      { of: "added", start: 0, end: 5, faint: false },
    ]);
  });

  it("改范围：作者翻到别的章就一段都不画", () => {
    const target = targetOf(rangeItem(0, 5), beatWork());
    // 范围是正文里的偏移，不认章的话这两段会画到作者正打开的任何一章上。
    expect(liveBandsOf(shown(target), "c1", beatSpanOf)).toEqual([]);
  });

  it("新添一拍带范围：只画绿", () => {
    const target = targetOf(
      item({
        kind: "beat.add",
        target: { chapterId: "c3", afterId: "b5" },
        payload: {
          beatId: "b9",
          chapterId: "c3",
          afterId: "b5",
          title: "火光",
          rangeStart: 37,
          rangeEnd: 45,
          color: "#64748b",
          tailFollowing: false,
        },
        base: {},
      }),
      beatWork(),
    );
    expect(liveBandsOf(shown(target), "c3", beatSpanOf)).toEqual([{ of: "added", start: 37, end: 45, faint: false }]);
  });

  it("新添一拍还没定范围：一段都不画", () => {
    const target = targetOf(
      item({
        kind: "beat.add",
        target: { chapterId: "c3", afterId: "b5" },
        payload: {
          beatId: "b9",
          chapterId: "c3",
          afterId: "b5",
          title: "火光",
          rangeStart: null,
          rangeEnd: null,
          color: "#64748b",
          tailFollowing: false,
        },
        base: {},
      }),
      beatWork(),
    );
    // 那一拍本来就还没压在正文上，画一段 [0,0) 的色带是替它编一个位置。
    expect(liveBandsOf(shown(target), "c3", beatSpanOf)).toEqual([]);
  });

  it("拆一拍：只画切点那条界", () => {
    const target = targetOf(splitBeatItem(), splitWork());
    expect(liveBandsOf(shown(target), "sB", beatSpanOf)).toEqual([{ of: "splitAt", at: 5, faint: false }]);
  });

  it("拆一章：同一条界，画在被拆那一章上", () => {
    const target = targetOf(splitChapterItem(), splitWork());
    expect(liveBandsOf(shown(target), "sA", beatSpanOf)).toEqual([{ of: "splitAt", at: 11, faint: false }]);
    expect(liveBandsOf(shown(target), "sB", beatSpanOf)).toEqual([]);
  });

  it("合两拍：被并掉那一拍的起点画一条要消失的界，不铺色", () => {
    /*
      `sA` 三拍：bA1 [0,5)、bA2 [5,9)、bA3 [11,14)。合 [bA2, bA3] 留下 bA2，没了的那
      一条界正好落在被并掉那一拍的起点（11）上。

      **不铺色**是定过的口径（`liveBandsOf` 抬头）：合完的新范围是并集，铺绿会把被并掉
      那几拍的红整个盖住，屏幕上只剩一片绿。拆画多出来的一条界、合画消失的那几条，
      两者对称。
    */
    expect(liveBandsOf(shown(targetOf(mergeBeatItem(), splitWork())), "sA", beatSpanOf)).toEqual([
      { of: "mergeAt", at: 11, faint: false },
    ]);
  });

  it("合两章：一条界都不画——章与章之间那条界不在任何一章的字里面", () => {
    expect(liveBandsOf(shown(targetOf(mergeChapterItem(), splitWork())), "sA", beatSpanOf)).toEqual([]);
  });

  it("合两拍：作者翻到别的章就不画", () => {
    // 被并掉那一拍在 `sA`，认章这一道闸挡的就是这一下。
    expect(liveBandsOf(shown(targetOf(mergeBeatItem(), splitWork())), "sB", beatSpanOf)).toEqual([]);
  });

  it("没有范围这一说的那几类：一段都不画", () => {
    const rename = targetOf(
      item({
        kind: "chapter.rename",
        target: { chapterId: "c1" },
        payload: { chapterId: "c1", title: "夜巡" },
        base: { title: "入司" },
      }),
      chapterWork(),
    );
    expect(liveBandsOf(shown(rename), "c1", beatSpanOf)).toEqual([]);
  });

  it("没在看任何一条：一段都不画", () => {
    expect(liveBandsOf(shown(null), "c3", beatSpanOf)).toEqual([]);
  });
});

/* ==========================================================================
 * 正文里节拍那一行小字标题的 diff、切过去滚到哪儿
 * ========================================================================== */

/**
 * 作者 2026-09-27：「节拍的 live mode 切换时，正文部分跳转到 beat 所在的开头，并且也要显示现在节拍的那个行上小字标题，也是在 diff
 * 的背景色和颜色里。」夹具同上一组：「青绫纸」那一章 b4「雨停」[0,9)、b5「未拆的信」[11,35)。
 */
describe("正文节拍标签 · diff 与滚到哪儿", () => {
  const addItem = (rangeStart: number | null, rangeEnd: number | null) =>
    item({
      kind: "beat.add",
      target: { chapterId: "c3", afterId: "b5" },
      payload: { beatId: "b9", chapterId: "c3", afterId: "b5", title: "火光", rangeStart, rangeEnd, color: "#64748b", tailFollowing: false },
      base: {},
    });
  const rangeItem = (beatId: "b4" | "b5", rangeStart: number, rangeEnd: number) =>
    item({
      kind: "beat.range",
      target: { beatId },
      payload: { beatId, rangeStart, rangeEnd },
      base:
        beatId === "b4"
          ? { beatId, chapterId: "c3", rangeStart: 0, rangeEnd: 9 }
          : { beatId, chapterId: "c3", rangeStart: 11, rangeEnd: 35 },
    });
  const labels = (target: LiveTarget, chapterId = "c3") => liveBeatLabelsOf(shown(target), chapterId, beatSpanOf, beatNameOf);

  it("新添（带范围）：新范围开头另画一行绿标签，写新那一拍的名字；滚到新范围开头", () => {
    const target = targetOf(addItem(37, 45), beatWork());
    expect(labels(target)).toEqual([{ of: "added", at: 37, title: "火光", faint: false }]);
    expect(liveBeatAnchorOf(target, "c3", beatSpanOf)).toBe(37);
    // 别的章：不画、不滚。
    expect(labels(target, "c1")).toEqual([]);
    expect(liveBeatAnchorOf(target, "c1", beatSpanOf)).toBeNull();
  });

  it("新添（没定范围）：正文里没有它那一行，不画；也对不准哪儿，不滚", () => {
    const target = targetOf(addItem(null, null), beatWork());
    expect(labels(target)).toEqual([]);
    expect(liveBeatAnchorOf(target, "c3", beatSpanOf)).toBeNull();
  });

  it("改范围、起点挪了：书里那一行（旧位置）画淡红，新起点另画一行绿的；滚到新范围开头", () => {
    const target = targetOf(rangeItem("b5", 37, 45), beatWork());
    expect(labels(target)).toEqual([
      { of: "movedFrom", beatId: "b5", faint: false },
      { of: "added", at: 37, title: "未拆的信", faint: false },
    ]);
    expect(liveBeatAnchorOf(target, "c3", beatSpanOf)).toBe(37);
  });

  it("改范围、起点没动（只改终点）：那一行原地画「改了」；滚到开头", () => {
    const target = targetOf(rangeItem("b4", 0, 5), beatWork());
    expect(labels(target)).toEqual([{ of: "changed", beatId: "b4", faint: false }]);
    expect(liveBeatAnchorOf(target, "c3", beatSpanOf)).toBe(0);
  });

  it("删除：那一行画删除；滚到它现在的开头", () => {
    const target = targetOf(
      item({ kind: "beat.remove", target: { beatId: "b5" }, payload: { beatId: "b5" }, base: { chapterId: "c3", title: "未拆的信" } }),
      beatWork(),
    );
    expect(labels(target)).toEqual([{ of: "removed", beatId: "b5", faint: false }]);
    expect(liveBeatAnchorOf(target, "c3", beatSpanOf)).toBe(11);
  });

  it("只挪次序：那一行原地画「改了」；滚到它现在的开头", () => {
    const target = targetOf(
      item({
        kind: "beat.move",
        target: { beatId: "b5" },
        payload: { beatId: "b5", chapterId: "c3", afterId: null },
        base: { chapterId: "c3", siblings: ["b4", "b5"] },
      }),
      beatWork(),
    );
    expect(labels(target)).toEqual([{ of: "changed", beatId: "b5", faint: false }]);
    expect(liveBeatAnchorOf(target, "c3", beatSpanOf)).toBe(11);
  });

  it("拆：切点另画一行绿的，写切出来那一拍的名字；滚到切点", () => {
    const target = targetOf(splitBeatItem(), splitWork());
    expect(liveBeatLabelsOf(shown(target), "sB", beatSpanOf, splitNameOf)).toEqual([
      { of: "added", at: 5, title: "二段", faint: false },
    ]);
    expect(liveBeatAnchorOf(target, "sB", beatSpanOf)).toBe(5);
  });

  it("合：被并掉那一拍的标签画删除；滚到合完那一段的开头（留下那一拍和被并掉那几拍里最早的起点，不是这一章第一拍）", () => {
    // `sA`：bA1 [0,5)、bA2 [5,9)、bA3 [11,14)；合 [bA2, bA3] 留下 bA2。
    const target = targetOf(mergeBeatItem(), splitWork());
    expect(liveBeatLabelsOf(shown(target), "sA", beatSpanOf, splitNameOf)).toEqual([
      { of: "removed", beatId: "bA3", faint: false },
    ]);
    expect(liveBeatAnchorOf(target, "sA", beatSpanOf)).toBe(5);
  });

  it("不是节拍那几类：不画、不滚", () => {
    const rename = targetOf(
      item({ kind: "chapter.rename", target: { chapterId: "c1" }, payload: { chapterId: "c1", title: "夜巡" }, base: { title: "入司" } }),
      chapterWork(),
    );
    expect(liveBeatLabelsOf(shown(rename), "c1", beatSpanOf, beatNameOf)).toEqual([]);
    expect(liveBeatAnchorOf(rename, "c1", beatSpanOf)).toBeNull();
    expect(liveBeatAnchorOf(null, "c3", beatSpanOf)).toBeNull();
  });

  it("走过的那几处带 faint（同色带那一层）", () => {
    const target = targetOf(addItem(37, 45), beatWork());
    expect(liveBeatLabelsOf([{ target, faint: true }], "c3", beatSpanOf, beatNameOf)).toEqual([
      { of: "added", at: 37, title: "火光", faint: true },
    ]);
  });
});

/* ==========================================================================
 * 计划节点与时刻两族的影子（L5）
 * ========================================================================== */

/**
 * 两根脉络、两层：
 * - `l1` 顶层 [n1 沈砚入巡夜司, n2 青绫私信, n4 当众揭穿]，`n1` 底下挂一个 `n1a`；
 * - `l2` 顶层 [m1 另一根]。
 *
 * 两根脉络的顶层 `parentId` 都是 `null`——认组只认 `parentId` 就会两根都画上绿影。
 */
const PLAN_NODES: PlanNodeNow[] = [
  { id: "n1", lineId: "l1", title: "沈砚入巡夜司", body: "以夜试入职。", parentId: null, afterId: null, textRefs: [], timePointId: null },
  { id: "n2", lineId: "l1", title: "青绫私信", body: "", parentId: null, afterId: "n1", textRefs: [], timePointId: null },
  { id: "n4", lineId: "l1", title: "当众揭穿", body: "", parentId: null, afterId: "n2", textRefs: [], timePointId: null },
  { id: "n1a", lineId: "l1", title: "夜试那一场", body: "", parentId: "n1", afterId: null, textRefs: [], timePointId: null },
  { id: "m1", lineId: "l2", title: "另一根", body: "", parentId: null, afterId: null, textRefs: [], timePointId: null },
];

/** 顶层 [p1 第一章, t1 那一夜, t2 第二天]，`p1` 底下挂一个 `t3`。 */
const TIME_POINTS: TimePointNow[] = [
  // t3 挂在 p1 底下：p1 是分组（只有分组能挂下级）。
  { id: "p1", kind: "folder", title: "第一章", description: "", parentId: null, afterId: null },
  { id: "t1", kind: "point", title: "那一夜", description: "", parentId: null, afterId: "p1" },
  { id: "t2", kind: "point", title: "第二天", description: "", parentId: null, afterId: "t1" },
  { id: "t3", kind: "point", title: "第三刻", description: "他们分开了。", parentId: "p1", afterId: null },
];

const treeWork = (): WorkText =>
  work({
    storyLine: (id) =>
      id === "l1" || id === "l2"
        ? {
            id,
            title: id === "l1" ? "主线" : "北衙旧案",
            color: "#5b8def",
            afterId: id === "l1" ? null : "l1",
            siblings: ["l1", "l2"],
            nodeCount: 0,
          }
        : undefined,
    planNode: (id) => PLAN_NODES.find((one) => one.id === id),
    timePoint: (id) => TIME_POINTS.find((one) => one.id === id),
    nodeBodies: { n1: "以夜试入职。" },
  });

const treeNameOf = (id: string): string | undefined =>
  PLAN_NODES.find((one) => one.id === id)?.title ?? TIME_POINTS.find((one) => one.id === id)?.title;

const inLine = (lineId: string, parentId: string | null): LiveGroup => ({
  in: "planNodes",
  lineId,
  parentId,
});
const underPoint = (parentId: string | null): LiveGroup => ({ in: "timePoints", parentId });

describe("计划节点四类", () => {
  const MINTED = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

  it("新添：绿影落在那一根脉络那一层，别的脉络和别的层一行都不画", () => {
    const target = targetOf(
      item({
        kind: "plan.node.add",
        target: { line_id: "l1", parent_id: null, after_id: "n1" },
        payload: { id: MINTED, title: "新节点", body: "正文" },
        base: { siblings: [{ id: "n1", title: "沈砚入巡夜司" }] },
      }),
      treeWork(),
    );
    expect(liveShadowOf(shown(target), inLine("l1", null), treeNameOf).ghosts).toEqual([
      // `newId`：同一轮里别的新节点挂在它底下、排在它后面时认它（C1 1.2）。
      { afterId: "n1", title: "新节点", note: "", moved: false, newId: MINTED, faint: false },
    ]);
    /*
      **两维都要比。** 只比 `parentId` 的话，`l2` 那一根的顶层（`parentId` 同样是 `null`）
      也会画上一行绿影——作者在另一根脉络上看见一个凭空多出来的节点。
    */
    expect(liveShadowOf(shown(target), inLine("l2", null), treeNameOf).ghosts).toEqual([]);
    // 只比 `lineId` 的话，`n1` 底下那一层也会画。
    expect(liveShadowOf(shown(target), inLine("l1", "n1"), treeNameOf).ghosts).toEqual([]);
  });

  it("挪动：原位置红影 + 新位置绿影，绿影上是它现在的名字", () => {
    const target = targetOf(
      item({
        kind: "plan.node.move",
        target: { id: "n4" },
        payload: { after_id: "n1" },
        base: { exists: true, parent_id: null, after_id: "n2" },
      }),
      treeWork(),
    );
    const shadow = liveShadowOf(shown(target), inLine("l1", null), treeNameOf);
    expect(shadow.rows).toEqual({ n4: { of: "removed", into: null, moved: true, faint: false } });
    // `node`：挪来的是哪一个节点（大纲那一行绿影要数它带着几个子节点，作者 10-07）。
    expect(shadow.ghosts).toEqual([{ afterId: "n1", title: "当众揭穿", note: "", moved: true, node: "n4", faint: false }]);
  });

  it("挪到别的上级 / 别的线（作者 10-07 新形状）：绿影只落在目标那一组里，原来那一组只剩原位的记号", () => {
    const target = targetOf(
      item({
        kind: "plan.node.move",
        target: { id: "n4" },
        payload: { line_id: "l1", parent_id: "n1", after_id: "n1a" },
        base: { exists: true, line_id: "l1", parent_id: null, after_id: "n2" },
      }),
      treeWork(),
    );
    const top = liveShadowOf(shown(target), inLine("l1", null), treeNameOf);
    expect(top.rows).toEqual({ n4: { of: "removed", into: null, moved: true, faint: false } });
    expect(top.ghosts).toEqual([]);
    const under = liveShadowOf(shown(target), inLine("l1", "n1"), treeNameOf);
    expect(under.ghosts).toEqual([{ afterId: "n1a", title: "当众揭穿", note: "", moved: true, node: "n4", faint: false }]);
  });

  it("删除：原行红影，不画绿影——那一行还在树上", () => {
    const target = targetOf(
      item({
        kind: "plan.node.remove",
        target: { id: "n2" },
        payload: {},
        base: { exists: true, id: "n2", title: "青绫私信", descendants: 0, text_ref_count: 0 },
      }),
      treeWork(),
    );
    const shadow = liveShadowOf(shown(target), inLine("l1", null), treeNameOf);
    expect(shadow.rows).toEqual({ n2: { of: "removed", into: null, moved: false, faint: false } });
    expect(shadow.ghosts).toEqual([]);
  });

  it("改正文：不落在树的行上——它画的是那一格字的前后", () => {
    const target = targetOf(
      item({
        kind: "plan.node.body",
        target: { id: "n1" },
        payload: { description: "改成新正文。" },
        base: { exists: true, body: "以夜试入职。" },
      }),
      treeWork(),
    );
    expect(liveShadowOf(shown(target), inLine("l1", null), treeNameOf)).toEqual(NO_SHADOW);
  });
});

describe("时刻四类", () => {
  it("新添：绿影落在那一层，顶层一行都不画", () => {
    const target = targetOf(
      item({
        kind: "time.point.add",
        target: { parent_id: "p1", after_id: "t3" },
        payload: { title: "初雪那夜" },
        base: { siblings: [{ id: "t3", title: "第三刻" }] },
      }),
      treeWork(),
    );
    expect(liveShadowOf(shown(target), underPoint("p1"), treeNameOf).ghosts).toEqual([
      { afterId: "t3", title: "初雪那夜", note: "", moved: false, faint: false },
    ]);
    expect(liveShadowOf(shown(target), underPoint(null), treeNameOf).ghosts).toEqual([]);
  });

  it("挪动：跨层挪，红影在原来那一层、绿影在新那一层", () => {
    const target = targetOf(
      item({
        kind: "time.point.move",
        target: { id: "t1" },
        payload: { parent_id: "p1", after_id: "t3" },
        base: { exists: true, parent_id: null, after_id: null },
      }),
      treeWork(),
    );
    const from = liveShadowOf(shown(target), underPoint(null), treeNameOf);
    expect(from.rows).toEqual({ t1: { of: "removed", into: null, moved: true, faint: false } });
    expect(from.ghosts).toEqual([]);

    const to = liveShadowOf(shown(target), underPoint("p1"), treeNameOf);
    expect(to.ghosts).toEqual([{ afterId: "t3", title: "那一夜", note: "", moved: true, faint: false }]);
  });

  it("删除：原行红影，不画绿影", () => {
    const target = targetOf(
      item({
        kind: "time.point.remove",
        target: { id: "t2" },
        payload: {},
        base: { exists: true, title: "第二天" },
      }),
      treeWork(),
    );
    const shadow = liveShadowOf(shown(target), underPoint(null), treeNameOf);
    expect(shadow.rows).toEqual({ t2: { of: "removed", into: null, moved: false, faint: false } });
    expect(shadow.ghosts).toEqual([]);
    expect(liveMarkLabel(shadow.rows["t2"], false)).toBe("要删掉");
    // 看历史修改时（已处理的卡 ↗）那一行早就删了：「删掉」（CONTROL 10-30）。
    expect(liveMarkLabel(shadow.rows["t2"], true)).toBe("删掉");
  });

  it("解散分组（H 单）：那一行红影、行尾说「解散」不说「要删掉」——里面的不删，接到它原来的位置", () => {
    const target = targetOf(
      item({
        kind: "time.folder.dissolve",
        target: { folderId: "p1" },
        payload: { folderId: "p1" },
        base: {
          exists: true,
          title: "第一章",
          description: "",
          parentId: null,
          position: 0,
          childIds: ["t3"],
          children: [{ id: "t3", title: "第三刻" }],
        },
      }),
      treeWork(),
    );
    const shadow = liveShadowOf(shown(target), underPoint(null), treeNameOf);
    expect(shadow.rows).toEqual({ p1: { of: "removed", into: null, moved: false, dissolved: true, faint: false } });
    expect(shadow.ghosts).toEqual([]);
    expect(liveMarkLabel(shadow.rows["p1"], false)).toBe("解散");
    expect(liveMarkLabel(shadow.rows["p1"], true)).toBe("解散");
  });

  it("改名：那一行上逐字 diff，不动位置", () => {
    const target = targetOf(
      item({
        kind: "time.point.rename",
        target: { id: "t1" },
        payload: { title: "初雪那夜" },
        base: { exists: true, title: "那一夜", description: "" },
      }),
      treeWork(),
    );
    const shadow = liveShadowOf(shown(target), underPoint(null), treeNameOf);
    expect(shadow.ghosts).toEqual([]);
    expect(shadow.rows["t1"]).toEqual({
      faint: false,
      of: "changed",
      fields: [{ key: "title", label: "标题", before: "那一夜", after: "初雪那夜" }],
    });
  });
});

/* ==========================================================================
 * 世界观那一族：资料卡、关系卡、写作守则（L7）
 * ========================================================================== */

const MATERIALS: MaterialNow[] = [
  { id: "m1", title: "唐代巡夜职掌摘录", useWhen: "写巡夜规矩时", body: "夜漏尽，街使巡行。", afterId: null },
  { id: "m2", title: "青绫与笺纸笔记", useWhen: "写纸张时", body: "青绫纸只在北衙内库里有。", afterId: "m1" },
];

const RELATIONS: RelationNow[] = [
  { id: "rel1", aId: "k1", bId: "k5", type: "怀疑", value: "", directed: true, description: "还不知道有这个人。" },
];

/** 概念卡现在叫什么。关系那一族的绿影要拿它拼两端。 */
const CARD_TITLES: Record<string, string> = {
  k1: "沈砚",
  k2: "巡夜司",
  k5: "程录事",
};

const worldWork = (): WorkText =>
  work({
    material: (id) => MATERIALS.find((one) => one.id === id),
    relation: (id) => RELATIONS.find((one) => one.id === id),
    // 新建关系要两端的卡都在；卡面这一族没有专门的查表，问的就是 `cardTextAt`。
    cardTextAt: (kind, id, at) =>
      kind === "concept" && at === null && CARD_TITLES[id] !== undefined
        ? `${CARD_TITLES[id]}的描述。`
        : undefined,
  });

const worldNameOf = (id: string): string | undefined =>
  CARD_TITLES[id] ?? MATERIALS.find((one) => one.id === id)?.title;

describe("资料卡两类", () => {
  it("编辑：那一行上逐字 diff，不动位置", () => {
    const target = targetOf(
      item({
        kind: "material.edit",
        target: { id: "m1" },
        payload: {
          materialId: "m1",
          before: { body: "夜漏尽，街使巡行。" },
          after: { body: "夜漏尽，街使巡行；火起先告左右巡。" },
        },
        base: { exists: true, before: { body: "夜漏尽，街使巡行。" } },
      }),
      worldWork(),
    );
    const shadow = liveShadowOf(shown(target), { in: "materials" }, worldNameOf);
    expect(shadow.ghosts).toEqual([]);
    expect(shadow.rows["m1"]).toEqual({
      faint: false,
      of: "changed",
      fields: [
        {
          key: "body",
          label: "正文",
          before: "夜漏尽，街使巡行。",
          after: "夜漏尽，街使巡行；火起先告左右巡。",
        },
      ],
    });
  });

  it("新增：落点后面一行绿影，名字从提议那一格来", () => {
    const target = targetOf(
      item({
        kind: "material.add",
        target: {},
        payload: {
          materialId: "m9",
          title: "新参考资料",
          body: "正文",
          useWhen: "什么时候",
          afterId: "m1",
        },
      }),
      worldWork(),
    );
    const shadow = liveShadowOf(shown(target), { in: "materials" }, worldNameOf);
    expect(shadow.rows).toEqual({});
    expect(shadow.ghosts).toEqual([{ afterId: "m1", title: "新参考资料", note: "", moved: false, faint: false }]);
  });
});

describe("关系卡两类", () => {
  const addItem = () =>
    item({
      kind: "relation.add",
      target: { a_id: "k1", b_id: "k2" },
      payload: { id: "rel9", type: "", value: "隶属", description: "受其旧例约束。", directed: true },
    });

  it("新建：两端的卡上各画一行绿影，写的是两端**现在**的名字", () => {
    const target = targetOf(addItem(), worldWork());
    /*
      判定层那两格给的是 **id**（`a_id: "k1"`），不是名字——照抄上去屏幕上会出现一行
      「k1 隶属 k2」。所以绿影上那两个名字是去书里查的。
    */
    const expected = [{ afterId: null, title: "沈砚 —隶属→ 巡夜司", note: "", moved: false, faint: false }];
    expect(liveShadowOf(shown(target), { in: "relations", cardId: "k1" }, worldNameOf).ghosts).toEqual(
      expected,
    );
    expect(liveShadowOf(shown(target), { in: "relations", cardId: "k2" }, worldNameOf).ghosts).toEqual(
      expected,
    );
  });

  it("新建：不沾边的那张卡上一行都不画", () => {
    const target = targetOf(addItem(), worldWork());
    expect(liveShadowOf(shown(target), { in: "relations", cardId: "k5" }, worldNameOf).ghosts).toEqual([]);
  });

  it("删除：两端的卡上都画红影，不画绿影", () => {
    const target = targetOf(
      item({
        kind: "relation.remove",
        target: { id: "rel1" },
        payload: {},
        base: { exists: true, a_id: "k1", b_id: "k5", type: "怀疑" },
      }),
      worldWork(),
    );
    for (const cardId of ["k1", "k5"]) {
      const shadow = liveShadowOf(shown(target), { in: "relations", cardId }, worldNameOf);
      expect(shadow.rows["rel1"]).toEqual({ of: "removed", into: null, moved: false, faint: false });
      expect(shadow.ghosts).toEqual([]);
    }
  });
});

/*
 * E 单（作者 10-15「建议做的全做」）：删概念卡那一行罩红、连带删掉的关系卡那几行跟着罩红；改别名 / 两端 / 方向那一份存原样的前后（`liveCardOf`）。
 */
describe("E 单 · 删概念卡、改别名 / 两端 / 方向", () => {
  const eWork = (): WorkText =>
    work({
      ...worldWork(),
      concept: (id) => (CARD_TITLES[id] === undefined ? undefined : { id, title: CARD_TITLES[id], type: "人物", aliases: id === "k1" ? ["老沈"] : [] }),
      conceptRelations: (id) => RELATIONS.filter((one) => one.aId === id || one.bId === id).map((one) => one.id),
      relation: (id) => {
        const found = RELATIONS.find((one) => one.id === id);
        return found === undefined ? undefined : { ...found, aliases: [] };
      },
      cardTextAt: (kind, id, at) =>
        at !== null
          ? undefined
          : kind === "concept" && CARD_TITLES[id] !== undefined
            ? `${CARD_TITLES[id]}的描述。`
            : kind === "relation" && id === "rel1"
              ? "还不知道有这个人。"
              : undefined,
    });
  const removeK1 = () =>
    targetOf(
      item({
        kind: "card.remove",
        target: { kind: "concept", id: "k1" },
        payload: {},
        base: {
          exists: true,
          id: "k1",
          title: "沈砚",
          type: "人物",
          relations: [{ id: "rel1", aId: "k1", bId: "k5", aTitle: "沈砚", bTitle: "程录事", value: "", type: "怀疑" }],
          mentions: 0,
        },
      }),
      eWork(),
    );

  it("删概念卡：卡片那一列那一行罩红「要删掉」；外键连带删掉的那张关系卡那一行也罩红——在哪一端的卡上看都是", () => {
    const target = removeK1();
    expect(liveShadowOf(shown(target), { in: "concepts" }, worldNameOf).rows["k1"]).toEqual({
      of: "removed",
      into: null,
      moved: false,
      faint: false,
    });
    for (const cardId of ["k1", "k5"]) {
      // 变异点：`withCascade` 不发——连带删掉的那一行没有记号，作者看见的是「删一张卡」，采纳下去少的是一张卡加一条关系。
      expect(liveShadowOf(shown(target), { in: "relations", cardId }, worldNameOf).rows["rel1"]).toEqual({
        of: "removed",
        into: null,
        moved: false,
        faint: false,
      });
    }
    // 不画绿影：删的东西没有新位置。
    expect(liveShadowOf(shown(target), { in: "concepts" }, worldNameOf).ghosts).toEqual([]);
  });

  it("改别名 / 两端 / 方向：`liveCardOf` 按这张卡认，交回存原样的那一份；别的卡、别的类没有", () => {
    const aliases = targetOf(
      item({
        kind: "card.fields",
        target: { kind: "concept", id: "k1" },
        payload: { aliases: ["老沈", "沈大人"] },
        base: { exists: true, kind: "concept", id: "k1", cardType: "人物", description: "沈砚的描述。", title: "沈砚", aliases: ["老沈"] },
      }),
      eWork(),
    );
    expect(liveCardOf(shown(aliases), "k1")).toEqual({ aliases: { before: ["老沈"], after: ["老沈", "沈大人"] }, faint: false });
    expect(liveCardOf(shown(aliases), "k5")).toBeNull();
    // 浅的那一层（本轮走过的）照样交出去，带着浅。
    expect(liveCardOf([{ target: aliases, faint: true }], "k1")?.faint).toBe(true);
    const ends = targetOf(
      item({
        kind: "card.fields",
        target: { kind: "relation", id: "rel1" },
        payload: { aId: "k1", bId: "k2" },
        base: { exists: true, kind: "relation", id: "rel1", cardType: "怀疑", description: "还不知道有这个人。", value: "", aId: "k1", bId: "k5", directed: true, aliases: [] },
      }),
      eWork(),
    );
    expect(liveCardOf(shown(ends), "rel1")).toEqual({
      ends: { before: { aId: "k1", bId: "k5" }, after: { aId: "k1", bId: "k2" } },
      faint: false,
    });
    // 原地改，那一行是「改动」（两端那一格在行上画，`WorldSettingRail.tsx` 的 `RelationRowEnd`）。
    expect(liveShadowOf(shown(ends), { in: "relations", cardId: "k1" }, worldNameOf).rows["rel1"]?.of).toBe("changed");
    expect(liveCardOf(shown(removeK1()), "k1")).toBeNull();
  });
});

describe("不落在列表上的那两族：认的是哪一条记录", () => {
  const cardWork = (): WorkText =>
    work({
      cardTextAt: (kind, id, at) =>
        kind === "concept" && CARD_TITLES[id] !== undefined
          ? at === "t3"
            ? `${CARD_TITLES[id]}，已受伤。`
            : `${CARD_TITLES[id]}的描述。`
          : undefined,
      cardExistence: (kind, id) =>
        kind === "concept" && CARD_TITLES[id] !== undefined
          ? { existsFrom: null, existsUntil: null }
          : undefined,
      // 区间的两头得是书里真有的时刻，否则判定层判「已经不在书里」。
      timePoint: (id) => TIME_POINTS.find((one) => one.id === id),
    });

  const describeItem = () =>
    item({
      kind: "card.description",
      target: { kind: "concept", id: "k1" },
      payload: { description: "巡夜司夜官，肩上带伤。" },
      base: { exists: true, kind: "concept", id: "k1", at: "t3", description: "沈砚，已受伤。" },
    });

  const existenceItem = () =>
    item({
      kind: "card.existence",
      target: { kind: "concept", id: "k1" },
      payload: { exists_from: "t2" },
      base: { exists: true, kind: "concept", id: "k1", exists_from: null, exists_until: null },
    });

  it("整格字换一份：问的是这一条自己，问别人回 null", () => {
    /*
      **认不住这一条就会画到别人头上**：世界观页上同时只开一张卡，而侧栏那一条说的
      可能是另一张——去掉 `subject` 这一比，正开着的那张卡上会出现另一张卡的描述
      对照，而两边都不报错（CONTROL 2026-09-18 拆掉它跑全量 3418 条一条没红）。
    */
    const target = targetOf(describeItem(), cardWork());
    expect(liveValueOf(shown(target), "k1")).toEqual({
      before: "沈砚，已受伤。",
      after: "巡夜司夜官，肩上带伤。",
      faint: false,
    });
    expect(liveValueOf(shown(target), "k2")).toBeNull();
  });

  it("改设定卡的几格（card.fields）带着的模板正文：描述那一块照「整格字换一份」画，字段那几行只剩分类、不画正文", () => {
    const target = targetOf(
      item({
        kind: "card.fields",
        target: { kind: "concept", id: "k1" },
        payload: { cardType: "势力", description: "宗旨：" },
        base: { exists: true, kind: "concept", id: "k1", cardType: "人物", description: `${CARD_TITLES["k1"]}的描述。` },
      }),
      { ...cardWork(), concept: (id) => (CARD_TITLES[id] === undefined ? undefined : { id, title: CARD_TITLES[id], type: "人物" }) },
    );
    expect(liveValueOf(shown(target), "k1")).toEqual({ before: `${CARD_TITLES["k1"]}的描述。`, after: "宗旨：", faint: false });
    expect(liveValueOf(shown(target), "k2")).toBeNull();
    expect(liveFieldsOf(shown(target), "k1").map((one) => one.key)).toEqual(["cardType"]);
  });

  it("改字段值（card.field_values，C2）：卡上那几格各一条，键是卡片组件认的 `field:<字段 id>`，标签字段名、前后是给人看的字；只认这一张卡", () => {
    /*
      卡片 / 浮窗 / 列表行（`variants/CardFieldValues.tsx`）拿 `fieldLiveDiffs(liveFieldsOf(层, 卡 id))` 取这几条、按 `fieldLiveKey(字段 id)`
      对到那一格上画「旧的划掉、新的绿」。这一条从提议走到那一串，问的是那一串长什么样——键、标签、前后哪一样错了，那一格都画不出来。
    */
    const target = targetOf(
      item({
        kind: "card.field_values",
        target: { kind: "concept", id: "k1" },
        payload: { at: null, values: { "f-tags": ["o-a", "o-b"], "f-side": null } },
        base: { exists: true, kind: "concept", id: "k1", at: null, values: { "f-tags": null, "f-side": "o-good" }, own: {} },
      }),
      {
        ...cardWork(),
        concept: (id) => (CARD_TITLES[id] === undefined ? undefined : { id, title: CARD_TITLES[id], type: "人物" }),
        cardCategories: [
          {
            id: "cat-person",
            kind: "concept",
            name: "人物",
            template: "",
            position: 0,
            description: "",
            fields: [
              { id: "f-side", name: "阵营", type: "single", options: [{ id: "o-good", label: "正派" }, { id: "o-bad", label: "反派" }] },
              { id: "f-tags", name: "标签", type: "multi", options: [{ id: "o-a", label: "甲" }, { id: "o-b", label: "乙" }] },
            ],
          },
        ],
        cardFieldValuesAt: (kind, id) => (kind === "concept" && id === "k1" ? { "f-side": "o-good" } : undefined),
      },
    );
    const diffs = liveFieldsOf(shown(target), "k1");
    expect(fieldLiveDiffs(diffs)).toEqual([
      // 清掉那一格：新的那一侧是空串（只画旧的划掉）。
      { key: fieldLiveKey("f-side"), label: "阵营", before: "正派", after: "", faint: false },
      // 多选顿号连。原来没填：旧的那一侧是空串（只画新的绿）。
      { key: fieldLiveKey("f-tags"), label: "标签", before: "", after: "甲、乙", faint: false },
    ]);
    expect(liveFieldsOf(shown(target), "k2")).toEqual([]);
  });

  it("原地改几格字：同样只认这一条自己", () => {
    const target = targetOf(existenceItem(), cardWork());
    expect(liveFieldsOf(shown(target), "k1").length).toBeGreaterThan(0);
    expect(liveFieldsOf(shown(target), "k2")).toEqual([]);
  });

  it("挪窝的那几类不走这两支——它们要画的是红影绿影，不是这一格前后", () => {
    const target = targetOf(
      item({
        kind: "material.add",
        target: {},
        payload: { materialId: "m9", title: "新参考资料", body: "正文", useWhen: "何时", afterId: "m1" },
      }),
      worldWork(),
    );
    expect(liveFieldsOf(shown(target), "m9")).toEqual([]);
    expect(liveValueOf(shown(target), "m9")).toBeNull();
  });
});

describe("写作守则", () => {
  it("新增：一行绿影，那一行字从 `text` 那一格来，不是 `title`", () => {
    const target = targetOf(
      item({
        kind: "writing.rule.add",
        target: {},
        payload: { ruleId: "r9", text: "别用比喻堆砌" },
      }),
      worldWork(),
    );
    /*
      守则那一族**没有 `title` 这一格**（`assessWritingRuleAdd` 摆的就是 `{ text }`）。
      一律问 `title` 的话，屏幕上是一行空白的绿影——看得见、读不出。
    */
    expect(liveShadowOf(shown(target), { in: "writingRules" }, worldNameOf).ghosts).toEqual([
      { afterId: null, title: "别用比喻堆砌", note: "", moved: false, faint: false },
    ]);
  });
});

/* ==========================================================================
 * 叠加：本轮走过的那几处留在屏幕上
 * ========================================================================== */

/**
 * 作者 2026-09-20：「比如我添加了五个设定卡片，在 T step 中看不到前 T-1 个 step 的内容。
 * 应该保持前 T-1 个 step 和最新的 T step 同时显示，前面的 T-1 个 step 可以是颜色非常浅的
 * diff，最后一个 step 是正常的 diff 显示。」
 *
 * 这一组问的是**影子这一层怎么叠**。「哪几处算走过的」「按什么次序给」是会话那一头的事
 * （`liveTrail` / `liveLayers`），判据在 `live-stream.test.tsx`。
 */
describe("叠加 · 前面走过的那几处留在屏幕上", () => {
  /** 改 `c1` 的名字。`faint` 由调用方说。 */
  const renameLayer = (chapterId: string, title: string, was: string, faint: boolean): LiveLayer => ({
    target: targetOf(
      item({
        id: `r-${chapterId}`,
        kind: "chapter.rename",
        target: { chapterId },
        payload: { chapterId, title },
        base: { title: was },
      }),
      chapterWork(),
    ),
    faint,
  });

  it("走到第 T 处时，前面那几处仍在屏幕上", () => {
    const shadow = liveShadowOf(
      [renameLayer("c1", "夜巡", "入司", true), renameLayer("c2", "改名册", "名册", false)],
      inVolume("v1"),
      chapterNameOf,
    );
    /*
      **两行都在**。只问当前那一行的话，「只显示最新一处」那一版照样绿——而那正是作者
      报的毛病。
    */
    expect(Object.keys(shadow.rows).sort()).toEqual(["c1", "c2"]);
  });

  it("前面那几处是浅的，当前这一处不是 —— 断的是两者不同，不是某个写死的值", () => {
    const shadow = liveShadowOf(
      [renameLayer("c1", "夜巡", "入司", true), renameLayer("c2", "改名册", "名册", false)],
      inVolume("v1"),
      chapterNameOf,
    );
    expect(shadow.rows["c1"]?.faint).toBe(true);
    expect(shadow.rows["c2"]?.faint).toBe(false);
    /*
      **两处一起断**。只断「前面那几处是浅的」，把 `faint` 写成恒 `true` 也绿——那时屏幕上
      每一处都浅，作者分不出他正在看哪一处。
    */
  });

  it("同一行落在两层里：浅的那一层盖不住正看着的那一层，**哪怕它排在后面**", () => {
    /*
      **「后面」这两个字是这一条的命门。** 层按队列次序给（= 卡片从上往下那一份），而
      正看着的那一条在那一份里排第几**不一定**——作者按「上一处」退回去看时，它排在前面，
      浅的那几层排在它后面。

      所以谁盖住谁只能按 `faint` 判，不能按先后判。头一版这条用例把浅的那一层摆在**前面**，
      于是「按先后」和「按 faint」给出同一个结果——把那条规矩整句删掉，这一组照样全绿
      （实跑过）。摆成浅的在后，它才咬得住。
    */
    const shadow = liveShadowOf(
      [renameLayer("c1", "夜巡", "入司", false), renameLayer("c1", "旧提法", "入司", true)],
      inVolume("v1"),
      chapterNameOf,
    );
    expect(shadow.rows["c1"]?.faint).toBe(false);
    const mark = shadow.rows["c1"];
    if (mark?.of !== "changed") throw new Error("该是改名那一档");
    expect(mark.fields[0]?.after).toBe("夜巡");
  });

  it("一条记录身上：浅的那一层同样盖不住正看着的那一层", () => {
    // 同上，`liveFieldsOf` / `liveValueOf` 那一支走的是 `pickLayer`，判据也是 `faint`。
    const fields = liveFieldsOf(
      [renameLayer("c1", "夜巡", "入司", false), renameLayer("c1", "旧提法", "入司", true)],
      "c1",
    );
    expect(fields.map((one) => [one.after, one.faint])).toEqual([["夜巡", false]]);
  });

  it("绿影也分层：浅的那几行跟着浅", () => {
    const added = (chapterId: string, faint: boolean): LiveLayer => ({
      target: targetOf(
        item({
          id: `a-${chapterId}`,
          kind: "chapter.add",
          target: { volumeId: "v1", afterId: "c1" },
          payload: {
            chapterId,
            volumeId: "v1",
            afterId: "c1",
            title: `新章${chapterId}`,
            text: "",
            outline: "",
          },
          base: {},
        }),
        chapterWork(),
      ),
      faint,
    });
    const shadow = liveShadowOf([added("c8", true), added("c9", false)], inVolume("v1"), chapterNameOf);
    expect(shadow.ghosts.map((one) => [one.title, one.faint])).toEqual([
      ["新章c8", true],
      ["新章c9", false],
    ]);
  });

  it("一层都没有：一个记号都不画", () => {
    expect(liveShadowOf([], inVolume("v1"), chapterNameOf)).toEqual(NO_SHADOW);
  });

  it("一条记录身上只画一层，取最后那一层 —— 同一格不叠两份前后", () => {
    /*
      这几格是「这一格从什么改成什么」。同一格叠两份前后，读出来是一句自相矛盾的话
      （「甲→乙」压着「甲→丙」）。所以这一支取最后一层，不折叠。
    */
    const fields = liveFieldsOf(
      [renameLayer("c1", "旧提法", "入司", true), renameLayer("c1", "夜巡", "入司", false)],
      "c1",
    );
    expect(fields.map((one) => [one.after, one.faint])).toEqual([["夜巡", false]]);
  });

  it("那张卡只在浅的那几层里出现：照浅的画，不是不画", () => {
    // 本轮动过它，屏幕上就得留着这件事——那正是「叠加」的意思。
    const fields = liveFieldsOf([renameLayer("c1", "夜巡", "入司", true)], "c1");
    expect(fields.map((one) => [one.after, one.faint])).toEqual([["夜巡", true]]);
  });
});

/* ==========================================================================
 * 提议卡 fe-newkinds：故事线、卷（全书各一列，没有分组这一维）
 * ========================================================================== */

describe("故事线、卷", () => {
  const lineNameOf = (id: string): string | undefined => ({ l1: "主线", l2: "北衙旧案" })[id];
  const volumeNameOf = (id: string): string | undefined => ({ v1: "卷一 · 青绫", v2: "卷二 · 未名" })[id];
  const lines: LiveGroup = { in: "storyLines" };
  const volumes: LiveGroup = { in: "volumes" };

  it("故事线新增：主线后面一行绿影，带提议里那一格颜色；卷那一列一行都不画", () => {
    const target = targetOf(
      item({
        kind: "story_line.add",
        target: { after_id: "l1" },
        payload: { id: "l9", title: "南市火案", color: "#d9822b" },
        base: { siblings: ["l1", "l2"] },
      }),
      treeWork(),
    );
    expect(liveShadowOf(shown(target), lines, lineNameOf)).toEqual({
      rows: {},
      ghosts: [{ afterId: "l1", title: "南市火案", note: "", moved: false, color: "#d9822b", newId: "l9", faint: false }],
    });
    expect(liveShadowOf(shown(target), volumes, volumeNameOf)).toEqual({ rows: {}, ghosts: [] });
  });

  it("故事线移动：原位罩红（挪走），最前面一行「挪到这里」，挪来的那一条不带颜色格", () => {
    const target = targetOf(
      item({ kind: "story_line.move", target: { id: "l2" }, payload: { after_id: null }, base: { siblings: ["l1", "l2"] } }),
      treeWork(),
    );
    expect(liveShadowOf(shown(target), lines, lineNameOf)).toEqual({
      rows: { l2: { of: "removed", into: null, moved: true, faint: false } },
      ghosts: [{ afterId: null, title: "北衙旧案", note: "", moved: true, faint: false }],
    });
  });

  it("故事线修改：那一行上线名逐字 diff；删除：那一行罩红", () => {
    const renamed = targetOf(
      item({ kind: "story_line.rename", target: { id: "l2" }, payload: { title: "北衙旧档" }, base: { exists: true, title: "北衙旧案" } }),
      treeWork(),
    );
    expect(liveShadowOf(shown(renamed), lines, lineNameOf).rows.l2).toEqual({
      of: "changed",
      fields: [{ key: "title", label: "线名", before: "北衙旧案", after: "北衙旧档" }],
      faint: false,
    });
    const removed = targetOf(
      item({ kind: "story_line.remove", target: { id: "l2" }, payload: {}, base: { exists: true, title: "北衙旧案", color: "#5b8def", position: 1 } }),
      treeWork(),
    );
    expect(liveShadowOf(shown(removed), lines, lineNameOf).rows.l2).toEqual({
      of: "removed",
      into: null,
      moved: false,
      faint: false,
    });
  });

  it("卷新增：卷一后面一行绿影；卷移动：原位罩红、新位置一行「挪到这里」；线那一列一行都不画", () => {
    const added = targetOf(
      item({
        kind: "volume.add",
        target: { afterId: "v1" },
        payload: { volumeId: "v9", afterId: "v1", title: "卷三 · 南市", outline: "" },
        base: { siblings: ["v1", "v2"] },
      }),
      chapterWork(),
    );
    expect(liveShadowOf(shown(added), volumes, volumeNameOf)).toEqual({
      rows: {},
      // 新添的一卷带上它自己的 id 和卷纲（这一条卷纲是空串）；挪来的那一卷（下面）不带。
      ghosts: [{ afterId: "v1", title: "卷三 · 南市", note: "", moved: false, faint: false, add: { id: "v9", outline: "" } }],
    });
    expect(liveShadowOf(shown(added), lines, lineNameOf)).toEqual({ rows: {}, ghosts: [] });
    const moved = targetOf(
      item({ kind: "volume.move", target: { volumeId: "v2" }, payload: { volumeId: "v2", afterId: null }, base: { siblings: ["v1", "v2"] } }),
      chapterWork(),
    );
    expect(liveShadowOf(shown(moved), volumes, volumeNameOf)).toEqual({
      rows: { v2: { of: "removed", into: null, moved: true, faint: false } },
      ghosts: [{ afterId: null, title: "卷二 · 未名", note: "", moved: true, faint: false }],
    });
  });
});

describe("新添的那一个带的字段值、作用描述和模板（C2 B 步）：绿影带出去", () => {
  const DIR = {
    id: "f-dir",
    name: "方向",
    type: "single" as const,
    options: [
      { id: "o-up", label: "↗ 上行" },
      { id: "o-down", label: "↘ 下行" },
    ],
  };
  /** `treeWork` 那一本，`l1` 套着「方向」那一份模板。 */
  const fieldTree = (): WorkText => {
    const base = treeWork();
    return { ...base, storyLine: (id) => { const line = base.storyLine(id); return line === undefined ? undefined : { ...line, fields: id === "l1" ? [DIR] : [] }; } };
  };

  it("新添节点带值：那一行绿影带 `values`（存 id，渲染那一头按线的模板画小标签）；不带值的老样子没有这一格", () => {
    const withValues = targetOf(
      item({
        kind: "plan.node.add",
        target: { line_id: "l1", parent_id: null, after_id: "n1" },
        payload: { id: "01ARZ3NDEKTSV4RRFFQ69G5FAV", title: "新节点", body: "", values: { "f-dir": "o-down" } },
        base: {},
      }),
      fieldTree(),
    );
    expect(liveShadowOf(shown(withValues), inLine("l1", null), treeNameOf).ghosts).toEqual([
      { afterId: "n1", title: "新节点", note: "", moved: false, newId: "01ARZ3NDEKTSV4RRFFQ69G5FAV", values: { "f-dir": "o-down" }, faint: false },
    ]);
    const plain = targetOf(
      item({
        kind: "plan.node.add",
        target: { line_id: "l1", parent_id: null, after_id: "n1" },
        payload: { id: "01ARZ3NDEKTSV4RRFFQ69G5FAV", title: "新节点", body: "" },
        base: {},
      }),
      fieldTree(),
    );
    expect(liveShadowOf(shown(plain), inLine("l1", null), treeNameOf).ghosts[0]).not.toHaveProperty("values");
  });

  it("新添故事线带作用描述和模板：那一颗绿影带 `line`；挪来的线不带", () => {
    const target = targetOf(
      item({
        kind: "story_line.add",
        target: { after_id: "l1" },
        payload: { id: "l9", title: "南市火案", color: "#d9822b", description: "火案那一路", fields: [DIR] },
        base: { siblings: ["l1", "l2"] },
      }),
      treeWork(),
    );
    expect(liveShadowOf(shown(target), { in: "storyLines" }, () => undefined).ghosts).toEqual([
      {
        afterId: "l1",
        title: "南市火案",
        note: "",
        moved: false,
        color: "#d9822b",
        newId: "l9",
        line: { description: "火案那一路", fields: [DIR] },
        faint: false,
      },
    ]);
  });

  it("新建关系带字段值：两端卡上那一行绿影带 `fieldCells`（字段名、选项文字，照分类的模板先后），没填的不带", () => {
    const book: WorkText = {
      ...worldWork(),
      cardCategories: [
        {
          id: "cat-tie",
          kind: "relation",
          name: "师徒",
          template: "",
          position: 0,
          description: "",
          fields: [
            { id: "f-trust", name: "信任", type: "single", options: [{ id: "o-hi", label: "高" }, { id: "o-lo", label: "低" }] },
            { id: "f-note", name: "备注", type: "text", options: [] },
          ],
        },
      ],
    };
    const target = targetOf(
      item({
        kind: "relation.add",
        target: { a_id: "k1", b_id: "k2" },
        payload: { id: "rel9", type: "师徒", value: "传授", description: "", directed: true, values: { "f-note": "", "f-trust": "o-hi" } },
      }),
      book,
    );
    const ghosts = liveShadowOf(shown(target), { in: "relations", cardId: "k1" }, worldNameOf).ghosts;
    expect(ghosts).toHaveLength(1);
    expect(ghosts[0].fieldCells).toEqual([{ key: "field:f-trust", label: "信任", value: "高" }]);
  });
});
