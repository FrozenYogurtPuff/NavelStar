import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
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
import {
  assess,
  changeKinds,
  PLAN_MOVE_INTO_OWN_SUBTREE,
  textPlacement,
  type BeatNow,
  type ChapterNow,
  type MaterialNow,
  type PlanNodeNow,
  type RelationNow,
  type TimePointNow,
  type VolumeNow,
  type WorkText,
} from "./changeList";
import { isUnlocatable, liveTargetOf, type LivePaint, type LivePlace } from "./liveTarget";
// 设定卡的分类那五类（D，作者 10-14）的夹具，同 `changeList.test.ts` 那一份。
import {
  addCategoryItem,
  categoryWork,
  fieldsCategoryItem,
  moveCategoryItem,
  NEW_CATEGORY_ID,
  removeCategoryItem,
  renameCategoryItem,
} from "./cardCategoryChanges.testkit";
import type { FieldDef, FieldValue } from "./types";

/**
 * **判定那一层包成 `vi.fn`，真实现照跑。**
 *
 * 下面「没有第二份解析」那一节要证明的不是「结果碰巧对」——逐字抄一份 payload 解析
 * 进 `liveTarget.ts`，结果一样对。要问的是「它到底走没走判定层那条路」，只有模块探针
 * 答得了（只比输出拦不住逐字副本）。
 *
 * 包的是真实现，所以这个文件里别的断言一条都不受影响。
 */
vi.mock("./changeList", async (importOriginal) => {
  const real = await importOriginal<typeof import("./changeList")>();
  return { ...real, assess: vi.fn(real.assess), textPlacement: vi.fn(real.textPlacement) };
});

/* ==========================================================================
 * 夹具：形状照 `changeList.test.ts`，一本书一族
 * ========================================================================== */

/** 一条 `ChangeItemView`，只有被测的那几个字段值得写出来。 */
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
    // 缺省一律「查不到」：一个「安全」的兜底值会让「它还在不在」永远成立，
    // 定位不住那几支就再也测不出来了（同 `changeList.test.ts` 的那份夹具）。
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

function cardsAt(table: Record<string, string>): WorkText["cardTextAt"] {
  return (kind, id, at) => table[`${kind}:${id}@${at ?? ""}`];
}

/* ---- 正文 ---- */

/** 「锚点在这里」在第二段里恰好一处：[9, 14)。 */
const C1_TEXT = "第一段。\n第二段有锚点在这里，收尾。\n第三段。";
const ANCHOR = "锚点在这里";
const ANCHOR_AT = C1_TEXT.indexOf(ANCHOR);

function textWork(overrides: Partial<WorkText> = {}): WorkText {
  return work({ chapters: { c1: C1_TEXT }, ...overrides });
}

function replaceItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "tr1",
    kind: "text.replace",
    target: { chapter_id: "c1", anchor: ANCHOR },
    payload: { text: "换成这一句" },
    base: { exists: true, chapter_id: "c1", text: C1_TEXT },
    ...overrides,
  });
}

function insertItem(overrides: Partial<ChangeItemView> = {}): ChangeItemView {
  return item({
    id: "ti1",
    kind: "text.insert",
    target: { chapter_id: "c1" },
    payload: { text: "\n第四段。" },
    base: { exists: true, chapter_id: "c1", text: C1_TEXT },
    ...overrides,
  });
}

/* ---- 时间轴 / 计划树 / 关系 / 卡面 ---- */

function point(one: Partial<TimePointNow> & { id: string; title: string }): TimePointNow {
  return { kind: "point", description: "", parentId: null, afterId: null, ...one };
}

const POINTS = [
  // t3 挂在它底下：它是分组（只有分组能挂下级）。
  point({ id: "p1", title: "第一章", kind: "folder" }),
  point({ id: "t1", title: "那一夜" }),
  point({ id: "t2", title: "第二天", afterId: "t1" }),
  point({ id: "t3", title: "第三刻", parentId: "p1", description: "他们分开了。" }),
];

function planNodeAt(one: Partial<PlanNodeNow> & { id: string; title: string }): PlanNodeNow {
  return { lineId: "l1", body: "", parentId: null, afterId: null, textRefs: [], timePointId: null, ...one };
}

const NODES = [
  planNodeAt({ id: "n1", title: "沈砚入巡夜司", body: "以夜试入职。" }),
  planNodeAt({ id: "n2", title: "青绫私信", afterId: "n1" }),
  planNodeAt({ id: "n4", title: "当众揭穿", afterId: "n2" }),
];

const RELATIONS: RelationNow[] = [
  { id: "r1", aId: "k1", bId: "k5", type: "怀疑", value: "", directed: true, description: "还不知道有这个人。" },
];

/**
 * 对应正文那三类：n1 带两段（ref-1 第1章整章；ref-2 第2章那个节拍，挂在「那一夜」），c1、c2 两章在。其余同 `treeWork`。
 */
function refTreeWork(): WorkText {
  const refs = [
    { id: "ref-1", position: 0, from: { chapterId: "c1", beatId: null }, to: { chapterId: "c1", beatId: null }, timePointId: null },
    { id: "ref-2", position: 1, from: { chapterId: "c2", beatId: "b3" }, to: { chapterId: "c2", beatId: "b3" }, timePointId: "t1" },
  ];
  const chapter = (id: string, title: string): ChapterNow => ({
    id, title, label: title, volumeId: null, afterId: null, siblings: [id], hasBeats: false, beats: [], hasTextRefs: true, outline: "",
  });
  return treeWork({
    planNode: (id) => {
      const node = NODES.find((one) => one.id === id);
      return node !== undefined && id === "n1" ? { ...node, textRefs: refs } : node;
    },
    chapter: (id) => (id === "c1" ? chapter("c1", "第1章 入司") : id === "c2" ? chapter("c2", "第2章 名册") : undefined),
    beat: (id) =>
      id === "b3"
        ? { id: "b3", chapterId: "c2", title: "旧档", rangeStart: null, rangeEnd: null, color: "#5b8def", tailFollowing: false, afterId: null, siblings: ["b3"] }
        : undefined,
  });
}

/** 时间轴 + 计划树 + 关系 + 三张概念卡（卡面这一族没有专门的查表，问的就是 `cardTextAt`）。 */
function treeWork(overrides: Partial<WorkText> = {}): WorkText {
  return work({
    timePoint: (id) => POINTS.find((one) => one.id === id),
    planNode: (id) => NODES.find((one) => one.id === id),
    relation: (id) => RELATIONS.find((one) => one.id === id),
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
    cardExistence: (kind, id) =>
      kind === "concept" && id === "k1" ? { existsFrom: null, existsUntil: null } : undefined,
    cardTextAt: cardsAt({
      "concept:k1@": "巡夜司夜官。",
      "concept:k1@t3": "巡夜司夜官，已受伤。",
      "concept:k2@": "南衙下属。",
      "concept:k5@": "北衙录事。",
    }),
    nodeBodies: { n1: "以夜试入职。" },
    ...overrides,
  });
}

/**
 * 字段值（C2）那一本：沈砚（k1）是「人物」，「人物」有单选「阵营」（正派 / 反派）和任意值「境界」；在「第三刻」（t3）那一刻境界「筑基」、
 * 阵营「正派」，最初那一份只写了境界「练气」。
 */
function fieldWork(overrides: Partial<WorkText> = {}): WorkText {
  const table: Record<string, Record<string, FieldValue>> = {
    "concept:k1@t3": { "f-rank": "筑基", "f-side": "o-good" },
    "concept:k1@": { "f-rank": "练气" },
  };
  return treeWork({
    concept: (id) => (id === "k1" ? { id, title: "沈砚", type: "人物" } : undefined),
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
          { id: "f-rank", name: "境界", type: "text", options: [] },
        ],
      },
    ],
    cardFieldValuesAt: (kind, id, at) => (kind === "concept" && id === "k1" ? table[`${kind}:${id}@${at ?? ""}`] ?? {} : undefined),
    ...overrides,
  });
}

/** 后端在提议那一刻就铸好的那个 ULID。 */
const MINTED = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

/* ---- 稿子那一族 ---- */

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

/** 两卷：卷一 [c1 入司, c2 名册, c3 青绫纸]，卷二 [c7 旧档重启, c8 认纸]。 */
function chapterWork(overrides: Partial<WorkText> = {}): WorkText {
  const titles: Record<string, string> = {
    c1: "入司",
    c2: "名册",
    c3: "青绫纸",
    c7: "旧档重启",
    c8: "认纸",
  };
  const layout: Record<string, string[]> = { v1: ["c1", "c2", "c3"], v2: ["c7", "c8"] };
  const table: Record<string, ChapterNow> = {};
  for (const [volumeId, order] of Object.entries(layout)) {
    order.forEach((id, index) => {
      table[id] = chapterNow({
        id,
        title: titles[id],
        volumeId,
        afterId: index === 0 ? null : order[index - 1],
        siblings: order,
      });
    });
  }
  return work({ volume: volumeNow, chapter: (id) => table[id], ...overrides });
}

function materialNow(one: Partial<MaterialNow> & { id: string; title: string }): MaterialNow {
  return { useWhen: "", body: "", afterId: null, ...one };
}

function materialWork(overrides: Partial<WorkText> = {}): WorkText {
  return work({
    material: (id) =>
      id === "m1"
        ? materialNow({ id: "m1", title: "巡夜司规矩", body: "旧例照抄。", useWhen: "写值夜" })
        : undefined,
    ...overrides,
  });
}

/* ---- 节拍 ---- */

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

/**
 * 同一条拆章提议，但 `base` 换成了**另一章**的结构——等价于提议之后作者把雨夜那一章
 * 改过了。`structureVerdict` 判 `drifted` 且不给采纳，拆分点落在哪儿说不准。
 */
function driftedSplitItem(): ChangeItemView {
  const other = chapterStructureOf(splitBookNow, "sB");
  return { ...splitChapterItem(), base: other as unknown as ChangeItemView["base"] };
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
 * 29 类的对照表
 * ========================================================================== */

/** 落点里的 `write` 那一支，写一次省得下面重复 29 遍。 */
const atWrite = (chapterId: string | null, beatId: string | null = null): LivePlace => ({
  page: "write",
  chapterId,
  beatId,
});
const atTree = (lineId: string, nodeId: string | null): LivePlace => ({
  page: "plan",
  planPane: "tree",
  lineId,
  nodeId,
});
const atTimeline = (timeNodeId: string | null): LivePlace => ({
  page: "plan",
  planPane: "timeline",
  timeNodeId,
});
/** `conceptId` 为 `null` 是「不动作者当前选中的那张卡」——新建那一类（`card.add`）就是它。 */
const atConcept = (conceptId: string | null, worldTimeId?: string | null): LivePlace => ({
  page: "world",
  worldPane: "setting",
  settingView: "concept",
  conceptId,
  relationId: null,
  ...(worldTimeId === undefined ? {} : { worldTimeId }),
});
const atRelation = (relationId: string): LivePlace => ({
  page: "world",
  worldPane: "setting",
  settingView: "relation",
  conceptId: null,
  relationId,
});
const atMaterial = (materialId: string | null): LivePlace => ({
  page: "world",
  worldPane: "material",
  materialId,
});

/** 笔记那 8 类（G 单）的书：「旧稿」里一条笔记，「空的」空着。 */
function noteWork(): WorkText {
  return work({
    note: (id) => (id === "n1" ? { body: "青绫纸的来历", folderId: "f1", createdAt: "t0", updatedAt: "t1" } : undefined),
    noteFolder: (id) =>
      id === "f1"
        ? { title: "旧稿", parentId: null, notes: 1, folders: 0 }
        : id === "f3"
          ? { title: "空的", parentId: null, notes: 0, folders: 0 }
          : undefined,
  });
}

type Case = {
  item: ChangeItemView;
  work: WorkText;
  place: LivePlace;
  /** 画什么里**逐类不同**的那几格。字段族的旧值新值另有一节逐条断。 */
  paint: Partial<LivePaint> & Record<string, unknown>;
};

/**
 * 一类一行，29 行。
 *
 * `place` 整个 `toEqual`——「跳到哪一页、哪一格、选中谁」错一格，作者就看着另一屏
 * 找不到 diff。`paint` 只摆逐类不同的那几格（画哪一族、改的是哪条记录、原位置 / 新
 * 位置），字段的旧值新值在下面「原样从判定层带出来」那一节整族断。
 */
const CASES: Record<string, Case> = {
  /* ---- 正文 2 ---- */
  "text.replace": {
    item: replaceItem(),
    work: textWork(),
    place: atWrite("c1"),
    paint: {
      of: "manuscript",
      span: { chapterId: "c1", start: ANCHOR_AT, end: ANCHOR_AT + ANCHOR.length },
      text: "换成这一句",
    },
  },
  "text.insert": {
    item: insertItem(),
    work: textWork(),
    place: atWrite("c1"),
    paint: {
      of: "manuscript",
      // 追加落在章末：一个点，不是一段。
      span: { chapterId: "c1", start: C1_TEXT.length, end: C1_TEXT.length },
      text: "\n第四段。",
    },
  },

  /* ---- 故事计划节点 4 ---- */
  "plan.node.body": {
    item: item({
      id: "nb1",
      kind: "plan.node.body",
      target: { id: "n1" },
      payload: { description: "改成新正文。" },
      base: { exists: true, body: "以夜试入职。" },
    }),
    work: treeWork(),
    place: atTree("l1", "n1"),
    paint: { of: "value", subject: "n1", before: "以夜试入职。", after: "改成新正文。" },
  },
  "plan.node.add": {
    item: item({
      id: "pa1",
      kind: "plan.node.add",
      target: { line_id: "l1", parent_id: null, after_id: "n1" },
      payload: { id: MINTED, title: "新节点", body: "正文" },
      base: { siblings: [{ id: "n1", title: "沈砚入巡夜司" }] },
    }),
    work: treeWork(),
    /*
      新节点还不在书里：落到那根脉络、**选中提议铸好的那个 id**（作者 10-15：节点详情要画出这个新节点，`ProposedNodeDetails`）。~~不选中一个
      不存在的 id（`nodeId: null`）~~——详情那一栏就停在作者原来选的那一个上，新节点写了什么看不到。
    */
    place: atTree("l1", MINTED),
    paint: {
      of: "fields",
      subject: MINTED,
      from: null,
      to: { in: "planNodes", lineId: "l1", parentId: null, afterId: "n1" },
    },
  },
  "plan.node.remove": {
    item: item({
      id: "pr1",
      kind: "plan.node.remove",
      target: { id: "n2" },
      payload: {},
      base: { exists: true, id: "n2", title: "青绫私信", descendants: 0, text_ref_count: 0 },
    }),
    work: treeWork(),
    place: atTree("l1", "n2"),
    paint: {
      of: "fields",
      subject: "n2",
      from: { in: "planNodes", lineId: "l1", parentId: null, afterId: "n1" },
      to: null,
    },
  },
  /* ---- 对应正文 3（作者 10-05）：落到计划树、选中那个节点；加排在它最后一段后面，删记它前面那一段，改原地 ---- */
  "plan.node.ref.add": {
    item: item({
      id: "ra1",
      kind: "plan.node.ref.add",
      target: { node_id: "n1" },
      payload: { id: "ref-new", from_chapter_id: "c1", from_beat_id: null, to_chapter_id: "c2", to_beat_id: null, time_point_id: null },
      base: { exists: true, node_id: "n1", title: "沈砚入巡夜司", ref_ids: ["ref-1", "ref-2"] },
    }),
    work: refTreeWork(),
    place: atTree("l1", "n1"),
    paint: { of: "fields", subject: "ref-new", from: null, to: { in: "textRefs", nodeId: "n1", afterId: "ref-2" } },
  },
  "plan.node.ref.update": {
    item: item({
      id: "ru1",
      kind: "plan.node.ref.update",
      target: { node_id: "n1", ref_id: "ref-1" },
      payload: { from_chapter_id: "c1", from_beat_id: null, to_chapter_id: "c2", to_beat_id: null, time_point_id: null },
      base: {
        exists: true, node_id: "n1", title: "沈砚入巡夜司", ref_id: "ref-1", position: 0,
        from_chapter_id: "c1", from_beat_id: null, to_chapter_id: "c1", to_beat_id: null, time_point_id: null,
      },
    }),
    work: refTreeWork(),
    place: atTree("l1", "n1"),
    paint: { of: "fields", subject: "ref-1", from: null, to: null },
  },
  "plan.node.ref.remove": {
    item: item({
      id: "rr1",
      kind: "plan.node.ref.remove",
      target: { node_id: "n1", ref_id: "ref-2" },
      payload: {},
      base: {
        exists: true, node_id: "n1", title: "沈砚入巡夜司", ref_id: "ref-2", position: 1,
        from_chapter_id: "c2", from_beat_id: "b3", to_chapter_id: "c2", to_beat_id: "b3", time_point_id: "t1",
      },
    }),
    work: refTreeWork(),
    place: atTree("l1", "n1"),
    paint: { of: "fields", subject: "ref-2", from: { in: "textRefs", nodeId: "n1", afterId: "ref-1" }, to: null },
  },
  "plan.node.move": {
    item: item({
      id: "pm1",
      kind: "plan.node.move",
      target: { id: "n4", after_id: "写错的那一格" },
      payload: { after_id: "n1" },
      base: { exists: true, parent_id: null, after_id: "n2" },
    }),
    work: treeWork(),
    place: atTree("l1", "n4"),
    paint: {
      of: "fields",
      subject: "n4",
      // 老提议（只有 `after_id`）：同一层里换先后，脉络和上级是它现在那两个。新形状跨层 / 跨线那几条在下面「挪计划节点」那一节。
      from: { in: "planNodes", lineId: "l1", parentId: null, afterId: "n2" },
      to: { in: "planNodes", lineId: "l1", parentId: null, afterId: "n1" },
    },
  },
  // 改计划节点的标题 / 时间（作者 10-07，第 45 类）：原地改，两头没有位置；跳到那条线、选中它。
  "plan.node.fields": {
    item: item({
      id: "pf1",
      kind: "plan.node.fields",
      target: { id: "n4" },
      payload: { title: "当众拆穿" },
      base: { exists: true, title: "当众揭穿", timePointId: null },
    }),
    work: treeWork(),
    place: atTree("l1", "n4"),
    paint: {
      of: "fields",
      subject: "n4",
      from: null,
      to: null,
      before: { title: { label: "标题", value: "当众揭穿" } },
      after: { title: { label: "标题", value: "当众拆穿" } },
    },
  },

  /* ---- 时间轴 4 ---- */
  "time.point.rename": {
    item: item({
      id: "tpr1",
      kind: "time.point.rename",
      target: { id: "t1" },
      payload: { title: "初雪那夜" },
      base: { exists: true, title: "那一夜", description: "" },
    }),
    work: treeWork(),
    place: atTimeline("t1"),
    paint: { of: "fields", subject: "t1", from: null, to: null },
  },
  "time.point.move": {
    item: item({
      id: "tpm1",
      kind: "time.point.move",
      target: { id: "t1" },
      payload: { parent_id: "p1", after_id: "t3" },
      base: { exists: true, parent_id: null, after_id: null },
    }),
    work: treeWork(),
    place: atTimeline("t1"),
    paint: {
      of: "fields",
      subject: "t1",
      from: { in: "timePoints", parentId: null, afterId: null },
      to: { in: "timePoints", parentId: "p1", afterId: "t3" },
    },
  },
  "time.point.remove": {
    item: item({
      id: "tpd1",
      kind: "time.point.remove",
      target: { id: "t2" },
      payload: {},
      base: { exists: true, title: "第二天" },
    }),
    work: treeWork(),
    place: atTimeline("t2"),
    paint: {
      of: "fields",
      subject: "t2",
      from: { in: "timePoints", parentId: null, afterId: "t1" },
      to: null,
    },
  },
  "time.point.add": {
    item: item({
      id: "tpa1",
      kind: "time.point.add",
      target: { parent_id: "p1", after_id: "t3" },
      payload: { title: "初雪那夜" },
      base: { siblings: [{ id: "t3", title: "第三刻" }] },
    }),
    work: treeWork(),
    // 新时刻还不在书里。
    place: atTimeline(null),
    paint: {
      of: "fields",
      // 这一支的 payload 里可以没有 id（`ChangeApply.timePointAdd` 那一段）：不编一个。
      subject: "",
      from: null,
      to: { in: "timePoints", parentId: "p1", afterId: "t3" },
    },
  },

  /* ---- 卡面版本 2 ---- */
  "card.description": {
    item: item({
      id: "cd1",
      kind: "card.description",
      target: { kind: "concept", id: "k1" },
      payload: { description: "改后的描述。" },
      base: { exists: true, kind: "concept", id: "k1", at: "t3", description: "巡夜司夜官，已受伤。" },
    }),
    work: treeWork(),
    // 跳过去落到**提议说的那一刻**，不是作者现在停的那一刻。
    place: atConcept("k1", "t3"),
    paint: {
      of: "value",
      subject: "k1",
      before: "巡夜司夜官，已受伤。",
      after: "改后的描述。",
    },
  },
  "card.existence": {
    item: item({
      id: "ce1",
      kind: "card.existence",
      target: { kind: "concept", id: "k1" },
      payload: { exists_from: "t2" },
      base: { exists: true, kind: "concept", id: "k1", exists_from: null, exists_until: null },
    }),
    work: treeWork(),
    // 在场区间是一整条线，不指定某一刻；时间轴那一份影子不作为自动跳落点。
    place: atConcept("k1"),
    paint: { of: "fields", subject: "k1", from: null, to: null },
  },

  /* ---- 关系卡 2 ---- */
  "relation.add": {
    item: item({
      id: "ra1",
      kind: "relation.add",
      target: { a_id: "k1", b_id: "k2" },
      payload: { id: MINTED, type: "隶属", description: "受其旧例约束。", directed: true },
      base: { a_id: "k1", a_title: "沈砚", b_id: "k2", b_title: "巡夜司" },
    }),
    work: treeWork(),
    // 关系还不在书里，落到 a 端那张概念卡——新建关系的入口长在它的关系那一段上。
    place: atConcept("k1"),
    paint: {
      of: "fields",
      subject: MINTED,
      from: null,
      to: { in: "relations", aId: "k1", bId: "k2" },
    },
  },
  "relation.remove": {
    item: item({
      id: "rr1",
      kind: "relation.remove",
      target: { id: "r1" },
      payload: {},
      base: {
        exists: true,
        id: "r1",
        a_id: "k1",
        b_id: "k5",
        type: "怀疑",
        description: "还不知道有这个人。",
      },
    }),
    work: treeWork(),
    place: atRelation("r1"),
    paint: {
      of: "fields",
      subject: "r1",
      from: { in: "relations", aId: "k1", bId: "k5" },
      to: null,
    },
  },

  /* ---- 改设定卡的几格（作者 10-06）：换分类连同模板正文 ---- */
  "card.fields": {
    item: item({
      id: "cf1",
      kind: "card.fields",
      target: { kind: "concept", id: "k1" },
      payload: { cardType: "势力", description: "宗旨：\n人手：" },
      base: { exists: true, kind: "concept", id: "k1", cardType: "人物", description: "巡夜司夜官。" },
    }),
    work: treeWork({ concept: (id) => (id === "k1" ? { id, title: "沈砚", type: "人物" } : undefined) }),
    // 带着模板正文（写「最初那一份」）：停到初始那一刻，描述那一块画的就是那一份。
    place: atConcept("k1", null),
    // 正文不当一格字段画，另成 `text`（按段对照，画在描述那一块）；字段那几行只剩分类。
    paint: {
      of: "fields",
      subject: "k1",
      from: null,
      to: null,
      before: { cardType: { label: "分类", value: "人物" } },
      after: { cardType: { label: "分类", value: "势力" } },
      text: { before: "巡夜司夜官。", after: "宗旨：\n人手：" },
    },
  },

  /*
   * ---- 删概念卡（E 单）：落到那张卡、选中它；只有原位置（概念卡那一列那一行罩红），外键连带删掉的那几张关系卡跟着标 ----
   */
  "card.remove": {
    item: item({
      id: "cr1",
      kind: "card.remove",
      target: { kind: "concept", id: "k1" },
      payload: {},
      base: {
        exists: true,
        id: "k1",
        title: "沈砚",
        type: "人物",
        relations: [{ id: "r1", aId: "k1", bId: "k5", aTitle: "沈砚", bTitle: "程录事", value: "", type: "怀疑" }],
        mentions: 2,
      },
    }),
    work: treeWork({
      concept: (id) => (id === "k1" ? { id, title: "沈砚", type: "人物" } : undefined),
      conceptRelations: (id) => (id === "k1" ? ["r1"] : []),
    }),
    place: atConcept("k1"),
    paint: {
      of: "fields",
      subject: "k1",
      from: { in: "concepts", cardType: "人物", title: "沈砚", existsFrom: null },
      to: null,
      cascade: ["r1"],
    },
  },

  /*
   * ---- 改设定卡的字段值（C2）：从某一刻起改几格 ----
   * 跟着 `at` 走：停到提议说的那一刻（同 `card.description`）。一格一条，键是卡片 / 浮窗 / 列表行认的 `field:<字段 id>`，标签是字段名，
   * 前后是给人看的字（选项文字），照模板先后（阵营在前，模型给的是境界在前）。原地改，没挪窝。
   */
  "card.field_values": {
    item: item({
      id: "fv1",
      kind: "card.field_values",
      target: { kind: "concept", id: "k1" },
      payload: { at: "t3", values: { "f-rank": "金丹", "f-side": "o-bad" } },
      base: {
        exists: true,
        kind: "concept",
        id: "k1",
        at: "t3",
        values: { "f-rank": "筑基", "f-side": "o-good" },
        own: { "f-rank": true, "f-side": false },
      },
    }),
    work: fieldWork(),
    place: atConcept("k1", "t3"),
    paint: {
      of: "fields",
      subject: "k1",
      from: null,
      to: null,
      before: { "field:f-side": { label: "阵营", value: "正派" }, "field:f-rank": { label: "境界", value: "筑基" } },
      after: { "field:f-side": { label: "阵营", value: "反派" }, "field:f-rank": { label: "境界", value: "金丹" } },
    },
  },

  /* ---- 资料卡 2 ---- */
  "material.edit": {
    item: item({
      id: "me1",
      kind: "material.edit",
      target: { materialId: "m1", fields: ["useWhen"] },
      payload: {
        materialId: "m1",
        before: { body: "旧例照抄。", useWhen: "写值夜" },
        after: { useWhen: "写值夜程序、报火旧例" },
      },
      base: { materialId: "m1", before: { body: "旧例照抄。", useWhen: "写值夜" } },
    }),
    work: materialWork(),
    place: atMaterial("m1"),
    paint: { of: "fields", subject: "m1", from: null, to: null },
  },
  "material.add": {
    item: item({
      id: "ma1",
      kind: "material.add",
      target: { materialId: "m9" },
      payload: {
        materialId: "m9",
        title: "南市火情备忘",
        body: "夜禁三刻落锁。",
        useWhen: "写火情",
        afterId: "m1",
      },
      base: { exists: false, materialId: "m9" },
    }),
    work: materialWork(),
    // 新卡还不在书里。
    place: atMaterial(null),
    paint: {
      of: "fields",
      subject: "m9",
      from: null,
      to: { in: "materials", afterId: "m1" },
    },
  },

  /*
    ---- 笔记那 8 类（G 单）：笔记只在浮窗里，落到浮窗、摊开到那一层（改正文的另开那张笔记）；位置就是在哪个文件夹里，没有「排在谁后面」 ----
  */
  "note.add": {
    item: item({
      id: "na1",
      kind: "note.add",
      target: { noteId: "n9" },
      payload: { noteId: "n9", body: "南市火情", folderId: "f1" },
      base: { exists: false, noteId: "n9" },
    }),
    work: noteWork(),
    place: { page: "notes", noteId: null, folderId: "f1" },
    paint: { of: "fields", subject: "n9", from: null, to: { in: "notes", folderId: "f1" } },
  },
  "note.edit": {
    item: item({
      id: "ne1",
      kind: "note.edit",
      target: { noteId: "n1" },
      payload: { noteId: "n1", before: { body: "青绫纸的来历" }, after: { body: "青绫纸的来历\n纸背有墨点。" } },
      base: { noteId: "n1", before: { body: "青绫纸的来历" } },
    }),
    work: noteWork(),
    place: { page: "notes", noteId: "n1", folderId: "f1" },
    paint: { of: "value", subject: "n1", before: "青绫纸的来历", after: "青绫纸的来历\n纸背有墨点。" },
  },
  "note.move": {
    item: item({
      id: "nm1",
      kind: "note.move",
      target: { noteId: "n1" },
      payload: { noteId: "n1", folderId: "f3" },
      base: { exists: true, noteId: "n1", folderId: "f1" },
    }),
    work: noteWork(),
    place: { page: "notes", noteId: null, folderId: "f3" },
    paint: { of: "fields", subject: "n1", from: { in: "notes", folderId: "f1" }, to: { in: "notes", folderId: "f3" } },
  },
  "note.remove": {
    item: item({
      id: "nr1",
      kind: "note.remove",
      target: { noteId: "n1" },
      payload: {},
      base: { exists: true, noteId: "n1", body: "青绫纸的来历", folderId: "f1", createdAt: "t0", updatedAt: "t1" },
    }),
    work: noteWork(),
    place: { page: "notes", noteId: null, folderId: "f1" },
    paint: { of: "fields", subject: "n1", from: { in: "notes", folderId: "f1" }, to: null },
  },
  "note.folder.add": {
    item: item({
      id: "nfa1",
      kind: "note.folder.add",
      target: { folderId: "f9" },
      payload: { folderId: "f9", title: "人物小传", parentId: "f1" },
      base: { exists: false, folderId: "f9" },
    }),
    work: noteWork(),
    place: { page: "notes", noteId: null, folderId: "f1" },
    paint: { of: "fields", subject: "f9", from: null, to: { in: "noteFolders", parentId: "f1" } },
  },
  "note.folder.rename": {
    item: item({
      id: "nfn1",
      kind: "note.folder.rename",
      target: { folderId: "f1" },
      payload: { folderId: "f1", before: { title: "旧稿" }, after: { title: "旧稿（废）" } },
      base: { folderId: "f1", before: { title: "旧稿" } },
    }),
    work: noteWork(),
    place: { page: "notes", noteId: null, folderId: null },
    paint: { of: "fields", subject: "f1", from: null, to: null },
  },
  "note.folder.move": {
    item: item({
      id: "nfm1",
      kind: "note.folder.move",
      target: { folderId: "f1" },
      payload: { folderId: "f1", parentId: "f3" },
      base: { exists: true, folderId: "f1", parentId: null },
    }),
    work: noteWork(),
    place: { page: "notes", noteId: null, folderId: "f3" },
    paint: { of: "fields", subject: "f1", from: { in: "noteFolders", parentId: null }, to: { in: "noteFolders", parentId: "f3" } },
  },
  "note.folder.remove": {
    item: item({
      id: "nfr1",
      kind: "note.folder.remove",
      target: { folderId: "f3" },
      payload: {},
      base: { exists: true, folderId: "f3", title: "空的", parentId: null },
    }),
    work: noteWork(),
    place: { page: "notes", noteId: null, folderId: null },
    paint: { of: "fields", subject: "f3", from: { in: "noteFolders", parentId: null }, to: null },
  },

  /* ---- H 单（作者 10-15）：参考资料挪 / 删、改节拍的一格、时间轴分组新建 / 解散 ---- */
  "material.move": {
    item: item({ id: "mm1", kind: "material.move", target: { materialId: "m1" }, payload: { materialId: "m1", afterId: null }, base: { exists: true, siblings: ["m1"] } }),
    work: materialWork(),
    place: atMaterial("m1"),
    paint: { of: "fields", subject: "m1", from: { in: "materials", afterId: null }, to: { in: "materials", afterId: null } },
  },
  "material.remove": {
    item: item({
      id: "mr1",
      kind: "material.remove",
      target: { materialId: "m1" },
      payload: { materialId: "m1" },
      base: { exists: true, title: "巡夜司规矩", body: "旧例照抄。", useWhen: "写值夜", position: 0 },
    }),
    work: materialWork(),
    place: atMaterial("m1"),
    paint: { of: "fields", subject: "m1", from: { in: "materials", afterId: null }, to: null },
  },
  "beat.fields": {
    item: item({
      id: "bf1",
      kind: "beat.fields",
      target: { beatId: "b5" },
      payload: { beatId: "b5", before: { color: "#64748b" }, after: { color: "#d4679a" } },
      base: { chapterId: "c3", before: { color: "#64748b" } },
    }),
    work: beatWork(),
    // 原地改一格：落到那一章、选中那一拍，没有位置。
    place: atWrite("c3", "b5"),
    paint: { of: "fields", subject: "b5", from: null, to: null },
  },
  "time.folder.add": {
    item: item({
      id: "tfa1",
      kind: "time.folder.add",
      target: { parentId: null, afterId: "t1" },
      payload: { folderId: "f9", parentId: null, afterId: "t1", title: "第二章", description: "" },
      base: { exists: false, folderId: "f9", siblings: ["p1", "t1", "t2"] },
    }),
    work: treeWork(),
    place: atTimeline(null),
    paint: { of: "fields", subject: "f9", from: null, to: { in: "timePoints", parentId: null, afterId: "t1" } },
  },
  "time.folder.dissolve": {
    item: item({
      id: "tfd1",
      kind: "time.folder.dissolve",
      target: { folderId: "p1" },
      payload: { folderId: "p1" },
      base: { exists: true, title: "第一章", description: "", parentId: null, position: 0, childIds: ["t3"], children: [{ id: "t3", title: "第三刻" }] },
    }),
    work: treeWork(),
    place: atTimeline("p1"),
    // 原位置那一行罩红，行尾说「解散」（`dissolve`），不说「要删掉」。
    paint: { of: "fields", subject: "p1", from: { in: "timePoints", parentId: null, afterId: null }, to: null, dissolve: true },
  },

  /* ---- 设定卡 1（新建；改描述 / 改在场区间那两类在上面「卡面」那一组） ---- */
  "card.add": {
    item: item({
      id: "kc1",
      kind: "card.add",
      target: { kind: "concept", id: "k9" },
      // **snake_case**，照后端 `propose_card` 的 `add` 那一支原样摆（这一族只有它这样）。
      payload: {
        id: "k9",
        title: "程录事",
        type: "人物",
        description: "巡夜司的录事，管名册。",
        exists_from: null,
        exists_until: null,
      },
      base: {},
    }),
    work: work(),
    // 新卡还不在书里，落到设定卡那一栏、不动作者当前选中的那张卡（同 `material.add`）。
    place: atConcept(null),
    paint: {
      of: "fields",
      subject: "k9",
      from: null,
      /*
        给的是**这张卡自己那几格排序键**，不是某个槽号：设定卡没有存下来的顺序
        （`Concept` 上没有 `position`），它排在哪儿由作者当下选的那一档排序说了算，
        所以 `LiveSlot` 的这一支没有 `afterId`、带的是那三档各要的键。

        `existsFrom` 是**时刻 id**，不是判定层翻好的标题——按登场时间排要拿它去
        `pointRank`。这一条夹具里两头都不设限，所以是 `null`。

        拿掉这一维，这一类在主界面上就是「AI 提了、屏幕没反应」。
      */
      to: { in: "concepts", cardType: "人物", title: "程录事", existsFrom: null },
    },
  },

  /* ---- 写作守则 1 ---- */
  "writing.rule.add": {
    item: item({
      id: "wr1",
      kind: "writing.rule.add",
      target: { ruleId: "r1", text: "别写回忆杀。" },
      payload: { ruleId: "r1", text: "别写回忆杀。" },
      base: { exists: false, ruleId: "r1" },
    }),
    work: work(),
    // 设置框不算一个页面：跳过去 = 打开它、落到「写作守则」那一栏。
    place: { page: "settings", category: "rules" },
    paint: { of: "fields", subject: "r1", from: null, to: { in: "writingRules" } },
  },
  /* ---- F 单：写作守则改一格 / 删落同一栏、那一条那一行原地画；书名落顶栏那一格、不换页 ---- */
  "writing.rule.edit": {
    item: item({
      id: "wre1",
      kind: "writing.rule.edit",
      target: { ruleId: "r1" },
      payload: { ruleId: "r1", before: { enabled: true }, after: { enabled: false } },
      base: { exists: true, text: "别写回忆杀。", enabled: true },
    }),
    work: work({ writingRule: (id) => (id === "r1" ? { id, text: "别写回忆杀。", enabled: true, scope: [] } : undefined) }),
    place: { page: "settings", category: "rules" },
    // 原地改一格：没有位置，那一行画「启用」那一格的前后。
    paint: { of: "fields", subject: "r1", from: null, to: null },
  },
  "writing.rule.remove": {
    item: item({
      id: "wrr1",
      kind: "writing.rule.remove",
      target: { ruleId: "r1" },
      payload: { ruleId: "r1" },
      base: { exists: true, text: "别写回忆杀。", enabled: true, createdAt: "a", updatedAt: "b", sourceChangeItemId: null },
    }),
    work: work({ writingRule: (id) => (id === "r1" ? { id, text: "别写回忆杀。", enabled: true, scope: [] } : undefined) }),
    place: { page: "settings", category: "rules" },
    // 那一行罩红（守则这一组没有「排在谁后面」）。
    paint: { of: "fields", subject: "r1", from: { in: "writingRules" }, to: null },
  },
  "work.title": {
    item: item({ id: "wt1", kind: "work.title", target: {}, payload: { title: "青绫夜巡" }, base: { exists: true, title: "青绫记" } }),
    work: work({ workTitle: "青绫记" }),
    place: { page: "title" },
    paint: { of: "fields", subject: "work", from: null, to: null },
  },

  /* ---- 章 6：全部落创作页，大纲页那一份影子不作为自动跳落点 ---- */
  "chapter.rename": {
    item: item({
      id: "cr1",
      kind: "chapter.rename",
      target: { chapterId: "c1" },
      payload: { chapterId: "c1", title: "夜巡" },
      base: { title: "入司" },
    }),
    work: chapterWork(),
    place: atWrite("c1"),
    paint: { of: "fields", subject: "c1", from: null, to: null },
  },
  "chapter.add": {
    item: item({
      id: "ca1",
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
      base: {},
    }),
    work: chapterWork(),
    // 新章还不在书里：不动当前选中，绿影画在 `to` 那个位置上。
    place: atWrite(null),
    paint: {
      of: "fields",
      subject: "c9",
      from: null,
      to: { in: "chapters", volumeId: "v2", afterId: "c7" },
    },
  },
  "chapter.move": {
    item: item({
      id: "cmv1",
      kind: "chapter.move",
      target: { chapterId: "c3" },
      payload: { chapterId: "c3", volumeId: "v2", afterId: "c7" },
      base: { volumeId: "v1", siblings: ["c1", "c2", "c3"] },
    }),
    work: chapterWork(),
    place: atWrite("c3"),
    paint: {
      of: "fields",
      subject: "c3",
      from: { in: "chapters", volumeId: "v1", afterId: "c2" },
      to: { in: "chapters", volumeId: "v2", afterId: "c7" },
    },
  },
  "chapter.remove": {
    item: item({
      id: "crm1",
      kind: "chapter.remove",
      target: { chapterId: "c3" },
      payload: { chapterId: "c3" },
      base: { title: "青绫纸", volumeId: "v1" },
    }),
    work: chapterWork(),
    place: atWrite("c3"),
    paint: {
      of: "fields",
      subject: "c3",
      from: { in: "chapters", volumeId: "v1", afterId: "c2" },
      to: null,
    },
  },
  "chapter.split": {
    item: splitChapterItem(),
    work: splitWork(),
    place: atWrite("sA"),
    paint: {
      of: "structure",
      subject: "sA",
      unit: "章",
      // 正文里的切点，一个点。
      splitAt: { chapterId: "sA", start: 11, end: 11 },
    },
  },
  "chapter.merge": {
    item: mergeChapterItem(),
    work: splitWork(),
    // 留下的那一章。
    place: atWrite("sA"),
    paint: { of: "structure", subject: "sA", unit: "章" },
  },

  /* ---- 节拍 6：同样落创作页 ---- */
  "beat.add": {
    item: item({
      id: "ba1",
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
    work: beatWork(),
    // 新节拍还不在书里，章是在的。
    place: atWrite("c3", null),
    paint: {
      of: "fields",
      subject: "b9",
      from: null,
      to: { in: "beats", chapterId: "c3", afterId: "b5" },
      band: { from: null, to: { chapterId: "c3", start: 37, end: 45 } },
    },
  },
  "beat.range": {
    item: item({
      id: "br1",
      kind: "beat.range",
      target: { beatId: "b5" },
      payload: { beatId: "b5", rangeStart: 37, rangeEnd: 45 },
      base: { chapterId: "c3", rangeStart: 11, rangeEnd: 35 },
    }),
    work: beatWork(),
    place: atWrite("c3", "b5"),
    paint: {
      of: "fields",
      subject: "b5",
      // 改范围没挪窝：位置两头都是 null，变的是正文上的色带。
      from: null,
      to: null,
      band: {
        from: { chapterId: "c3", start: 11, end: 35 },
        to: { chapterId: "c3", start: 37, end: 45 },
      },
    },
  },
  "beat.move": {
    item: item({
      id: "bmv1",
      kind: "beat.move",
      target: { beatId: "b4" },
      payload: { beatId: "b4", chapterId: "c3", afterId: "b5" },
      base: { chapterId: "c3", siblings: ["b4", "b5"] },
    }),
    work: beatWork(),
    place: atWrite("c3", "b4"),
    paint: {
      of: "fields",
      subject: "b4",
      from: { in: "beats", chapterId: "c3", afterId: null },
      to: { in: "beats", chapterId: "c3", afterId: "b5" },
    },
  },
  "beat.remove": {
    item: item({
      id: "brm1",
      kind: "beat.remove",
      target: { beatId: "b5" },
      payload: { beatId: "b5" },
      base: { chapterId: "c3", title: "未拆的信" },
    }),
    work: beatWork(),
    // 章 id 只有去书里查，`apply` 上没有。
    place: atWrite("c3", "b5"),
    paint: {
      of: "fields",
      subject: "b5",
      from: { in: "beats", chapterId: "c3", afterId: "b4" },
      to: null,
    },
  },
  "beat.split": {
    item: splitBeatItem(),
    work: splitWork(),
    place: atWrite("sB", "bB1"),
    paint: {
      of: "structure",
      subject: "bB1",
      unit: "个节拍",
      splitAt: { chapterId: "sB", start: 5, end: 5 },
    },
  },
  "beat.merge": {
    item: mergeBeatItem(),
    work: splitWork(),
    place: atWrite("sA", "bA2"),
    paint: { of: "structure", subject: "bA2", unit: "个节拍" },
  },

  /* ---- 提议卡 fe-newkinds：章纲 / 卷纲落大纲页、默认开那一篇的单编 ---- */
  "chapter.outline": {
    item: item({
      id: "co1",
      kind: "chapter.outline",
      target: { chapter_id: "c1" },
      payload: { outline: "沈砚第一次值夜。" },
      base: { exists: true, chapter_id: "c1", outline: "" },
    }),
    work: chapterWork(),
    place: { page: "plan", planPane: "volumes", outline: { scope: "chapter", id: "c1" } },
    paint: { of: "value", subject: "c1", before: "", after: "沈砚第一次值夜。" },
  },
  "volume.outline": {
    item: item({
      id: "vo1",
      kind: "volume.outline",
      target: { volume_id: "v1" },
      payload: { outline: "巡夜司这一年。" },
      base: { exists: true, volume_id: "v1", outline: "" },
    }),
    work: chapterWork(),
    place: { page: "plan", planPane: "volumes", outline: { scope: "volume", id: "v1" } },
    paint: { of: "value", subject: "v1", before: "", after: "巡夜司这一年。" },
  },

  /* ---- 故事线：故事计划页的线那一栏；新添那一条不动当前选中的线 ---- */
  "story_line.add": {
    item: item({
      id: "sla1",
      kind: "story_line.add",
      target: { after_id: "l1" },
      payload: { id: MINTED, title: "南市火案", color: "#d9822b" },
      base: { siblings: ["l1", "l2"] },
    }),
    work: treeWork(),
    place: { page: "plan", planPane: "tree", lineId: null, nodeId: null },
    paint: { of: "fields", subject: MINTED, from: null, to: { in: "storyLines", afterId: "l1" } },
  },
  "story_line.rename": {
    item: item({
      id: "slr1",
      kind: "story_line.rename",
      target: { id: "l2" },
      payload: { title: "北衙旧档" },
      base: { exists: true, title: "北衙旧案" },
    }),
    work: treeWork(),
    place: { page: "plan", planPane: "tree", lineId: "l2", nodeId: null },
    paint: { of: "fields", subject: "l2", from: null, to: null },
  },
  "story_line.move": {
    item: item({
      id: "slm1",
      kind: "story_line.move",
      target: { id: "l2" },
      payload: { after_id: null },
      base: { siblings: ["l1", "l2"] },
    }),
    work: treeWork(),
    place: { page: "plan", planPane: "tree", lineId: "l2", nodeId: null },
    paint: {
      of: "fields",
      subject: "l2",
      from: { in: "storyLines", afterId: "l1" },
      to: { in: "storyLines", afterId: null },
    },
  },
  "story_line.remove": {
    item: item({
      id: "sld1",
      kind: "story_line.remove",
      target: { id: "l2" },
      payload: {},
      base: { exists: true, title: "北衙旧案", color: "#5b8def", position: 1 },
    }),
    work: treeWork(),
    place: { page: "plan", planPane: "tree", lineId: "l2", nodeId: null },
    paint: { of: "fields", subject: "l2", from: { in: "storyLines", afterId: "l1" }, to: null },
  },
  /*
   * 改故事线的作用描述 / 节点模板（C2 B 步，第 47 类）：原地改，两头没有位置；跳到那条线（抬头底下画改了什么，`LineSettingsLive`）。
   */
  "story_line.settings": {
    item: item({
      id: "sls1",
      kind: "story_line.settings",
      target: { id: "l2" },
      payload: { description: "旧案那一条" },
      base: { exists: true, title: "北衙旧案", description: "", fields: [] },
    }),
    work: treeWork(),
    place: { page: "plan", planPane: "tree", lineId: "l2", nodeId: null },
    paint: {
      of: "fields",
      subject: "l2",
      from: null,
      to: null,
      before: { description: { label: "作用描述", value: null } },
      after: { description: { label: "作用描述", value: "旧案那一条" } },
    },
  },

  /*
   * ---- 设定卡的分类（D，作者 10-14）：世界观左栏「分类」那一段、中间打开那个分类 ----
   * 新建那一条打开的是提议里铸好的 id（中间照提议画一份绿的）；落点那一组是这一类那几个分类。
   */
  "card_category.add": {
    item: addCategoryItem(),
    work: categoryWork(),
    place: categoryPlace(NEW_CATEGORY_ID),
    paint: { of: "fields", subject: NEW_CATEGORY_ID, from: null, to: { in: "cardCategories", kind: "concept", afterId: "cat-person" } },
  },
  "card_category.rename": {
    item: renameCategoryItem(),
    work: categoryWork(),
    place: categoryPlace("cat-person"),
    paint: { of: "fields", subject: "cat-person", from: null, to: null },
  },
  "card_category.move": {
    item: moveCategoryItem(),
    work: categoryWork(),
    place: categoryPlace("cat-faction"),
    paint: {
      of: "fields",
      subject: "cat-faction",
      from: { in: "cardCategories", kind: "concept", afterId: "cat-place" },
      to: { in: "cardCategories", kind: "concept", afterId: null },
    },
  },
  "card_category.remove": {
    item: removeCategoryItem(),
    work: categoryWork(),
    place: categoryPlace("cat-place"),
    paint: { of: "fields", subject: "cat-place", from: { in: "cardCategories", kind: "concept", afterId: "cat-person" }, to: null },
  },
  "card_category.settings": {
    item: fieldsCategoryItem(),
    work: categoryWork(),
    place: categoryPlace("cat-person"),
    paint: { of: "fields", subject: "cat-person", from: null, to: null },
  },

  /* ---- 卷：大纲页的快速道，停在总览 ---- */
  "volume.add": {
    item: item({
      id: "va1",
      kind: "volume.add",
      target: { afterId: "v1" },
      payload: { volumeId: "v9", afterId: "v1", title: "卷三 · 南市", outline: "" },
      base: { siblings: ["v1", "v2"] },
    }),
    work: chapterWork(),
    place: { page: "plan", planPane: "volumes", outline: null },
    paint: { of: "fields", subject: "v9", from: null, to: { in: "volumes", afterId: "v1" } },
  },
  "volume.rename": {
    item: item({
      id: "vr1",
      kind: "volume.rename",
      target: { volumeId: "v2" },
      payload: { volumeId: "v2", title: "卷二 · 旧档" },
      base: { exists: true, title: "卷二 · 未名" },
    }),
    work: chapterWork(),
    place: { page: "plan", planPane: "volumes", outline: null },
    paint: { of: "fields", subject: "v2", from: null, to: null },
  },
  "volume.move": {
    item: item({
      id: "vm1",
      kind: "volume.move",
      target: { volumeId: "v2" },
      payload: { volumeId: "v2", afterId: null },
      base: { siblings: ["v1", "v2"] },
    }),
    work: chapterWork(),
    place: { page: "plan", planPane: "volumes", outline: null },
    paint: {
      of: "fields",
      subject: "v2",
      from: { in: "volumes", afterId: "v1" },
      to: { in: "volumes", afterId: null },
    },
  },
  "volume.remove": {
    item: item({
      id: "vd1",
      kind: "volume.remove",
      target: { volumeId: "v2" },
      payload: { volumeId: "v2" },
      base: { exists: true, title: "卷二 · 未名", outline: "", position: 1 },
    }),
    work: chapterWork(),
    place: { page: "plan", planPane: "volumes", outline: null },
    paint: { of: "fields", subject: "v2", from: { in: "volumes", afterId: "v1" }, to: null },
  },
};

/**
 * 把注释剥掉，只留代码。
 *
 * 下面几条守卫扫的是「源码里有没有这个字」。`liveTarget.ts` 的注释里正写着
 * 「`item.target` / `item.payload` 一格都不碰」「不碰 react」——那几句是主张，不是代码，
 * 连着注释一起扫，守卫就成了「不许把自己的规矩写下来」。
 */
function codeOf(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[^\S\n]*\/\/.*$/gm, "");
}

/** 断言它定位得住，并把目标交出来——narrow 不过就炸，测试要的是那一支。 */
function located(one: Case) {
  const got = liveTargetOf(one.item, one.work);
  if (isUnlocatable(got)) throw new Error(`本该定位得住，却回了「${got.unlocatable}」`);
  return got;
}

/* ==========================================================================
 * 一、30 类逐类：跳到哪、拿什么画
 * ========================================================================== */

describe("live target · 改字段值（card.field_values，C2）跟着那一刻走", () => {
  it("改最初那一份：停到初始（`null`），画的「旧」是最初那一份的值，不是作者停着那一刻的", () => {
    const origin = item({
      id: "fv0",
      kind: "card.field_values",
      target: { kind: "concept", id: "k1" },
      payload: { at: null, values: { "f-rank": "金丹" } },
      base: { exists: true, kind: "concept", id: "k1", at: null, values: { "f-rank": "练气" }, own: { "f-rank": true } },
    });
    const got = located({ item: origin, work: fieldWork(), place: atConcept("k1", null), paint: {} });
    expect(got.place).toEqual(atConcept("k1", null));
    expect(got.paint).toMatchObject({
      of: "fields",
      before: { "field:f-rank": { label: "境界", value: "练气" } },
      after: { "field:f-rank": { label: "境界", value: "金丹" } },
    });
  });

  it("落不下去（那一格不在卡现在的分类里了）：定位不住，说的是「要改的东西已经不在书里了」", () => {
    const retyped = fieldWork({ concept: (id) => (id === "k1" ? { id, title: "沈砚", type: "势力" } : undefined) });
    expect(liveTargetOf(CASES["card.field_values"].item, retyped)).toEqual({ unlocatable: "这一条要改的东西已经不在书里了" });
  });
});

/* ---- C2 B 步：节点字段值、新线的作用描述 / 模板，存 id 的那一份另带出去（大纲那一行的小标签、新线绿影要它） ---- */

const LIVE_DIR: FieldDef = {
  id: "f-dir",
  name: "方向",
  type: "single",
  options: [
    { id: "o-up", label: "↗ 上行" },
    { id: "o-down", label: "↘ 下行" },
  ],
};

/** `treeWork` 那一本，`l1` 套着「方向」那一份模板，`n4` 方向 ↗ 上行。 */
function lineFieldWork(): WorkText {
  const base = treeWork();
  return treeWork({
    storyLine: (id) => {
      const line = base.storyLine(id);
      return line === undefined ? undefined : { ...line, description: "", fields: id === "l1" ? [LIVE_DIR] : [] };
    },
    planNode: (id) => {
      const node = base.planNode(id);
      const values: Record<string, FieldValue> = id === "n4" ? { "f-dir": "o-up" } : {};
      return node === undefined ? undefined : { ...node, fieldValues: values };
    },
  });
}

describe("live target · 节点字段值、新线的模板（C2 B 步）", () => {
  it("改节点字段值：原地改、选中那个节点；画的几行是字段名 / 选项文字，`nodeValues` 是存 id 的前后（前是节点现在整份的值）", () => {
    const got = located({
      item: item({
        id: "pv1",
        kind: "plan.node.fields",
        target: { id: "n4" },
        payload: { values: { "f-dir": "o-down" } },
        base: { exists: true, title: "当众揭穿", timePointId: null, values: { "f-dir": "o-up" } },
      }),
      work: lineFieldWork(),
      place: atTree("l1", "n4"),
      paint: {},
    });
    expect(got.place).toEqual(atTree("l1", "n4"));
    expect(got.paint).toMatchObject({
      of: "fields",
      subject: "n4",
      from: null,
      to: null,
      before: { "field:f-dir": { label: "方向", value: "↗ 上行" } },
      after: { "field:f-dir": { label: "方向", value: "↘ 下行" } },
      nodeValues: { before: { "f-dir": "o-up" }, after: { "f-dir": "o-down" } },
    });
  });

  it("新添节点带值：`nodeValues` 只有 after；不带值的老样子没有这一格", () => {
    const add = (values?: Record<string, FieldValue>) =>
      located({
        item: item({
          id: "pa1",
          kind: "plan.node.add",
          target: { line_id: "l1", parent_id: null, after_id: "n1" },
          payload: { id: MINTED, title: "新节点", body: "", ...(values === undefined ? {} : { values }) },
          base: {},
        }),
        work: lineFieldWork(),
        place: atTree("l1", MINTED),
        paint: {},
      }).paint;
    expect(add({ "f-dir": "o-down" })).toMatchObject({ nodeValues: { before: {}, after: { "f-dir": "o-down" } } });
    expect("nodeValues" in add()).toBe(false);
  });

  it("新添故事线带作用描述和模板：`line` 带出去（字段连 id 原样）；老提议没有这一格", () => {
    const add = (extra: Record<string, unknown>) =>
      located({
        item: item({
          id: "sla1",
          kind: "story_line.add",
          target: { after_id: "l1" },
          payload: { id: MINTED, title: "南市火案", color: "#d9822b", ...extra },
          base: { siblings: ["l1", "l2"] },
        }),
        work: treeWork(),
        place: { page: "plan", planPane: "tree", lineId: null, nodeId: null },
        paint: {},
      }).paint;
    expect(add({ description: "火案那一条", fields: [LIVE_DIR] })).toMatchObject({
      line: { description: "火案那一条", fields: [LIVE_DIR] },
    });
    expect("line" in add({})).toBe(false);
  });

  it("改模板会清掉值的那一条：卡上那一行「采纳后」跟着带出去（线的抬头那一块要说）", () => {
    const got = located({
      item: item({
        id: "sls2",
        kind: "story_line.settings",
        target: { id: "l1" },
        payload: { fields: [] },
        base: { exists: true, title: "主线", description: "", fields: [LIVE_DIR], impact: { nodes: 1, fields: [{ id: "f-dir", name: "方向", nodes: 1 }], options: [] } },
      }),
      work: lineFieldWork(),
      place: { page: "plan", planPane: "tree", lineId: "l1", nodeId: null },
      paint: {},
    });
    expect(got.paint).toMatchObject({
      of: "fields",
      subject: "l1",
      after: { template: { label: "节点模板", value: null }, impact: { label: "采纳后", value: "会清掉 1 个节点上的值：「方向」1 个节点" } },
    });
  });
});

/** 分类那一段的落点（D）：打开那个分类，不动卡片那两格。 */
function categoryPlace(cardCategoryId: string): LivePlace {
  return { page: "world", worldPane: "setting", settingView: "category", conceptId: null, relationId: null, cardCategoryId };
}

describe("live target · 69 类一类不少", () => {
  it("注册表里有几类，这里就对了几类——两边都不许单方面多一类少一类", () => {
    // 判据不是「表里有 30 行」：注册表加一类而这里忘了加，那一类在主界面上就是
    // 「AI 提了、屏幕没反应」，而且一声不响。两侧名单逐名对，不对数。
    const registry = changeKinds().map((one) => one.kind);

    expect(new Set(Object.keys(CASES))).toEqual(new Set(registry));
    // 30 → 40：提议卡 fe-newkinds 接上章纲 / 卷纲、故事线、卷那十类。40 → 43：对应正文那三类（作者 10-05）。43 → 44：改设定卡的
    // 几格（`card.fields`，作者 10-06）。44 → 45：改计划节点的标题 / 时间（`plan.node.fields`，作者 10-07）。45 → 46：改设定卡的
    // 字段值（`card.field_values`，C2，作者 10-10）。46 → 47：改故事线的作用描述 / 节点模板（`story_line.settings`，C2 B 步）。
    // 47 → 55：笔记、笔记文件夹那 8 类（G 单，作者 10-15）；55 → 60：设定卡的分类那五类（`card_category.*`，D，作者 10-14）；60 → 65：H 单那五类
    // （参考资料挪 / 删、改节拍的一格、时间轴分组新建 / 解散）；65 → 66：删概念卡（`card.remove`，E 单，作者 10-15）；66 → 69：F 单那三类（写作守则改一格 /
    // 删、改书名）。
    expect(registry).toHaveLength(69);
  });

  for (const [kind, one] of Object.entries(CASES)) {
    it(`${kind} · 跳到哪`, () => {
      expect(located(one).place).toEqual(one.place);
    });

    it(`${kind} · 拿什么画`, () => {
      expect(located(one).paint).toMatchObject(one.paint);
    });

    it(`${kind} · 带着自己的 itemId 和 kind 出去`, () => {
      const got = located(one);
      expect(got.itemId).toBe(one.item.id);
      expect(got.kind).toBe(kind);
    });
  }
});

/* ==========================================================================
 * 一之二、预览时打字会不会让它作废（作者 11-01，单子 order-fe-preview-lock 第 3 条那张表）
 * ========================================================================== */

describe("live target · 预览时在它动到的那一章正文里打字会不会让它作废（`typingVoids`）", () => {
  /**
   * 第 3 条那张表的「锁不锁」那一格，**一类一行写死**，69 类一类不少（下面那条先对名单）。锁的那几类写它动到的那几章（夹具里的章 id），
   * 不锁的写 `undefined`：拆章那一章、合章那两章、节拍那几类那一拍所在那一章；没定范围的新添节拍另有一条。
   */
  const EXPECTED: Readonly<Record<string, readonly string[] | undefined>> = {
    "text.replace": undefined,
    "text.insert": undefined,
    "plan.node.body": undefined,
    "card.description": undefined,
    "time.point.rename": undefined,
    "time.point.move": undefined,
    "time.point.remove": undefined,
    "card.existence": undefined,
    "time.point.add": undefined,
    "plan.node.add": undefined,
    "plan.node.remove": undefined,
    "plan.node.move": undefined,
    "relation.add": undefined,
    "relation.remove": undefined,
    "chapter.rename": undefined,
    "material.edit": undefined,
    "card.fields": undefined,
    "card.remove": undefined,
    "card.field_values": undefined,
    "writing.rule.add": undefined,
    "writing.rule.edit": undefined,
    "writing.rule.remove": undefined,
    "work.title": undefined,
    "chapter.add": undefined,
    "material.add": undefined,
    "material.move": undefined,
    "material.remove": undefined,
    "note.add": undefined,
    "note.edit": undefined,
    "note.move": undefined,
    "note.remove": undefined,
    "note.folder.add": undefined,
    "note.folder.rename": undefined,
    "note.folder.move": undefined,
    "note.folder.remove": undefined,
    "card.add": undefined,
    "beat.add": ["c3"],
    "beat.range": ["c3"],
    "time.folder.add": undefined,
    "time.folder.dissolve": undefined,
    "beat.fields": undefined,
    "chapter.move": undefined,
    "beat.move": undefined,
    "chapter.remove": undefined,
    "beat.remove": undefined,
    "chapter.split": ["sA"],
    "beat.split": ["sB"],
    "chapter.merge": ["sA", "sB"],
    "beat.merge": ["sA"],
    "chapter.outline": undefined,
    "volume.outline": undefined,
    "story_line.add": undefined,
    "story_line.rename": undefined,
    "story_line.move": undefined,
    "story_line.remove": undefined,
    "story_line.settings": undefined,
    "card_category.add": undefined,
    "card_category.rename": undefined,
    "card_category.move": undefined,
    "card_category.remove": undefined,
    "card_category.settings": undefined,
    "volume.add": undefined,
    "volume.rename": undefined,
    "volume.move": undefined,
    "volume.remove": undefined,
    "plan.node.ref.add": undefined,
    "plan.node.ref.update": undefined,
    "plan.node.ref.remove": undefined,
    "plan.node.fields": undefined,
  };

  it("表里的名单就是注册表那 69 类", () => {
    expect(new Set(Object.keys(EXPECTED))).toEqual(new Set(changeKinds().map((one) => one.kind)));
  });

  for (const [kind, one] of Object.entries(CASES)) {
    const want = EXPECTED[kind];
    it(`${kind} · ${want === undefined ? "不锁" : `锁 ${want.join("、")}`}`, () => {
      expect(located(one).typingVoids).toEqual(want);
    });
  }

  it("新添节拍没定范围：不看正文，不锁", () => {
    const one = CASES["beat.add"];
    const unset = { ...one, item: { ...one.item, payload: { ...one.item.payload, rangeStart: null, rangeEnd: null } } };

    expect(located(unset).typingVoids).toBeUndefined();
  });
});

/* ==========================================================================
 * 二、画什么是从判定层带出来的，不是这一层另算的
 * ========================================================================== */

describe("live target · 前后值原样来自判定层", () => {
  it("字段族的旧值新值就是判定层那两组，一格不差", () => {
    // 这一条守的是「不许在这里写第二份解析」的后半截：位置可以由这一层去书里查，
    // 但「改了哪几行、旧值新值是什么」只有判定层一份说法。这一层自己再拼一遍，
    // 两份迟早漂开——侧栏卡说改了标题、主界面画成改了上级，两边都不报错。
    const checked: string[] = [];
    for (const [kind, one] of Object.entries(CASES)) {
      const verdict = assess(one.item, one.work);
      if (verdict.outcome !== "ready" && verdict.outcome !== "drifted") continue;
      if (verdict.detail.of !== "structural") continue;
      const paint = located(one).paint;
      if (paint.of !== "fields") throw new Error(`${kind} 的 detail 是字段族，画的却不是`);

      // 唯一的例外是挪位置，不是另算：`card.fields` 带着的正文从字段那几行里**拿出来**另成 `text`（`withoutText`），值一个字不改。
      const { description: was, ...before } = verdict.detail.before;
      const { description: will, ...after } = verdict.detail.after;
      const moved = kind === "card.fields" && will !== undefined;
      expect(paint.before).toEqual(moved ? before : verdict.detail.before);
      expect(paint.after).toEqual(moved ? after : verdict.detail.after);
      if (moved) expect(paint.text).toEqual({ before: was?.value ?? "", after: will.value ?? "" });
      checked.push(kind);
    }
    // 扫空了上面那个循环就恒真。字段族是 29 类里最大的一族，少于 10 类必是夹具塌了。
    expect(checked.length).toBeGreaterThanOrEqual(10);
  });

  it("改章名 · 旧值新值就是那一行名字", () => {
    const paint = located(CASES["chapter.rename"]).paint;
    if (paint.of !== "fields") throw new Error("应当是字段族");

    expect(paint.before).toEqual({ title: { label: "名字", value: "入司" } });
    expect(paint.after).toEqual({ title: { label: "名字", value: "夜巡" } });
  });

  it("挪时刻 · 摆的是给人看的标题，不是作者不认识的 id", () => {
    const paint = located(CASES["time.point.move"]).paint;
    if (paint.of !== "fields") throw new Error("应当是字段族");

    // 画给人看的那两行是标题；画影子要用的 id 在 `from` / `to` 上。两样分开。
    expect(paint.after).toEqual({
      parent_id: { label: "上级", value: "第一章" },
      after_id: { label: "排在谁后面", value: "第三刻" },
    });
    expect(paint.to).toEqual({ in: "timePoints", parentId: "p1", afterId: "t3" });
  });

  it("拆章 · 两栏结构就是判定层那两份，红影绿影按 changed 标", () => {
    const one = CASES["chapter.split"];
    const verdict = assess(one.item, one.work);
    if (verdict.outcome !== "ready") throw new Error("夹具该是 ready");
    if (verdict.detail.of !== "structure") throw new Error("应当是拆 / 合那一族");
    const paint = located(one).paint;
    if (paint.of !== "structure") throw new Error("应当是拆 / 合那一族");

    expect(paint.before).toEqual(verdict.detail.before);
    expect(paint.after).toEqual(verdict.detail.after);
    // 「原位置」「新位置」两处都在：只给「改完之后」那一栏，作者看不出哪几行动过。
    expect(paint.before.length).toBeGreaterThan(0);
    expect(paint.after.length).toBeGreaterThan(paint.before.length);
    expect(paint.after.some((line) => line.changed)).toBe(true);
  });

  it("正文 · 前后文是判定层切好的那一段，不用下游自己再切一次", () => {
    const paint = located(CASES["text.replace"]).paint;
    if (paint.of !== "manuscript") throw new Error("应当是正文那一族");

    expect(paint.current).toBe("第二段有锚点在这里，收尾。");
    expect(paint.proposed).toBe("第二段有换成这一句，收尾。");
  });
});

/* ==========================================================================
 * 三、一条落在好几处时只给一个自动跳落点
 * ========================================================================== */

describe("live target · 一条提议只给一个自动跳落点", () => {
  it("章那六类全落创作页，大纲页那一份影子不作为自动跳落点", () => {
    // prd「范围细则」。自动跳每到一条就可能换一次页（~~每 5 秒~~，2026-10-11 撤了最短停留）；同一条还要在两页之间挑，
    // 跳转顺序就不可预期了。
    const chapterKinds = [
      "chapter.rename",
      "chapter.add",
      "chapter.move",
      "chapter.remove",
      "chapter.split",
      "chapter.merge",
    ];

    for (const kind of chapterKinds) {
      const place = located(CASES[kind]).place;
      expect(place.page).toBe("write");
      // 落点是一个，不是一串：拿不到第二个落点，下游就不会自己去挑。
      expect(place).not.toHaveProperty("planPane");
    }
  });

  it("节拍那六类同样只落创作页", () => {
    const beatKinds = ["beat.add", "beat.range", "beat.move", "beat.remove", "beat.split", "beat.merge"];

    for (const kind of beatKinds) {
      expect(located(CASES[kind]).place.page).toBe("write");
    }
  });

  it("card.existence 跳设定卡那张卡，不跳时间轴", () => {
    // 它在时间轴的卡片分组里也有一份影子。作者本来就停在那里时就地画是下游的事，
    // 自动跳只跳这一处。
    const place = located(CASES["card.existence"]).place;

    expect(place).toEqual({
      page: "world",
      worldPane: "setting",
      settingView: "concept",
      conceptId: "k1",
      relationId: null,
    });
  });
});

/* ==========================================================================
 * 四、定位不住就说定位不住
 * ========================================================================== */

describe("live target · 定位不住的几种", () => {
  /** 断言它定位不住，并把那句理由交出来。 */
  function why(item: ChangeItemView, work: WorkText): string {
    const got = liveTargetOf(item, work);
    if (!isUnlocatable(got)) throw new Error(`本该定位不住，却给了落点 ${JSON.stringify(got.place)}`);
    return got.unlocatable;
  }

  it("目标不在：那一条记录已经不在书里了", () => {
    // 两侧一起断。只断「不在 → 定位不住」的话，把 `chapter` 整个换成恒回
    // `undefined` 也照样绿——那时候每一条改章名都定位不住，而这道守卫一声不响。
    expect(isUnlocatable(liveTargetOf(CASES["chapter.rename"].item, chapterWork()))).toBe(false);

    expect(why(CASES["chapter.rename"].item, chapterWork({ chapter: () => undefined }))).toBe(
      "这一条要改的东西已经不在书里了",
    );
  });

  it("正文 · 那一章已经不在了", () => {
    expect(why(replaceItem(), work())).toBe("这一条要改的那一章已经不在了");
  });

  it("正文 · 锚点在本章里一处都找不到", () => {
    // 判定层把「章不在」和「一处都没命中」并成同一档；作者要听的是两句不同的话。
    const changed = "第一段。\n第二段作者重写过了，收尾。\n第三段。";

    expect(why(replaceItem(), textWork({ chapters: { c1: changed } }))).toBe(
      "这段原文在这一章里已经找不到了",
    );
  });

  it("正文 · 锚点有好几处，不替作者挑一处", () => {
    const twice = `${C1_TEXT}\n又一段有${ANCHOR}。`;

    expect(why(replaceItem({ base: { exists: true, chapter_id: "c1", text: twice } }), textWork({ chapters: { c1: twice } }))).toBe(
      "这段原文在这一章里有 2 处，不能替作者挑一处",
    );
  });

  it("拆 / 合 · 结构和提议那一刻对不上了", () => {
    // `structureVerdict` 判 `drifted` 且**连采纳都不给**的那一档。判定层拦得住的只有
    // 这一道：拆分入口照提议那一刻的 offset 切下去，切在哪儿都不报错。
    // 两侧一起断：结构对得上的那一条必须照样定位得住，否则「拆 / 合一律不亮」
    // 也能让下面这句绿。
    expect(isUnlocatable(liveTargetOf(splitChapterItem(), splitWork()))).toBe(false);

    expect(why(driftedSplitItem(), splitWork())).toBe(
      "书稿结构和提议那一刻对不上了，拆 / 合落在哪儿说不准",
    );
  });

  it("不认识的类：不猜，也不当成正文改动", () => {
    expect(why(item({ kind: "text.move" }), work())).toBe("这一类提议主界面还不认识：text.move");
  });

  it("每一种说的话都不一样", () => {
    // 作者看到的是这一句、L1 数的是这一条，两边说的得是同一件事。凑成一句通用的
    // 「定位不住」等于把这几种处境抹平。
    const twice = `${C1_TEXT}\n又一段有${ANCHOR}。`;
    const said = [
      why(CASES["chapter.rename"].item, chapterWork({ chapter: () => undefined })),
      why(replaceItem(), work()),
      why(replaceItem(), textWork({ chapters: { c1: "第一段。\n第二段重写过了。" } })),
      why(replaceItem({ base: { exists: true, chapter_id: "c1", text: twice } }), textWork({ chapters: { c1: twice } })),
      why(driftedSplitItem(), splitWork()),
      why(item({ kind: "text.move" }), work()),
    ];

    expect(new Set(said).size).toBe(said.length);
  });

  it("查不到它挂在哪一格，也算定位不住——不猜一个", () => {
    // 判定层放行了，但节拍查不到它在哪一章。跳错页比不跳更难看懂。
    const orphan = beatWork({
      beat: (id) =>
        id === "b5"
          ? beatNow({ id: "b5", title: "未拆的信", rangeStart: 11, rangeEnd: 35, afterId: "b4" })
          : undefined,
    });

    expect(isUnlocatable(liveTargetOf(CASES["beat.range"].item, orphan))).toBe(false);
  });

  it("「提议之后这一处变过」照样跳，只是标一句", () => {
    // `drifted` 里 `apply` 不为 null 的那几档：目标找得到，只是提议之后被作者动过。
    // 普通模式今天照样给它画正文预览，这里跟着给目标，另记一格 `drifted`。
    const moved = "第一段，作者又添了半句。\n第二段有锚点在这里，收尾。\n第三段。";
    const got = liveTargetOf(
      replaceItem({ base: { exists: true, chapter_id: "c1", text: "别的什么。" } }),
      textWork({ chapters: { c1: moved } }),
    );

    if (isUnlocatable(got)) throw new Error("提议之后变过不该算定位不住");
    expect(got.drifted).toBe(true);
    expect(got.place).toEqual(atWrite("c1"));
    // 没变过的那一条要是也报 drifted，这一格就成了摆设。
    expect(located(CASES["text.replace"]).drifted).toBe(false);
  });
});

/* ==========================================================================
 * 五、没有第二份解析
 * ========================================================================== */

/**
 * 按段号定位（T4-c）。`liveTarget.ts` 一个字都没为它改——它本来就只调 `textPlacement`，
 * 而那一份在 T4-b 里已经认了段号。这一节钉的就是这件事**真的成立**，外加两种定位不住
 * 各说各的话。
 */
describe("live target · 正文那两类按段号定位", () => {
  /** 四段，各自开头不一样。段号从 1 起。 */
  const FOUR = "第一段的字。\n第二段的字。\n第三段的字。\n第四段的字。";
  const fourWork = () => work({ chapters: { c1: FOUR } });

  const spanItem = (target: Record<string, unknown>, kind = "text.replace") =>
    item({
      id: "tp1",
      kind,
      target: { chapter_id: "c1", anchor: "", ...target },
      payload: { text: "换上去的字。" },
      base: { exists: true, chapter_id: "c1", text: FOUR },
    });

  /** live 画的那一段（`paint` 里那个区间在正文上切出来的字）。 */
  const painted = (one: ChangeItemView) => {
    const located = liveTargetOf(one, fourWork());
    if (isUnlocatable(located)) throw new Error(`定位不住：${located.unlocatable}`);
    const paint = located.paint;
    if (paint.of !== "manuscript") throw new Error("画的不是正文");
    return { cut: FOUR.slice(paint.span.start, paint.span.end), text: paint.text };
  };

  it("替换第 2–3 段：画的正是那两段", () => {
    expect(painted(spanItem({ replace_from: 2, replace_to: 3, head: "第二段" })).cut).toBe(
      "第二段的字。\n第三段的字。",
    );
  });

  it("在第 2 段后插入：落点是第 2 段末尾那个零长区间", () => {
    const one = spanItem({ after_paragraph: 2, head: "第二段" }, "text.insert");
    const { cut, text } = painted(one);
    expect(cut).toBe("");
    // 顶上去的字自带换行，不然新的一段会和第 3 段黏在一起（同 T4-b）。
    expect(text).toBe("\n换上去的字。");
  });

  it("删除第 4 段（最后一段）：画的是那一段连着它前面那一处接缝，顶上去的是空串", () => {
    // ~~画的只是那一段「第四段的字。」~~：DELBLANK 起删最后一段从上一段末尾删起（`changeList.ts` 的 `deletedSpan`），live 画的和采纳删的是同一截。
    const { cut, text } = painted(spanItem({ delete_from: 4, delete_to: 4, head: "第四段" }));
    expect(cut).toBe("\n第四段的字。");
    expect(text).toBe("");
  });

  it("删除第 2 段：画的是那一段连着它后面那一处接缝（删到第 3 段开头）", () => {
    const { cut, text } = painted(spanItem({ delete_from: 2, delete_to: 2, head: "第二段" }));
    expect(cut).toBe("第二段的字。\n");
    expect(text).toBe("");
  });

  it("校验头对不上：定位不住，而且说的是段号那一路的话", () => {
    /*
      变异点（派工第 3 刀）：校验头对不上也照画——这一条红。

      措辞也钉住：判定层对它回的是 `drifted` + `apply: null`，和拆 / 合撞在同一档上，
      而那一档的话是「拆 / 合落在哪儿说不准」——拿它去说一条改正文的提议，作者读到的是
      一件没发生过的事。
    */
    const changed = work({ chapters: { c1: "第一段的字。\n换过了。\n第三段的字。\n第四段的字。" } });
    const located = liveTargetOf(
      spanItem({ replace_from: 2, replace_to: 2, head: "第二段" }),
      changed,
    );
    expect(isUnlocatable(located)).toBe(true);
    // ~~「——这中间它被改过」~~：对不上不一定是谁改过（单子 order-be-chained-paragraph-ui），只说开头对不上。
    expect(isUnlocatable(located) && located.unlocatable).toBe("第 2 段现在的开头和提议里记的对不上");
  });

  it("段号越界：定位不住，话里说得出这一章有几段", () => {
    // 变异点（派工第 4 刀）：越界截断到最后一段——这一条红。
    const located = liveTargetOf(
      spanItem({ replace_from: 9, replace_to: 9, head: "第九段" }),
      fourWork(),
    );
    expect(isUnlocatable(located) && located.unlocatable).toBe(
      "这一章只有 4 段，提议指的那一段不在里面",
    );
  });

  it("老条目（只有 anchor）行为一个字没变", () => {
    // 变异点（派工第 1 刀）：有段号时仍走 `anchor`——`anchor` 是空串，那一支会把它当成
    // 认不出来的一条，上面几条一起红；这一条反过来守老路没被带跑。
    const located = liveTargetOf(replaceItem(), textWork());
    expect(isUnlocatable(located)).toBe(false);
    if (isUnlocatable(located)) throw new Error("老条目定位不住了");
    /*
      比的是**画在哪、画什么**那两格，不是整份 `paint`：`CASES` 那张表里的期望值是按
      「跳到哪 / 拿什么画」两条分开断的（`paint` 上还有别的格由那两条守着），这里只问
      「老条目这两格没被段号那一路带跑」。
    */
    if (located.paint.of !== "manuscript") throw new Error("老条目画的不是正文了");
    expect(located.paint.span).toEqual({
      chapterId: "c1",
      start: ANCHOR_AT,
      end: ANCHOR_AT + ANCHOR.length,
    });
    expect(located.paint.text).toBe("换成这一句");
  });

  it("段号那一路也是**问来的**，不是这一层自己切的", () => {
    /*
      只比输出拦不住逐字抄一份副本：把切法抄进 `liveTarget.ts`，上面几条照样绿。要问的
      是「走没走 `textPlacement` 那条路」——而那一份在 T4-b 里才是认段号的那一处。

      变异点（派工第 2 刀）：在这一层自己重算一份切法，这一条红。
    */
    vi.mocked(textPlacement).mockClear();
    const one = spanItem({ replace_from: 2, replace_to: 3, head: "第二段" });
    liveTargetOf(one, fourWork());
    expect(vi.mocked(textPlacement)).toHaveBeenCalledWith(one, expect.anything());
  });
});

describe("live target · 计划节点新增的脉络必须真实存在", () => {
  it("does not make a chapter id into a clickable plan landing", () => {
    const one = CASES["plan.node.add"].item;
    const invalid = {
      ...one,
      target: {
        ...one.target,
        line_id: "01M2X3G442MP7KRWJ0AWZA4871",
        parent_id: null,
        after_id: null,
      },
    };
    const chapterId = invalid.target.line_id;
    const chapter = chapterNow({ id: chapterId, title: "少女只想过平静生活" });
    const current = treeWork({
      chapters: { [chapterId]: "结业前夕的伯伦私立学院。" },
      chapter: (id) => id === chapterId ? chapter : undefined,
    });
    expect(current.chapter(chapterId)).toEqual(chapter);
    expect(current.storyLine(chapterId)).toBeUndefined();
    const located = liveTargetOf(invalid, current);

    expect("place" in located).toBe(false);
    expect(isUnlocatable(located)).toBe(true);
    expect(isUnlocatable(located) && located.unlocatable).toBe("这一条要改的东西已经不在书里了");
  });
});

describe("live target · 判定只有一份，这一层不自己解析 payload", () => {
  beforeEach(() => {
    vi.mocked(assess).mockClear();
    vi.mocked(textPlacement).mockClear();
  });

  it("每算一条目标，都真的走了判定层那条路", () => {
    // 只比输出拦不住逐字副本：把 `assessTextReplace` 抄一份进 `liveTarget.ts`，
    // 上面每一条断言照样绿。问的是「走没走那条路」。
    liveTargetOf(CASES["chapter.move"].item, CASES["chapter.move"].work);

    expect(vi.mocked(assess)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(assess)).toHaveBeenCalledWith(CASES["chapter.move"].item, CASES["chapter.move"].work);
  });

  it("正文那两类的锚点位置也是问来的，不是自己数出来的", () => {
    liveTargetOf(CASES["text.replace"].item, CASES["text.replace"].work);

    expect(vi.mocked(textPlacement)).toHaveBeenCalledWith(
      CASES["text.replace"].item,
      CASES["text.replace"].work,
    );
  });

  it("源码里一格 target / payload 都不碰", () => {
    // 上面两条证明它调了判定层；这一条堵的是「调了，然后自己又读一遍」。
    const code = codeOf(readFileSync(join(__dirname, "liveTarget.ts"), "utf8"));

    // 扫空了下面几句就恒真：先确认剥完注释还剩着真代码。
    expect(code).toContain("export function liveTargetOf");

    expect(code).not.toMatch(/item\.(target|payload|base)/);
    // 后端那几格的蛇形键名，**按整个字符串字面量扫**：读它们就是在自己解析 payload。
    // 不用 `\banchor\b`——那会把判定层递回来的 `"no-anchor"` 那一支也算进去，
    // 而那是这一层该读的东西。
    expect(code).not.toMatch(/["'](chapter_id|anchor|after_id|parent_id|exists_from)["']/);
  });
});

/* ==========================================================================
 * 六、这一层是纯的
 * ========================================================================== */

describe("live target · 这一层不碰界面", () => {
  const source = readFileSync(join(__dirname, "liveTarget.ts"), "utf8");
  const code = codeOf(source);

  it("只从判定层和类型那两处取东西", () => {
    expect(code).toContain("export function liveTargetOf");

    const from = [...code.matchAll(/^import\s[\s\S]*?from\s+"([^"]+)";/gm)].map((one) => one[1]);
    // `./api/writes` 是 `import type`——那是合同类型，不是运行期的 api。
    expect(new Set(from)).toEqual(new Set(["./api/writes", "./changeList", "./types"]));
    expect(code).toMatch(/^import type \{ ChangeItemView \} from "\.\/api\/writes";$/m);
  });

  it("不碰 react、不碰 DOM、不碰 session，也不读钟", () => {
    expect(code).toContain("export function liveTargetOf");

    expect(code).not.toMatch(/\breact\b/i);
    expect(code).not.toMatch(/document\.|window\.|createElement|useState|useEffect/);
    expect(code).not.toMatch(/from "\.\/session|useSession/);
    expect(code).not.toMatch(/Date\.now|performance\.now|new Date\b/);
    expect(code).not.toMatch(/setTimeout|setInterval|requestAnimationFrame/);
  });
});

/* ==========================================================================
 * 挪计划节点 · 新形状（作者 10-07：缩进、提级、跨线）
 * ========================================================================== */

describe("live target · 挪计划节点的新位置照提议那三格", () => {
  const spotItem = (spot: { line_id: string; parent_id: string | null; after_id: string | null }) =>
    item({
      id: "pm2",
      kind: "plan.node.move",
      target: { id: "n4" },
      payload: spot,
      base: { exists: true, line_id: "l1", parent_id: null, after_id: "n2" },
    });
  const landed = (one: ChangeItemView) => {
    const got = liveTargetOf(one, treeWork());
    if (isUnlocatable(got)) throw new Error(`本该定位得住，却回了「${got.unlocatable}」`);
    return got;
  };

  /** 证伪（单子变异「live 绿影缩进照原层级」）：新位置的上级要是写成它现在那个，绿影就画回原来那一层——这一句红。 */
  it("跨层（缩进到 n2 底下）：原位置是它现在那一处，新位置挂在 n2 底下、排第一个", () => {
    const got = landed(spotItem({ line_id: "l1", parent_id: "n2", after_id: null }));
    expect(got.place).toEqual(atTree("l1", "n4"));
    expect(got.paint).toMatchObject({
      of: "fields",
      subject: "n4",
      from: { in: "planNodes", lineId: "l1", parentId: null, afterId: "n2" },
      to: { in: "planNodes", lineId: "l1", parentId: "n2", afterId: null },
    });
  });

  it("跨线：新位置在另一条线上；落点照旧是它原来那条线、选中它（目标那条线归大纲的镜头一起摆出来）", () => {
    const got = landed(spotItem({ line_id: "l2", parent_id: null, after_id: null }));
    expect(got.place).toEqual(atTree("l1", "n4"));
    expect(got.paint).toMatchObject({ to: { in: "planNodes", lineId: "l2", parentId: null, afterId: null } });
  });

  it("挪进自己的子树（不给采纳的那一种）：定位不住，说的是判定那一句", () => {
    const looped = treeWork({
      planNode: (id) => (id === "n5" ? { id: "n5", lineId: "l1", title: "挂在 n4 底下", body: "", parentId: "n4", afterId: null, textRefs: [], timePointId: null } : NODES.find((one) => one.id === id)),
    });
    expect(liveTargetOf(spotItem({ line_id: "l1", parent_id: "n5", after_id: null }), looped)).toEqual({
      unlocatable: PLAN_MOVE_INTO_OWN_SUBTREE,
    });
  });
});

/* ==========================================================================
 * E 单：改名 / 别名 / 两端 / 方向（`card.fields`）带出去的那一份存原样的前后
 * ========================================================================== */

describe("live target · 改名 / 别名 / 两端 / 方向（E 单）", () => {
  const base = (extra: Record<string, unknown>) => ({ exists: true, cardType: "", description: "", ...extra });
  /** 沈砚（k1，别名「老沈」）、程录事（k5）、巡夜司（k2）；关系 r1 沈砚 → 程录事（有向，同上面那本书）。 */
  const book = () =>
    treeWork({
      concept: (id) =>
        id === "k1"
          ? { id, title: "沈砚", type: "人物", aliases: ["老沈"] }
          : id === "k5"
            ? { id, title: "程录事", type: "人物", aliases: [] }
            : id === "k2"
              ? { id, title: "巡夜司", type: "势力", aliases: [] }
              : undefined,
      relation: (id) => (id === "r1" ? { ...RELATIONS[0], aliases: [] } : undefined),
      cardTextAt: cardsAt({ "concept:k1@": "巡夜司夜官。", "relation:r1@": "还不知道有这个人。" }),
    });
  const conceptItem = (payload: Record<string, unknown>) =>
    item({
      id: "cf-e",
      kind: "card.fields",
      target: { kind: "concept", id: "k1" },
      payload,
      base: base({ kind: "concept", id: "k1", cardType: "人物", description: "巡夜司夜官。", title: "沈砚", aliases: ["老沈"] }),
    });
  const relationItem = (payload: Record<string, unknown>) =>
    item({
      id: "rf-e",
      kind: "card.fields",
      target: { kind: "relation", id: "r1" },
      payload,
      base: base({ kind: "relation", id: "r1", cardType: "怀疑", description: "还不知道有这个人。", value: "", aId: "k1", bId: "k5", directed: true, aliases: [] }),
    });
  const painted = (one: ChangeItemView) => {
    const got = liveTargetOf(one, book());
    if (isUnlocatable(got)) throw new Error(got.unlocatable);
    if (got.paint.of !== "fields") throw new Error("应当是字段族");
    return got;
  };

  it("改名：落到那张卡、原地改（没挪窝）；名字那一格就是判定层那一行「标题」，不带 `card`（名字是一行字，`before` / `after` 够画）", () => {
    const got = painted(conceptItem({ title: "沈大人" }));
    expect(got.place).toEqual(atConcept("k1"));
    expect(got.paint).toMatchObject({
      subject: "k1",
      from: null,
      to: null,
      before: { title: { label: "标题", value: "沈砚" } },
      after: { title: { label: "标题", value: "沈大人" } },
    });
    expect("card" in got.paint).toBe(false);
  });

  it("改别名：`card.aliases` 是书里现在那一份和提议那一份，原样的数组（逐个画，拆不回拼好的那一串）", () => {
    expect(painted(conceptItem({ aliases: ["老沈", "沈大人"] })).paint).toMatchObject({
      card: { aliases: { before: ["老沈"], after: ["老沈", "沈大人"] } },
    });
    expect(painted(relationItem({ aliases: [] })).paint).toMatchObject({ card: { aliases: { before: [], after: [] } } });
  });

  it("改两端：`card.ends` 是两张卡的 id（前是书里现在那两端）；改方向：`card.directed`，起点换到另一端时两端也带", () => {
    const ends = painted(relationItem({ aId: "k1", bId: "k2" }));
    expect(ends.place).toEqual(atRelation("r1"));
    expect(ends.paint).toMatchObject({ card: { ends: { before: { aId: "k1", bId: "k5" }, after: { aId: "k1", bId: "k2" } } } });
    expect(painted(relationItem({ directed: false })).paint).toMatchObject({ card: { directed: { before: true, after: false } } });
    const flip = painted(relationItem({ directed: true, aId: "k5", bId: "k1" })).paint;
    expect(flip).toMatchObject({
      card: { directed: { before: true, after: true }, ends: { before: { aId: "k1", bId: "k5" }, after: { aId: "k5", bId: "k1" } } },
    });
  });

  it("删概念卡：书里现在两端有它的关系卡跟着带出去（`cascade`）；一张都没有就不带这一格", () => {
    const remove = (ties: string[]) =>
      liveTargetOf(
        item({ id: "cr2", kind: "card.remove", target: { kind: "concept", id: "k1" }, payload: {}, base: { exists: true, id: "k1", title: "沈砚", type: "人物", relations: [], mentions: 0 } }),
        { ...book(), conceptRelations: () => ties },
      );
    const some = remove(["r1"]);
    const none = remove([]);
    if (isUnlocatable(some) || isUnlocatable(none)) throw new Error("应当定位得住");
    expect(some.paint).toMatchObject({ cascade: ["r1"] });
    expect("cascade" in none.paint).toBe(false);
  });
});
