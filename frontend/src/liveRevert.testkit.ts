import type { ChangeItemView } from "./api/writes";
import type { Application } from "./changeList";
import { work as W } from "./fixture";
import type { TombstoneBook } from "./liveRevert";
import { manuscriptCharacterCount } from "./manuscript";
import { beatStructureNow, chapterStructureNow, type BeatStructure, type ChapterStructure } from "./manuscriptStructure";
import { INITIAL_VALUE_KEY } from "./model";
import {
  manuscriptOf,
  plannedBeatMerge,
  plannedBeatSplit,
  plannedChapterMerge,
  plannedChapterSplit,
  splitBook,
} from "./structureSplit.testkit";
import type { Beat, Note, NoteFolder, TextRef, WritingRule, Work } from "./types";

/**
 * 已采纳的卡 ↗ 看历史修改（单子 order-fe-card-jump-diff-fix1，作者 10-29「其它卡片同理」）那几份测试共用的夹具：69 类每一类一条**已采纳**的提议，
 * 连同它采纳之后今天的那本书（`book`）、采纳记录（`application`，形状照 `contracts/change-applications.json`）、删除类的墓碑（形状照后端
 * `backend/tombstone.py` 的 `capture_*` 手抄）。**只给测试用**——文件名不是 `*.test.ts`，产品代码一处都不 import 它。
 *
 * 今天的书都是照后端那一笔手搭的（夹具那本书上改那一处），不调前端任何一个撤回 / 落地函数：拿被测的那一份造「采纳之后」，撤错了也跟着错，红不出来。
 *
 * `back`：在内存里撤的那几类，撤之前 / 撤之后问同一格——今天的书上是 `now`，撤完是 `was`（就是采纳之前那本书上那一格）。照记录直接画的那几类
 * （正文两类、节点正文、卡面描述、章纲、卷纲）没有。
 */
export type AdoptedCase = {
  item: ChangeItemView;
  book: Work;
  tombstones?: TombstoneBook;
  /** 进 live 落在哪（`toMatchObject`，只比写出来的几格）。 */
  place: Record<string, unknown>;
  back?: { of: (work: Work) => unknown; now: unknown; was: unknown };
};

function find<T extends { id: string }>(rows: readonly T[], id: string): T {
  const one = rows.find((row) => row.id === id);
  if (one === undefined) throw new Error(`fixture broken: 没有 ${id}`);
  return one;
}
function swap<T extends { id: string }>(rows: readonly T[], id: string, change: Partial<T>): T[] {
  find(rows, id);
  return rows.map((row) => (row.id === id ? { ...row, ...change } : row));
}
function drop<T extends { id: string }>(rows: readonly T[], id: string): T[] {
  find(rows, id);
  return rows.filter((row) => row.id !== id);
}
/** `ids` 里那几行照它的先后重编号。 */
function ordered<T extends { id: string; position: number }>(rows: readonly T[], ids: readonly string[]): T[] {
  return rows.map((row) => (ids.includes(row.id) ? { ...row, position: ids.indexOf(row.id) } : row));
}
const refsOf = (work: Work, nodeId: string): readonly TextRef[] => find(work.nodes, nodeId).textRefs;
const beatsOf = (work: Work, chapterId: string): readonly Beat[] => find(work.chapters, chapterId).beats;
const ids = (rows: readonly { id: string; position: number }[]) => [...rows].sort((a, b) => a.position - b.position).map((row) => row.id);
const has = (rows: readonly { id: string }[], id: string) => rows.some((row) => row.id === id);
const withNodeRefs = (work: Work, nodeId: string, textRefs: TextRef[]): Work => ({ ...work, nodes: swap(work.nodes, nodeId, { textRefs }) });

function adopted(kind: string, target: object, payload: object, base: object, application: Application): ChangeItemView {
  return {
    id: `a-${kind}`,
    versionRootId: `a-${kind}`,
    versionNumber: 1,
    setId: "s1",
    position: 0,
    kind,
    target: target as ChangeItemView["target"],
    payload: payload as ChangeItemView["payload"],
    rationale: "因为",
    base: base as ChangeItemView["base"],
    variantGroup: `g-${kind}`,
    variantIndex: 1,
    editedByAuthor: false,
    status: "adopted",
    application: application as ChangeItemView["application"],
  };
}

const tomb = (kind: string, targetId: string, payload: Record<string, unknown>): TombstoneBook => ({ [`tb-${targetId}`]: { kind, targetId, payload } });

/* ---- 落点 ---- */
const atWrite = (chapterId: string | null, beatId: string | null = null) => ({ page: "write", chapterId, beatId });
const atTree = (lineId: string | null, nodeId: string | null) => ({ page: "plan", planPane: "tree", lineId, nodeId });
const atTime = (timeNodeId: string | null) => ({ page: "plan", planPane: "timeline", timeNodeId });
const atConcept = (conceptId: string | null) => ({ page: "world", worldPane: "setting", settingView: "concept", conceptId, relationId: null });
const atRelation = (relationId: string) => ({ page: "world", worldPane: "setting", settingView: "relation", conceptId: null, relationId });
const atCategory = (cardCategoryId: string) => ({ page: "world", worldPane: "setting", settingView: "category", cardCategoryId });
const atMaterial = (materialId: string | null) => ({ page: "world", worldPane: "material", materialId });
const atNotes = (noteId: string | null, folderId: string | null) => ({ page: "notes", noteId, folderId });
const atVolumes = (outline: { scope: string; id: string } | null) => ({ page: "plan", planPane: "volumes", outline });

/* ---- 夹具上几处要用的原值 ---- */
const C1 = find(W.chapters, "c1").text;
const N6 = find(W.nodes, "n6");
const K2 = find(W.concepts, "k2");
const K5 = find(W.concepts, "k5");
const REL1 = find(W.relations, "rel1");
const REL2 = find(W.relations, "rel2");
const M2 = find(W.materials, "m2");
const B5 = find(beatsOf(W, "c3"), "b5");
const B6 = find(beatsOf(W, "c3"), "b6");
const SF3 = find(W.timeNodes, "sf3");

/** 卡上那一张关系卡的库行（墓碑里 `capture_relation` 那一份）。 */
function relationRow(relation: typeof REL1) {
  return {
    relation: {
      id: relation.id,
      a_id: relation.aId,
      b_id: relation.bId,
      type: relation.type,
      value: relation.value,
      directed: relation.directed ? 1 : 0,
      description: relation.description,
      exists_from: relation.existsFrom,
      exists_until: relation.existsUntil,
      aliases_json: JSON.stringify(relation.aliases),
    },
    snapshots: Object.entries(relation.snapshots).map(([at, text]) => ({ card_kind: "relation", card_id: relation.id, time_point_id: at, text })),
    fieldValues: [],
  };
}
/** 一段引用的库行（`text_ref_row`，驼峰）。 */
function refRow(nodeId: string, ref: TextRef) {
  return {
    id: ref.id,
    nodeId,
    position: ref.position,
    fromChapterId: ref.from.chapterId,
    fromBeatId: ref.from.beatId,
    toChapterId: ref.to.chapterId,
    toBeatId: ref.to.beatId,
    timePointId: ref.timePointId,
  };
}
const beatRow = (chapterId: string, beat: Beat) => ({
  id: beat.id,
  chapterId,
  position: beat.position,
  title: beat.title,
  rangeStart: beat.range?.start ?? null,
  rangeEnd: beat.range?.end ?? null,
  color: beat.color,
  tailFollowing: beat.tailFollowing,
});

/* ---- 笔记那几类的书：两张笔记、三个文件夹（`f3`、`f4` 是空的） ---- */
const NOTE1: Note = { id: "nt1", body: "青绫纸的来历", folderId: "f1", createdAt: "t0", updatedAt: "t1" };
const NOTE2: Note = { id: "nt2", body: "伍长的名字", folderId: "f1", createdAt: "t0", updatedAt: "t1" };
const FOLDERS: NoteFolder[] = [
  { id: "f1", title: "旧稿", parentId: null },
  { id: "f3", title: "空的", parentId: null },
  { id: "f4", title: "人物", parentId: null },
];
const NOTES_BOOK: Work = { ...W, notes: [NOTE1, NOTE2], noteFolders: FOLDERS };

const RULE: WritingRule = { id: "wr1", text: "别写回忆杀。", enabled: true, createdAt: "a", updatedAt: "b", sourceChangeItemId: null, scope: [] };

/* ---- 拆 / 合那四类：拆章卷那本书（`structureSplit.testkit`），今天的书照后端那一份「后」摆 ---- */
const SPLIT_BOOK = splitBook();

/** 章那一层的「后」落到书上：那几章换成「后」那几行（节拍跟着），那一卷照「后」的先后，「后」里那几段引用换掉。 */
function withChapters(book: Work, after: ChapterStructure, replaced: readonly string[]): Work {
  const gone = new Set([...replaced, ...after.chapters.map((row) => row.id)]);
  const rows = after.chapters.map((row) => ({
    id: row.id,
    volumeId: row.volumeId,
    position: row.position,
    title: row.title,
    text: row.text,
    outline: row.outline,
    timePointId: row.timePointId,
    status: "draft" as const,
    wordCount: manuscriptCharacterCount(row.text, 0, row.text.length),
    version: 4,
    beats: after.beats.filter((beat) => beat.chapterId === row.id).map(beatOf),
  }));
  const chapters = [...book.chapters.filter((one) => !gone.has(one.id)), ...rows].map((one) =>
    after.siblings.includes(one.id) ? { ...one, position: after.siblings.indexOf(one.id) } : one,
  );
  return withRefs({ ...book, chapters }, after);
}
/** 节拍那一层的「后」落到书上。 */
function withBeats(book: Work, after: BeatStructure): Work {
  return withRefs({ ...book, chapters: swap(book.chapters, after.chapterId, { beats: after.beats.map(beatOf) }) }, after);
}
function withRefs(book: Work, after: { textRefs: ChapterStructure["textRefs"] }): Work {
  const rows = new Map(after.textRefs.map((row) => [row.id, row]));
  return {
    ...book,
    nodes: book.nodes.map((node) => ({
      ...node,
      textRefs: node.textRefs.map((ref) => {
        const row = rows.get(ref.id);
        if (row === undefined) return ref;
        return {
          id: row.id,
          position: row.position,
          from: { chapterId: row.fromChapterId, beatId: row.fromBeatId },
          to: { chapterId: row.toChapterId, beatId: row.toBeatId },
          timePointId: row.timePointId,
        };
      }),
    })),
  };
}
function beatOf(row: ChapterStructure["beats"][number]): Beat {
  return {
    id: row.id,
    position: row.position,
    title: row.title,
    range: row.rangeStart === null || row.rangeEnd === null ? null : { start: row.rangeStart, end: row.rangeEnd },
    color: row.color,
    tailFollowing: row.tailFollowing,
  };
}
/** 拆章卷那一卷三章此刻的样子（章号、名字、正文、节拍）+ `n1` 那几段引用：拆 / 合撤完要回到它。字数、版本号不比（撤的那一份照正文现算）。 */
const splitShape = (work: Work) => ({
  chapters: work.chapters
    .filter((one) => one.volumeId === "vs")
    .sort((a, b) => a.position - b.position)
    .map(({ id, position, title, text, outline, timePointId, beats }) => ({ id, position, title, text, outline, timePointId, beats })),
  refs: refsOf(work, "n1"),
});

const chapterSplitBefore = chapterStructureNow(manuscriptOf(SPLIT_BOOK), ["sA"]);
const chapterMergeBefore = chapterStructureNow(manuscriptOf(SPLIT_BOOK), ["sA", "sB"]);
const beatSplitBefore = beatStructureNow(manuscriptOf(SPLIT_BOOK), "sB", ["bB1"]);
const beatMergeBefore = beatStructureNow(manuscriptOf(SPLIT_BOOK), "sA", ["bA2", "bA3"]);
if (chapterSplitBefore === null || chapterMergeBefore === null || beatSplitBefore === null || beatMergeBefore === null) {
  throw new Error("fixture broken: 拆章卷那本书现算不出结构");
}
const chapterSplitAfter = plannedChapterSplit(chapterSplitBefore, 11, "sN", "火起");
const chapterMergeAfter = plannedChapterMerge(chapterMergeBefore, ["sA", "sB"], "sA");
const beatSplitAfter = plannedBeatSplit(beatSplitBefore, "bB1", 5, "bBn", "二段");
const beatMergeAfter = plannedBeatMerge(beatMergeBefore, ["bA2", "bA3"], "bA2");

/** 卡上一格字段（`card.field_values` 那一条要它）：人物那个分类上加一格「境界」。 */
const RANK_BOOK: Work = {
  ...W,
  cardCategories: swap(W.cardCategories, "cat-person", { fields: [{ id: "f-rank", name: "境界", type: "text", options: [] }] }),
};

const V1_CHAPTERS = W.chapters.filter((one) => one.volumeId === "v1").map((one) => one.id);
const L3 = { id: "l3", position: 2, title: "南市火案", color: "#d9822b", description: "", fields: [] };
const CAT_EXTRA = { id: "cat-extra", kind: "concept" as const, name: "法器", description: "", template: "", fields: [], position: 4 };
const V3 = { id: "v3", position: 2, title: "卷三 · 空", outline: "" };

export const ADOPTED_CASES: Record<string, AdoptedCase> = {
  /* ---- 照记录直接画的那几类（`liveThenTargetOf`） ---- */
  "text.replace": {
    item: adopted(
      "text.replace",
      { chapter_id: "c1", anchor: "晚上" },
      { text: "夜里" },
      { exists: true, chapter_id: "c1", text: C1 },
      { kind: "chapter", chapterId: "c1", contextBefore: "沈砚入司的那个", before: "晚上", after: "夜里", contextAfter: "没有月亮。" },
    ),
    book: { ...W, chapters: swap(W.chapters, "c1", { text: C1.replace("晚上", "夜里") }) },
    place: atWrite("c1"),
  },
  "text.insert": {
    item: adopted(
      "text.insert",
      { chapter_id: "c1" },
      { text: "\n风很大。" },
      { exists: true, chapter_id: "c1", text: C1 },
      { kind: "chapter", chapterId: "c1", contextBefore: C1, before: "", after: "\n风很大。", contextAfter: "" },
    ),
    book: { ...W, chapters: swap(W.chapters, "c1", { text: `${C1}\n风很大。` }) },
    place: atWrite("c1"),
  },
  "plan.node.body": {
    item: adopted(
      "plan.node.body",
      { id: "n6" },
      { description: "结案前夜之后再写。" },
      { exists: true, body: N6.body },
      { kind: "node", nodeId: "n6", before: N6.body, after: "结案前夜之后再写。" },
    ),
    book: { ...W, nodes: swap(W.nodes, "n6", { body: "结案前夜之后再写。" }) },
    place: atTree("l1", "n6"),
  },
  "card.description": {
    item: adopted(
      "card.description",
      { kind: "concept", id: "k2" },
      { description: "南衙下属，掌夜巡与火盗。" },
      { exists: true, kind: "concept", id: "k2", at: null, description: K2.description },
      { kind: "card", cardKind: "concept", cardId: "k2", at: null, hadOwnVersion: true, before: K2.description, after: "南衙下属，掌夜巡与火盗。" },
    ),
    book: { ...W, concepts: swap(W.concepts, "k2", { description: "南衙下属，掌夜巡与火盗。" }) },
    place: atConcept("k2"),
  },
  "chapter.outline": {
    item: adopted(
      "chapter.outline",
      { chapter_id: "c2" },
      { outline: "名册那一夜。" },
      { exists: true, chapter_id: "c2", outline: "" },
      { kind: "chapterOutline", chapterId: "c2", before: "", after: "名册那一夜。" },
    ),
    book: { ...W, chapters: swap(W.chapters, "c2", { outline: "名册那一夜。" }) },
    place: atVolumes({ scope: "chapter", id: "c2" }),
  },
  "volume.outline": {
    item: adopted(
      "volume.outline",
      { volume_id: "v2" },
      { outline: "旧档重启。" },
      { exists: true, volume_id: "v2", outline: "" },
      { kind: "volumeOutline", volumeId: "v2", before: "", after: "旧档重启。" },
    ),
    book: { ...W, volumes: swap(W.volumes, "v2", { outline: "旧档重启。" }) },
    place: atVolumes({ scope: "volume", id: "v2" }),
  },

  /* ---- 计划节点 ---- */
  "plan.node.add": {
    item: adopted(
      "plan.node.add",
      { line_id: "l1", parent_id: null, after_id: "n3" },
      { id: "pn9", title: "新节点", body: "正文" },
      { siblings: ["n1", "n3", "n6"].map((id) => ({ id, title: find(W.nodes, id).title })) },
      { kind: "planNodeAdd", planNodeId: "pn9", lineId: "l1", parentId: null, afterId: "n3", title: "新节点", body: "正文" },
    ),
    book: {
      ...W,
      nodes: [
        ...swap(W.nodes, "n6", { position: 3 }),
        { id: "pn9", lineId: "l1", parentId: null, position: 2, title: "新节点", body: "正文", textRefs: [], timePointId: null, fieldValues: {} },
      ],
    },
    place: atTree("l1", "pn9"),
    back: { of: (work) => has(work.nodes, "pn9"), now: true, was: false },
  },
  "plan.node.remove": {
    item: adopted(
      "plan.node.remove",
      { id: "n7" },
      {},
      { exists: true, id: "n7", title: find(W.nodes, "n7").title, descendants: 0, text_ref_count: 1 },
      { kind: "planNodeRemove", targetId: "n7", tombstoneId: "tb-n7" },
    ),
    book: { ...W, nodes: drop(W.nodes, "n7") },
    tombstones: tomb("planNodeRemove", "n7", {
      rootId: "n7",
      rootParentId: "n2",
      siblingsAfter: [],
      nodes: [
        {
          id: "n7",
          line_id: "l1",
          parent_id: "n2",
          position: 0,
          title: find(W.nodes, "n7").title,
          body: find(W.nodes, "n7").body,
          time_point_id: find(W.nodes, "n7").timePointId,
          fields_json: "{}",
        },
      ],
      textRefs: refsOf(W, "n7").map((ref) => {
        const row = refRow("n7", ref);
        return {
          id: row.id,
          node_id: "n7",
          position: row.position,
          from_chapter_id: row.fromChapterId,
          from_beat_id: row.fromBeatId,
          to_chapter_id: row.toChapterId,
          to_beat_id: row.toBeatId,
          time_point_id: row.timePointId,
        };
      }),
    }),
    place: atTree("l1", "n7"),
    back: { of: (work) => work.nodes.find((one) => one.id === "n7"), now: undefined, was: find(W.nodes, "n7") },
  },
  "plan.node.ref.add": {
    item: adopted(
      "plan.node.ref.add",
      { node_id: "n1" },
      { id: "ref-new", from_chapter_id: "c2", from_beat_id: null, to_chapter_id: "c2", to_beat_id: null, time_point_id: null },
      { exists: true, node_id: "n1", title: "沈砚入巡夜司", ref_ids: ["ref-n1-1"] },
      { kind: "planNodeRefAdd", nodeId: "n1", refId: "ref-new", fromChapterId: "c2", fromBeatId: null, toChapterId: "c2", toBeatId: null, timePointId: null },
    ),
    book: withNodeRefs(W, "n1", [
      ...refsOf(W, "n1"),
      { id: "ref-new", position: 1, from: { chapterId: "c2", beatId: null }, to: { chapterId: "c2", beatId: null }, timePointId: null },
    ]),
    place: atTree("l1", "n1"),
    back: { of: (work) => refsOf(work, "n1").map((ref) => ref.id), now: ["ref-n1-1", "ref-new"], was: ["ref-n1-1"] },
  },
  "plan.node.ref.update": {
    item: adopted(
      "plan.node.ref.update",
      { node_id: "n1", ref_id: "ref-n1-1" },
      { from_chapter_id: "c1", from_beat_id: null, to_chapter_id: "c2", to_beat_id: null, time_point_id: null },
      {
        exists: true,
        node_id: "n1",
        title: "沈砚入巡夜司",
        ref_id: "ref-n1-1",
        position: 0,
        from_chapter_id: "c1",
        from_beat_id: null,
        to_chapter_id: "c1",
        to_beat_id: null,
        time_point_id: null,
      },
      {
        kind: "planNodeRefUpdate",
        nodeId: "n1",
        refId: "ref-n1-1",
        before: { fromChapterId: "c1", fromBeatId: null, toChapterId: "c1", toBeatId: null, timePointId: null },
        after: { fromChapterId: "c1", fromBeatId: null, toChapterId: "c2", toBeatId: null, timePointId: null },
      },
    ),
    book: withNodeRefs(W, "n1", swap(refsOf(W, "n1"), "ref-n1-1", { to: { chapterId: "c2", beatId: null } })),
    place: atTree("l1", "n1"),
    back: { of: (work) => refsOf(work, "n1"), now: swap(refsOf(W, "n1"), "ref-n1-1", { to: { chapterId: "c2", beatId: null } }), was: refsOf(W, "n1") },
  },
  "plan.node.ref.remove": {
    item: adopted(
      "plan.node.ref.remove",
      { node_id: "n8", ref_id: "ref-n8-2" },
      {},
      {
        exists: true,
        node_id: "n8",
        title: find(W.nodes, "n8").title,
        ref_id: "ref-n8-2",
        position: 1,
        from_chapter_id: "c2",
        from_beat_id: "b3",
        to_chapter_id: "c2",
        to_beat_id: "b3",
        time_point_id: "t2",
      },
      { kind: "planNodeRefRemove", targetId: "ref-n8-2", tombstoneId: "tb-ref-n8-2" },
    ),
    book: withNodeRefs(W, "n8", drop(refsOf(W, "n8"), "ref-n8-2")),
    tombstones: tomb("planNodeRefRemove", "ref-n8-2", {
      textRef: refRow("n8", find(refsOf(W, "n8"), "ref-n8-2")),
      siblingsAfter: ["ref-n8-1", "ref-n8-3", "ref-n8-4", "ref-n8-5"],
    }),
    place: atTree("l2", "n8"),
    back: { of: (work) => refsOf(work, "n8"), now: drop(refsOf(W, "n8"), "ref-n8-2"), was: refsOf(W, "n8") },
  },
  "plan.node.move": {
    item: adopted(
      "plan.node.move",
      { id: "n6" },
      { after_id: "n1" },
      { exists: true, parent_id: null, after_id: "n3" },
      { kind: "planNodeMove", planNodeId: "n6", before: { lineId: "l1", parentId: null, afterId: "n3" }, after: { lineId: "l1", parentId: null, afterId: "n1" } },
    ),
    book: { ...W, nodes: ordered(W.nodes, ["n1", "n6", "n3"]) },
    place: atTree("l1", "n6"),
    back: {
      of: (work) => ids(work.nodes.filter((one) => one.lineId === "l1" && one.parentId === null)),
      now: ["n1", "n6", "n3"],
      was: ["n1", "n3", "n6"],
    },
  },
  "plan.node.fields": {
    item: adopted(
      "plan.node.fields",
      { id: "n4" },
      { title: "南市纵火" },
      { exists: true, title: "南市放火", timePointId: "t4" },
      { kind: "planNodeFields", planNodeId: "n4", before: { title: "南市放火" }, after: { title: "南市纵火" } },
    ),
    book: { ...W, nodes: swap(W.nodes, "n4", { title: "南市纵火" }) },
    place: atTree("l1", "n4"),
    back: { of: (work) => find(work.nodes, "n4").title, now: "南市纵火", was: "南市放火" },
  },

  /* ---- 时间轴 ---- */
  "time.point.rename": {
    item: adopted(
      "time.point.rename",
      { id: "t1" },
      { title: "初雪那夜" },
      { exists: true, title: "入司夜", description: find(W.timeNodes, "t1").description },
      { kind: "timePointEdit", timeNodeId: "t1", before: { title: "入司夜" }, after: { title: "初雪那夜" } },
    ),
    book: { ...W, timeNodes: swap(W.timeNodes, "t1", { title: "初雪那夜" }) },
    place: atTime("t1"),
    back: { of: (work) => find(work.timeNodes, "t1").title, now: "初雪那夜", was: "入司夜" },
  },
  "time.point.move": {
    item: adopted(
      "time.point.move",
      { id: "t2" },
      { parent_id: "sf3", after_id: "t3" },
      { exists: true, parent_id: "sf2", after_id: "t1" },
      {
        kind: "timePointMove",
        timeNodeId: "t2",
        before: { parentId: "sf2", siblings: ["t1", "t2", "sf3"] },
        after: { parentId: "sf3", siblings: ["t3", "t2", "t4", "t5"] },
      },
    ),
    book: { ...W, timeNodes: ordered(swap(ordered(W.timeNodes, ["t1", "sf3"]), "t2", { parentId: "sf3" }), ["t3", "t2", "t4", "t5"]) },
    place: atTime("t2"),
    back: {
      of: (work) => ({ sf2: ids(work.timeNodes.filter((one) => one.parentId === "sf2")), sf3: ids(work.timeNodes.filter((one) => one.parentId === "sf3")) }),
      now: { sf2: ["t1", "sf3"], sf3: ["t3", "t2", "t4", "t5"] },
      was: { sf2: ["t1", "t2", "sf3"], sf3: ["t3", "t4", "t5"] },
    },
  },
  "time.point.remove": {
    item: adopted(
      "time.point.remove",
      { id: "t4" },
      {},
      { exists: true, title: "南市火后" },
      { kind: "timePointRemove", targetId: "t4", tombstoneId: "tb-t4" },
    ),
    // 删时间点：那一刻没了，钉着它的节点（n4）、引用（ref-n8-4）清成没钉，沈砚卡上那一刻写的「境界」一起删（后端 `capture_time` 记下的那几处）。
    book: withNodeRefs(
      {
        ...RANK_BOOK,
        timeNodes: ordered(drop(W.timeNodes, "t4"), ["t3", "t5"]),
        nodes: swap(W.nodes, "n4", { timePointId: null }),
        concepts: swap(W.concepts, "k1", { fieldValues: { "f-rank": { [INITIAL_VALUE_KEY]: "筑基" } } }),
      },
      "n8",
      swap(refsOf(W, "n8"), "ref-n8-4", { timePointId: null }),
    ),
    tombstones: tomb("timePointRemove", "t4", {
      rootId: "t4",
      rootParentId: "sf3",
      siblingsAfter: ["t3", "t5"],
      nodes: [{ id: "t4", parent_id: "sf3", position: 1, kind: "point", title: "南市火后", description: find(W.timeNodes, "t4").description }],
      references: {
        planNodes: [{ id: "n4", time_point_id: "t4" }],
        textRefs: [{ id: "ref-n8-4", time_point_id: "t4" }],
        chapters: [],
        snapshots: [],
        existence: [],
        fieldValues: [{ card_id: "k1", card_kind: "concept", field_id: "f-rank", time_point_id: "t4", value_json: JSON.stringify("金丹") }],
      },
    }),
    place: atTime("t4"),
    back: {
      of: (work) => ({
        t4: work.timeNodes.find((one) => one.id === "t4"),
        sf3: ids(work.timeNodes.filter((one) => one.parentId === "sf3")),
        n4: find(work.nodes, "n4").timePointId,
        ref: find(refsOf(work, "n8"), "ref-n8-4").timePointId,
        rank: find(work.concepts, "k1").fieldValues,
      }),
      now: { t4: undefined, sf3: ["t3", "t5"], n4: null, ref: null, rank: { "f-rank": { [INITIAL_VALUE_KEY]: "筑基" } } },
      was: {
        t4: find(W.timeNodes, "t4"),
        sf3: ["t3", "t4", "t5"],
        n4: "t4",
        ref: "t4",
        rank: { "f-rank": { [INITIAL_VALUE_KEY]: "筑基", t4: "金丹" } },
      },
    },
  },
  "time.point.add": {
    item: adopted(
      "time.point.add",
      { parent_id: "sf3", after_id: "t3" },
      { title: "初雪那夜" },
      { siblings: [{ id: "t3", title: "青绫抵司" }, { id: "t4", title: "南市火后" }, { id: "t5", title: "结案前夜" }] },
      { kind: "timePointAdd", timeNodeId: "tp9", parentId: "sf3", afterId: "t3", title: "初雪那夜", description: "" },
    ),
    book: {
      ...W,
      timeNodes: [...ordered(W.timeNodes, ["t3", "tp9", "t4", "t5"]), { id: "tp9", parentId: "sf3", position: 1, kind: "point", title: "初雪那夜", description: "" }],
    },
    place: atTime(null),
    back: { of: (work) => has(work.timeNodes, "tp9"), now: true, was: false },
  },
  "time.folder.add": {
    item: adopted(
      "time.folder.add",
      { parentId: null, afterId: "sf2" },
      { folderId: "sf9", parentId: null, afterId: "sf2", title: "第二章", description: "" },
      { exists: false, folderId: "sf9", siblings: ["sf1", "sf2", "sf4"] },
      { kind: "timeFolderAdd", folderId: "sf9", parentId: null, afterId: "sf2", title: "第二章", description: "" },
    ),
    book: {
      ...W,
      timeNodes: [...ordered(W.timeNodes, ["sf1", "sf2", "sf9", "sf4"]), { id: "sf9", parentId: null, position: 2, kind: "folder", title: "第二章", description: "" }],
    },
    place: atTime(null),
    back: { of: (work) => has(work.timeNodes, "sf9"), now: true, was: false },
  },
  "time.folder.dissolve": {
    item: adopted(
      "time.folder.dissolve",
      { folderId: "sf3" },
      { folderId: "sf3" },
      {
        exists: true,
        title: SF3.title,
        description: SF3.description,
        parentId: "sf2",
        position: 2,
        childIds: ["t3", "t4", "t5"],
        children: ["t3", "t4", "t5"].map((id) => ({ id, title: find(W.timeNodes, id).title })),
      },
      { kind: "timeFolderDissolve", folderId: "sf3", title: SF3.title, description: SF3.description, parentId: "sf2", position: 2, childIds: ["t3", "t4", "t5"] },
    ),
    // 解散：文件夹没了，里面那三个挪到它原来的位置上（上一层 sf2 里接在 t2 后面）。
    book: {
      ...W,
      timeNodes: ordered(
        drop(W.timeNodes, "sf3").map((one) => (["t3", "t4", "t5"].includes(one.id) ? { ...one, parentId: "sf2" } : one)),
        ["t1", "t2", "t3", "t4", "t5"],
      ),
    },
    place: atTime("sf3"),
    back: {
      of: (work) => ["sf3", "t3", "t4", "t5"].map((id) => work.timeNodes.find((one) => one.id === id)),
      now: [undefined, ...["t3", "t4", "t5"].map((id, index) => ({ ...find(W.timeNodes, id), parentId: "sf2", position: 2 + index }))],
      was: ["sf3", "t3", "t4", "t5"].map((id) => find(W.timeNodes, id)),
    },
  },

  /* ---- 设定卡、关系卡 ---- */
  "card.existence": {
    item: adopted(
      "card.existence",
      { kind: "concept", id: "k2" },
      { exists_from: "t2" },
      { exists: true, kind: "concept", id: "k2", exists_from: null, exists_until: null },
      { kind: "cardExistence", cardKind: "concept", cardId: "k2", before: { existsFrom: null }, after: { existsFrom: "t2" } },
    ),
    book: { ...W, concepts: swap(W.concepts, "k2", { existsFrom: "t2" }) },
    place: atConcept("k2"),
    back: { of: (work) => find(work.concepts, "k2").existsFrom, now: "t2", was: null },
  },
  "relation.add": {
    item: adopted(
      "relation.add",
      { a_id: "k2", b_id: "k4" },
      { id: "rel9", type: "", description: "夜巡不入北衙。", directed: true },
      { a_id: "k2", a_title: "巡夜司", b_id: "k4", b_title: "北衙" },
      { kind: "relationAdd", relationId: "rel9", aId: "k2", bId: "k4", type: "", directed: true, description: "夜巡不入北衙。" },
    ),
    book: { ...W, relations: [...W.relations, { ...REL2, id: "rel9", aId: "k2", bId: "k4", value: "", description: "夜巡不入北衙。", existsFrom: null }] },
    place: atConcept("k2"),
    back: { of: (work) => has(work.relations, "rel9"), now: true, was: false },
  },
  "relation.remove": {
    item: adopted(
      "relation.remove",
      { id: "rel2" },
      {},
      { exists: true, id: "rel2", a_id: "k1", b_id: "k2", type: "", description: REL2.description },
      { kind: "relationRemove", targetId: "rel2", tombstoneId: "tb-rel2" },
    ),
    book: { ...W, relations: drop(W.relations, "rel2") },
    tombstones: tomb("relationRemove", "rel2", relationRow(REL2)),
    place: atRelation("rel2"),
    back: { of: (work) => work.relations.find((one) => one.id === "rel2"), now: undefined, was: REL2 },
  },
  "card.fields": {
    item: adopted(
      "card.fields",
      { kind: "concept", id: "k4" },
      { cardType: "势力" },
      { exists: true, kind: "concept", id: "k4", cardType: "地点" },
      { kind: "cardFields", cardKind: "concept", cardId: "k4", before: { cardType: "地点" }, after: { cardType: "势力" } },
    ),
    book: { ...W, concepts: swap(W.concepts, "k4", { type: "势力" }) },
    place: atConcept("k4"),
    back: { of: (work) => find(work.concepts, "k4").type, now: "势力", was: "地点" },
  },
  "card.remove": {
    item: adopted(
      "card.remove",
      { kind: "concept", id: "k5" },
      {},
      {
        exists: true,
        id: "k5",
        title: K5.title,
        type: K5.type,
        relations: [{ id: "rel1", aId: "k1", bId: "k5", aTitle: "沈砚", bTitle: "程录事", value: REL1.value, type: REL1.type }],
        mentions: 0,
      },
      { kind: "conceptRemove", targetId: "k5", tombstoneId: "tb-k5" },
    ),
    // 删概念卡连带删掉挂在它上面的关系卡（外键），墓碑里一起记着（`capture_concept`）。
    book: { ...W, concepts: drop(W.concepts, "k5"), relations: drop(W.relations, "rel1") },
    tombstones: tomb("conceptRemove", "k5", {
      concept: {
        id: "k5",
        title: K5.title,
        type: K5.type,
        description: K5.description,
        exists_from: K5.existsFrom,
        exists_until: K5.existsUntil,
        aliases_json: "[]",
      },
      snapshots: [],
      fieldValues: [],
      relations: [relationRow(REL1)],
    }),
    place: atConcept("k5"),
    back: {
      of: (work) => [work.concepts.find((one) => one.id === "k5"), work.relations.find((one) => one.id === "rel1")],
      now: [undefined, undefined],
      was: [K5, REL1],
    },
  },
  "card.field_values": {
    item: adopted(
      "card.field_values",
      { kind: "concept", id: "k1" },
      { at: null, values: { "f-rank": "金丹" } },
      { exists: true, kind: "concept", id: "k1", at: null, values: { "f-rank": "筑基" }, own: { "f-rank": true } },
      {
        kind: "cardFieldValues",
        cardKind: "concept",
        cardId: "k1",
        at: null,
        hadOwnValues: { "f-rank": true },
        before: { "f-rank": "筑基" },
        after: { "f-rank": "金丹" },
      },
    ),
    book: { ...RANK_BOOK, concepts: swap(RANK_BOOK.concepts, "k1", { fieldValues: { "f-rank": { [INITIAL_VALUE_KEY]: "金丹" } } }) },
    place: atConcept("k1"),
    back: { of: (work) => find(work.concepts, "k1").fieldValues, now: { "f-rank": { [INITIAL_VALUE_KEY]: "金丹" } }, was: { "f-rank": { [INITIAL_VALUE_KEY]: "筑基" } } },
  },
  "card.add": {
    item: adopted(
      "card.add",
      { kind: "concept", id: "k9" },
      { id: "k9", title: "伍长", type: "人物", description: "值夜的伍长。", exists_from: null, exists_until: null },
      {},
      {
        kind: "cardAdd",
        cardKind: "concept",
        cardId: "k9",
        cardType: "人物",
        title: "伍长",
        description: "值夜的伍长。",
        existsFrom: null,
        existsUntil: null,
        afterId: null,
      },
    ),
    book: { ...W, concepts: [...W.concepts, { ...K2, id: "k9", title: "伍长", type: "人物", description: "值夜的伍长。" }] },
    place: atConcept(null),
    back: { of: (work) => has(work.concepts, "k9"), now: true, was: false },
  },

  /* ---- 设定卡的分类 ---- */
  "card_category.add": {
    item: adopted(
      "card_category.add",
      { card_kind: "concept", after_id: "cat-place" },
      { id: "cat-new", name: "法器", description: "", template: "", fields: [] },
      { siblings: ["cat-person", "cat-faction", "cat-object", "cat-place"] },
      { kind: "cardCategoryAdd", categoryId: "cat-new", cardKind: "concept", afterId: "cat-place", name: "法器" },
    ),
    book: { ...W, cardCategories: [...W.cardCategories, { ...CAT_EXTRA, id: "cat-new" }] },
    place: atCategory("cat-new"),
    back: { of: (work) => has(work.cardCategories, "cat-new"), now: true, was: false },
  },
  "card_category.rename": {
    item: adopted(
      "card_category.rename",
      { id: "cat-object", card_kind: "concept" },
      { name: "器物" },
      { exists: true, name: "物件", cards: 1 },
      { kind: "cardCategoryRename", categoryId: "cat-object", before: { name: "物件" }, after: { name: "器物" } },
    ),
    // 改分类名连卡上的分类一起改（后端 `update_category`）：青绫纸那张卡跟着成了「器物」。
    book: { ...W, cardCategories: swap(W.cardCategories, "cat-object", { name: "器物" }), concepts: swap(W.concepts, "k3", { type: "器物" }) },
    place: atCategory("cat-object"),
    back: {
      of: (work) => [find(work.cardCategories, "cat-object").name, find(work.concepts, "k3").type],
      now: ["器物", "器物"],
      was: ["物件", "物件"],
    },
  },
  "card_category.move": {
    item: adopted(
      "card_category.move",
      { id: "cat-place", card_kind: "concept" },
      { after_id: null },
      { siblings: ["cat-person", "cat-faction", "cat-object", "cat-place"] },
      {
        kind: "cardCategoryMove",
        categoryId: "cat-place",
        before: { siblings: ["cat-person", "cat-faction", "cat-object", "cat-place"] },
        after: { siblings: ["cat-place", "cat-person", "cat-faction", "cat-object"] },
      },
    ),
    book: { ...W, cardCategories: ordered(W.cardCategories, ["cat-place", "cat-person", "cat-faction", "cat-object"]) },
    place: atCategory("cat-place"),
    back: {
      of: (work) => ids(work.cardCategories),
      now: ["cat-place", "cat-person", "cat-faction", "cat-object"],
      was: ["cat-person", "cat-faction", "cat-object", "cat-place"],
    },
  },
  "card_category.remove": {
    item: adopted(
      "card_category.remove",
      { id: "cat-extra", card_kind: "concept" },
      {},
      { exists: true, name: "法器", description: "", template: "", fields: [], position: 4 },
      { kind: "cardCategoryRemove", categoryId: "cat-extra", cardKind: "concept", name: "法器", description: "", template: "", fields: [], position: 4 },
    ),
    book: W,
    place: atCategory("cat-extra"),
    back: { of: (work) => work.cardCategories.find((one) => one.id === "cat-extra"), now: undefined, was: CAT_EXTRA },
  },
  "card_category.settings": {
    item: adopted(
      "card_category.settings",
      { id: "cat-person", card_kind: "concept" },
      { template: "外貌：\n性格：" },
      { exists: true, name: "人物", description: "", template: "", fields: [], impact: { cards: 0, fields: [], options: [] } },
      { kind: "cardCategorySettings", categoryId: "cat-person", before: { template: "" }, after: { template: "外貌：\n性格：" }, droppedValues: [] },
    ),
    book: { ...W, cardCategories: swap(W.cardCategories, "cat-person", { template: "外貌：\n性格：" }) },
    place: atCategory("cat-person"),
    back: { of: (work) => find(work.cardCategories, "cat-person").template, now: "外貌：\n性格：", was: "" },
  },

  /* ---- 参考资料 ---- */
  "material.edit": {
    item: adopted(
      "material.edit",
      { materialId: "m1", fields: ["useWhen"] },
      { materialId: "m1", before: { useWhen: "写值夜程序、报火旧例" }, after: { useWhen: "写值夜" } },
      { materialId: "m1", before: { useWhen: "写值夜程序、报火旧例" } },
      { kind: "materialEdit", materialId: "m1", before: { useWhen: "写值夜程序、报火旧例" }, after: { useWhen: "写值夜" } },
    ),
    book: { ...W, materials: swap(W.materials, "m1", { useWhen: "写值夜" }) },
    place: atMaterial("m1"),
    back: { of: (work) => find(work.materials, "m1").useWhen, now: "写值夜", was: "写值夜程序、报火旧例" },
  },
  "material.add": {
    item: adopted(
      "material.add",
      { materialId: "m9" },
      { materialId: "m9", title: "南市火情备忘", body: "夜禁三刻落锁。", useWhen: "写火情", afterId: "m1" },
      { exists: false, materialId: "m9" },
      { kind: "materialAdd", materialId: "m9", afterId: "m1", title: "南市火情备忘", body: "夜禁三刻落锁。", useWhen: "写火情" },
    ),
    book: {
      ...W,
      materials: [...swap(W.materials, "m2", { position: 2 }), { id: "m9", position: 1, title: "南市火情备忘", body: "夜禁三刻落锁。", useWhen: "写火情" }],
    },
    place: atMaterial(null),
    back: { of: (work) => ids(work.materials), now: ["m1", "m9", "m2"], was: ["m1", "m2"] },
  },
  "material.move": {
    item: adopted(
      "material.move",
      { materialId: "m2" },
      { materialId: "m2", afterId: null },
      { exists: true, siblings: ["m1", "m2"] },
      { kind: "materialMove", materialId: "m2", before: { siblings: ["m1", "m2"] }, after: { siblings: ["m2", "m1"] } },
    ),
    book: { ...W, materials: ordered(W.materials, ["m2", "m1"]) },
    place: atMaterial("m2"),
    back: { of: (work) => ids(work.materials), now: ["m2", "m1"], was: ["m1", "m2"] },
  },
  "material.remove": {
    item: adopted(
      "material.remove",
      { materialId: "m2" },
      { materialId: "m2" },
      { exists: true, title: M2.title, body: M2.body, useWhen: M2.useWhen, position: 1 },
      { kind: "materialRemove", materialId: "m2", title: M2.title, body: M2.body, useWhen: M2.useWhen, position: 1 },
    ),
    book: { ...W, materials: drop(W.materials, "m2") },
    place: atMaterial("m2"),
    back: { of: (work) => work.materials.find((one) => one.id === "m2"), now: undefined, was: M2 },
  },

  /* ---- 笔记、笔记文件夹 ---- */
  "note.add": {
    item: adopted(
      "note.add",
      { noteId: "nt9" },
      { noteId: "nt9", body: "南市火情", folderId: "f1" },
      { exists: false, noteId: "nt9" },
      { kind: "noteAdd", noteId: "nt9", folderId: "f1", body: "南市火情" },
    ),
    book: { ...NOTES_BOOK, notes: [...NOTES_BOOK.notes, { id: "nt9", body: "南市火情", folderId: "f1", createdAt: "t2", updatedAt: "t2" }] },
    place: atNotes(null, "f1"),
    back: { of: (work) => has(work.notes, "nt9"), now: true, was: false },
  },
  "note.edit": {
    item: adopted(
      "note.edit",
      { noteId: "nt1" },
      { noteId: "nt1", before: { body: "青绫纸的来历" }, after: { body: "青绫纸的来历\n纸背有墨点。" } },
      { noteId: "nt1", before: { body: "青绫纸的来历" } },
      { kind: "noteEdit", noteId: "nt1", before: { body: "青绫纸的来历" }, after: { body: "青绫纸的来历\n纸背有墨点。" }, updatedAt: "t2" },
    ),
    book: { ...NOTES_BOOK, notes: swap(NOTES_BOOK.notes, "nt1", { body: "青绫纸的来历\n纸背有墨点。", updatedAt: "t2" }) },
    place: atNotes("nt1", "f1"),
    back: { of: (work) => find(work.notes, "nt1").body, now: "青绫纸的来历\n纸背有墨点。", was: "青绫纸的来历" },
  },
  "note.move": {
    item: adopted(
      "note.move",
      { noteId: "nt1" },
      { noteId: "nt1", folderId: "f3" },
      { exists: true, noteId: "nt1", folderId: "f1" },
      { kind: "noteMove", noteId: "nt1", before: { folderId: "f1" }, after: { folderId: "f3" } },
    ),
    book: { ...NOTES_BOOK, notes: swap(NOTES_BOOK.notes, "nt1", { folderId: "f3" }) },
    place: atNotes(null, "f3"),
    back: { of: (work) => find(work.notes, "nt1").folderId, now: "f3", was: "f1" },
  },
  "note.remove": {
    item: adopted(
      "note.remove",
      { noteId: "nt2" },
      {},
      { exists: true, noteId: "nt2", body: NOTE2.body, folderId: "f1", createdAt: "t0", updatedAt: "t1" },
      { kind: "noteRemove", noteId: "nt2", body: NOTE2.body, folderId: "f1", createdAt: "t0", updatedAt: "t1" },
    ),
    book: { ...NOTES_BOOK, notes: drop(NOTES_BOOK.notes, "nt2") },
    place: atNotes(null, "f1"),
    back: { of: (work) => work.notes.find((one) => one.id === "nt2"), now: undefined, was: NOTE2 },
  },
  "note.folder.add": {
    item: adopted(
      "note.folder.add",
      { folderId: "f9" },
      { folderId: "f9", title: "人物小传", parentId: "f1" },
      { exists: false, folderId: "f9" },
      { kind: "noteFolderAdd", folderId: "f9", title: "人物小传", parentId: "f1" },
    ),
    book: { ...NOTES_BOOK, noteFolders: [...FOLDERS, { id: "f9", title: "人物小传", parentId: "f1" }] },
    place: atNotes(null, "f1"),
    back: { of: (work) => has(work.noteFolders, "f9"), now: true, was: false },
  },
  "note.folder.rename": {
    item: adopted(
      "note.folder.rename",
      { folderId: "f1" },
      { folderId: "f1", before: { title: "旧稿" }, after: { title: "旧稿（废）" } },
      { folderId: "f1", before: { title: "旧稿" } },
      { kind: "noteFolderRename", folderId: "f1", before: { title: "旧稿" }, after: { title: "旧稿（废）" } },
    ),
    book: { ...NOTES_BOOK, noteFolders: swap(FOLDERS, "f1", { title: "旧稿（废）" }) },
    place: atNotes(null, null),
    back: { of: (work) => find(work.noteFolders, "f1").title, now: "旧稿（废）", was: "旧稿" },
  },
  "note.folder.move": {
    item: adopted(
      "note.folder.move",
      { folderId: "f4" },
      { folderId: "f4", parentId: "f3" },
      { exists: true, folderId: "f4", parentId: null },
      { kind: "noteFolderMove", folderId: "f4", before: { parentId: null }, after: { parentId: "f3" } },
    ),
    book: { ...NOTES_BOOK, noteFolders: swap(FOLDERS, "f4", { parentId: "f3" }) },
    place: atNotes(null, "f3"),
    back: { of: (work) => find(work.noteFolders, "f4").parentId, now: "f3", was: null },
  },
  "note.folder.remove": {
    item: adopted(
      "note.folder.remove",
      { folderId: "f4" },
      {},
      { exists: true, folderId: "f4", title: "人物", parentId: null },
      { kind: "noteFolderRemove", folderId: "f4", title: "人物", parentId: null },
    ),
    book: { ...NOTES_BOOK, noteFolders: drop(FOLDERS, "f4") },
    place: atNotes(null, null),
    back: { of: (work) => work.noteFolders.find((one) => one.id === "f4"), now: undefined, was: find(FOLDERS, "f4") },
  },

  /* ---- 写作守则、书名 ---- */
  "writing.rule.add": {
    item: adopted(
      "writing.rule.add",
      { ruleId: "wr1", text: RULE.text },
      { ruleId: "wr1", text: RULE.text },
      { exists: false, ruleId: "wr1" },
      { kind: "writingRuleAdd", ruleId: "wr1", text: RULE.text },
    ),
    book: { ...W, writingRules: [RULE] },
    place: { page: "settings", category: "rules" },
    back: { of: (work) => has(work.writingRules, "wr1"), now: true, was: false },
  },
  "writing.rule.edit": {
    item: adopted(
      "writing.rule.edit",
      { ruleId: "wr1" },
      { ruleId: "wr1", before: { enabled: true }, after: { enabled: false } },
      { exists: true, text: RULE.text, enabled: true },
      { kind: "writingRuleEdit", ruleId: "wr1", before: { enabled: true }, after: { enabled: false }, updatedAt: "c" },
    ),
    book: { ...W, writingRules: [{ ...RULE, enabled: false, updatedAt: "c" }] },
    place: { page: "settings", category: "rules" },
    back: { of: (work) => find(work.writingRules, "wr1").enabled, now: false, was: true },
  },
  "writing.rule.remove": {
    item: adopted(
      "writing.rule.remove",
      { ruleId: "wr1" },
      { ruleId: "wr1" },
      { exists: true, text: RULE.text, enabled: true, createdAt: "a", updatedAt: "b", sourceChangeItemId: null },
      { kind: "writingRuleRemove", ruleId: "wr1", text: RULE.text, enabled: true, createdAt: "a", updatedAt: "b", sourceChangeItemId: null, scope: [] },
    ),
    book: W,
    place: { page: "settings", category: "rules" },
    back: { of: (work) => work.writingRules, now: [], was: [RULE] },
  },
  "work.title": {
    item: adopted(
      "work.title",
      {},
      { title: "巡夜新录" },
      { exists: true, title: W.title },
      { kind: "workTitle", before: W.title, after: "巡夜新录" },
    ),
    book: { ...W, title: "巡夜新录" },
    place: { page: "title" },
    back: { of: (work) => work.title, now: "巡夜新录", was: W.title },
  },

  /* ---- 章 ---- */
  "chapter.rename": {
    item: adopted(
      "chapter.rename",
      { chapterId: "c2" },
      { chapterId: "c2", title: "花名册" },
      { title: "名册" },
      { kind: "chapterRename", chapterId: "c2", before: { title: "名册" }, after: { title: "花名册" } },
    ),
    book: { ...W, chapters: swap(W.chapters, "c2", { title: "花名册" }) },
    place: atWrite("c2"),
    back: { of: (work) => find(work.chapters, "c2").title, now: "花名册", was: "名册" },
  },
  "chapter.add": {
    item: adopted(
      "chapter.add",
      { volumeId: "v2", afterId: "c7" },
      { chapterId: "c9", volumeId: "v2", afterId: "c7", title: "过渡", text: "夜里没有人说话。", outline: "" },
      {},
      { kind: "chapterAdd", chapterId: "c9", volumeId: "v2", afterId: "c7", title: "过渡", text: "夜里没有人说话。", outline: "" },
    ),
    book: {
      ...W,
      chapters: [
        ...swap(W.chapters, "c8", { position: 2 }),
        { ...find(W.chapters, "c8"), id: "c9", position: 1, title: "过渡", text: "夜里没有人说话。", wordCount: 8 },
      ],
    },
    place: atWrite(null),
    back: { of: (work) => ids(work.chapters.filter((one) => one.volumeId === "v2")), now: ["c7", "c9", "c8"], was: ["c7", "c8"] },
  },
  "chapter.move": {
    item: adopted(
      "chapter.move",
      { chapterId: "c6" },
      { chapterId: "c6", volumeId: "v2", afterId: "c7" },
      { volumeId: "v1", siblings: V1_CHAPTERS },
      { kind: "chapterMove", chapterId: "c6", before: { volumeId: "v1", siblings: V1_CHAPTERS }, after: { volumeId: "v2", siblings: ["c7", "c6", "c8"] } },
    ),
    book: { ...W, chapters: ordered(swap(W.chapters, "c6", { volumeId: "v2" }), ["c7", "c6", "c8"]) },
    place: atWrite("c6"),
    back: {
      of: (work) => ids(work.chapters.filter((one) => one.volumeId === "v1")),
      now: V1_CHAPTERS.filter((id) => id !== "c6"),
      was: V1_CHAPTERS,
    },
  },
  "chapter.remove": {
    item: adopted(
      "chapter.remove",
      { chapterId: "c4" },
      { chapterId: "c4" },
      { title: "南市", volumeId: "v1" },
      { kind: "chapterRemove", targetId: "c4", tombstoneId: "tb-c4" },
    ),
    // 删章连带删掉两端落在这一章上的引用（n4 那一段、n8 的 ref-n8-3），墓碑里记着（`capture_chapter`）。
    book: withNodeRefs(
      withNodeRefs({ ...W, chapters: ordered(drop(W.chapters, "c4"), ["c1", "c2", "c3", "c5", "c6"]) }, "n4", []),
      "n8",
      drop(refsOf(W, "n8"), "ref-n8-3"),
    ),
    tombstones: tomb("chapterRemove", "c4", {
      chapter: { id: "c4", volumeId: "v1", position: 3, title: "南市", text: "", outline: "", timePointId: null },
      beats: [],
      textRefs: [refRow("n4", find(refsOf(W, "n4"), "ref-n4-1")), refRow("n8", find(refsOf(W, "n8"), "ref-n8-3"))],
      siblingsAfter: ["c1", "c2", "c3", "c5", "c6"],
    }),
    place: atWrite("c4"),
    back: {
      of: (work) => ({
        v1: ids(work.chapters.filter((one) => one.volumeId === "v1")),
        n4: refsOf(work, "n4"),
        n8: refsOf(work, "n8"),
      }),
      now: { v1: ["c1", "c2", "c3", "c5", "c6"], n4: [], n8: drop(refsOf(W, "n8"), "ref-n8-3") },
      was: { v1: V1_CHAPTERS, n4: refsOf(W, "n4"), n8: refsOf(W, "n8") },
    },
  },
  "chapter.split": {
    item: adopted(
      "chapter.split",
      { chapterId: "sA" },
      { chapterId: "sA", newChapterId: "sN", offset: 11, newTitle: "火起", preview: { before: chapterSplitBefore, after: chapterSplitAfter } },
      chapterSplitBefore,
      { kind: "chapterSplit", chapterId: "sA", newChapterId: "sN", offset: 11, newTitle: "火起", before: chapterSplitBefore, after: chapterSplitAfter },
    ),
    book: withChapters(SPLIT_BOOK, chapterSplitAfter, ["sA"]),
    place: atWrite("sA"),
    back: { of: splitShape, now: splitShape(withChapters(SPLIT_BOOK, chapterSplitAfter, ["sA"])), was: splitShape(SPLIT_BOOK) },
  },
  "chapter.merge": {
    item: adopted(
      "chapter.merge",
      { chapterIds: ["sA", "sB"] },
      { chapterIds: ["sA", "sB"], keepChapterId: "sA", preview: { before: chapterMergeBefore, after: chapterMergeAfter } },
      chapterMergeBefore,
      { kind: "chapterMerge", chapterIds: ["sA", "sB"], keepChapterId: "sA", before: chapterMergeBefore, after: chapterMergeAfter },
    ),
    book: withChapters(SPLIT_BOOK, chapterMergeAfter, ["sA", "sB"]),
    place: atWrite("sA"),
    back: { of: splitShape, now: splitShape(withChapters(SPLIT_BOOK, chapterMergeAfter, ["sA", "sB"])), was: splitShape(SPLIT_BOOK) },
  },

  /* ---- 节拍 ---- */
  "beat.add": {
    item: adopted(
      "beat.add",
      { chapterId: "c3", afterId: "b5" },
      { beatId: "b9", chapterId: "c3", afterId: "b5", title: "火光", rangeStart: null, rangeEnd: null, color: "#64748b", tailFollowing: false },
      {},
      { kind: "beatAdd", beatId: "b9", chapterId: "c3", afterId: "b5", title: "火光", rangeStart: null, rangeEnd: null, color: "#64748b", tailFollowing: false },
    ),
    book: {
      ...W,
      chapters: swap(W.chapters, "c3", {
        beats: [...ordered(beatsOf(W, "c3"), ["b4", "b5", "b9", "b6"]), { id: "b9", position: 2, title: "火光", range: null, color: "#64748b", tailFollowing: false }],
      }),
    },
    place: atWrite("c3"),
    back: { of: (work) => ids(beatsOf(work, "c3")), now: ["b4", "b5", "b9", "b6"], was: ["b4", "b5", "b6"] },
  },
  "beat.range": {
    item: adopted(
      "beat.range",
      { beatId: "b5" },
      { beatId: "b5", rangeStart: B5.range!.start, rangeEnd: B5.range!.end - 2 },
      { chapterId: "c3", rangeStart: B5.range!.start, rangeEnd: B5.range!.end },
      {
        kind: "beatRange",
        beatId: "b5",
        before: { rangeStart: B5.range!.start, rangeEnd: B5.range!.end },
        after: { rangeStart: B5.range!.start, rangeEnd: B5.range!.end - 2 },
      },
    ),
    book: { ...W, chapters: swap(W.chapters, "c3", { beats: swap(beatsOf(W, "c3"), "b5", { range: { start: B5.range!.start, end: B5.range!.end - 2 } }) }) },
    place: atWrite("c3", "b5"),
    back: { of: (work) => find(beatsOf(work, "c3"), "b5").range, now: { start: B5.range!.start, end: B5.range!.end - 2 }, was: B5.range },
  },
  "beat.fields": {
    item: adopted(
      "beat.fields",
      { beatId: "b5" },
      { beatId: "b5", before: { color: B5.color }, after: { color: "#d4679a" } },
      { chapterId: "c3", before: { color: B5.color } },
      { kind: "beatFields", beatId: "b5", before: { color: B5.color }, after: { color: "#d4679a" } },
    ),
    book: { ...W, chapters: swap(W.chapters, "c3", { beats: swap(beatsOf(W, "c3"), "b5", { color: "#d4679a" }) }) },
    place: atWrite("c3", "b5"),
    back: { of: (work) => find(beatsOf(work, "c3"), "b5").color, now: "#d4679a", was: B5.color },
  },
  "beat.move": {
    item: adopted(
      "beat.move",
      { beatId: "b4" },
      { beatId: "b4", chapterId: "c3", afterId: "b5" },
      { chapterId: "c3", siblings: ["b4", "b5", "b6"] },
      { kind: "beatMove", beatId: "b4", chapterId: "c3", before: { siblings: ["b4", "b5", "b6"] }, after: { siblings: ["b5", "b4", "b6"] } },
    ),
    book: { ...W, chapters: swap(W.chapters, "c3", { beats: ordered(beatsOf(W, "c3"), ["b5", "b4", "b6"]) }) },
    place: atWrite("c3", "b4"),
    back: { of: (work) => ids(beatsOf(work, "c3")), now: ["b5", "b4", "b6"], was: ["b4", "b5", "b6"] },
  },
  "beat.remove": {
    item: adopted(
      "beat.remove",
      { beatId: "b6" },
      { beatId: "b6" },
      { chapterId: "c3", title: B6.title },
      { kind: "beatRemove", targetId: "b6", tombstoneId: "tb-b6" },
    ),
    book: { ...W, chapters: swap(W.chapters, "c3", { beats: drop(beatsOf(W, "c3"), "b6") }) },
    tombstones: tomb("beatRemove", "b6", { beat: beatRow("c3", B6), siblingsAfter: ["b4", "b5"] }),
    place: atWrite("c3", "b6"),
    back: { of: (work) => beatsOf(work, "c3"), now: drop(beatsOf(W, "c3"), "b6"), was: beatsOf(W, "c3") },
  },
  "beat.split": {
    item: adopted(
      "beat.split",
      { beatId: "bB1" },
      { beatId: "bB1", newBeatId: "bBn", offset: 5, newTitle: "二段", preview: { before: beatSplitBefore, after: beatSplitAfter } },
      beatSplitBefore,
      { kind: "beatSplit", beatId: "bB1", newBeatId: "bBn", offset: 5, newTitle: "二段", before: beatSplitBefore, after: beatSplitAfter },
    ),
    book: withBeats(SPLIT_BOOK, beatSplitAfter),
    place: atWrite("sB", "bB1"),
    back: { of: splitShape, now: splitShape(withBeats(SPLIT_BOOK, beatSplitAfter)), was: splitShape(SPLIT_BOOK) },
  },
  "beat.merge": {
    item: adopted(
      "beat.merge",
      { beatIds: ["bA2", "bA3"] },
      { beatIds: ["bA2", "bA3"], keepBeatId: "bA2", preview: { before: beatMergeBefore, after: beatMergeAfter } },
      beatMergeBefore,
      { kind: "beatMerge", beatIds: ["bA2", "bA3"], keepBeatId: "bA2", before: beatMergeBefore, after: beatMergeAfter },
    ),
    book: withBeats(SPLIT_BOOK, beatMergeAfter),
    place: atWrite("sA", "bA2"),
    back: { of: splitShape, now: splitShape(withBeats(SPLIT_BOOK, beatMergeAfter)), was: splitShape(SPLIT_BOOK) },
  },

  /* ---- 故事线 ---- */
  "story_line.add": {
    item: adopted(
      "story_line.add",
      { after_id: "l2" },
      { id: "l9", title: "南市火案", color: "#d9822b" },
      { siblings: ["l1", "l2"] },
      { kind: "storyLineAdd", lineId: "l9", afterId: "l2", title: "南市火案", color: "#d9822b" },
    ),
    book: { ...W, lines: [...W.lines, { ...L3, id: "l9" }] },
    place: atTree(null, null),
    back: { of: (work) => has(work.lines, "l9"), now: true, was: false },
  },
  "story_line.rename": {
    item: adopted(
      "story_line.rename",
      { id: "l2" },
      { title: "北衙旧档" },
      { exists: true, title: "北衙旧案" },
      { kind: "storyLineRename", lineId: "l2", before: { title: "北衙旧案" }, after: { title: "北衙旧档" } },
    ),
    book: { ...W, lines: swap(W.lines, "l2", { title: "北衙旧档" }) },
    place: atTree("l2", null),
    back: { of: (work) => find(work.lines, "l2").title, now: "北衙旧档", was: "北衙旧案" },
  },
  "story_line.move": {
    item: adopted(
      "story_line.move",
      { id: "l2" },
      { after_id: null },
      { siblings: ["l1", "l2"] },
      { kind: "storyLineMove", lineId: "l2", before: { siblings: ["l1", "l2"] }, after: { siblings: ["l2", "l1"] } },
    ),
    book: { ...W, lines: ordered(W.lines, ["l2", "l1"]) },
    place: atTree("l2", null),
    back: { of: (work) => ids(work.lines), now: ["l2", "l1"], was: ["l1", "l2"] },
  },
  "story_line.remove": {
    item: adopted(
      "story_line.remove",
      { id: "l3" },
      {},
      { exists: true, title: L3.title, color: L3.color, position: 2 },
      { kind: "storyLineRemove", lineId: "l3", title: L3.title, color: L3.color, position: 2, description: "", fields: [] },
    ),
    book: W,
    place: atTree("l3", null),
    back: { of: (work) => work.lines.find((one) => one.id === "l3"), now: undefined, was: L3 },
  },
  "story_line.settings": {
    item: adopted(
      "story_line.settings",
      { id: "l2" },
      { description: "旧案那一条" },
      { exists: true, title: "北衙旧案", description: "", fields: [] },
      { kind: "storyLineSettings", lineId: "l2", before: { description: "" }, after: { description: "旧案那一条" }, droppedValues: {} },
    ),
    book: { ...W, lines: swap(W.lines, "l2", { description: "旧案那一条" }) },
    place: atTree("l2", null),
    back: { of: (work) => find(work.lines, "l2").description, now: "旧案那一条", was: "" },
  },

  /* ---- 卷 ---- */
  "volume.add": {
    item: adopted(
      "volume.add",
      { afterId: "v2" },
      { volumeId: "v9", afterId: "v2", title: "卷三 · 南市", outline: "" },
      { siblings: ["v1", "v2"] },
      { kind: "volumeAdd", volumeId: "v9", afterId: "v2", title: "卷三 · 南市", outline: "" },
    ),
    book: { ...W, volumes: [...W.volumes, { ...V3, id: "v9", title: "卷三 · 南市" }] },
    place: atVolumes(null),
    back: { of: (work) => has(work.volumes, "v9"), now: true, was: false },
  },
  "volume.rename": {
    item: adopted(
      "volume.rename",
      { volumeId: "v2" },
      { volumeId: "v2", title: "卷二 · 旧档" },
      { exists: true, title: "卷二 · 未名" },
      { kind: "volumeRename", volumeId: "v2", before: { title: "卷二 · 未名" }, after: { title: "卷二 · 旧档" } },
    ),
    book: { ...W, volumes: swap(W.volumes, "v2", { title: "卷二 · 旧档" }) },
    place: atVolumes(null),
    back: { of: (work) => find(work.volumes, "v2").title, now: "卷二 · 旧档", was: "卷二 · 未名" },
  },
  "volume.move": {
    item: adopted(
      "volume.move",
      { volumeId: "v2" },
      { volumeId: "v2", afterId: null },
      { siblings: ["v1", "v2"] },
      { kind: "volumeMove", volumeId: "v2", before: { siblings: ["v1", "v2"] }, after: { siblings: ["v2", "v1"] } },
    ),
    book: { ...W, volumes: ordered(W.volumes, ["v2", "v1"]) },
    place: atVolumes(null),
    back: { of: (work) => ids(work.volumes), now: ["v2", "v1"], was: ["v1", "v2"] },
  },
  "volume.remove": {
    item: adopted(
      "volume.remove",
      { volumeId: "v3" },
      { volumeId: "v3" },
      { exists: true, title: V3.title, outline: "", position: 2 },
      { kind: "volumeRemove", volumeId: "v3", title: V3.title, outline: "", position: 2 },
    ),
    book: W,
    place: atVolumes(null),
    back: { of: (work) => work.volumes.find((one) => one.id === "v3"), now: undefined, was: V3 },
  },
};
