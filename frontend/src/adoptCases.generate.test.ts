import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ChangeItemView } from "./api/writes";
import {
  applicationOf,
  assess,
  assessUndo,
  changeKinds,
  type ApplyReceipt,
  type ChangeApply,
  type TombstoneRead,
  type UndoApply,
} from "./changeList";
import { manuscriptParagraphRanges, shiftBeatRangesAtEdits } from "./manuscript";
import { beatStructureNow, chapterStructureNow, type BeatStructure, type ChapterStructure } from "./manuscriptStructure";
import { chapterPositionAfter, chapterSiblings, moveTimeNode, positionAfter, positionAfterByPosition } from "./model";
import type { Beat, CardCategory, Chapter, Concept, FieldDef, Material, Note, NoteFolder, PlanNode, Relation, StoryLine, TextRef, Work, WritingRule } from "./types";
import { legacyDeleteRecordOf } from "./test-fixtures/backendRecord";
import { undoWorkOf, workTextOf } from "./variants/VariantAWrite";

/**
 * `contracts/adopt-cases.json` 的生成脚本（单子 order-fe-adopt-b1 第一步，设计 `docs/ai-decide/design-adopt-on-backend.md` 2.1）。
 *
 * 拿**现在的前端判定**（`assess` / `applicationOf` / `assessUndo`）跑下面这组手搭场景，把答案冻成合同：前端 `adoptCases.contract.test.ts`
 * 和后端各拿同一份逐条比。期望值不手写、json 不手改——用例要改就改这里，重生成，另提一笔：
 *
 *     cd frontend && WRITE_ADOPT_CASES=1 npx vitest run src/adoptCases.generate.test.ts
 *
 * 平时（verify 里）这一份整个跳过：合同那一份测试已经逐条比判定，这里再比一遍，「判定翻掉一支」那一刀会红在两处。
 *
 * 三段只写第 1 批那 7 类（带墓碑的删除）；`kinds` 写全 69 类（= `changeKinds()`）。
 *
 * - **作品**一律是 `GET /work` 那一份的形状（前端 `Work`，键同后端 `load_work`），由下面那一本小书改出来；前端拿 `workTextOf(work, {})` /
 *   `undoWorkOf(work)` 转，后端拿它自己那一份读法。
 * - **条目**是 `ChangeItemView`；`base` 照后端记提议时拼的那一份（`change_set.py` 的 base、`concept_remove_base`），只是手搭。
 * - **墓碑**照后端 `tombstone.py` 的 `capture_*` 拼（从删之前那一份作品现算）：章 / 节拍 / 对应正文那三类是驼峰那一面（`chapter_row`
 *   / `beat_row` / `text_ref_row`），时刻 / 计划节点 / 关系 / 概念那四类是库里那几列的蛇形原样。
 * - **只比 `outcome` + `apply`**（设计 2.1）：卡面上摆的字（`detail`、`why`、`changedField`）不进合同。
 *
 * `records` 那一段是 5fb5022 那一次拿当时的 `applicationOf` 跑出来冻住的。第三步删掉了这 7 类的前端采纳写法（`applicationOf` 那几支，记录改由
 * 后端拼），前端再也跑不出来：从那以后重生成原样带上已经冻住的那几条（后端照它逐字对拍），~~现算~~。
 */

// jsdom 底下 `import.meta.url` 不是 file: 那一种，按这份文件所在的目录找。
const OUT = resolve(__dirname, "../../contracts/adopt-cases.json");

// ---------------------------------------------------------------------------
// 那一本小书
// ---------------------------------------------------------------------------

function beat(id: string, position: number, title: string, start: number | null, end: number | null): Beat {
  return { id, position, title, range: start === null || end === null ? null : { start, end }, color: "", tailFollowing: false };
}

function chapter(
  id: string, position: number, title: string, text: string, timePointId: string | null, beats: Beat[], volumeId = "v1",
): Chapter {
  return { id, volumeId, position, title, wordCount: text.length, version: 1, timePointId, outline: "", beats, text };
}

type End = [chapterId: string, beatId: string | null];
function ref(id: string, position: number, from: End, to: End, timePointId: string | null): TextRef {
  return { id, position, from: { chapterId: from[0], beatId: from[1] }, to: { chapterId: to[0], beatId: to[1] }, timePointId };
}

function node(id: string, parentId: string | null, position: number, title: string, timePointId: string | null, textRefs: TextRef[]): PlanNode {
  return { id, lineId: "L1", parentId, position, title, body: "", textRefs, timePointId, fieldValues: {} };
}

function concept(id: string, title: string, type: string, extra: Partial<Concept> = {}): Concept {
  return {
    id, title, type, aliases: [], description: "", snapshots: {}, existsFrom: null, existsUntil: null, fieldValues: {}, ...extra,
  };
}

function relation(id: string, aId: string, bId: string, type: string, value: string, directed: boolean): Relation {
  return {
    id, aId, bId, type, value, directed, aliases: [], description: "", snapshots: {}, existsFrom: null, existsUntil: null, fieldValues: {},
  };
}

/**
 * 第一卷三章（c1 有两拍、钉着 t1；c2 一拍没定范围；c3 空着），第二卷一章 c4（撤回删章时「对应正文另一端那一章没了」删它，第一卷的先后
 * 不跟着变），一个分组 f1（t1、t2）加一个最外层的 t3，一条线上三个节点（n1 带两段对应正文、底下挂 n2），三张概念卡（k1 在 t1 有一份描述
 * 版本，k2 从 t1 登场），两条关系（都挂在 k1 上）。
 */
const BOOK: Work = {
  title: "雾港旧事",
  packageName: "adopt-cases",
  revision: 1,
  volumes: [
    { id: "v1", position: 0, title: "第一卷", outline: "" },
    { id: "v2", position: 1, title: "第二卷", outline: "" },
  ],
  chapters: [
    chapter("c1", 0, "雨夜", "雨下了一夜。她在窗边等信。", "t1", [beat("b1", 0, "等信", 0, 6), beat("b2", 1, "敲门", 6, 13)]),
    chapter("c2", 1, "渡口", "船到渡口时天刚亮。", null, [beat("b3", 0, "上岸", null, null)]),
    chapter("c3", 2, "回城", "进城的路上他没有说话。", null, []),
    chapter("c4", 0, "海上", "风从南边来。", null, [], "v2"),
  ],
  timeNodes: [
    { id: "f1", parentId: null, position: 0, kind: "folder", title: "初春", description: "" },
    { id: "t1", parentId: "f1", position: 0, kind: "point", title: "立春", description: "" },
    { id: "t2", parentId: "f1", position: 1, kind: "point", title: "惊蛰", description: "" },
    { id: "t3", parentId: null, position: 1, kind: "point", title: "清明", description: "" },
  ],
  lines: [{ id: "L1", position: 0, title: "主线", color: "#6b7280", description: "", fields: [] }],
  nodes: [
    node("n1", null, 0, "她等到了信", "t2", [ref("r1", 0, ["c1", "b1"], ["c1", "b2"], null), ref("r2", 1, ["c2", null], ["c4", null], "t3")]),
    node("n2", "n1", 0, "信里写了什么", null, [ref("r3", 0, ["c2", null], ["c2", null], null)]),
    node("n3", null, 1, "动身去渡口", null, []),
  ],
  concepts: [
    concept("k1", "沈砚", "人物", { snapshots: { t1: "沈砚立春那天到了雾港。" } }),
    concept("k2", "林照", "人物", { existsFrom: "t1" }),
    concept("k3", "旧信", "物件"),
  ],
  relations: [relation("rel1", "k1", "k2", "人物关系", "旧识", false), relation("rel2", "k1", "k3", "", "收着", true)],
  cardCategories: [],
  materials: [],
  notes: [],
  noteFolders: [],
  writingRules: [],
  locks: [],
  revisions: [],
  context: [],
  candidates: [],
  analysis: [],
  thread: [],
};

/** 从那一本小书改出一份（深拷贝，各条用例互不影响）。 */
function book(edit: (work: Work) => void = () => {}): Work {
  const work = structuredClone(BOOK);
  edit(work);
  return work;
}

function chapterIn(work: Work, id: string): Chapter {
  const found = work.chapters.find((one) => one.id === id);
  if (found === undefined) throw new Error(`no chapter ${id}`);
  return found;
}

function nodeIn(work: Work, id: string): PlanNode {
  const found = work.nodes.find((one) => one.id === id);
  if (found === undefined) throw new Error(`no node ${id}`);
  return found;
}

// ---------------------------------------------------------------------------
// 删掉之后那一份（照后端删的连带：删章连带它的节拍和两端碰到它的对应正文，删时刻连整棵子树、清掉指着那几刻的格子，删节点连子树，删概念卡
// 连两端有它的关系卡）
// ---------------------------------------------------------------------------

function dropChapter(work: Work, id: string): void {
  work.chapters = work.chapters.filter((one) => one.id !== id);
  work.nodes.forEach((one) => {
    one.textRefs = one.textRefs.filter((item) => item.from.chapterId !== id && item.to.chapterId !== id);
  });
}

function dropBeat(work: Work, id: string): void {
  work.chapters.forEach((one) => {
    one.beats = one.beats.filter((item) => item.id !== id);
  });
}

function timeSubtree(work: Work, id: string): string[] {
  const doomed = [id];
  for (let index = 0; index < doomed.length; index += 1) {
    work.timeNodes.filter((one) => one.parentId === doomed[index]).forEach((one) => doomed.push(one.id));
  }
  return doomed;
}

function dropTime(work: Work, id: string): void {
  const doomed = new Set(timeSubtree(work, id));
  work.timeNodes = work.timeNodes.filter((one) => !doomed.has(one.id));
  const clear = (at: string | null) => (at !== null && doomed.has(at) ? null : at);
  work.chapters.forEach((one) => (one.timePointId = clear(one.timePointId)));
  work.nodes.forEach((one) => {
    one.timePointId = clear(one.timePointId);
    one.textRefs.forEach((item) => (item.timePointId = clear(item.timePointId)));
  });
  [...work.concepts, ...work.relations].forEach((card) => {
    card.existsFrom = clear(card.existsFrom);
    card.existsUntil = clear(card.existsUntil);
    card.snapshots = Object.fromEntries(Object.entries(card.snapshots).filter(([at]) => !doomed.has(at)));
  });
}

function planSubtree(work: Work, id: string): string[] {
  const doomed = [id];
  for (let index = 0; index < doomed.length; index += 1) {
    work.nodes.filter((one) => one.parentId === doomed[index]).forEach((one) => doomed.push(one.id));
  }
  return doomed;
}

function dropNode(work: Work, id: string): void {
  const doomed = new Set(planSubtree(work, id));
  work.nodes = work.nodes.filter((one) => !doomed.has(one.id));
}

function dropRelation(work: Work, id: string): void {
  work.relations = work.relations.filter((one) => one.id !== id);
}

function dropConcept(work: Work, id: string): void {
  work.concepts = work.concepts.filter((one) => one.id !== id);
  work.relations = work.relations.filter((one) => one.aId !== id && one.bId !== id);
}

function dropRef(work: Work, nodeId: string, refId: string): void {
  const holder = nodeIn(work, nodeId);
  holder.textRefs = holder.textRefs.filter((one) => one.id !== refId);
}

// ---------------------------------------------------------------------------
// 提议那一刻的 base（照后端 `change_set.py` 记提议时拼的那一份）
// ---------------------------------------------------------------------------

function chapterRemoveBase(work: Work, id: string): Record<string, unknown> {
  const found = chapterIn(work, id);
  return { title: found.title, volumeId: found.volumeId };
}

function beatRemoveBase(work: Work, id: string): Record<string, unknown> {
  const holder = work.chapters.find((one) => one.beats.some((item) => item.id === id));
  const found = holder?.beats.find((item) => item.id === id);
  if (holder === undefined || found === undefined) throw new Error(`no beat ${id}`);
  return { chapterId: holder.id, title: found.title };
}

function timeRemoveBase(work: Work, id: string): Record<string, unknown> {
  const found = work.timeNodes.find((one) => one.id === id);
  return { exists: found !== undefined, title: found?.title ?? null };
}

function planRemoveBase(work: Work, id: string): Record<string, unknown> {
  const found = work.nodes.find((one) => one.id === id);
  if (found === undefined) return { exists: false, id, title: null, descendants: [], text_ref_count: 0 };
  const doomed = planSubtree(work, id);
  const descendants = doomed.slice(1).map((one) => ({ id: one, title: nodeIn(work, one).title }));
  const count = doomed.reduce((sum, one) => sum + nodeIn(work, one).textRefs.length, 0);
  return { exists: true, id, title: found.title, descendants, text_ref_count: count };
}

function relationRemoveBase(work: Work, id: string): Record<string, unknown> {
  const found = work.relations.find((one) => one.id === id);
  if (found === undefined) return { exists: false, id };
  return {
    exists: true, id, a_id: found.aId, b_id: found.bId, type: found.type, value: found.value, description: found.description,
  };
}

function conceptRemoveBase(work: Work, id: string): Record<string, unknown> {
  const found = work.concepts.find((one) => one.id === id);
  if (found === undefined) return { exists: false, id };
  const titleOf = (cardId: string) => work.concepts.find((one) => one.id === cardId)?.title ?? "";
  const relations = work.relations
    .filter((one) => one.aId === id || one.bId === id)
    .map((one) => ({ id: one.id, aId: one.aId, bId: one.bId, aTitle: titleOf(one.aId), bTitle: titleOf(one.bId), value: one.value, type: one.type }));
  const mentions = work.chapters.reduce((sum, one) => sum + one.text.split(found.title).length - 1, 0);
  return { exists: true, id, title: found.title, type: found.type, relations, mentions };
}

function refRemoveBase(work: Work, nodeId: string, refId: string): Record<string, unknown> {
  const holder = work.nodes.find((one) => one.id === nodeId);
  if (holder === undefined) return { exists: false, node_id: nodeId, title: null };
  const held = { exists: true, node_id: nodeId, title: holder.title };
  const found = holder.textRefs.find((one) => one.id === refId);
  if (found === undefined) return { ...held, exists: false, ref_id: refId };
  return {
    ...held,
    ref_id: refId,
    position: found.position,
    from_chapter_id: found.from.chapterId,
    from_beat_id: found.from.beatId,
    to_chapter_id: found.to.chapterId,
    to_beat_id: found.to.beatId,
    time_point_id: found.timePointId,
  };
}

// ---------------------------------------------------------------------------
// 墓碑（照后端 `tombstone.py` 的 `capture_*`，从删之前那一份现算）
// ---------------------------------------------------------------------------

const byPosition = <T extends { id: string; position: number }>(rows: readonly T[]): T[] =>
  [...rows].sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

const camelRef = (nodeId: string, one: TextRef) => ({
  id: one.id,
  nodeId,
  position: one.position,
  fromChapterId: one.from.chapterId,
  fromBeatId: one.from.beatId,
  toChapterId: one.to.chapterId,
  toBeatId: one.to.beatId,
  timePointId: one.timePointId,
});

const snakeRef = (nodeId: string, one: TextRef) => ({
  id: one.id,
  node_id: nodeId,
  position: one.position,
  from_chapter_id: one.from.chapterId,
  from_beat_id: one.from.beatId,
  to_chapter_id: one.to.chapterId,
  to_beat_id: one.to.beatId,
  time_point_id: one.timePointId,
});

const beatRow = (chapterId: string, one: Beat) => ({
  id: one.id,
  chapterId,
  position: one.position,
  title: one.title,
  rangeStart: one.range?.start ?? null,
  rangeEnd: one.range?.end ?? null,
  color: one.color,
  tailFollowing: one.tailFollowing,
});

const snapshotRows = (kind: "concept" | "relation", card: Concept | Relation) =>
  Object.keys(card.snapshots)
    .sort()
    .map((at) => ({ card_id: card.id, card_kind: kind, time_point_id: at, text: card.snapshots[at] }));

function tomb(kind: string, targetId: string, payload: Record<string, unknown>): TombstoneRead {
  return { kind, targetId, payload };
}

function chapterTomb(work: Work, id: string): TombstoneRead {
  const found = chapterIn(work, id);
  const refs = work.nodes
    .flatMap((holder) => holder.textRefs.map((one) => ({ holder: holder.id, one })))
    .filter(({ one }) => one.from.chapterId === id || one.to.chapterId === id)
    .sort((a, b) => (a.holder < b.holder ? -1 : a.holder > b.holder ? 1 : a.one.position - b.one.position))
    .map(({ holder, one }) => camelRef(holder, one));
  return tomb("chapterRemove", id, {
    chapter: {
      id, volumeId: found.volumeId, position: found.position, title: found.title, text: found.text, outline: found.outline,
      timePointId: found.timePointId,
    },
    beats: byPosition(found.beats).map((one) => beatRow(id, one)),
    textRefs: refs,
    siblingsAfter: byPosition(work.chapters.filter((one) => one.volumeId === found.volumeId && one.id !== id)).map((one) => one.id),
  });
}

function beatTomb(work: Work, id: string): TombstoneRead {
  const holder = work.chapters.find((one) => one.beats.some((item) => item.id === id));
  const found = holder?.beats.find((item) => item.id === id);
  if (holder === undefined || found === undefined) throw new Error(`no beat ${id}`);
  return tomb("beatRemove", id, {
    beat: beatRow(holder.id, found),
    siblingsAfter: byPosition(holder.beats.filter((one) => one.id !== id)).map((one) => one.id),
  });
}

function timeTomb(work: Work, id: string): TombstoneRead {
  const doomed = timeSubtree(work, id);
  const doomedSet = new Set(doomed);
  const root = work.timeNodes.find((one) => one.id === id);
  if (root === undefined) throw new Error(`no time node ${id}`);
  const rows = work.timeNodes
    .filter((one) => doomedSet.has(one.id))
    .sort((a, b) => {
      if ((a.parentId === null) !== (b.parentId === null)) return a.parentId === null ? -1 : 1;
      if (a.parentId !== b.parentId) return (a.parentId ?? "") < (b.parentId ?? "") ? -1 : 1;
      return a.position - b.position;
    })
    .map((one) => ({ id: one.id, parent_id: one.parentId, position: one.position, kind: one.kind, title: one.title, description: one.description }));
  const pinned = (at: string | null) => at !== null && doomedSet.has(at);
  const existence = (kind: "concept" | "relation", cards: readonly (Concept | Relation)[]) =>
    cards
      .filter((card) => pinned(card.existsFrom) || pinned(card.existsUntil))
      .map((card) => ({
        cardKind: kind,
        id: card.id,
        fields: [
          ...(pinned(card.existsFrom) ? [["exists_from", card.existsFrom]] : []),
          ...(pinned(card.existsUntil) ? [["exists_until", card.existsUntil]] : []),
        ],
      }));
  return tomb("timePointRemove", id, {
    rootId: id,
    rootParentId: root.parentId,
    siblingsAfter: byPosition(work.timeNodes.filter((one) => one.parentId === root.parentId && one.id !== id)).map((one) => one.id),
    nodes: rows,
    references: {
      planNodes: work.nodes.filter((one) => pinned(one.timePointId)).map((one) => ({ id: one.id, time_point_id: one.timePointId })),
      textRefs: work.nodes.flatMap((one) => one.textRefs).filter((one) => pinned(one.timePointId)).map((one) => ({ id: one.id, time_point_id: one.timePointId })),
      chapters: work.chapters.filter((one) => pinned(one.timePointId)).map((one) => ({ id: one.id, time_point_id: one.timePointId })),
      snapshots: [
        ...work.concepts.flatMap((card) => snapshotRows("concept", card)),
        ...work.relations.flatMap((card) => snapshotRows("relation", card)),
      ].filter((row) => doomedSet.has(row.time_point_id)),
      existence: [...existence("concept", work.concepts), ...existence("relation", work.relations)],
      fieldValues: [],
    },
  });
}

function planTomb(work: Work, id: string): TombstoneRead {
  const doomed = planSubtree(work, id);
  const root = nodeIn(work, id);
  const rows = doomed.map((one) => nodeIn(work, one));
  return tomb("planNodeRemove", id, {
    rootId: id,
    rootParentId: root.parentId,
    siblingsAfter: byPosition(work.nodes.filter((one) => one.lineId === root.lineId && one.parentId === root.parentId && one.id !== id)).map(
      (one) => one.id,
    ),
    nodes: rows.map((one) => ({
      id: one.id, line_id: one.lineId, parent_id: one.parentId, position: one.position, title: one.title, body: one.body,
      time_point_id: one.timePointId,
    })),
    textRefs: rows.flatMap((one) => byPosition(one.textRefs).map((item) => snakeRef(one.id, item))),
  });
}

function relationPayload(card: Relation): Record<string, unknown> {
  return {
    relation: {
      id: card.id, a_id: card.aId, b_id: card.bId, type: card.type, directed: card.directed ? 1 : 0, description: card.description,
      exists_from: card.existsFrom, exists_until: card.existsUntil, value: card.value,
    },
    snapshots: snapshotRows("relation", card),
    fieldValues: [],
  };
}

function relationTomb(work: Work, id: string): TombstoneRead {
  const found = work.relations.find((one) => one.id === id);
  if (found === undefined) throw new Error(`no relation ${id}`);
  return tomb("relationRemove", id, relationPayload(found));
}

function conceptTomb(work: Work, id: string): TombstoneRead {
  const found = work.concepts.find((one) => one.id === id);
  if (found === undefined) throw new Error(`no concept ${id}`);
  return tomb("conceptRemove", id, {
    concept: {
      id, title: found.title, type: found.type, description: found.description, exists_from: found.existsFrom, exists_until: found.existsUntil,
    },
    snapshots: snapshotRows("concept", found),
    fieldValues: [],
    relations: work.relations
      .filter((one) => one.aId === id || one.bId === id)
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map(relationPayload),
  });
}

function refTomb(work: Work, nodeId: string, refId: string): TombstoneRead {
  const holder = nodeIn(work, nodeId);
  const found = holder.textRefs.find((one) => one.id === refId);
  if (found === undefined) throw new Error(`no ref ${refId}`);
  return tomb("planNodeRefRemove", refId, {
    textRef: camelRef(nodeId, found),
    siblingsAfter: byPosition(holder.textRefs.filter((one) => one.id !== refId)).map((one) => one.id),
  });
}

// ---------------------------------------------------------------------------
// 条目
// ---------------------------------------------------------------------------

let serial = 0;

function item(
  kind: string,
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  settled: Partial<ChangeItemView> = {},
): ChangeItemView {
  serial += 1;
  const id = `item-${String(serial).padStart(3, "0")}`;
  return {
    id,
    setId: "set-1",
    position: 0,
    kind,
    target,
    payload,
    rationale: "",
    base,
    variantGroup: "",
    variantIndex: 0,
    editedByAuthor: false,
    originalPayload: null,
    status: "pending",
    application: null,
    adoptedAt: null,
    revertedAt: null,
    outcomeNote: null,
    derivedFromItemId: null,
    versionRootId: id,
    versionNumber: 1,
    ...settled,
  };
}

// ---------------------------------------------------------------------------
// 三段
// ---------------------------------------------------------------------------

type Expect<T> = { outcome: string; apply: T | null };
type Case = { name: string; work: Work; item: ChangeItemView; expect: Expect<ChangeApply> };
/** 冻住的那一段（见抬头）：形状照原样，这一份不再读里面的格子。 */
type RecordCase = Record<string, unknown>;
type UndoCase = { name: string; item: ChangeItemView; now: Work; tombstone: TombstoneRead | null; expect: Expect<UndoApply> };

const cases: Case[] = [];
// 第 1 批（7 类删除）、第 2 批（15 类新增）、第 3 批（20 类整格改字）的采纳记录均已冻在 `contracts/adopt-cases.json` 的 `records` 里，前端 `applicationOf` 已删去这 42 支；
// 重生成时原样保留冻住的 `records`，后端 `test_adopt_contract.py` 照它逐字对拍。
const records: RecordCase[] = (JSON.parse(readFileSync(OUT, "utf8")) as { records: RecordCase[] }).records;
const undo: UndoCase[] = [];

function judge(name: string, work: Work, one: ChangeItemView): void {
  const verdict = assess(one, workTextOf(work, {}));
  // ~~章节正文那一种摘掉 `edits` 再冻（`withoutEdits`）~~：第 4 批正文两类搬到后端（单子 order-adopt-b4），后端要照 `edits` 挪节拍范围，`edits` 进合同、
  // 两边逐个比（`chapterWrites` 那一段另冻写完以后的整组范围）。之前三批没有一条是章节正文那一种，摘不摘都一样。
  const apply = "apply" in verdict ? verdict.apply : null;
  cases.push({ name, work, item: one, expect: { outcome: verdict.outcome, apply } });
}

/*
  ~~`record(name, apply, before, after)`：拿到墓碑 / 没拿到墓碑各记一条，由 `applicationOf` 现算~~——前端不再拼这 7 类的记录，`records` 原样带上冻住的那一份
  （见抬头）。各类那一段里原来那一行 `record(...)` 也跟着删了：拿的是删之前那一份书和删之后那一份（`after`），就是下面撤回那几条用的同一份。
*/

function adopted(kind: string, applicationKind: string, targetId: string, target: Record<string, unknown>, base: Record<string, unknown>): ChangeItemView {
  return item(kind, target, {}, base, {
    status: "adopted",
    application: { kind: applicationKind, targetId, tombstoneId: "tomb-1" },
    adoptedAt: "2026-11-02T00:00:00Z",
  });
}

function revert(name: string, one: ChangeItemView, now: Work, tombstone: TombstoneRead | null): void {
  const verdict = assessUndo(one, undoWorkOf(now), tombstone);
  undo.push({ name, item: one, now, tombstone, expect: { outcome: verdict.outcome, apply: verdict.outcome === "revertible" ? verdict.apply : null } });
}

// --- chapter.remove -------------------------------------------------------

{
  const kind = "chapter.remove";
  const pick = (id: string) => item(kind, { chapterId: id }, { chapterId: id }, chapterRemoveBase(BOOK, id));
  judge(`${kind} · 章在`, book(), pick("c2"));
  judge(`${kind} · 章已经不在`, book((work) => dropChapter(work, "c2")), pick("c2"));
  judge(`${kind} · payload 没有 chapterId`, book(), item(kind, { chapterId: "c2" }, {}, chapterRemoveBase(BOOK, "c2")));
  judge(`${kind} · chapterId 是空串`, book(), item(kind, { chapterId: "" }, { chapterId: "" }, {}));

  const after = book((work) => dropChapter(work, "c2"));

  const one = () => adopted(kind, "chapterRemove", "c2", { chapterId: "c2" }, chapterRemoveBase(BOOK, "c2"));
  const stone = chapterTomb(BOOK, "c2");
  revert(`${kind} · 撤得回`, one(), after, stone);
  revert(`${kind} · 撤得回 · 钉着时刻、节拍有范围的那一章`, adopted(kind, "chapterRemove", "c1", { chapterId: "c1" }, chapterRemoveBase(BOOK, "c1")), book((work) => dropChapter(work, "c1")), chapterTomb(BOOK, "c1"));
  revert(`${kind} · 不是已采纳`, item(kind, { chapterId: "c2" }, {}, chapterRemoveBase(BOOK, "c2"), { status: "rejected" }), after, stone);
  revert(`${kind} · 没有采纳记录`, item(kind, { chapterId: "c2" }, {}, chapterRemoveBase(BOOK, "c2"), { status: "adopted" }), after, stone);
  revert(`${kind} · 没读到墓碑`, one(), after, null);
  revert(`${kind} · 墓碑是别的类`, one(), after, { ...stone, kind: "beatRemove" });
  revert(`${kind} · 墓碑是别的章`, one(), after, { ...stone, targetId: "c3" });
  revert(`${kind} · 章 id 又有了`, one(), book(), stone);
  revert(`${kind} · 节拍 id 被占`, one(), book((work) => {
    dropChapter(work, "c2");
    chapterIn(work, "c3").beats.push(beat("b3", 0, "另一拍", null, null));
  }), stone);
  revert(`${kind} · 卷没了`, one(), book((work) => {
    dropChapter(work, "c2");
    work.volumes = [];
    work.chapters.forEach((chapterOne) => (chapterOne.volumeId = null));
  }), stone);
  revert(`${kind} · 那一卷的先后变了`, one(), book((work) => {
    dropChapter(work, "c2");
    chapterIn(work, "c3").position = 0;
    chapterIn(work, "c1").position = 1;
  }), stone);
  revert(`${kind} · 钉的时刻没了`, adopted(kind, "chapterRemove", "c1", { chapterId: "c1" }, chapterRemoveBase(BOOK, "c1")), book((work) => {
    dropChapter(work, "c1");
    dropTime(work, "t1");
  }), chapterTomb(BOOK, "c1"));
  revert(`${kind} · 对应正文原来那个位置被占`, one(), book((work) => {
    dropChapter(work, "c2");
    nodeIn(work, "n1").textRefs.push(ref("r9", 1, ["c3", null], ["c3", null], null));
  }), stone);
  revert(`${kind} · 对应正文另一端那一章没了`, one(), book((work) => {
    dropChapter(work, "c2");
    dropChapter(work, "c4");
  }), stone);
}

// --- beat.remove ----------------------------------------------------------

{
  const kind = "beat.remove";
  const pick = (id: string) => item(kind, { beatId: id }, { beatId: id }, beatRemoveBase(BOOK, id));
  judge(`${kind} · 节拍在`, book(), pick("b2"));
  judge(`${kind} · 节拍在 · 还没定范围`, book(), pick("b3"));
  judge(`${kind} · 节拍已经不在`, book((work) => dropBeat(work, "b2")), pick("b2"));
  judge(`${kind} · 那一章没了`, book((work) => dropChapter(work, "c2")), pick("b3"));
  judge(`${kind} · payload 没有 beatId`, book(), item(kind, { beatId: "b2" }, {}, beatRemoveBase(BOOK, "b2")));

  const after = book((work) => dropBeat(work, "b2"));

  const one = () => adopted(kind, "beatRemove", "b2", { beatId: "b2" }, beatRemoveBase(BOOK, "b2"));
  const stone = beatTomb(BOOK, "b2");
  revert(`${kind} · 撤得回`, one(), after, stone);
  revert(`${kind} · 撤得回 · 没定范围的那一拍`, adopted(kind, "beatRemove", "b3", { beatId: "b3" }, beatRemoveBase(BOOK, "b3")), book((work) => dropBeat(work, "b3")), beatTomb(BOOK, "b3"));
  revert(`${kind} · 没读到墓碑`, one(), after, null);
  revert(`${kind} · 节拍 id 又有了`, one(), book(), stone);
  revert(`${kind} · 那一章没了`, one(), book((work) => dropChapter(work, "c1")), stone);
  revert(`${kind} · 那一章的节拍先后变了`, one(), book((work) => {
    dropBeat(work, "b2");
    chapterIn(work, "c1").beats.push(beat("b9", 1, "新的一拍", null, null));
  }), stone);
  revert(`${kind} · 范围出了正文`, one(), book((work) => {
    dropBeat(work, "b2");
    chapterIn(work, "c1").text = "雨下了一夜。";
  }), stone);
  revert(`${kind} · 范围压到别的节拍`, one(), book((work) => {
    dropBeat(work, "b2");
    chapterIn(work, "c1").beats[0].range = { start: 0, end: 8 };
  }), stone);
}

// --- time.point.remove ----------------------------------------------------

{
  const kind = "time.point.remove";
  const pick = (id: string) => item(kind, { id }, {}, timeRemoveBase(BOOK, id));
  judge(`${kind} · 时刻在`, book(), pick("t3"));
  judge(`${kind} · 时刻在 · 有东西钉着`, book(), pick("t1"));
  judge(`${kind} · 分组在`, book(), pick("f1"));
  judge(`${kind} · 改过名`, book((work) => (work.timeNodes[3].title = "清明前后")), pick("t3"));
  judge(`${kind} · 已经不在`, book((work) => dropTime(work, "t3")), pick("t3"));
  judge(`${kind} · 提议那一刻就不在`, book(), item(kind, { id: "t3" }, {}, { exists: false, title: null }));
  judge(`${kind} · target 没有 id`, book(), item(kind, {}, {}, timeRemoveBase(BOOK, "t3")));

  const after = book((work) => dropTime(work, "t1"));

  const one = () => adopted(kind, "timePointRemove", "t1", { id: "t1" }, timeRemoveBase(BOOK, "t1"));
  const stone = timeTomb(BOOK, "t1");
  revert(`${kind} · 撤得回 · 清掉的那几格还空着`, one(), after, stone);
  revert(`${kind} · 撤得回 · 整个分组`, adopted(kind, "timePointRemove", "f1", { id: "f1" }, timeRemoveBase(BOOK, "f1")), book((work) => dropTime(work, "f1")), timeTomb(BOOK, "f1"));
  revert(`${kind} · 没读到墓碑`, one(), after, null);
  revert(`${kind} · 时刻 id 又有了`, one(), book(), stone);
  revert(`${kind} · 原来那个分组没了`, one(), book((work) => {
    dropTime(work, "t1");
    work.timeNodes = work.timeNodes.filter((time) => time.id !== "f1");
    work.timeNodes.forEach((time) => (time.parentId = time.parentId === "f1" ? null : time.parentId));
  }), stone);
  revert(`${kind} · 那一组的先后变了`, one(), book((work) => {
    dropTime(work, "t1");
    work.timeNodes.push({ id: "t4", parentId: "f1", position: 2, kind: "point", title: "春分", description: "" });
  }), stone);
  revert(`${kind} · 章又钉上了别的时刻`, one(), book((work) => {
    dropTime(work, "t1");
    chapterIn(work, "c1").timePointId = "t3";
  }), stone);
  revert(`${kind} · 那一刻的描述版本又有了`, one(), book((work) => {
    dropTime(work, "t1");
    work.concepts[0].snapshots = { t1: "又写了一份。" };
  }), stone);
  revert(`${kind} · 登场那一端又设上了`, one(), book((work) => {
    dropTime(work, "t1");
    work.concepts[1].existsFrom = "t3";
  }), stone);
  revert(`${kind} · 计划节点又钉上了别的时刻`, adopted(kind, "timePointRemove", "f1", { id: "f1" }, timeRemoveBase(BOOK, "f1")), book((work) => {
    dropTime(work, "f1");
    nodeIn(work, "n1").timePointId = "t3";
  }), timeTomb(BOOK, "f1"));
}

// --- plan.node.remove -----------------------------------------------------

{
  const kind = "plan.node.remove";
  const pick = (id: string) => item(kind, { id }, {}, planRemoveBase(BOOK, id));
  judge(`${kind} · 节点在`, book(), pick("n3"));
  judge(`${kind} · 节点在 · 带子节点和对应正文`, book(), pick("n1"));
  judge(`${kind} · 改过名`, book((work) => (nodeIn(work, "n3").title = "改了名的节点")), pick("n3"));
  judge(`${kind} · 已经不在`, book((work) => dropNode(work, "n3")), pick("n3"));
  judge(`${kind} · 提议那一刻就不在`, book(), item(kind, { id: "n3" }, {}, { exists: false, id: "n3", title: null, descendants: [], text_ref_count: 0 }));
  judge(`${kind} · target 没有 id`, book(), item(kind, {}, {}, planRemoveBase(BOOK, "n3")));

  const after = book((work) => dropNode(work, "n1"));

  const one = () => adopted(kind, "planNodeRemove", "n1", { id: "n1" }, planRemoveBase(BOOK, "n1"));
  const stone = planTomb(BOOK, "n1");
  revert(`${kind} · 撤得回 · 连子节点`, one(), after, stone);
  revert(`${kind} · 撤得回 · 没有对应正文的那一个`, adopted(kind, "planNodeRemove", "n3", { id: "n3" }, planRemoveBase(BOOK, "n3")), book((work) => dropNode(work, "n3")), planTomb(BOOK, "n3"));
  revert(`${kind} · 没读到墓碑`, one(), after, null);
  revert(`${kind} · 节点 id 又有了`, one(), book(), stone);
  revert(`${kind} · 那条线没了`, one(), book((work) => {
    work.lines = [];
    work.nodes = [];
  }), stone);
  revert(`${kind} · 那一层的先后变了`, one(), book((work) => {
    dropNode(work, "n1");
    work.nodes.push(node("n4", null, 2, "后来加的", null, []));
  }), stone);
  revert(`${kind} · 对应正文的那一章没了`, one(), book((work) => {
    dropNode(work, "n1");
    dropChapter(work, "c2");
  }), stone);
}

// --- relation.remove ------------------------------------------------------

{
  const kind = "relation.remove";
  const pick = (id: string, base: Record<string, unknown> = relationRemoveBase(BOOK, id)) => item(kind, { id }, {}, base);
  judge(`${kind} · 关系在`, book(), pick("rel1"));
  judge(`${kind} · 改过分类`, book((work) => (work.relations[0].type = "师徒")), pick("rel1"));
  judge(`${kind} · 改过线上的字`, book((work) => (work.relations[0].value = "故交")), pick("rel1"));
  judge(`${kind} · 只改了描述`, book((work) => (work.relations[0].description = "多年未见。")), pick("rel1"));
  // 迁移之前记的老提议：base 里没有 `value`，那时的 `type` 就是线上的字。
  const legacy = { exists: true, id: "rel1", a_id: "k1", b_id: "k2", type: "旧识", description: "" };
  judge(`${kind} · 老提议 · 线上的字没变`, book(), pick("rel1", legacy));
  judge(`${kind} · 老提议 · 线上的字变了`, book((work) => (work.relations[0].value = "故交")), pick("rel1", legacy));
  judge(`${kind} · 已经不在`, book((work) => dropRelation(work, "rel1")), pick("rel1"));
  judge(`${kind} · 提议那一刻就不在`, book(), pick("rel1", { exists: false, id: "rel1" }));
  judge(`${kind} · target 没有 id`, book(), item(kind, {}, {}, relationRemoveBase(BOOK, "rel1")));

  const after = book((work) => dropRelation(work, "rel1"));

  const one = () => adopted(kind, "relationRemove", "rel1", { id: "rel1" }, relationRemoveBase(BOOK, "rel1"));
  const stone = relationTomb(BOOK, "rel1");
  revert(`${kind} · 撤得回`, one(), after, stone);
  revert(`${kind} · 没读到墓碑`, one(), after, null);
  revert(`${kind} · 关系 id 又有了`, one(), book(), stone);
  revert(`${kind} · 一端的概念卡没了`, one(), book((work) => dropConcept(work, "k2")), stone);
  const pinnedBook = book((work) => (work.relations[0].existsFrom = "t3"));
  revert(`${kind} · 登场那一刻没了`, one(), book((work) => {
    dropRelation(work, "rel1");
    dropTime(work, "t3");
  }), relationTomb(pinnedBook, "rel1"));
}

// --- card.remove ----------------------------------------------------------

{
  const kind = "card.remove";
  const pick = (id: string, base: Record<string, unknown> = conceptRemoveBase(BOOK, id)) => item(kind, { kind: "concept", id }, {}, base);
  judge(`${kind} · 卡在 · 连带两张关系卡`, book(), pick("k1"));
  judge(`${kind} · 卡在 · target 不带 kind`, book(), item(kind, { id: "k3" }, {}, conceptRemoveBase(BOOK, "k3")));
  judge(`${kind} · 改过名`, book((work) => (work.concepts[0].title = "沈砚之")), pick("k1"));
  judge(`${kind} · 只改了描述`, book((work) => (work.concepts[0].description = "后来写的。")), pick("k1"));
  judge(`${kind} · 连带的关系卡多了一张`, book((work) => work.relations.push(relation("rel3", "k3", "k1", "", "惦记", false))), pick("k1"));
  judge(`${kind} · 连带的关系卡少了一张`, book((work) => dropRelation(work, "rel2")), pick("k1"));
  judge(`${kind} · 已经不在`, book((work) => dropConcept(work, "k1")), pick("k1"));
  judge(`${kind} · 提议那一刻就不在`, book(), pick("k1", { exists: false, id: "k1" }));
  judge(`${kind} · target 没有 id`, book(), item(kind, { kind: "concept" }, {}, conceptRemoveBase(BOOK, "k1")));
  judge(`${kind} · target 是关系卡`, book(), item(kind, { kind: "relation", id: "rel1" }, {}, {}));

  const after = book((work) => dropConcept(work, "k1"));

  const one = () => adopted(kind, "conceptRemove", "k1", { kind: "concept", id: "k1" }, conceptRemoveBase(BOOK, "k1"));
  const stone = conceptTomb(BOOK, "k1");
  revert(`${kind} · 撤得回 · 连同两张关系卡`, one(), after, stone);
  revert(`${kind} · 没读到墓碑`, one(), after, null);
  revert(`${kind} · 卡 id 又有了`, one(), book(), stone);
  revert(`${kind} · 连带的一张关系卡 id 又有了`, one(), book((work) => {
    dropConcept(work, "k1");
    work.concepts.push(concept("k9", "新卡", "人物"));
    work.relations.push(relation("rel2", "k9", "k3", "", "收着", true));
  }), stone);
  revert(`${kind} · 连带关系卡的另一端没了`, one(), book((work) => {
    dropConcept(work, "k1");
    dropConcept(work, "k2");
  }), stone);
  revert(`${kind} · 描述版本那一刻没了`, one(), book((work) => {
    dropConcept(work, "k1");
    dropTime(work, "t1");
  }), stone);
}

// --- plan.node.ref.remove -------------------------------------------------

{
  const kind = "plan.node.ref.remove";
  const pick = (nodeId: string, refId: string, base: Record<string, unknown> = refRemoveBase(BOOK, nodeId, refId)) =>
    item(kind, { node_id: nodeId, ref_id: refId }, {}, base);
  judge(`${kind} · 那一段在`, book(), pick("n1", "r1"));
  judge(`${kind} · 那一段在 · 带时刻`, book(), pick("n1", "r2"));
  judge(`${kind} · 起止变了`, book((work) => (nodeIn(work, "n1").textRefs[0].to = { chapterId: "c1", beatId: "b1" })), pick("n1", "r1"));
  judge(`${kind} · 时刻变了`, book((work) => (nodeIn(work, "n1").textRefs[0].timePointId = "t3")), pick("n1", "r1"));
  judge(`${kind} · 起止变了 · 老提议 base 里没有那几格`, book((work) => (nodeIn(work, "n1").textRefs[0].to = { chapterId: "c1", beatId: "b1" })), pick("n1", "r1", { exists: true, node_id: "n1", title: "她等到了信" }));
  judge(`${kind} · 那一段已经不在`, book((work) => dropRef(work, "n1", "r1")), pick("n1", "r1"));
  judge(`${kind} · 节点已经不在`, book((work) => dropNode(work, "n1")), pick("n1", "r1"));
  judge(`${kind} · target 没有 ref_id`, book(), item(kind, { node_id: "n1" }, {}, refRemoveBase(BOOK, "n1", "r1")));

  const after = book((work) => dropRef(work, "n1", "r1"));

  const one = () => adopted(kind, "planNodeRefRemove", "r1", { node_id: "n1", ref_id: "r1" }, refRemoveBase(BOOK, "n1", "r1"));
  const stone = refTomb(BOOK, "n1", "r1");
  revert(`${kind} · 撤得回`, one(), after, stone);
  revert(`${kind} · 撤得回 · 带时刻的那一段`, adopted(kind, "planNodeRefRemove", "r2", { node_id: "n1", ref_id: "r2" }, refRemoveBase(BOOK, "n1", "r2")), book((work) => dropRef(work, "n1", "r2")), refTomb(BOOK, "n1", "r2"));
  revert(`${kind} · 没读到墓碑`, one(), after, null);
  revert(`${kind} · 那一段 id 又有了`, one(), book(), stone);
  revert(`${kind} · 节点没了`, one(), book((work) => dropNode(work, "n1")), stone);
  revert(`${kind} · 一端的节拍没了`, one(), book((work) => {
    dropRef(work, "n1", "r1");
    dropBeat(work, "b1");
  }), stone);
  revert(`${kind} · 时刻没了`, adopted(kind, "planNodeRefRemove", "r2", { node_id: "n1", ref_id: "r2" }, refRemoveBase(BOOK, "n1", "r2")), book((work) => {
    dropRef(work, "n1", "r2");
    dropTime(work, "t3");
  }), refTomb(BOOK, "n1", "r2"));
  revert(`${kind} · 那个节点里的先后变了`, one(), book((work) => {
    dropRef(work, "n1", "r1");
    nodeIn(work, "n1").textRefs.push(ref("r9", 2, ["c3", null], ["c3", null], null));
  }), stone);
}

// ===========================================================================
// 第 2 批：新增 15 类（单子 order-adopt-b2）
// ===========================================================================

const FIELD_DEFS: FieldDef[] = [
  { id: "fld-note", name: "备注", type: "text", options: [] },
  {
    id: "fld-camp",
    name: "阵营",
    type: "single",
    options: [
      { id: "opt-a", label: "正派" },
      { id: "opt-b", label: "反派" },
    ],
  },
  {
    id: "fld-tags",
    name: "标签",
    type: "multi",
    options: [
      { id: "opt-x", label: "伏笔" },
      { id: "opt-y", label: "主线" },
    ],
  },
];

function category(
  id: string,
  kind: "concept" | "relation",
  name: string,
  position: number,
  extra: Partial<CardCategory> = {},
): CardCategory {
  return { id, kind, name, description: "", template: "", position, fields: [], ...extra };
}

function material(id: string, position: number, title: string, useWhen = "", body = ""): Material {
  return { id, position, title, useWhen, body };
}

function noteFolder(id: string, parentId: string | null, title: string): NoteFolder {
  return { id, parentId, title };
}

function note(id: string, folderId: string | null, body: string): Note {
  return { id, folderId, body, createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-01T00:00:00Z" };
}

function writingRule(id: string, text: string, extra: Partial<WritingRule> = {}): WritingRule {
  return {
    id,
    text,
    enabled: true,
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-11-01T00:00:00Z",
    sourceChangeItemId: null,
    scope: [],
    ...extra,
  };
}

function line(id: string, position: number, title: string, color: string, extra: Partial<StoryLine> = {}): StoryLine {
  return { id, position, title, color, description: "", fields: [], ...extra };
}

function adoptedAdd(
  kind: string,
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  application: Record<string, unknown>,
): ChangeItemView {
  return item(kind, target, payload, {}, { status: "adopted", application, adoptedAt: "2026-11-24T00:00:00Z" });
}

// --- time.point.add -------------------------------------------------------

{
  const kind = "time.point.add";
  const target = { parent_id: "f1", after_id: "t1" };
  const payload = { id: "t-new", title: "雨水", description: "雨落雾港。" };
  judge(`${kind} · 落在分组里`, book(), item(kind, target, payload, {}));
  judge(`${kind} · 最外层最前 · 老提议没铸 id、没给说明`, book(), item(kind, { parent_id: null, after_id: null }, { title: "冬至" }, {}));
  judge(`${kind} · 上级分组不在`, book(), item(kind, { parent_id: "f-gone", after_id: null }, payload, {}));
  judge(`${kind} · 上级是时间点不是分组`, book(), item(kind, { parent_id: "t3", after_id: null }, payload, {}));
  judge(`${kind} · 前一个不在这一层`, book(), item(kind, { parent_id: "f1", after_id: "t3" }, payload, {}));
  judge(`${kind} · 空标题`, book(), item(kind, target, { id: "t-new", title: "" }, {}));
  judge(`${kind} · 缺 parent_id`, book(), item(kind, { after_id: null }, payload, {}));

  const addedBook = book((work) => {
    work.timeNodes.push({ id: "t-new", parentId: "f1", position: 1, kind: "point", title: "雨水", description: "雨落雾港。" });
  });

  const rec = { kind: "timePointAdd", timeNodeId: "t-new", parentId: "f1", afterId: "t1", title: "雨水", description: "雨落雾港。" };
  const one = () => adoptedAdd(kind, target, payload, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 改过标题`, one(), book((work) => {
    work.timeNodes.push({ id: "t-new", parentId: "f1", position: 1, kind: "point", title: "谷雨", description: "雨落雾港。" });
  }), null);
  revert(`${kind} · 改过说明`, one(), book((work) => {
    work.timeNodes.push({ id: "t-new", parentId: "f1", position: 1, kind: "point", title: "雨水", description: "改过了。" });
  }), null);
  revert(`${kind} · 换了上级`, one(), book((work) => {
    work.timeNodes.push({ id: "t-new", parentId: null, position: 2, kind: "point", title: "雨水", description: "雨落雾港。" });
  }), null);
  revert(`${kind} · 挂了子时刻`, one(), book((work) => {
    work.timeNodes.push({ id: "t-new", parentId: "f1", position: 1, kind: "point", title: "雨水", description: "雨落雾港。" });
    work.timeNodes.push({ id: "t-sub", parentId: "t-new", position: 0, kind: "point", title: "子刻", description: "" });
  }), null);
  revert(`${kind} · 计划节点钉上去了`, one(), book((work) => {
    work.timeNodes.push({ id: "t-new", parentId: "f1", position: 1, kind: "point", title: "雨水", description: "雨落雾港。" });
    nodeIn(work, "n3").timePointId = "t-new";
  }), null);
  revert(`${kind} · 对应正文钉上去了`, one(), book((work) => {
    work.timeNodes.push({ id: "t-new", parentId: "f1", position: 1, kind: "point", title: "雨水", description: "雨落雾港。" });
    nodeIn(work, "n1").textRefs[0].timePointId = "t-new";
  }), null);
  revert(`${kind} · 章钉上去了`, one(), book((work) => {
    work.timeNodes.push({ id: "t-new", parentId: "f1", position: 1, kind: "point", title: "雨水", description: "雨落雾港。" });
    chapterIn(work, "c2").timePointId = "t-new";
  }), null);
  revert(`${kind} · 卡片写了快照`, one(), book((work) => {
    work.timeNodes.push({ id: "t-new", parentId: "f1", position: 1, kind: "point", title: "雨水", description: "雨落雾港。" });
    work.concepts[0].snapshots["t-new"] = "这一刻的样子。";
  }), null);
  revert(`${kind} · 卡片设了退场时间`, one(), book((work) => {
    work.timeNodes.push({ id: "t-new", parentId: "f1", position: 1, kind: "point", title: "雨水", description: "雨落雾港。" });
    work.relations[0].existsUntil = "t-new";
  }), null);
  revert(`${kind} · 已经不在`, one(), book(), null);
}

// --- time.folder.add ------------------------------------------------------

{
  const kind = "time.folder.add";
  const payload = { folderId: "f-new", parentId: null, afterId: "f1", title: "仲春", description: "二月。" };
  judge(`${kind} · 落在最外层`, book(), item(kind, { parentId: null, afterId: "f1" }, payload, {}));
  judge(`${kind} · 落在分组里、没给说明`, book(), item(kind, { parentId: "f1", afterId: null }, { folderId: "f-new", parentId: "f1", afterId: null, title: "子组" }, {}));
  judge(`${kind} · 上级是时间点`, book(), item(kind, {}, { ...payload, parentId: "t3", afterId: null }, {}));
  judge(`${kind} · 前一个不在这一层`, book(), item(kind, {}, { ...payload, parentId: null, afterId: "t1" }, {}));
  judge(`${kind} · 标题全是空白`, book(), item(kind, {}, { ...payload, title: "   " }, {}));

  const addedBook = book((work) => {
    work.timeNodes.push({ id: "f-new", parentId: null, position: 1, kind: "folder", title: "仲春", description: "二月。" });
  });

  const rec = { kind: "timeFolderAdd", folderId: "f-new", parentId: null, afterId: "f1", title: "仲春", description: "二月。" };
  const one = () => adoptedAdd(kind, { parentId: null, afterId: "f1" }, payload, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 改过名`, one(), book((work) => {
    work.timeNodes.push({ id: "f-new", parentId: null, position: 1, kind: "folder", title: "晚春", description: "二月。" });
  }), null);
  revert(`${kind} · 里面放了东西`, one(), book((work) => {
    work.timeNodes.push({ id: "f-new", parentId: null, position: 1, kind: "folder", title: "仲春", description: "二月。" });
    work.timeNodes.push({ id: "t-in", parentId: "f-new", position: 0, kind: "point", title: "春分", description: "" });
  }), null);
}

// --- plan.node.add --------------------------------------------------------

{
  const kind = "plan.node.add";
  const withFieldsBook = () => book((work) => {
    work.lines[0].fields = structuredClone(FIELD_DEFS);
  });
  const target = { line_id: "L1", parent_id: null, after_id: "n1" };
  const payload = { id: "n-new", title: "拆信", body: "她拆开了旧信。" };
  const values = { "fld-note": "关键", "fld-camp": "opt-a", "fld-tags": ["opt-x"] };
  const payloadWithValues = { ...payload, values };

  judge(`${kind} · 顶层不带字段`, book(), item(kind, target, payload, {}));
  judge(`${kind} · 子节点带合法字段值`, withFieldsBook(), item(kind, { line_id: "L1", parent_id: "n1", after_id: "n2" }, payloadWithValues, {}));
  judge(`${kind} · 故事线不在`, book(), item(kind, { line_id: "L-gone", parent_id: null, after_id: null }, payload, {}));
  judge(`${kind} · 上级节点不在`, book(), item(kind, { line_id: "L1", parent_id: "n-gone", after_id: null }, payload, {}));
  judge(`${kind} · 前一个不在这一组`, book(), item(kind, { line_id: "L1", parent_id: null, after_id: "n2" }, payload, {}));
  judge(`${kind} · 字段不在模板里`, book(), item(kind, target, payloadWithValues, {}));
  judge(`${kind} · 选项不在字段里`, withFieldsBook(), item(kind, target, { ...payload, values: { "fld-camp": "opt-bad" } }, {}));
  judge(`${kind} · values 是空对象认不出`, withFieldsBook(), item(kind, target, { ...payload, values: {} }, {}));
  judge(`${kind} · 缺 id`, book(), item(kind, target, { title: "拆信" }, {}));

  const addedBook = book((work) => {
    work.nodes.push({ id: "n-new", lineId: "L1", parentId: null, position: 1, title: "拆信", body: "她拆开了旧信。", textRefs: [], timePointId: null, fieldValues: {} });
  });

  const rec = { kind: "planNodeAdd", planNodeId: "n-new", lineId: "L1", parentId: null, afterId: "n1", title: "拆信", body: "她拆开了旧信。" };
  const one = (p: Record<string, unknown> = payload) => adoptedAdd(kind, target, p, rec);
  revert(`${kind} · 撤得回 · 不带字段`, one(), addedBook, null);
  revert(`${kind} · 撤得回 · 带字段值且空值未存`, one({ ...payload, values: { "fld-note": "关键", "fld-camp": null } }), book((work) => {
    work.lines[0].fields = structuredClone(FIELD_DEFS);
    work.nodes.push({ id: "n-new", lineId: "L1", parentId: null, position: 1, title: "拆信", body: "她拆开了旧信。", textRefs: [], timePointId: null, fieldValues: { "fld-note": "关键" } });
  }), null);
  revert(`${kind} · 改过正文`, one(), book((work) => {
    work.nodes.push({ id: "n-new", lineId: "L1", parentId: null, position: 1, title: "拆信", body: "改过了。", textRefs: [], timePointId: null, fieldValues: {} });
  }), null);
  revert(`${kind} · 钉了时间点`, one(), book((work) => {
    work.nodes.push({ id: "n-new", lineId: "L1", parentId: null, position: 1, title: "拆信", body: "她拆开了旧信。", textRefs: [], timePointId: "t1", fieldValues: {} });
  }), null);
  revert(`${kind} · 字段值改过`, one(payloadWithValues), book((work) => {
    work.lines[0].fields = structuredClone(FIELD_DEFS);
    work.nodes.push({ id: "n-new", lineId: "L1", parentId: null, position: 1, title: "拆信", body: "她拆开了旧信。", textRefs: [], timePointId: null, fieldValues: { "fld-note": "改过", "fld-camp": "opt-a", "fld-tags": ["opt-x"] } });
  }), null);
  revert(`${kind} · 底下挂了子节点`, one(), book((work) => {
    work.nodes.push({ id: "n-new", lineId: "L1", parentId: null, position: 1, title: "拆信", body: "她拆开了旧信。", textRefs: [], timePointId: null, fieldValues: {} });
    work.nodes.push(node("n-child", "n-new", 0, "子节点", null, []));
  }), null);
  revert(`${kind} · 挂了对应正文`, one(), book((work) => {
    work.nodes.push({ id: "n-new", lineId: "L1", parentId: null, position: 1, title: "拆信", body: "她拆开了旧信。", textRefs: [ref("r-new", 0, ["c1", null], ["c1", null], null)], timePointId: null, fieldValues: {} });
  }), null);
}

// --- plan.node.ref.add ----------------------------------------------------

{
  const kind = "plan.node.ref.add";
  const target = { node_id: "n3" };
  const payload = { id: "r-new", from_chapter_id: "c1", from_beat_id: "b1", to_chapter_id: "c2", to_beat_id: null, time_point_id: "t1" };
  judge(`${kind} · 带节拍和时刻`, book(), item(kind, target, payload, {}));
  judge(`${kind} · 整章不带时刻`, book(), item(kind, target, { id: "r-new", from_chapter_id: "c3", from_beat_id: null, to_chapter_id: "c3", to_beat_id: null, time_point_id: null }, {}));
  judge(`${kind} · 节点不在`, book(), item(kind, { node_id: "n-gone" }, payload, {}));
  judge(`${kind} · 章不在`, book(), item(kind, target, { ...payload, from_chapter_id: "c-gone" }, {}));
  judge(`${kind} · 节拍不在那一章`, book(), item(kind, target, { ...payload, from_chapter_id: "c2", from_beat_id: "b1" }, {}));
  judge(`${kind} · 时刻不在`, book(), item(kind, target, { ...payload, time_point_id: "t-gone" }, {}));
  judge(`${kind} · 缺 from_beat_id 键`, book(), item(kind, target, { id: "r-new", from_chapter_id: "c1", to_chapter_id: "c2", to_beat_id: null, time_point_id: null }, {}));

  const addedBook = book((work) => {
    nodeIn(work, "n3").textRefs.push(ref("r-new", 0, ["c1", "b1"], ["c2", null], "t1"));
  });

  const rec = { kind: "planNodeRefAdd", nodeId: "n3", refId: "r-new", fromChapterId: "c1", fromBeatId: "b1", toChapterId: "c2", toBeatId: null, timePointId: "t1" };
  const one = () => adoptedAdd(kind, target, payload, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 起止变了`, one(), book((work) => {
    nodeIn(work, "n3").textRefs.push(ref("r-new", 0, ["c1", "b2"], ["c2", null], "t1"));
  }), null);
  revert(`${kind} · 对应时间变了`, one(), book((work) => {
    nodeIn(work, "n3").textRefs.push(ref("r-new", 0, ["c1", "b1"], ["c2", null], null));
  }), null);
}

// --- chapter.add ----------------------------------------------------------

{
  const kind = "chapter.add";
  const payload = { chapterId: "c-new", volumeId: "v1", afterId: "c1", title: "夜雾", text: "雾起来了。", outline: "起雾。" };
  judge(`${kind} · 落在卷一 c1 后`, book(), item(kind, { volumeId: "v1", afterId: "c1" }, payload, {}));
  judge(`${kind} · 卷外最前`, book(), item(kind, { volumeId: null, afterId: null }, { ...payload, volumeId: null, afterId: null, text: "", outline: "" }, {}));
  judge(`${kind} · 卷不在`, book(), item(kind, {}, { ...payload, volumeId: "v-gone", afterId: null }, {}));
  judge(`${kind} · afterId 在别的卷`, book(), item(kind, {}, { ...payload, volumeId: "v1", afterId: "c4" }, {}));
  judge(`${kind} · 标题为空白`, book(), item(kind, {}, { ...payload, title: " " }, {}));
  judge(`${kind} · 缺 volumeId`, book(), item(kind, {}, { chapterId: "c-new", afterId: null, title: "夜雾", text: "", outline: "" }, {}));

  const addedBook = book((work) => {
    work.chapters.push(chapter("c-new", 1, "夜雾", "雾起来了。", null, [], "v1"));
    work.chapters[work.chapters.length - 1].outline = "起雾。";
  });

  const rec = { kind: "chapterAdd", chapterId: "c-new", volumeId: "v1", afterId: "c1", title: "夜雾", text: "雾起来了。", outline: "起雾。" };
  const one = () => adoptedAdd(kind, { volumeId: "v1", afterId: "c1" }, payload, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 正文改过`, one(), book((work) => {
    const added = chapter("c-new", 1, "夜雾", "雾散了。", null, [], "v1");
    added.outline = "起雾。";
    work.chapters.push(added);
  }), null);
  revert(`${kind} · 钉了时间点`, one(), book((work) => {
    const added = chapter("c-new", 1, "夜雾", "雾起来了。", "t1", [], "v1");
    added.outline = "起雾。";
    work.chapters.push(added);
  }), null);
  revert(`${kind} · 里面加了节拍`, one(), book((work) => {
    const added = chapter("c-new", 1, "夜雾", "雾起来了。", null, [beat("b-in", 0, "起雾", null, null)], "v1");
    added.outline = "起雾。";
    work.chapters.push(added);
  }), null);
  revert(`${kind} · 对应正文终点落在这一章`, one(), book((work) => {
    const added = chapter("c-new", 1, "夜雾", "雾起来了。", null, [], "v1");
    added.outline = "起雾。";
    work.chapters.push(added);
    nodeIn(work, "n3").textRefs.push(ref("r-to", 0, ["c1", null], ["c-new", null], null));
  }), null);
}

// --- beat.add -------------------------------------------------------------

{
  const kind = "beat.add";
  const payloadUnset = { beatId: "b-new", chapterId: "c1", afterId: "b1", title: "回信", rangeStart: null, rangeEnd: null, color: "#64748b", tailFollowing: false };
  const payloadRange = { beatId: "b-new", chapterId: "c3", afterId: null, title: "进城", rangeStart: 0, rangeEnd: 5, color: "", tailFollowing: true };
  judge(`${kind} · 没定范围`, book(), item(kind, { chapterId: "c1", afterId: "b1" }, payloadUnset, {}));
  judge(`${kind} · 有范围且落得下`, book(), item(kind, { chapterId: "c3", afterId: null }, payloadRange, {}));
  judge(`${kind} · 范围出了正文（原文已变、照给采纳）`, book(), item(kind, { chapterId: "c3", afterId: null }, { ...payloadRange, rangeEnd: 99 }, {}));
  judge(`${kind} · 范围压到现有节拍（原文已变、照给采纳）`, book(), item(kind, { chapterId: "c1", afterId: null }, { ...payloadUnset, afterId: null, rangeStart: 2, rangeEnd: 8 }, {}));
  judge(`${kind} · 章不在`, book(), item(kind, {}, { ...payloadUnset, chapterId: "c-gone", afterId: null }, {}));
  judge(`${kind} · afterId 在别的章`, book(), item(kind, {}, { ...payloadUnset, chapterId: "c1", afterId: "b3" }, {}));
  judge(`${kind} · 半边范围认不出`, book(), item(kind, {}, { ...payloadUnset, rangeStart: 0, rangeEnd: null }, {}));
  judge(`${kind} · tailFollowing 不是布尔`, book(), item(kind, {}, { ...payloadUnset, tailFollowing: 1 }, {}));

  const addedBook = book((work) => {
    chapterIn(work, "c3").beats.push({ id: "b-new", position: 0, title: "进城", range: { start: 0, end: 5 }, color: "", tailFollowing: true });
  });

  const rec = { kind: "beatAdd", ...payloadRange };
  const one = () => adoptedAdd(kind, { chapterId: "c3", afterId: null }, payloadRange, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 范围变了`, one(), book((work) => {
    chapterIn(work, "c3").beats.push({ id: "b-new", position: 0, title: "进城", range: { start: 0, end: 6 }, color: "", tailFollowing: true });
  }), null);
  revert(`${kind} · 对应正文指着它`, one(), book((work) => {
    chapterIn(work, "c3").beats.push({ id: "b-new", position: 0, title: "进城", range: { start: 0, end: 5 }, color: "", tailFollowing: true });
    nodeIn(work, "n3").textRefs.push(ref("r-b", 0, ["c3", "b-new"], ["c3", "b-new"], null));
  }), null);
}

// --- volume.add -----------------------------------------------------------

{
  const kind = "volume.add";
  const payload = { volumeId: "v-new", afterId: "v1", title: "第三卷", outline: "雾散。" };
  judge(`${kind} · 落在 v1 后带卷纲`, book(), item(kind, { afterId: "v1" }, payload, {}));
  judge(`${kind} · 最前空卷纲`, book(), item(kind, { afterId: null }, { ...payload, afterId: null, outline: "" }, {}));
  judge(`${kind} · afterId 不在`, book(), item(kind, { afterId: "v-gone" }, { ...payload, afterId: "v-gone" }, {}));
  judge(`${kind} · 空标题`, book(), item(kind, {}, { ...payload, title: "" }, {}));

  const addedBook = book((work) => {
    work.volumes.push({ id: "v-new", position: 1, title: "第三卷", outline: "雾散。" });
  });

  const rec = { kind: "volumeAdd", ...payload };
  const one = () => adoptedAdd(kind, { afterId: "v1" }, payload, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 卷纲改过`, one(), book((work) => {
    work.volumes.push({ id: "v-new", position: 1, title: "第三卷", outline: "改过。" });
  }), null);
  revert(`${kind} · 卷里加了章`, one(), book((work) => {
    work.volumes.push({ id: "v-new", position: 1, title: "第三卷", outline: "雾散。" });
    work.chapters.push(chapter("c-in", 0, "新章", "", null, [], "v-new"));
  }), null);
}

// --- story_line.add -------------------------------------------------------

{
  const kind = "story_line.add";
  const target = { after_id: "L1" };
  const payloadLegacy = { id: "L-new", title: "暗线", color: "#2563eb" };
  const payloadFull = { id: "L-new", title: "暗线", color: "#2563eb", description: "查信。", fields: structuredClone(FIELD_DEFS) };
  judge(`${kind} · 老提议不带描述和模板`, book(), item(kind, target, payloadLegacy, {}));
  judge(`${kind} · 最前带描述和模板`, book(), item(kind, { after_id: null }, payloadFull, {}));
  judge(`${kind} · after_id 不在`, book(), item(kind, { after_id: "L-gone" }, payloadLegacy, {}));
  judge(`${kind} · 模板里字段重名认不出`, book(), item(kind, target, {
    ...payloadLegacy,
    fields: [
      { id: "f1", name: "方向", type: "text", options: [] },
      { id: "f2", name: " 方向 ", type: "text", options: [] },
    ],
  }, {}));

  const addedBook = book((work) => {
    work.lines.push(line("L-new", 1, "暗线", "#2563eb", { description: "查信。", fields: structuredClone(FIELD_DEFS) }));
  });

  const rec = { kind: "storyLineAdd", lineId: "L-new", afterId: "L1", title: "暗线", color: "#2563eb" };
  const one = (p: Record<string, unknown> = payloadFull) => adoptedAdd(kind, target, p, rec);
  revert(`${kind} · 撤得回 · 带描述和模板`, one(), addedBook, null);
  revert(`${kind} · 撤得回 · 老提议`, one(payloadLegacy), book((work) => {
    work.lines.push(line("L-new", 1, "暗线", "#2563eb"));
  }), null);
  revert(`${kind} · 模板改过`, one(), book((work) => {
    work.lines.push(line("L-new", 1, "暗线", "#2563eb", { description: "查信。", fields: [] }));
  }), null);
  revert(`${kind} · 线下加了节点`, one(), book((work) => {
    work.lines.push(line("L-new", 1, "暗线", "#2563eb", { description: "查信。", fields: structuredClone(FIELD_DEFS) }));
    work.nodes.push({ id: "n-in", lineId: "L-new", parentId: null, position: 0, title: "节点", body: "", textRefs: [], timePointId: null, fieldValues: {} });
  }), null);
}

// --- relation.add ---------------------------------------------------------

{
  const kind = "relation.add";
  const withRelCat = () => book((work) => {
    work.cardCategories.push(category("cat-r1", "relation", "人物关系", 0, { fields: structuredClone(FIELD_DEFS) }));
  });
  const target = { a_id: "k2", b_id: "k3" };
  const payload = { id: "rel-new", type: "人物关系", value: "追查", directed: true, description: "林照追查旧信。" };
  const payloadWithValues = { ...payload, values: { "fld-note": "初遇" } };
  const payloadLegacy = { id: "rel-old", type: "追查", directed: false, description: "老提议。" };

  judge(`${kind} · 正常不带字段`, book(), item(kind, target, payload, {}));
  judge(`${kind} · 带分类字段值`, withRelCat(), item(kind, target, payloadWithValues, {}));
  judge(`${kind} · 迁移前老提议没 value 键`, book(), item(kind, target, payloadLegacy, {}));
  judge(`${kind} · 一端概念卡不在`, book(), item(kind, { a_id: "k2", b_id: "k-gone" }, payload, {}));
  judge(`${kind} · 字段不在分类模板里`, book(), item(kind, target, payloadWithValues, {}));
  judge(`${kind} · 两端是同一张卡`, book(), item(kind, { a_id: "k2", b_id: "k2" }, payload, {}));

  const addedBook = withRelCat();
  addedBook.relations.push({
    id: "rel-new", aId: "k2", bId: "k3", type: "人物关系", value: "追查", directed: true,
    aliases: [], description: "林照追查旧信。", snapshots: {}, existsFrom: null, existsUntil: null,
    fieldValues: { "fld-note": { "": "初遇" } },
  });

  const rec = { kind: "relationAdd", relationId: "rel-new", aId: "k2", bId: "k3", type: "人物关系", value: "追查", directed: true, description: "林照追查旧信。" };
  const one = (p: Record<string, unknown> = payloadWithValues) => adoptedAdd(kind, target, p, rec);
  revert(`${kind} · 撤得回 · 带字段值`, one(), addedBook, null);
  revert(`${kind} · 写了某一刻的字段值`, one(), book((work) => {
    work.cardCategories.push(category("cat-r1", "relation", "人物关系", 0, { fields: structuredClone(FIELD_DEFS) }));
    work.relations.push({
      id: "rel-new", aId: "k2", bId: "k3", type: "人物关系", value: "追查", directed: true,
      aliases: [], description: "林照追查旧信。", snapshots: {}, existsFrom: null, existsUntil: null,
      fieldValues: { "fld-note": { "": "初遇", t1: "后改" } },
    });
  }), null);
  revert(`${kind} · 改过线上的字`, one(payload), book((work) => {
    work.relations.push({
      id: "rel-new", aId: "k2", bId: "k3", type: "人物关系", value: "改了", directed: true,
      aliases: [], description: "林照追查旧信。", snapshots: {}, existsFrom: null, existsUntil: null, fieldValues: {},
    });
  }), null);
}

// --- card.add -------------------------------------------------------------

{
  const kind = "card.add";
  const withCat = () => book((work) => {
    work.cardCategories.push(category("cat-c1", "concept", "人物", 0, { fields: structuredClone(FIELD_DEFS) }));
  });
  const target = { kind: "concept", id: "k-new" };
  const payload = { id: "k-new", title: "周老板", type: "人物", description: "渡口茶铺掌柜。", exists_from: "t1", exists_until: "t2", values: { "fld-camp": "opt-a" } };
  const payloadUncat = { id: "k-new", title: "青石码头", type: "", description: "", exists_from: null, exists_until: null };

  judge(`${kind} · 带分类、在场区间和字段值`, withCat(), item(kind, target, payload, {}));
  judge(`${kind} · 未分类无区间`, book(), item(kind, target, payloadUncat, {}));
  judge(`${kind} · 登场时刻不在`, withCat(), item(kind, target, { ...payload, exists_from: "t-gone" }, {}));
  judge(`${kind} · 字段不在分类模板里`, book(), item(kind, target, payload, {}));
  judge(`${kind} · target.kind 不是 concept`, book(), item(kind, { kind: "relation", id: "k-new" }, payloadUncat, {}));
  judge(`${kind} · 分类只有空白`, book(), item(kind, target, { ...payloadUncat, type: "  " }, {}));

  const addedBook = withCat();
  addedBook.concepts.push(concept("k-new", "周老板", "人物", {
    description: "渡口茶铺掌柜。", existsFrom: "t1", existsUntil: "t2", fieldValues: { "fld-camp": { "": "opt-a" } },
  }));

  const rec = { kind: "cardAdd", cardKind: "concept", cardId: "k-new", cardType: "人物", title: "周老板", description: "渡口茶铺掌柜。", existsFrom: "t1", existsUntil: "t2", afterId: null };
  const one = () => adoptedAdd(kind, target, payload, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 加了别名`, one(), book((work) => {
    work.cardCategories.push(category("cat-c1", "concept", "人物", 0, { fields: structuredClone(FIELD_DEFS) }));
    work.concepts.push(concept("k-new", "周老板", "人物", {
      aliases: ["老周"], description: "渡口茶铺掌柜。", existsFrom: "t1", existsUntil: "t2", fieldValues: { "fld-camp": { "": "opt-a" } },
    }));
  }), null);
  revert(`${kind} · 挂了关系卡`, one(), book((work) => {
    work.cardCategories.push(category("cat-c1", "concept", "人物", 0, { fields: structuredClone(FIELD_DEFS) }));
    work.concepts.push(concept("k-new", "周老板", "人物", {
      description: "渡口茶铺掌柜。", existsFrom: "t1", existsUntil: "t2", fieldValues: { "fld-camp": { "": "opt-a" } },
    }));
    work.relations.push(relation("rel-k", "k1", "k-new", "", "熟人", false));
  }), null);
}

// --- card_category.add ----------------------------------------------------

{
  const kind = "card_category.add";
  const withCats = () => book((work) => {
    work.cardCategories.push(
      category("cat-c1", "concept", "人物", 0),
      category("cat-r1", "relation", "人物关系", 0),
    );
  });
  const target = { card_kind: "concept", after_id: "cat-c1" };
  const payload = { id: "cat-new", name: "器物", description: "关键物件。", template: "来历：", fields: structuredClone(FIELD_DEFS) };

  judge(`${kind} · 落在人物分类后`, withCats(), item(kind, target, payload, {}));
  judge(`${kind} · 关系分类最前`, withCats(), item(kind, { card_kind: "relation", after_id: null }, { ...payload, name: "师徒" }, {}));
  judge(`${kind} · 同类已有同名（不给采纳）`, withCats(), item(kind, { card_kind: "concept", after_id: null }, { ...payload, name: "人物" }, {}));
  judge(`${kind} · after_id 不在同类`, withCats(), item(kind, { card_kind: "concept", after_id: "cat-r1" }, payload, {}));
  judge(`${kind} · card_kind 不认识`, withCats(), item(kind, { card_kind: "chapter", after_id: null }, payload, {}));

  const addedBook = withCats();
  addedBook.cardCategories.push(category("cat-new", "concept", "器物", 1, { description: "关键物件。", template: "来历：", fields: structuredClone(FIELD_DEFS) }));

  const rec = { kind: "cardCategoryAdd", categoryId: "cat-new", cardKind: "concept", afterId: "cat-c1", name: "器物" };
  const one = () => adoptedAdd(kind, target, payload, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 模板改过`, one(), book((work) => {
    work.cardCategories.push(category("cat-new", "concept", "器物", 0, { description: "关键物件。", template: "改了：", fields: structuredClone(FIELD_DEFS) }));
  }), null);
  revert(`${kind} · 有卡用这个分类`, one(), book((work) => {
    work.cardCategories.push(category("cat-new", "concept", "器物", 0, { description: "关键物件。", template: "来历：", fields: structuredClone(FIELD_DEFS) }));
    work.concepts.push(concept("k-use", "铜铃", "器物"));
  }), null);
}

// --- material.add ---------------------------------------------------------

{
  const kind = "material.add";
  const withMats = () => book((work) => {
    work.materials.push(material("m1", 0, "雾港地图", "写地理时看", "南市在码头西。"));
  });
  const payload = { materialId: "m-new", afterId: "m1", title: "潮汐表", body: "初一十五大潮。", useWhen: "写渡口时看" };

  judge(`${kind} · 落在 m1 后`, withMats(), item(kind, { afterId: "m1" }, payload, {}));
  judge(`${kind} · 最前`, book(), item(kind, { afterId: null }, { ...payload, afterId: null }, {}));
  judge(`${kind} · afterId 不在`, withMats(), item(kind, { afterId: "m-gone" }, { ...payload, afterId: "m-gone" }, {}));
  judge(`${kind} · 空标题`, book(), item(kind, {}, { ...payload, afterId: null, title: "  " }, {}));

  const addedBook = withMats();
  addedBook.materials.push(material("m-new", 1, "潮汐表", "写渡口时看", "初一十五大潮。"));

  const rec = { kind: "materialAdd", ...payload };
  const one = () => adoptedAdd(kind, { afterId: "m1" }, payload, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 正文改过`, one(), book((work) => {
    work.materials.push(material("m-new", 0, "潮汐表", "写渡口时看", "改过了。"));
  }), null);
}

// --- writing.rule.add -----------------------------------------------------

{
  const kind = "writing.rule.add";
  const payload = { ruleId: "wr-new", text: "对白不加多余说明。", scope: ["text", "outline"] };
  judge(`${kind} · 带适用范围`, book(), item(kind, {}, payload, {}));
  judge(`${kind} · 老提议不带 scope`, book(), item(kind, {}, { ruleId: "wr-old", text: "保持克制。" }, {}));
  judge(`${kind} · 空正文`, book(), item(kind, {}, { ruleId: "wr-new", text: "   " }, {}));
  judge(`${kind} · scope 次序不对认不出`, book(), item(kind, {}, { ruleId: "wr-new", text: "规矩。", scope: ["outline", "text"] }, {}));

  const rec = { kind: "writingRuleAdd", ruleId: "wr-new", text: "对白  不加\n多余说明。", scope: ["text", "outline"] };
  const one = () => adoptedAdd(kind, {}, payload, rec);
  revert(`${kind} · 撤得回 · 折空白后相等`, one(), book((work) => {
    work.writingRules.push(writingRule("wr-new", "对白 不加 多余说明。", { scope: ["text", "outline"] }));
  }), null);
  // 老形状记录（第 14 版前没有 scope 键）：照旧撤得回。
  revert(`${kind} · 撤得回 · 老形状记录没 scope`, adoptedAdd(kind, {}, { ruleId: "wr-old", text: "保持克制。" }, { kind: "writingRuleAdd", ruleId: "wr-old", text: "保持克制。" }), book((work) => {
    work.writingRules.push(writingRule("wr-old", "保持克制。"));
  }), null);
  revert(`${kind} · 已停用`, one(), book((work) => {
    work.writingRules.push(writingRule("wr-new", "对白 不加 多余说明。", { enabled: false, scope: ["text", "outline"] }));
  }), null);
  revert(`${kind} · 正文改过`, one(), book((work) => {
    work.writingRules.push(writingRule("wr-new", "对白要短。", { scope: ["text", "outline"] }));
  }), null);
}

// --- note.add -------------------------------------------------------------

{
  const kind = "note.add";
  const withFolder = () => book((work) => {
    work.noteFolders.push(noteFolder("nf1", null, "灵感"));
  });
  const payload = { noteId: "nt-new", folderId: "nf1", body: "码头雨声\n记一笔细节。" };

  judge(`${kind} · 放进文件夹`, withFolder(), item(kind, {}, payload, {}));
  judge(`${kind} · 最外层`, book(), item(kind, {}, { noteId: "nt-new", folderId: null, body: "随记。" }, {}));
  judge(`${kind} · 文件夹不在`, book(), item(kind, {}, payload, {}));
  judge(`${kind} · 正文空白`, book(), item(kind, {}, { noteId: "nt-new", folderId: null, body: "  " }, {}));

  const addedBook = withFolder();
  addedBook.notes.push(note("nt-new", "nf1", "码头雨声\n记一笔细节。"));

  const rec = { kind: "noteAdd", ...payload };
  const one = () => adoptedAdd(kind, {}, payload, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 正文改过`, one(), book((work) => {
    work.noteFolders.push(noteFolder("nf1", null, "灵感"));
    work.notes.push(note("nt-new", "nf1", "改过了。"));
  }), null);
}

// --- note.folder.add ------------------------------------------------------

{
  const kind = "note.folder.add";
  const withFolder = () => book((work) => {
    work.noteFolders.push(noteFolder("nf1", null, "灵感"));
  });
  const payload = { folderId: "nf-new", parentId: "nf1", title: "人物碎片" };

  judge(`${kind} · 放进上级文件夹`, withFolder(), item(kind, {}, payload, {}));
  judge(`${kind} · 最外层`, book(), item(kind, {}, { folderId: "nf-new", parentId: null, title: "杂记" }, {}));
  judge(`${kind} · 上级不在`, book(), item(kind, {}, payload, {}));
  judge(`${kind} · 空标题`, book(), item(kind, {}, { folderId: "nf-new", parentId: null, title: "" }, {}));

  const addedBook = withFolder();
  addedBook.noteFolders.push(noteFolder("nf-new", "nf1", "人物碎片"));

  const rec = { kind: "noteFolderAdd", ...payload };
  const one = () => adoptedAdd(kind, {}, payload, rec);
  revert(`${kind} · 撤得回`, one(), addedBook, null);
  revert(`${kind} · 改过名`, one(), book((work) => {
    work.noteFolders.push(noteFolder("nf1", null, "灵感"), noteFolder("nf-new", "nf1", "改名"));
  }), null);
  revert(`${kind} · 里面放了笔记`, one(), book((work) => {
    work.noteFolders.push(noteFolder("nf1", null, "灵感"), noteFolder("nf-new", "nf1", "人物碎片"));
    work.notes.push(note("nt-in", "nf-new", "放进来的笔记。"));
  }), null);
  revert(`${kind} · 里面放了子文件夹`, one(), book((work) => {
    work.noteFolders.push(noteFolder("nf1", null, "灵感"), noteFolder("nf-new", "nf1", "人物碎片"), noteFolder("nf-sub", "nf-new", "子夹"));
  }), null);
}

// ===========================================================================
// 第 3 批：整格改字 20 类（单子 order-adopt-b3）
//
// `records` 这一段是 2ce33fa 那一次拿当时的 `applicationOf` 跑出来冻住的；之后前端删了这 20 支（记录在后端拼），重生成原样带上冻住的那一份
// （同第 1、2 批，见抬头）。~~由 `applicationOf` 现算、同名的替换掉冻住的那一条~~。
// ===========================================================================

function recordFrom(name: string, _work: Work, _one: ChangeItemView): Record<string, unknown> {
  // 照名字取冻住的那一条（撤回那几条用的采纳记录就是它的 `expect`）；`_work` / `_one` 留着：哪一份书、哪一条提议跑出来的，读用例时对得上。
  const frozen = records.find((old) => old.name === name);
  if (frozen === undefined || frozen.expect === null || typeof frozen.expect !== "object") throw new Error(`${name}：冻住的记录里没有这一条`);
  return frozen.expect as Record<string, unknown>;
}

function adoptedChange(
  kind: string,
  target: Record<string, unknown>,
  payload: Record<string, unknown>,
  base: Record<string, unknown>,
  application: Record<string, unknown>,
): ChangeItemView {
  return item(kind, target, payload, base, { status: "adopted", application, adoptedAt: "2026-11-25T00:00:00Z" });
}

// --- plan.node.body -------------------------------------------------------

{
  const kind = "plan.node.body";
  const target = { id: "n1", type: "plan.node" };
  const payload = { description: "她拆开信，手在抖。" };
  const base = { exists: true, id: "n1", body: "" };
  judge(`${kind} · 能应用`, book(), item(kind, target, payload, base));
  judge(`${kind} · 作者改过正文`, book((work) => { nodeIn(work, "n1").body = "作者自己写的摘要。"; }), item(kind, target, payload, base));
  judge(`${kind} · 节点不在`, book(), item(kind, { id: "n-gone" }, payload, { ...base, id: "n-gone" }));
  judge(`${kind} · 提议那一刻就不在`, book(), item(kind, target, payload, { exists: false, id: "n1" }));
  judge(`${kind} · 没给正文`, book(), item(kind, target, {}, base));

  const before = book((work) => { nodeIn(work, "n1").body = "旧摘要。"; });
  const rec = recordFrom(`${kind} · 记录`, before, item(kind, target, payload, { ...base, body: "旧摘要。" }));
  const one = () => adoptedChange(kind, target, payload, base, rec);
  revert(`${kind} · 撤得回`, one(), book((work) => { nodeIn(work, "n1").body = "她拆开信，手在抖。"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), book((work) => { nodeIn(work, "n1").body = "又改了一遍。"; }), null);
  revert(`${kind} · 节点不在了`, one(), book((work) => { work.nodes = work.nodes.filter((node) => node.id !== "n1" && node.parentId !== "n1"); }), null);
}

// --- card.description -----------------------------------------------------

{
  const kind = "card.description";
  const payload = { description: "沈砚，巡夜司的人。" };
  const initial = { exists: true, kind: "concept", id: "k1", description: "", at: null };
  const atT1 = { exists: true, kind: "concept", id: "k1", description: "沈砚立春那天到了雾港。", at: "t1" };
  const atT2 = { exists: true, kind: "concept", id: "k1", description: "沈砚立春那天到了雾港。", at: "t2" };
  judge(`${kind} · 最初那一份 · 能应用`, book(), item(kind, { id: "k1" }, payload, initial));
  judge(`${kind} · 那一刻自己那一版 · 能应用`, book(), item(kind, { id: "k1", at: "t1" }, payload, atT1));
  judge(`${kind} · 那一刻接着用前面的 · 能应用`, book(), item(kind, { id: "k1", at: "t2" }, payload, atT2));
  judge(`${kind} · AI 把关系卡报成概念卡 · 照 base 认关系卡`, book(), item(kind, { id: "rel1", kind: "concept" }, payload,
    { exists: true, kind: "relation", id: "rel1", description: "", at: null }));
  judge(`${kind} · 作者改过描述`, book((work) => { work.concepts[0].description = "作者写的。"; }), item(kind, { id: "k1" }, payload, initial));
  judge(`${kind} · 卡不在`, book(), item(kind, { id: "k-gone" }, payload, { ...initial, id: "k-gone" }));
  judge(`${kind} · base 里的 kind 认不出`, book(), item(kind, { id: "n1" }, payload, { ...initial, kind: "plan.node", id: "n1" }));
  judge(`${kind} · 没给描述`, book(), item(kind, { id: "k1" }, {}, initial));

  const recInitial = recordFrom(`${kind} · 记录 · 最初那一份`, book((work) => { work.concepts[0].description = "旧描述。"; }),
    item(kind, { id: "k1" }, payload, { ...initial, description: "旧描述。" }));
  const recOwn = recordFrom(`${kind} · 记录 · 那一刻原来有自己那一版`, book(), item(kind, { id: "k1", at: "t1" }, payload, atT1));
  const recInherited = recordFrom(`${kind} · 记录 · 那一刻原来没有自己那一版`, book(), item(kind, { id: "k1", at: "t2" }, payload, atT2));

  revert(`${kind} · 最初那一份 · 撤得回`, adoptedChange(kind, { id: "k1" }, payload, initial, recInitial),
    book((work) => { work.concepts[0].description = "沈砚，巡夜司的人。"; }), null);
  revert(`${kind} · 那一刻原来有自己那一版 · 撤得回`, adoptedChange(kind, { id: "k1", at: "t1" }, payload, atT1, recOwn),
    book((work) => { work.concepts[0].snapshots = { t1: "沈砚，巡夜司的人。" }; }), null);
  revert(`${kind} · 那一刻原来没有自己那一版 · 撤回删掉那一版`, adoptedChange(kind, { id: "k1", at: "t2" }, payload, atT2, recInherited),
    book((work) => { work.concepts[0].snapshots = { t1: "沈砚立春那天到了雾港。", t2: "沈砚，巡夜司的人。" }; }), null);
  revert(`${kind} · 采纳之后又改过`, adoptedChange(kind, { id: "k1" }, payload, initial, recInitial),
    book((work) => { work.concepts[0].description = "又改了。"; }), null);
}

// --- time.point.rename ----------------------------------------------------

{
  const kind = "time.point.rename";
  const base = { exists: true, title: "立春", description: "" };
  judge(`${kind} · 改名 · 能应用`, book(), item(kind, { id: "t1" }, { title: "立春日" }, base));
  judge(`${kind} · 只改说明 · 能应用`, book(), item(kind, { id: "t1" }, { description: "春天来了。" }, base));
  judge(`${kind} · 分组也是一条时刻`, book(), item(kind, { id: "f1" }, { title: "早春" }, { exists: true, title: "初春", description: "" }));
  judge(`${kind} · 作者改过名字`, book((work) => { work.timeNodes[1].title = "立春前"; }), item(kind, { id: "t1" }, { title: "立春日" }, base));
  judge(`${kind} · 只改说明、作者改过名字不碍事`, book((work) => { work.timeNodes[1].title = "立春前"; }),
    item(kind, { id: "t1" }, { description: "春天来了。" }, base));
  judge(`${kind} · 时刻不在`, book(), item(kind, { id: "t-gone" }, { title: "立春日" }, base));
  judge(`${kind} · 空标题`, book(), item(kind, { id: "t1" }, { title: "" }, base));
  judge(`${kind} · payload 多一格（叠加认不出）`, book(), item(kind, { id: "t1" }, { title: "立春日", color: "#fff" }, base));

  const rec = recordFrom(`${kind} · 记录`, book(), item(kind, { id: "t1" }, { title: "立春日" }, base));
  const one = () => adoptedChange(kind, { id: "t1" }, { title: "立春日" }, base, rec);
  revert(`${kind} · 撤得回`, one(), book((work) => { work.timeNodes[1].title = "立春日"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), book((work) => { work.timeNodes[1].title = "立春日后"; }), null);
}

// --- card.existence -------------------------------------------------------

{
  const kind = "card.existence";
  const base = { exists: true, kind: "concept", id: "k2", exists_from: "t1", exists_until: null };
  judge(`${kind} · 改登场 · 能应用`, book(), item(kind, { id: "k2" }, { exists_from: "t2" }, base));
  judge(`${kind} · 改退场为一直在 · 能应用`, book(), item(kind, { id: "k2" }, { exists_until: null }, base));
  judge(`${kind} · 作者改过登场`, book((work) => { work.concepts[1].existsFrom = "t3"; }), item(kind, { id: "k2" }, { exists_from: "t2" }, base));
  judge(`${kind} · 要落的那一刻不在`, book(), item(kind, { id: "k2" }, { exists_from: "t-gone" }, base));
  judge(`${kind} · 卡不在`, book(), item(kind, { id: "k-gone" }, { exists_from: "t2" }, { ...base, id: "k-gone" }));
  judge(`${kind} · 两头都没给`, book(), item(kind, { id: "k2" }, {}, base));
  judge(`${kind} · 给的不是时刻 id`, book(), item(kind, { id: "k2" }, { exists_from: 3 }, base));

  const rec = recordFrom(`${kind} · 记录`, book(), item(kind, { id: "k2" }, { exists_from: "t2" }, base));
  const one = () => adoptedChange(kind, { id: "k2" }, { exists_from: "t2" }, base, rec);
  revert(`${kind} · 撤得回`, one(), book((work) => { work.concepts[1].existsFrom = "t2"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), book((work) => { work.concepts[1].existsFrom = "t3"; }), null);
}

// --- chapter.rename -------------------------------------------------------

{
  const kind = "chapter.rename";
  const target = { chapterId: "c1" };
  const payload = { chapterId: "c1", title: "雨夜来信" };
  judge(`${kind} · 能应用`, book(), item(kind, target, payload, { title: "雨夜" }));
  judge(`${kind} · 作者改过章名`, book((work) => { chapterIn(work, "c1").title = "夜雨"; }), item(kind, target, payload, { title: "雨夜" }));
  judge(`${kind} · 章不在`, book(), item(kind, { chapterId: "c-gone" }, { chapterId: "c-gone", title: "雨夜来信" }, { title: "雨夜" }));
  judge(`${kind} · base 里没有章名`, book(), item(kind, target, payload, {}));
  judge(`${kind} · 空章名`, book(), item(kind, target, { chapterId: "c1", title: "" }, { title: "雨夜" }));

  const rec = recordFrom(`${kind} · 记录`, book(), item(kind, target, payload, { title: "雨夜" }));
  const one = () => adoptedChange(kind, target, payload, { title: "雨夜" }, rec);
  revert(`${kind} · 撤得回`, one(), book((work) => { chapterIn(work, "c1").title = "雨夜来信"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), book((work) => { chapterIn(work, "c1").title = "雨夜的信"; }), null);
  revert(`${kind} · 采纳之前没有名字`, adoptedChange(kind, target, payload, { title: "" },
    { kind: "chapterRename", chapterId: "c1", before: { title: "第3章" }, after: { title: "雨夜来信" } }),
    book((work) => { chapterIn(work, "c1").title = "雨夜来信"; }), null);
}

// --- material.edit --------------------------------------------------------

{
  const kind = "material.edit";
  const withMaterial = (edit: (work: Work) => void = () => {}) => book((work) => {
    work.materials.push(material("m1", 0, "潮汐", "写渡口时看", "初一大潮。"));
    edit(work);
  });
  const payload = { materialId: "m1", before: { body: "初一大潮。" }, after: { body: "初一十五大潮。" } };
  const base = { materialId: "m1", before: { body: "初一大潮。" } };
  judge(`${kind} · 能应用`, withMaterial(), item(kind, { materialId: "m1", fields: ["body"] }, payload, base));
  judge(`${kind} · 改两格 · 能应用`, withMaterial(), item(kind, { materialId: "m1" },
    { materialId: "m1", before: { title: "潮汐", useWhen: "写渡口时看" }, after: { title: "潮汐表", useWhen: "写海上时看" } },
    { materialId: "m1", before: { title: "潮汐", useWhen: "写渡口时看" } }));
  judge(`${kind} · 作者改过正文`, withMaterial((work) => { work.materials[0].body = "作者改的。"; }), item(kind, { materialId: "m1" }, payload, base));
  judge(`${kind} · 资料不在`, book(), item(kind, { materialId: "m1" }, payload, base));
  judge(`${kind} · 改成空名字`, withMaterial(), item(kind, { materialId: "m1" }, { materialId: "m1", after: { title: "  " } }, base));
  judge(`${kind} · after 里有认不出的格`, withMaterial(), item(kind, { materialId: "m1" }, { materialId: "m1", after: { color: "#fff" } }, base));

  const rec = recordFrom(`${kind} · 记录`, withMaterial(), item(kind, { materialId: "m1" }, payload, base));
  const one = () => adoptedChange(kind, { materialId: "m1" }, payload, base, rec);
  revert(`${kind} · 撤得回`, one(), withMaterial((work) => { work.materials[0].body = "初一十五大潮。"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), withMaterial((work) => { work.materials[0].body = "又改了。"; }), null);
}

// --- card.fields ----------------------------------------------------------

{
  const kind = "card.fields";
  const conceptBase = { exists: true, kind: "concept", id: "k1", cardType: "人物", description: "", aliases: [], title: "沈砚" };
  const relationBase = { exists: true, kind: "relation", id: "rel1", cardType: "人物关系", description: "", aliases: [], value: "旧识", aId: "k1", bId: "k2", directed: false };
  judge(`${kind} · 概念卡改名加别名 · 能应用`, book(), item(kind, { id: "k1" }, { title: "沈砚之", aliases: ["阿砚"] }, conceptBase));
  judge(`${kind} · 关系卡改线上的字和描述 · 能应用`, book(), item(kind, { id: "rel1" }, { value: "故交", description: "多年旧识。" }, relationBase));
  judge(`${kind} · 关系卡换两端 · 能应用`, book(), item(kind, { id: "rel1" }, { aId: "k3", bId: "k2" }, relationBase));
  judge(`${kind} · 作者改过别名`, book((work) => { work.concepts[0].aliases = ["砚哥"]; }), item(kind, { id: "k1" }, { title: "沈砚之", aliases: ["阿砚"] }, conceptBase));
  judge(`${kind} · 卡不在`, book(), item(kind, { id: "k-gone" }, { title: "沈砚之" }, { ...conceptBase, id: "k-gone" }));
  judge(`${kind} · 换两端、那一端不在`, book(), item(kind, { id: "rel1" }, { aId: "k-gone", bId: "k2" }, relationBase));
  judge(`${kind} · 概念卡给了关系卡才有的格`, book(), item(kind, { id: "k1" }, { value: "旧识" }, conceptBase));
  judge(`${kind} · 只给描述（不算一次改格）`, book(), item(kind, { id: "k1" }, { description: "新描述。" }, conceptBase));

  const recConcept = recordFrom(`${kind} · 记录 · 概念卡`, book(), item(kind, { id: "k1" }, { title: "沈砚之", aliases: ["阿砚"] }, conceptBase));
  const recRelation = recordFrom(`${kind} · 记录 · 关系卡带描述`, book(), item(kind, { id: "rel1" }, { value: "故交", description: "多年旧识。" }, relationBase));
  const recEnds = recordFrom(`${kind} · 记录 · 换两端`, book(), item(kind, { id: "rel1" }, { aId: "k3", bId: "k2" }, relationBase));
  revert(`${kind} · 概念卡 · 撤得回`, adoptedChange(kind, { id: "k1" }, { title: "沈砚之", aliases: ["阿砚"] }, conceptBase, recConcept),
    book((work) => { work.concepts[0].title = "沈砚之"; work.concepts[0].aliases = ["阿砚"]; }), null);
  revert(`${kind} · 关系卡 · 撤得回`, adoptedChange(kind, { id: "rel1" }, { value: "故交", description: "多年旧识。" }, relationBase, recRelation),
    book((work) => { work.relations[0].value = "故交"; work.relations[0].description = "多年旧识。"; }), null);
  revert(`${kind} · 采纳之后又改过`, adoptedChange(kind, { id: "k1" }, { title: "沈砚之", aliases: ["阿砚"] }, conceptBase, recConcept),
    book((work) => { work.concepts[0].title = "沈砚之"; work.concepts[0].aliases = ["砚哥"]; }), null);
  revert(`${kind} · 原来那一端不在了`, adoptedChange(kind, { id: "rel1" }, { aId: "k3", bId: "k2" }, relationBase, recEnds),
    book((work) => {
      work.relations[0].aId = "k3";
      work.relations = work.relations.filter((one) => one.id !== "rel2");
      work.concepts = work.concepts.filter((one) => one.id !== "k1");
    }), null);
}

// --- card.field_values ----------------------------------------------------

{
  const kind = "card.field_values";
  const withFields = (edit: (work: Work) => void = () => {}) => book((work) => {
    work.cardCategories.push(category("cat-p", "concept", "人物", 0, { fields: structuredClone(FIELD_DEFS) }));
    edit(work);
  });
  const initial = { exists: true, kind: "concept", id: "k1", at: null, values: { "fld-note": null }, own: { "fld-note": false } };
  const atT1 = { exists: true, kind: "concept", id: "k1", at: "t1", values: { "fld-camp": null }, own: { "fld-camp": false } };
  const payloadInitial = { at: null, values: { "fld-note": "巡夜司" } };
  const payloadT1 = { at: "t1", values: { "fld-camp": "opt-a" } };
  judge(`${kind} · 最初那一份 · 能应用`, withFields(), item(kind, { id: "k1", at: null, fields: ["fld-note"] }, payloadInitial, initial));
  judge(`${kind} · 某一刻 · 能应用`, withFields(), item(kind, { id: "k1", at: "t1", fields: ["fld-camp"] }, payloadT1, atT1));
  judge(`${kind} · 作者填过那一格`, withFields((work) => { work.concepts[0].fieldValues = { "fld-note": { "": "作者填的" } }; }),
    item(kind, { id: "k1" }, payloadInitial, initial));
  judge(`${kind} · 选项不在了`, withFields(), item(kind, { id: "k1", at: "t1" }, { at: "t1", values: { "fld-camp": "opt-gone" } }, atT1));
  judge(`${kind} · 那一刻不在`, withFields(), item(kind, { id: "k1", at: "t-gone" }, { at: "t-gone", values: { "fld-camp": "opt-a" } }, { ...atT1, at: "t-gone" }));
  judge(`${kind} · 分类里没有那一格`, book(), item(kind, { id: "k1" }, payloadInitial, initial));
  judge(`${kind} · 没给值`, withFields(), item(kind, { id: "k1" }, { at: null, values: {} }, initial));

  const recInitial = recordFrom(`${kind} · 记录 · 最初那一份`, withFields(), item(kind, { id: "k1" }, payloadInitial, initial));
  const recT1 = recordFrom(`${kind} · 记录 · 某一刻原来有自己那一行`,
    withFields((work) => { work.concepts[0].fieldValues = { "fld-camp": { t1: "opt-b" } }; }),
    item(kind, { id: "k1", at: "t1" }, payloadT1, { ...atT1, values: { "fld-camp": "opt-b" }, own: { "fld-camp": true } }));
  const recT1Inherited = recordFrom(`${kind} · 记录 · 某一刻原来接着用前面的`,
    withFields((work) => { work.concepts[0].fieldValues = { "fld-camp": { "": "opt-b" } }; }),
    item(kind, { id: "k1", at: "t1" }, payloadT1, { ...atT1, values: { "fld-camp": "opt-b" } }));

  revert(`${kind} · 最初那一份 · 撤得回（写回空值）`, adoptedChange(kind, { id: "k1" }, payloadInitial, initial, recInitial),
    withFields((work) => { work.concepts[0].fieldValues = { "fld-note": { "": "巡夜司" } }; }), null);
  revert(`${kind} · 某一刻原来有自己那一行 · 撤得回`, adoptedChange(kind, { id: "k1", at: "t1" }, payloadT1, atT1, recT1),
    withFields((work) => { work.concepts[0].fieldValues = { "fld-camp": { t1: "opt-a" } }; }), null);
  revert(`${kind} · 某一刻原来接着用前面的 · 撤回撤掉那一行`, adoptedChange(kind, { id: "k1", at: "t1" }, payloadT1, atT1, recT1Inherited),
    withFields((work) => { work.concepts[0].fieldValues = { "fld-camp": { "": "opt-b", t1: "opt-a" } }; }), null);
  revert(`${kind} · 采纳之后又改过`, adoptedChange(kind, { id: "k1", at: "t1" }, payloadT1, atT1, recT1),
    withFields((work) => { work.concepts[0].fieldValues = { "fld-camp": { t1: "opt-b" } }; }), null);
  revert(`${kind} · 那一格已经不在分类里`, adoptedChange(kind, { id: "k1", at: "t1" }, payloadT1, atT1, recT1),
    book((work) => {
      work.cardCategories.push(category("cat-p", "concept", "人物", 0, { fields: [] }));
      work.concepts[0].fieldValues = { "fld-camp": { t1: "opt-a" } };
    }), null);
}

// --- writing.rule.edit ----------------------------------------------------

{
  const kind = "writing.rule.edit";
  const withRule = (edit: (work: Work) => void = () => {}) => book((work) => {
    work.writingRules.push(writingRule("wr1", "少用形容词。"));
    edit(work);
  });
  const base = { text: "少用形容词。", enabled: true };
  const textPayload = { ruleId: "wr1", before: { text: "少用形容词。" }, after: { text: "少用形容词和副词。" } };
  judge(`${kind} · 改正文 · 能应用`, withRule(), item(kind, { ruleId: "wr1" }, textPayload, base));
  judge(`${kind} · 作者只动了首尾空白、换行 · 照能应用`, withRule((work) => { work.writingRules[0].text = "  少用形容词。\n"; }), item(kind, { ruleId: "wr1" }, textPayload, base));
  judge(`${kind} · 作者在字中间加了空格 · 算改过`, withRule((work) => { work.writingRules[0].text = "少用 形容词。"; }), item(kind, { ruleId: "wr1" }, textPayload, base));
  judge(`${kind} · 作者改过正文`, withRule((work) => { work.writingRules[0].text = "少用副词。"; }), item(kind, { ruleId: "wr1" }, textPayload, base));
  judge(`${kind} · 停用 · 能应用`, withRule(), item(kind, { ruleId: "wr1" }, { ruleId: "wr1", before: { enabled: true }, after: { enabled: false } }, base));
  judge(`${kind} · 停用、作者已经停了又开过`, withRule((work) => { work.writingRules[0].enabled = false; }),
    item(kind, { ruleId: "wr1" }, { ruleId: "wr1", before: { enabled: true }, after: { enabled: false } }, base));
  judge(`${kind} · 改适用范围 · 能应用`, withRule(), item(kind, { ruleId: "wr1" },
    { ruleId: "wr1", before: { scope: [] }, after: { scope: ["text", "outline"] } }, { ...base, scope: [] }));
  judge(`${kind} · 改适用范围、作者已经改过范围`, withRule((work) => { work.writingRules[0].scope = ["plan"]; }), item(kind, { ruleId: "wr1" },
    { ruleId: "wr1", before: { scope: [] }, after: { scope: ["text", "outline"] } }, { ...base, scope: [] }));
  judge(`${kind} · 范围里有认不出的档`, withRule(), item(kind, { ruleId: "wr1" }, { ruleId: "wr1", after: { scope: ["chat"] } }, base));
  judge(`${kind} · 守则不在`, book(), item(kind, { ruleId: "wr1" }, textPayload, base));
  judge(`${kind} · 改成空正文`, withRule(), item(kind, { ruleId: "wr1" }, { ruleId: "wr1", after: { text: "  " } }, base));

  const rec = recordFrom(`${kind} · 记录`, withRule(), item(kind, { ruleId: "wr1" }, textPayload, base));
  const one = () => adoptedChange(kind, { ruleId: "wr1" }, textPayload, base, rec);
  revert(`${kind} · 撤得回`, one(), withRule((work) => { work.writingRules[0].text = "少用形容词和副词。"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), withRule((work) => { work.writingRules[0].text = "全删了。"; }), null);
}

// --- work.title -----------------------------------------------------------

{
  const kind = "work.title";
  const base = { exists: true, title: "雾港旧事" };
  judge(`${kind} · 能应用`, book(), item(kind, {}, { title: "雾港新事" }, base));
  judge(`${kind} · 作者改过书名`, book((work) => { work.title = "雾港"; }), item(kind, {}, { title: "雾港新事" }, base));
  judge(`${kind} · 书里没有书名那一格`, book((work) => { delete (work as Partial<Work>).title; }), item(kind, {}, { title: "雾港新事" }, base));
  judge(`${kind} · 空书名`, book(), item(kind, {}, { title: " " }, base));

  const rec = recordFrom(`${kind} · 记录`, book(), item(kind, {}, { title: "雾港新事" }, base));
  const one = () => adoptedChange(kind, {}, { title: "雾港新事" }, base, rec);
  revert(`${kind} · 撤得回`, one(), book((work) => { work.title = "雾港新事"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), book((work) => { work.title = "雾港往事"; }), null);
  revert(`${kind} · 采纳之前没有书名`, adoptedChange(kind, {}, { title: "雾港新事" }, { exists: true, title: "" },
    { kind: "workTitle", before: "", after: "雾港新事" }), book((work) => { work.title = "雾港新事"; }), null);
}

// --- note.edit ------------------------------------------------------------

{
  const kind = "note.edit";
  const withNote = (edit: (work: Work) => void = () => {}) => book((work) => {
    work.notes.push(note("nt1", null, "第一条笔记。"));
    edit(work);
  });
  const payload = { noteId: "nt1", before: { body: "第一条笔记。" }, after: { body: "改过的笔记。" } };
  const base = { noteId: "nt1", before: { body: "第一条笔记。" } };
  judge(`${kind} · 能应用`, withNote(), item(kind, { noteId: "nt1" }, payload, base));
  judge(`${kind} · 作者改过笔记`, withNote((work) => { work.notes[0].body = "作者改的。"; }), item(kind, { noteId: "nt1" }, payload, base));
  judge(`${kind} · 笔记不在`, book(), item(kind, { noteId: "nt1" }, payload, base));
  judge(`${kind} · 改成空的`, withNote(), item(kind, { noteId: "nt1" }, { noteId: "nt1", after: { body: "" } }, base));

  const rec = recordFrom(`${kind} · 记录`, withNote(), item(kind, { noteId: "nt1" }, payload, base));
  const one = () => adoptedChange(kind, { noteId: "nt1" }, payload, base, rec);
  revert(`${kind} · 撤得回`, one(), withNote((work) => { work.notes[0].body = "改过的笔记。"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), withNote((work) => { work.notes[0].body = "又改了。"; }), null);
}

// --- note.folder.rename ---------------------------------------------------

{
  const kind = "note.folder.rename";
  const withFolder = (edit: (work: Work) => void = () => {}) => book((work) => {
    work.noteFolders.push(noteFolder("nf1", null, "灵感"));
    edit(work);
  });
  const payload = { folderId: "nf1", before: { title: "灵感" }, after: { title: "灵感碎片" } };
  const base = { folderId: "nf1", before: { title: "灵感" } };
  judge(`${kind} · 能应用`, withFolder(), item(kind, { folderId: "nf1" }, payload, base));
  judge(`${kind} · 作者改过名字`, withFolder((work) => { work.noteFolders[0].title = "杂记"; }), item(kind, { folderId: "nf1" }, payload, base));
  judge(`${kind} · 文件夹不在`, book(), item(kind, { folderId: "nf1" }, payload, base));
  judge(`${kind} · 空名字`, withFolder(), item(kind, { folderId: "nf1" }, { folderId: "nf1", after: { title: " " } }, base));

  const rec = recordFrom(`${kind} · 记录`, withFolder(), item(kind, { folderId: "nf1" }, payload, base));
  const one = () => adoptedChange(kind, { folderId: "nf1" }, payload, base, rec);
  revert(`${kind} · 撤得回`, one(), withFolder((work) => { work.noteFolders[0].title = "灵感碎片"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), withFolder((work) => { work.noteFolders[0].title = "杂记"; }), null);
}

// --- beat.fields ----------------------------------------------------------

{
  const kind = "beat.fields";
  const payload = { beatId: "b1", before: { title: "等信" }, after: { title: "等一封信" } };
  const base = { chapterId: "c1", before: { title: "等信" } };
  judge(`${kind} · 改名 · 能应用`, book(), item(kind, { beatId: "b1" }, payload, base));
  judge(`${kind} · 改颜色 · 能应用`, book(), item(kind, { beatId: "b1" }, { beatId: "b1", before: { color: "" }, after: { color: "#2563eb" } },
    { chapterId: "c1", before: { color: "" } }));
  judge(`${kind} · 改跟着正文长 · 能应用`, book(), item(kind, { beatId: "b2" }, { beatId: "b2", before: { tailFollowing: false }, after: { tailFollowing: true } },
    { chapterId: "c1", before: { tailFollowing: false } }));
  judge(`${kind} · 作者改过名字`, book((work) => { chapterIn(work, "c1").beats[0].title = "盼信"; }), item(kind, { beatId: "b1" }, payload, base));
  judge(`${kind} · 节拍不在`, book(), item(kind, { beatId: "b-gone" }, { ...payload, beatId: "b-gone" }, base));
  judge(`${kind} · 一次改两格`, book(), item(kind, { beatId: "b1" }, { beatId: "b1", after: { title: "等一封信", color: "#fff" } }, base));

  const rec = recordFrom(`${kind} · 记录`, book(), item(kind, { beatId: "b1" }, payload, base));
  const one = () => adoptedChange(kind, { beatId: "b1" }, payload, base, rec);
  revert(`${kind} · 撤得回`, one(), book((work) => { chapterIn(work, "c1").beats[0].title = "等一封信"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), book((work) => { chapterIn(work, "c1").beats[0].title = "盼信"; }), null);
}

// --- chapter.outline / volume.outline -------------------------------------

for (const scope of ["chapter", "volume"] as const) {
  const kind = `${scope}.outline`;
  const key = scope === "chapter" ? "chapter_id" : "volume_id";
  const id = scope === "chapter" ? "c1" : "v1";
  const target = { [key]: id };
  const payload = { outline: scope === "chapter" ? "她等到了信。" : "这一卷写雾港的雨季。" };
  const base = { exists: true, [key]: id, outline: "" };
  const setOutline = (work: Work, outline: string) => {
    if (scope === "chapter") chapterIn(work, "c1").outline = outline;
    else work.volumes[0].outline = outline;
  };
  judge(`${kind} · 能应用`, book(), item(kind, target, payload, base));
  judge(`${kind} · 作者改过`, book((work) => setOutline(work, "作者写的纲。")), item(kind, target, payload, base));
  judge(`${kind} · 不在`, book(), item(kind, { [key]: `${id}-gone` }, payload, { ...base, [key]: `${id}-gone` }));
  judge(`${kind} · base 里没有那一份`, book(), item(kind, target, payload, { exists: false, [key]: id, outline: null }));

  const rec = recordFrom(`${kind} · 记录`, book((work) => setOutline(work, "旧纲。")), item(kind, target, payload, { ...base, outline: "旧纲。" }));
  const one = () => adoptedChange(kind, target, payload, base, rec);
  revert(`${kind} · 撤得回`, one(), book((work) => setOutline(work, payload.outline)), null);
  revert(`${kind} · 采纳之后又改过`, one(), book((work) => setOutline(work, "又改了。")), null);
}

// --- story_line.rename / volume.rename ------------------------------------

{
  const kind = "story_line.rename";
  const base = { exists: true, title: "主线" };
  judge(`${kind} · 能应用`, book(), item(kind, { id: "L1" }, { title: "明线" }, base));
  judge(`${kind} · 作者改过名字`, book((work) => { work.lines[0].title = "暗线"; }), item(kind, { id: "L1" }, { title: "明线" }, base));
  judge(`${kind} · 线不在`, book(), item(kind, { id: "L-gone" }, { title: "明线" }, base));
  judge(`${kind} · 空名字`, book(), item(kind, { id: "L1" }, { title: " " }, base));

  const rec = recordFrom(`${kind} · 记录`, book(), item(kind, { id: "L1" }, { title: "明线" }, base));
  const one = () => adoptedChange(kind, { id: "L1" }, { title: "明线" }, base, rec);
  revert(`${kind} · 撤得回`, one(), book((work) => { work.lines[0].title = "明线"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), book((work) => { work.lines[0].title = "暗线"; }), null);
}

{
  const kind = "volume.rename";
  const payload = { volumeId: "v1", title: "卷一 · 雾港" };
  const base = { exists: true, title: "第一卷" };
  judge(`${kind} · 能应用`, book(), item(kind, { volumeId: "v1" }, payload, base));
  judge(`${kind} · 作者改过卷名`, book((work) => { work.volumes[0].title = "上卷"; }), item(kind, { volumeId: "v1" }, payload, base));
  judge(`${kind} · 卷不在`, book(), item(kind, { volumeId: "v-gone" }, { volumeId: "v-gone", title: "卷一 · 雾港" }, base));
  judge(`${kind} · 空卷名`, book(), item(kind, { volumeId: "v1" }, { volumeId: "v1", title: "" }, base));

  const rec = recordFrom(`${kind} · 记录`, book(), item(kind, { volumeId: "v1" }, payload, base));
  const one = () => adoptedChange(kind, { volumeId: "v1" }, payload, base, rec);
  revert(`${kind} · 撤得回`, one(), book((work) => { work.volumes[0].title = "卷一 · 雾港"; }), null);
  revert(`${kind} · 采纳之后又改过`, one(), book((work) => { work.volumes[0].title = "上卷"; }), null);
}

// --- card_category.rename -------------------------------------------------

{
  const kind = "card_category.rename";
  const withCats = (edit: (work: Work) => void = () => {}) => book((work) => {
    work.cardCategories.push(category("cat-p", "concept", "人物", 0), category("cat-o", "concept", "物件", 1));
    edit(work);
  });
  const base = { exists: true, name: "人物", cards: 2 };
  judge(`${kind} · 能应用`, withCats(), item(kind, { id: "cat-p" }, { name: "角色" }, base));
  judge(`${kind} · 作者改过名字`, withCats((work) => { work.cardCategories[0].name = "人"; }), item(kind, { id: "cat-p" }, { name: "角色" }, base));
  judge(`${kind} · 同一类里已经有那个名字`, withCats(), item(kind, { id: "cat-p" }, { name: "物件" }, base));
  judge(`${kind} · 分类不在`, book(), item(kind, { id: "cat-p" }, { name: "角色" }, base));
  judge(`${kind} · 空名字`, withCats(), item(kind, { id: "cat-p" }, { name: " " }, base));

  const rec = recordFrom(`${kind} · 记录`, withCats(), item(kind, { id: "cat-p" }, { name: "角色" }, base));
  const one = () => adoptedChange(kind, { id: "cat-p" }, { name: "角色" }, base, rec);
  // 改分类名同一类里用旧名的卡跟着改（`update_category`，同一个事务）：采纳之后那几张卡的分类也是新名字，书才是真的那样。
  const retype = (work: Work, from: string, to: string) => {
    for (const card of work.concepts) if (card.type === from) card.type = to;
  };
  revert(`${kind} · 撤得回`, one(), withCats((work) => { work.cardCategories[0].name = "角色"; retype(work, "人物", "角色"); }), null);
  revert(`${kind} · 采纳之后又改过`, one(), withCats((work) => { work.cardCategories[0].name = "人"; retype(work, "人物", "人"); }), null);
  revert(`${kind} · 旧名字又被别的分类用了`, one(), withCats((work) => {
    work.cardCategories[0].name = "角色";
    retype(work, "人物", "角色");
    work.cardCategories[1].name = "人物";
    retype(work, "物件", "人物");
  }), null);
}

// --- plan.node.ref.update -------------------------------------------------

{
  const kind = "plan.node.ref.update";
  const target = { node_id: "n1", ref_id: "r1" };
  const payload = { from_chapter_id: "c1", from_beat_id: "b1", to_chapter_id: "c2", to_beat_id: null, time_point_id: "t1" };
  const base = {
    exists: true, node_id: "n1", title: "她等到了信", ref_id: "r1", position: 0,
    from_chapter_id: "c1", from_beat_id: "b1", to_chapter_id: "c1", to_beat_id: "b2", time_point_id: null,
  };
  judge(`${kind} · 能应用`, book(), item(kind, target, payload, base));
  judge(`${kind} · 作者改过那一段的时间`, book((work) => { nodeIn(work, "n1").textRefs[0].timePointId = "t3"; }), item(kind, target, payload, base));
  judge(`${kind} · 要改到的那一章不在`, book(), item(kind, target, { ...payload, to_chapter_id: "c-gone" }, base));
  judge(`${kind} · 那一段不在`, book(), item(kind, { node_id: "n1", ref_id: "r-gone" }, payload, base));
  judge(`${kind} · 少一格`, book(), item(kind, target, { from_chapter_id: "c1", to_chapter_id: "c2" }, base));

  const rec = recordFrom(`${kind} · 记录`, book(), item(kind, target, payload, base));
  const one = () => adoptedChange(kind, target, payload, base, rec);
  revert(`${kind} · 撤得回`, one(), book((work) => {
    nodeIn(work, "n1").textRefs[0] = ref("r1", 0, ["c1", "b1"], ["c2", null], "t1");
  }), null);
  revert(`${kind} · 采纳之后又改过`, one(), book((work) => {
    nodeIn(work, "n1").textRefs[0] = ref("r1", 0, ["c1", "b1"], ["c2", null], "t2");
  }), null);
}

// --- plan.node.fields -----------------------------------------------------

{
  const kind = "plan.node.fields";
  const withTemplate = (edit: (work: Work) => void = () => {}) => book((work) => {
    work.lines[0].fields = structuredClone(FIELD_DEFS);
    edit(work);
  });
  const payload = { title: "她终于等到了信", timePointId: "t3", values: { "fld-camp": "opt-a" } };
  const base = { exists: true, title: "她等到了信", timePointId: "t2", values: {} };
  judge(`${kind} · 能应用`, withTemplate(), item(kind, { id: "n1" }, payload, base));
  judge(`${kind} · 只改标题 · 能应用`, withTemplate(), item(kind, { id: "n1" }, { title: "她终于等到了信" }, base));
  judge(`${kind} · 作者改过标题`, withTemplate((work) => { nodeIn(work, "n1").title = "信来了"; }), item(kind, { id: "n1" }, payload, base));
  judge(`${kind} · 作者填过那一格字段`, withTemplate((work) => { nodeIn(work, "n1").fieldValues = { "fld-camp": "opt-b" }; }),
    item(kind, { id: "n1" }, payload, base));
  judge(`${kind} · 要改成的时间点不在`, withTemplate(), item(kind, { id: "n1" }, { ...payload, timePointId: "t-gone" }, base));
  judge(`${kind} · 那一格不在线的模板里`, book(), item(kind, { id: "n1" }, payload, base));
  judge(`${kind} · 节点不在`, withTemplate(), item(kind, { id: "n-gone" }, payload, base));
  judge(`${kind} · 认不出的格`, withTemplate(), item(kind, { id: "n1" }, { color: "#fff" }, base));

  const rec = recordFrom(`${kind} · 记录`, withTemplate(), item(kind, { id: "n1" }, payload, base));
  const one = () => adoptedChange(kind, { id: "n1" }, payload, base, rec);
  const adoptedBook = (edit: (work: Work) => void = () => {}) => withTemplate((work) => {
    const node = nodeIn(work, "n1");
    node.title = "她终于等到了信";
    node.timePointId = "t3";
    node.fieldValues = { "fld-camp": "opt-a" };
    edit(work);
  });
  revert(`${kind} · 撤得回`, one(), adoptedBook(), null);
  revert(`${kind} · 采纳之后又改过标题`, one(), adoptedBook((work) => { nodeIn(work, "n1").title = "信来了"; }), null);
  revert(`${kind} · 采纳之后又改过那一格字段`, one(), adoptedBook((work) => { nodeIn(work, "n1").fieldValues = { "fld-camp": "opt-b" }; }), null);
  revert(`${kind} · 原来的时间点不在了`, one(), adoptedBook((work) => { work.timeNodes = work.timeNodes.filter((one) => one.id !== "t2"); }), null);
  revert(`${kind} · 那一格不在模板里了`, one(), adoptedBook((work) => { work.lines[0].fields = []; }), null);
}


// ===========================================================================
// 第 4 批：正文替换 / 插入 2 类（单子 order-adopt-b4）
//
// 一章专门的书（`c5`，第二卷第二章：五段、三个节拍各占几段、一个没定范围）。判定、记录、撤回三段照前三批；另冻一段 `chapterWrites`：每一条能写的
// `apply`（判定交出来的、撤回交出来的）写完以后这一章整组节拍范围——由前端 `shiftBeatRangesAtEdits` 现算（同 `session.setDraftText(…, "located")`
// 那一下：`beatOffsets` / `rangesOf`），后端 `adopt_text.ranges_after` 逐条比（CONTROL 11-26 定 B：别两边各写各的期望值）。
// `records` 这一批是前端 `applicationOf` 的 `chapter` 那一支删掉之前拿它现算冻住的，之后同前三批原样带上冻住的那一份（`textRecord`）。
// ===========================================================================

type ChapterWriteCase = { name: string; work: Work; apply: ChangeApply | UndoApply; expect: { beatId: string; range: { start: number; end: number } | null }[] };
const chapterWrites: ChapterWriteCase[] = [];

const T5 = ["雾从海上来。", "码头的灯一盏盏亮了。", "沈砚把信折好。", "他想起三年前那一夜。", "码头的灯一盏盏亮了。"].join("\n");
const P5 = T5.split("\n");

/** 照 `text` 现切的段落给 c5 的三个节拍定范围：b5 第 1–2 段、b6 第 3 段、b7 第 4–5 段（段数不够的那一头截到最后一段），b8 没定范围。 */
function beatsFor(text: string): Beat[] {
  const rows = manuscriptParagraphRanges(text);
  const at = (index: number) => rows[Math.min(index, rows.length - 1)];
  if (rows.length === 0) return [beat("b5", 0, "起雾", null, null), beat("b8", 1, "没落位", null, null)];
  return [
    beat("b5", 0, "起雾", at(0).from, at(1).to),
    beat("b6", 1, "折信", at(2).from, at(2).to),
    beat("b7", 2, "旧事", at(3).from, at(4).to),
    beat("b8", 3, "没落位", null, null),
  ].filter((one, index, all) => index === 0 || one.range === null || (all[index - 1].range?.end ?? 0) < (one.range?.start ?? 0));
}

/** 加一章 c5（第二卷第二章）：`text` 是这一章现在的正文，节拍照它定范围（`beats` 给了就用给的）。 */
function withC5(text: string, beats?: Beat[]): Work {
  return book((work) => { work.chapters.push(chapter("c5", 1, "雾港", text, null, beats ?? beatsFor(text), "v2")); });
}

const c5Base = (text = T5): Record<string, unknown> => ({ exists: true, chapter_id: "c5", text });

/** 照前端 `setDraftText(…, "located")` 那一下算写完以后这一章整组节拍范围（`session.tsx`：`beatOffsets` / `rangesOf` / `shiftBeatRangesAtEdits`）。 */
function writeRanges(name: string, work: Work, apply: ChangeApply | UndoApply | null): void {
  if (apply === null || apply.to !== "chapter" || apply.edits === undefined) return;
  const holder = work.chapters.find((one) => one.id === apply.chapterId);
  if (holder === undefined || holder.beats.length === 0) return;
  const offsets = holder.beats.map((one) => ({ id: one.id, start: one.range?.start ?? 0, end: one.range?.end ?? 0 }));
  const current = Object.fromEntries(holder.beats.map((one) => [one.id, one.range]));
  const { ranges } = shiftBeatRangesAtEdits(apply.text, apply.edits, offsets, current, null);
  chapterWrites.push({ name, work, apply, expect: holder.beats.map((one) => ({ beatId: one.id, range: ranges[one.id] ?? null })) });
}

/** 判一条、能写的那一份顺手冻进 `chapterWrites`。 */
function judgeText(name: string, work: Work, one: ChangeItemView): ChangeApply | null {
  judge(name, work, one);
  const frozen = cases[cases.length - 1].expect.apply;
  writeRanges(name, work, frozen);
  return frozen;
}

/**
 * 记录：照名字取冻住的那一条（同第 3 批 `recordFrom`）。这一批的 `records` 是删掉前端 `applicationOf` 的 `chapter` 那一支之前拿它现算冻住的；之后
 * 记录在后端拼（`adopt_text.record`），前端跑不出来了。`_before` / `_apply` 留着：哪一份书、哪一条判定跑出来的，读用例时对得上。
 */
function textRecord(name: string, _before: Work, _apply: ChangeApply): Record<string, unknown> {
  // 不调 `item()`：它给条目编号，多调一次后面每一条用例的 id 都跟着挪。
  return recordFrom(name, _before, {} as ChangeItemView);
}

function revertText(name: string, one: ChangeItemView, now: Work): void {
  revert(name, one, now, null);
  const frozen = undo[undo.length - 1].expect.apply;
  writeRanges(name, now, frozen);
}

// --- text.replace ---------------------------------------------------------

{
  const kind = "text.replace";
  const anchor = (text: string, proposed: string, base = c5Base(), chapterId = "c5") =>
    item(kind, { chapter_id: chapterId, anchor: text }, { text: proposed }, base);
  const span = (form: "replace" | "delete", from: number, to: number, extra: Record<string, unknown>, proposed: string) =>
    item(kind, { chapter_id: "c5", [`${form}_from`]: from, [`${form}_to`]: to, ...extra }, { text: proposed }, c5Base());
  const texts = (from: number, to: number) => P5.slice(from - 1, to);
  const head = (paragraph: number) => [...P5[paragraph - 1]].slice(0, 4).join("");

  // 锚点那一路（老写法）
  const ready = judgeText(`${kind} · 锚点 · 能应用`, withC5(T5), anchor("沈砚把信折好", "沈砚把信收进怀里"));
  judgeText(`${kind} · 锚点 · 那一段在提议之后改过`, withC5(T5), anchor("沈砚把信折好", "沈砚把信收进怀里", c5Base(T5.replace("沈砚把信折好。", "沈砚把信折好，叹了口气。"))));
  judgeText(`${kind} · 锚点 · 提议那一刻的正文里找不到锚点`, withC5(T5), anchor("沈砚把信折好", "沈砚把信收进怀里", c5Base("另一份正文。")));
  judgeText(`${kind} · 锚点 · 不止一处`, withC5(T5), anchor("码头的灯", "港口的灯"));
  judgeText(`${kind} · 锚点 · 一处都找不到`, withC5(T5), anchor("没有这一句", "替换"));
  judgeText(`${kind} · 锚点 · 那一章不在`, withC5(T5), anchor("雾从海上来", "雾", { exists: true, chapter_id: "c9", text: "x" }, "c9"));
  judgeText(`${kind} · 锚点 · 提议那一刻就没有这一章`, withC5(T5), anchor("雾从海上来", "雾", { exists: false, chapter_id: "c5" }));
  judgeText(`${kind} · 锚点是空串`, withC5(T5), anchor("", "雾"));
  judgeText(`${kind} · 没给新正文`, withC5(T5), item(kind, { chapter_id: "c5", anchor: "雾从海上来" }, {}, c5Base()));
  const emoji = ["雾从海上来🌊。", "码头的灯😀一盏盏亮了。", "沈砚把信折好。"].join("\n");
  // 两个码元的字：换成的那一个和原来那一个高位不同（😀→🌙）。共用高位的（😀→🔥）前端掐公共前缀会切开代理对，记录里留下半个字、存不进协作库；
  // 后端拼记录不切对子（`adopt_text.record`），那一种只有后端那一份测试（`test_adopt_text.py`）。
  judgeText(`${kind} · 锚点 · 两个码元的字`, withC5(emoji), item(kind, { chapter_id: "c5", anchor: "灯😀一盏" }, { text: "灯🌙一盏" }, c5Base(emoji)));
  judgeText(`${kind} · 锚点 · 跨两段`, withC5(T5), anchor("亮了。\n沈砚", "亮了。\n\n沈砚"));

  // 段号那一路：替换
  judgeText(`${kind} · 替换第 3 段 · 原文一字不差`, withC5(T5), span("replace", 3, 3, { head: head(3), paragraph_texts: texts(3, 3) }, "沈砚把信撕了。"));
  judgeText(`${kind} · 替换第 2–3 段 · 第 3 段在提议之后改过`, withC5(T5.replace("沈砚把信折好。", "沈砚把信折好，揣进袖里。")),
    span("replace", 2, 3, { head: head(2), paragraph_texts: texts(2, 3) }, "灯灭了。\n信也烧了。"));
  judgeText(`${kind} · 替换第 3 段 · 前面多了一段，原文挪到第 4 段`, withC5(`新加的一段。\n${T5}`), span("replace", 3, 3, { head: head(3), paragraph_texts: texts(3, 3) }, "沈砚把信撕了。"));
  judgeText(`${kind} · 替换第 7 段 · 越界、原文也找不回`, withC5(T5), span("replace", 7, 7, { head: "不在", paragraph_texts: ["不在的一段。"] }, "x"));
  judgeText(`${kind} · 替换第 4–3 段 · 倒着写`, withC5(T5), span("replace", 4, 3, { head: head(4), paragraph_texts: [] }, "x"));
  judgeText(`${kind} · 替换第 3 段 · 老条目没记原文、校验头对得上`, withC5(T5), span("replace", 3, 3, { head: head(3) }, "沈砚把信撕了。"));
  judgeText(`${kind} · 替换第 3 段 · 老条目没记原文、校验头对不上`, withC5(T5), span("replace", 3, 3, { head: "作者改过" }, "沈砚把信撕了。"));
  judgeText(`${kind} · 替换第 3 段 · 老条目没带校验头`, withC5(T5), span("replace", 3, 3, {}, "沈砚把信撕了。"));
  judgeText(`${kind} · 替换第 9 段 · 老条目越界`, withC5(T5), span("replace", 9, 9, { head: "x" }, "x"));
  // 段号那一路：删除（连一处接缝一起删的三种）
  judgeText(`${kind} · 删除第 3 段 · 后面还有段`, withC5(T5), span("delete", 3, 3, { head: head(3), paragraph_texts: texts(3, 3) }, ""));
  judgeText(`${kind} · 删除第 5 段 · 最后一段`, withC5(T5), span("delete", 5, 5, { head: head(5), paragraph_texts: texts(5, 5) }, ""));
  const lone = "只有这一段。\n";
  judgeText(`${kind} · 删除第 1 段 · 整章删光`, withC5(lone), item(kind, { chapter_id: "c5", delete_from: 1, delete_to: 1, head: "只有这一", paragraph_texts: ["只有这一段。"] }, { text: "" }, c5Base(lone)));
  judgeText(`${kind} · 段号两种写法一起来`, withC5(T5), item(kind, { chapter_id: "c5", replace_from: 3, replace_to: 3, delete_from: 4, delete_to: 4, head: head(3) }, { text: "x" }, c5Base()));
  judgeText(`${kind} · 段号那一路 · 那一章不在`, withC5(T5), item(kind, { chapter_id: "c9", replace_from: 1, replace_to: 1, head: "雾从海上" }, { text: "x" }, { exists: true, chapter_id: "c9", text: "x" }));

  // 记录、撤回
  const before = withC5(T5);
  const rec = textRecord(`${kind} · 记录 · 锚点`, before, ready as ChangeApply);
  const adoptedText = (ready as { text: string }).text;
  const one = () => item(kind, { chapter_id: "c5", anchor: "沈砚把信折好" }, { text: "沈砚把信收进怀里" }, c5Base(), { status: "adopted", application: rec, adoptedAt: "2026-11-26T00:00:00Z" });
  revertText(`${kind} · 撤得回`, one(), withC5(adoptedText));
  revertText(`${kind} · 撤得回 · 前面又多写了一段`, one(), withC5(`作者后来加的一段。\n${adoptedText}`));
  revertText(`${kind} · 采纳之后那一处又改过`, one(), withC5(adoptedText.replace("沈砚把信收进怀里", "沈砚把信扔进海里")));
  revertText(`${kind} · 改后那一截连着前后文出现了两处`, one(), withC5(`${adoptedText}\n${adoptedText}`));
  revertText(`${kind} · 那一章不在了`, one(), book());
  const emojiBefore = withC5(emoji);
  const emojiApply = cases.find((one) => one.name === `${kind} · 锚点 · 两个码元的字`)?.expect.apply ?? null;
  const emojiRec = textRecord(`${kind} · 记录 · 两个码元的字`, emojiBefore, emojiApply as ChangeApply);
  revertText(`${kind} · 撤得回 · 两个码元的字`, item(kind, { chapter_id: "c5", anchor: "灯😀一盏" }, { text: "灯🌙一盏" }, c5Base(emoji),
    { status: "adopted", application: emojiRec, adoptedAt: "2026-11-26T00:00:00Z" }), withC5((emojiApply as { text: string }).text));
}

// --- text.insert ----------------------------------------------------------

{
  const kind = "text.insert";
  const after = (index: number, head: string | null, proposed: string) =>
    item(kind, { chapter_id: "c5", after_paragraph: index, ...(head === null ? {} : { head }) }, { text: proposed }, c5Base());
  const legacy = (proposed: string, base = c5Base(), chapterId = "c5") => item(kind, { chapter_id: chapterId, anchor: "" }, { text: proposed }, base);

  const ready = judgeText(`${kind} · 插在第 2 段后`, withC5(T5), after(2, "码头的灯", "潮水退了。"));
  judgeText(`${kind} · 插在全章最前`, withC5(T5), after(0, "", "那年冬天。"));
  judgeText(`${kind} · 插在第 3 段后 · 正好落在下一个节拍起点上`, withC5(T5), after(3, "沈砚把信", "他把信揣进怀里。"));
  judgeText(`${kind} · 插在最后一段后`, withC5(T5), after(5, "码头的灯", "夜深了。"));
  judgeText(`${kind} · 插在第 9 段后 · 越界`, withC5(T5), after(9, "x", "x"));
  judgeText(`${kind} · 插在第 3 段后 · 校验头对不上`, withC5(T5), after(3, "作者改过", "x"));
  judgeText(`${kind} · 插在第 3 段后 · 没带校验头`, withC5(T5), after(3, null, "x"));
  const emoji = ["雾从海上来🌊。", "码头的灯😀一盏盏亮了。", "沈砚把信折好。"].join("\n");
  judgeText(`${kind} · 插在第 1 段后 · 两个码元的字`, withC5(emoji), item(kind, { chapter_id: "c5", after_paragraph: 1, head: "雾从海上" }, { text: "🌙夜里起风。" }, c5Base(emoji)));
  judgeText(`${kind} · 老写法 · 追加到章末`, withC5(T5), legacy("\n天亮了。"));
  judgeText(`${kind} · 老写法 · 这一章在提议之后改过`, withC5(`${T5}\n作者后来写的。`), legacy("\n天亮了。"));
  judgeText(`${kind} · 老写法 · 那一章不在`, withC5(T5), legacy("x", { exists: true, chapter_id: "c9", text: "x" }, "c9"));
  judgeText(`${kind} · 老写法 · 提议那一刻就没有这一章`, withC5(T5), legacy("x", { exists: false, chapter_id: "c5" }));
  judgeText(`${kind} · 没给新正文`, withC5(T5), item(kind, { chapter_id: "c5", after_paragraph: 2, head: "码头的灯" }, {}, c5Base()));
  judgeText(`${kind} · 段号两种写法一起来 · 落回老写法追加到章末`, withC5(T5), item(kind, { chapter_id: "c5", after_paragraph: 2, replace_from: 3, replace_to: 3, head: "码头的灯" }, { text: "\nx" }, c5Base()));

  const before = withC5(T5);
  const rec = textRecord(`${kind} · 记录 · 插在第 2 段后`, before, ready as ChangeApply);
  const adoptedText = (ready as { text: string }).text;
  const one = () => item(kind, { chapter_id: "c5", after_paragraph: 2, head: "码头的灯" }, { text: "潮水退了。" }, c5Base(), { status: "adopted", application: rec, adoptedAt: "2026-11-26T00:00:00Z" });
  revertText(`${kind} · 撤得回`, one(), withC5(adoptedText));
  revertText(`${kind} · 采纳之后那一段又改过`, one(), withC5(adoptedText.replace("潮水退了。", "潮水涨了。")));
  // 整章从空写起：记录里前后文、改前都是空串，撤回只在这一章现在也是空的时候撤（D42 那一支）。
  const empty = withC5("");
  const whole = judgeText(`${kind} · 老写法 · 空章追加`, empty, legacy("第一句。", c5Base("")));
  const wholeRec = textRecord(`${kind} · 记录 · 空章追加`, empty, whole as ChangeApply);
  const blankOne = () => item(kind, { chapter_id: "c5", anchor: "" }, { text: "第一句。" }, c5Base(""), { status: "adopted", application: { ...wholeRec, after: "", contextBefore: "", contextAfter: "" }, adoptedAt: "2026-11-26T00:00:00Z" });
  revertText(`${kind} · 记录全空 · 这一章现在也是空的`, blankOne(), withC5(""));
  revertText(`${kind} · 记录全空 · 这一章现在有字`, blankOne(), withC5("有字了。"));
}

// ---- 第 5 批 · 挪动（agent-moves）-------------------------------------------
//
// 采纳搬到后端第 5 批（单子 order-adopt-b5）挪动那十一类：chapter.move、beat.move、volume.move、story_line.move、card_category.move、material.move、
// time.point.move、plan.node.move、note.move、note.folder.move、beat.range。判定、记录、撤回三段照前四批；另冻一段 `groupOrders`：挪动那几类整组的新先后
// 由前端拼整组那几个函数现算（`VariantAWrite` 的 `chapterOrderFor` / `beatOrderFor` / `orderAfter`、`slotFor` + 会话 `planTimeMove`；那几个是组件里的闭包、
// 不导出，这里照它们一行一行拿同几个 `model.ts` 函数拼——`chapterPositionAfter` / `chapterSiblings` / `positionAfterByPosition` / `positionAfter` +
// `moveTimeNode`），后端写事务里现拼的那一份（`adopt_moves`）逐条比（CONTROL 11-27：别两边各写各的期望值）。
//
// `records` 这一批还是前端 `applicationOf` 现算的（这十一支前端还没删）：同名的冻住那一条照新算的替换；等第 4 步删掉那几支、现算出来是 `null` 了，原样留着
// 冻住的那一条（同第 3、4 批 `recordFrom`）。后端那一路的记录照写事务里读的那两份拼（Receipt 的 `workBefore` / `workAfter`），这里的 `receipt` 不带它们，
// 后端照用例给的 `before` / `after` 拼，同一个口径。

type GroupOrderCase = { name: string; work: Work; apply: ChangeApply | UndoApply; expect: { group: string[]; vacated?: string[] } };
const groupOrders: GroupOrderCase[] = [];

/** 第 5 批挪动那几类的那一本书：原书加两条线、一个 L2 上的节点、第二个时间分组、四个分类、三份参考资料、三个笔记文件夹、两条笔记、第三卷、c1 第三拍。 */
function movesBook(edit: (work: Work) => void = () => {}): Work {
  return book((work) => {
    work.volumes.push({ id: "v3", position: 2, title: "第三卷", outline: "" });
    chapterIn(work, "c1").beats.push(beat("b4", 2, "回信", null, null));
    work.lines.push(line("L2", 1, "感情线", "#3cb371"), line("L3", 2, "暗线", "#d49a18"));
    work.nodes.push({ ...node("n4", null, 0, "旧信重现", null, []), lineId: "L2" });
    work.timeNodes.push(
      { id: "f2", parentId: null, position: 2, kind: "folder", title: "暮春", description: "" },
      { id: "t4", parentId: "f2", position: 0, kind: "point", title: "谷雨", description: "" },
    );
    // 分类名照卡上用着的那几个起（人物、物件、人物关系）：后端建书时会给卡上用到、清单里没有的名字补一个分类，名字对上就不补。
    work.cardCategories.push(
      category("cat-a", "concept", "人物", 0),
      category("cat-b", "concept", "物件", 1),
      category("cat-c", "concept", "地点", 2),
      category("cat-r", "relation", "人物关系", 0),
    );
    work.materials.push(material("m1", 0, "港口图"), material("m2", 1, "潮汐表"), material("m3", 2, "旧信抄本"));
    work.noteFolders.push(noteFolder("nf1", null, "人物"), noteFolder("nf2", "nf1", "沈砚"), noteFolder("nf3", null, "地点"));
    work.notes.push(note("no1", "nf1", "沈砚怕水。"), note("no2", null, "雾港在北。"));
    edit(work);
  });
}

/** 一组照给的先后从 0 编号（同会话那一层挪完以后那一份）。 */
function placeRows<T extends { id: string; position: number }>(rows: T[], order: readonly string[]): void {
  order.forEach((id, index) => {
    const row = rows.find((one) => one.id === id);
    if (row === undefined) throw new Error(`no row ${id}`);
    row.position = index;
  });
}

function chaptersAt(work: Work, volumeId: string | null, order: readonly string[]): void {
  order.forEach((id, index) => {
    const one = chapterIn(work, id);
    one.volumeId = volumeId;
    one.position = index;
  });
}

function timeAt(work: Work, parentId: string | null, order: readonly string[]): void {
  order.forEach((id, index) => {
    const one = work.timeNodes.find((row) => row.id === id);
    if (one === undefined) throw new Error(`no time node ${id}`);
    one.parentId = parentId;
    one.position = index;
  });
}

function planAt(work: Work, lineId: string, parentId: string | null, order: readonly string[]): void {
  order.forEach((id, index) => {
    const one = nodeIn(work, id);
    one.lineId = lineId;
    one.parentId = parentId;
    one.position = index;
  });
}

function beatsAt(work: Work, chapterId: string, order: readonly string[]): void {
  placeRows(chapterIn(work, chapterId).beats, order);
}

function beatIn(work: Work, beatId: string): Beat {
  for (const one of work.chapters) {
    const found = one.beats.find((row) => row.id === beatId);
    if (found !== undefined) return found;
  }
  throw new Error(`no beat ${beatId}`);
}

const NO_RECEIPT: ApplyReceipt = { createdId: null };

/**
 * 记录：照前端 `applicationOf` 现算（这十一支还在），同名冻住的那一条换成新算的；现算出来是 `null`、冻住的那一条不是（前端那几支已经删了）就原样留着
 * 冻住的那一条（见这一段抬头）。
 */
function moveRecord(name: string, apply: ChangeApply, before: Work, after: Work, receipt: ApplyReceipt = NO_RECEIPT): Record<string, unknown> | null {
  const fresh = applicationOf(apply, undoWorkOf(before), undoWorkOf(after), receipt) as Record<string, unknown> | null;
  const at = records.findIndex((old) => old.name === name);
  if (at >= 0 && fresh === null && records[at].expect !== null) return records[at].expect as Record<string, unknown>;
  const row: RecordCase = { name, apply, before, after, receipt: { tombstoneId: null, ...receipt }, expect: fresh };
  if (at >= 0) records[at] = row;
  else records.push(row);
  return fresh;
}

function adoptedMove(kind: string, target: Record<string, unknown>, payload: Record<string, unknown>, base: Record<string, unknown>,
  application: Record<string, unknown> | null): ChangeItemView {
  if (application === null) throw new Error(`${kind}：记录是 null，拿不来撤回`);
  return item(kind, target, payload, base, { status: "adopted", application, adoptedAt: "2026-11-27T00:00:00Z" });
}

/** 判一条，交回它的 `apply`（记录、整组先后那两段接着用）。 */
function judgeMove(name: string, work: Work, one: ChangeItemView): ChangeApply | null {
  judge(name, work, one);
  return cases[cases.length - 1].expect.apply;
}

/** 撤回判一条，交回它的 `apply`。 */
function revertMove(name: string, one: ChangeItemView, now: Work): UndoApply | null {
  revert(name, one, now, null);
  return undo[undo.length - 1].expect.apply;
}

/** 按 `position` 排的一组去掉它、插在 `afterId` 后面（`VariantAWrite` 的 `orderAfter`，卷、线、分类、资料四类）。 */
function orderAfterLike(rows: readonly { id: string; position: number }[], id: string, afterId: string | null): string[] {
  const rest = rows.filter((one) => one.id !== id);
  const slot = rest.length === rows.length ? null : positionAfterByPosition(rest, afterId);
  if (slot === null) throw new Error(`落不下：${id} 排在 ${afterId ?? "最前"} 后面`);
  const order = [...rest].sort((a, b) => a.position - b.position).map((one) => one.id);
  order.splice(slot, 0, id);
  return order;
}

/** 前端那几个拼整组的函数现算挪完以后的整组（见这一段抬头）。挪时间点另交原来那一组补齐以后的先后（`vacatedIds`）。 */
function frontendGroupOrder(work: Work, apply: ChangeApply | UndoApply): { group: string[]; vacated?: string[] } {
  switch (apply.to) {
    case "chapterMove": {
      // `chapterOrderFor`
      const rest = work.chapters.filter((one) => one.id !== apply.chapterId);
      const slot = rest.length === work.chapters.length ? null : chapterPositionAfter(rest, apply.volumeId, apply.afterId);
      if (slot === null) throw new Error("chapterOrderFor 落不下");
      const order = chapterSiblings(rest, apply.volumeId).map((one) => one.id);
      order.splice(slot, 0, apply.chapterId);
      return { group: order };
    }
    case "beatMove": {
      // `beatOrderFor`
      const beats = chapterIn(work, apply.chapterId).beats;
      const rest = beats.filter((one) => one.id !== apply.beatId);
      const slot = rest.length === beats.length ? null : positionAfterByPosition(rest, apply.afterId);
      if (slot === null) throw new Error("beatOrderFor 落不下");
      const order = [...rest].sort((a, b) => a.position - b.position).map((one) => one.id);
      order.splice(slot, 0, apply.beatId);
      return { group: order };
    }
    case "volumeMove":
      return { group: orderAfterLike(work.volumes, apply.volumeId, apply.afterId) };
    case "storyLineMove":
      return { group: orderAfterLike(work.lines, apply.id, apply.afterId) };
    case "materialMove":
      return { group: orderAfterLike(work.materials, apply.materialId, apply.afterId) };
    case "cardCategoryMove": {
      const category = work.cardCategories.find((one) => one.id === apply.id);
      if (category === undefined) throw new Error("分类不在");
      return { group: orderAfterLike(work.cardCategories.filter((one) => one.kind === category.kind), apply.id, apply.afterId) };
    }
    case "timePointMove": {
      // `slotFor` + 会话 `planTimeMove`（`moveTimeNode` 之后 `timeSiblingOrder`）
      const slot = positionAfter(work.timeNodes, apply.parentId, apply.afterId);
      if (slot === null) throw new Error("slotFor 落不下");
      const node = work.timeNodes.find((one) => one.id === apply.id);
      if (node === undefined) throw new Error("时间点不在");
      const moved = moveTimeNode(work.timeNodes, apply.id, apply.parentId, slot);
      const order = (parentId: string | null) =>
        moved.filter((one) => one.parentId === parentId).sort((a, b) => a.position - b.position).map((one) => one.id);
      return node.parentId === apply.parentId ? { group: order(apply.parentId) } : { group: order(apply.parentId), vacated: order(node.parentId) };
    }
    default:
      throw new Error(`不是整组那几类：${apply.to}`);
  }
}

function groupOrder(name: string, work: Work, apply: ChangeApply | UndoApply | null): void {
  if (apply === null) throw new Error(`${name}：没有 apply`);
  groupOrders.push({ name, work, apply, expect: frontendGroupOrder(work, apply) });
}

// --- chapter.move ---------------------------------------------------------

{
  const kind = "chapter.move";
  const V1 = { volumeId: "v1", siblings: ["c1", "c2", "c3"] };
  const pick = (chapterId: string, volumeId: string | null, afterId: string | null) =>
    item(kind, { chapterId }, { chapterId, volumeId, afterId }, V1);
  const same = judgeMove(`${kind} · 同一卷里挪到另一章后面`, movesBook(), pick("c3", "v1", "c1"));
  const cross = judgeMove(`${kind} · 挪进另一卷`, movesBook(), pick("c1", "v2", "c4"));
  const front = judgeMove(`${kind} · 挪到卷首`, movesBook(), pick("c3", "v1", null));
  const out = judgeMove(`${kind} · 挪到不分卷那一组`, movesBook(), pick("c2", null, null));
  const swapped = movesBook((work) => chaptersAt(work, "v1", ["c2", "c1", "c3"]));
  const reordered = judgeMove(`${kind} · 提议之后作者换过同卷别的章的先后（不比 base，照样能应用）`, swapped, pick("c3", "v1", "c1"));
  judgeMove(`${kind} · 章已经不在`, movesBook(), pick("c9", "v1", "c1"));
  judgeMove(`${kind} · 目标卷已经不在`, movesBook(), pick("c1", "v9", null));
  judgeMove(`${kind} · 排在它自己后面`, movesBook(), pick("c2", "v1", "c2"));
  judgeMove(`${kind} · 落点那一章在别的卷`, movesBook(), pick("c3", "v1", "c4"));
  judgeMove(`${kind} · 落点那一章已经不在`, movesBook((work) => dropChapter(work, "c1")), pick("c3", "v1", "c1"));
  judgeMove(`${kind} · payload 没有 volumeId`, movesBook(), item(kind, { chapterId: "c3" }, { chapterId: "c3", afterId: "c1" }, V1));
  judgeMove(`${kind} · chapterId 是空串`, movesBook(), pick("", "v1", null));

  groupOrder(`${kind} · 同一卷里挪`, movesBook(), same);
  groupOrder(`${kind} · 挪进另一卷`, movesBook(), cross);
  groupOrder(`${kind} · 挪到卷首`, movesBook(), front);
  groupOrder(`${kind} · 挪到不分卷那一组`, movesBook(), out);
  groupOrder(`${kind} · 作者同时换过同卷别的章的先后`, swapped, reordered);

  const sameAfter = movesBook((work) => chaptersAt(work, "v1", ["c1", "c3", "c2"]));
  const sameRec = moveRecord(`${kind} · 记录 · 同一卷里`, same as ChangeApply, movesBook(), sameAfter);
  const crossAfter = movesBook((work) => {
    chaptersAt(work, "v1", ["c2", "c3"]);
    chaptersAt(work, "v2", ["c4", "c1"]);
  });
  const crossRec = moveRecord(`${kind} · 记录 · 挪进另一卷`, cross as ChangeApply, movesBook(), crossAfter);
  moveRecord(`${kind} · 记录 · 写完目标那一组里没有它`, cross as ChangeApply, movesBook(), movesBook());
  moveRecord(`${kind} · 记录 · 按下那一刻章已经不在`, { to: "chapterMove", chapterId: "c9", volumeId: "v1", afterId: null }, movesBook(), movesBook());
  const outOfV2: ChangeApply = { to: "chapterMove", chapterId: "c4", volumeId: "v1", afterId: "c3" };
  const v2Emptied = movesBook((work) => chaptersAt(work, "v1", ["c1", "c2", "c3", "c4"]));
  const outRec = moveRecord(`${kind} · 记录 · 挪空了原来那一卷`, outOfV2, movesBook(), v2Emptied);

  const one = (rec: Record<string, unknown> | null, chapterId = "c3") =>
    adoptedMove(kind, { chapterId }, { chapterId, volumeId: "v1", afterId: "c1" }, V1, rec);
  const back = revertMove(`${kind} · 撤得回 · 同一卷里`, one(sameRec), sameAfter);
  revertMove(`${kind} · 撤不回 · 采纳之后同卷又排过`, one(sameRec), movesBook((work) => chaptersAt(work, "v1", ["c3", "c1", "c2"])));
  revertMove(`${kind} · 撤不回 · 章现在在别的卷`, one(sameRec), movesBook((work) => {
    chaptersAt(work, "v1", ["c1", "c2"]);
    chaptersAt(work, "v2", ["c4", "c3"]);
  }));
  const crossBack = revertMove(`${kind} · 撤得回 · 挪进另一卷`, one(crossRec, "c1"), crossAfter);
  revertMove(`${kind} · 撤不回 · 原来那一卷后来又排过`, one(crossRec, "c1"), movesBook((work) => {
    chaptersAt(work, "v1", ["c3", "c2"]);
    chaptersAt(work, "v2", ["c4", "c1"]);
  }));
  revertMove(`${kind} · 撤不回 · 原来那一卷删掉了`, one(outRec, "c4"), movesBook((work) => {
    chaptersAt(work, "v1", ["c1", "c2", "c3", "c4"]);
    work.volumes = work.volumes.filter((row) => row.id !== "v2");
  }));
  groupOrder(`${kind} · 撤回 · 同一卷里挪回去`, sameAfter, back);
  groupOrder(`${kind} · 撤回 · 挪回原来那一卷`, crossAfter, crossBack);
}

// --- beat.move ------------------------------------------------------------

{
  const kind = "beat.move";
  const C1 = { chapterId: "c1", siblings: ["b1", "b2", "b4"] };
  const pick = (beatId: string, chapterId: string, afterId: string | null) => item(kind, { beatId }, { beatId, chapterId, afterId }, C1);
  const later = judgeMove(`${kind} · 挪到另一拍后面`, movesBook(), pick("b1", "c1", "b2"));
  const front = judgeMove(`${kind} · 挪到本章最前`, movesBook(), pick("b4", "c1", null));
  judgeMove(`${kind} · 那一章已经不在`, movesBook(), pick("b1", "c9", null));
  judgeMove(`${kind} · 节拍已经不在`, movesBook(), pick("b8", "c1", null));
  judgeMove(`${kind} · 节拍不在这一章`, movesBook(), pick("b3", "c1", null));
  judgeMove(`${kind} · 排在它自己后面`, movesBook(), pick("b2", "c1", "b2"));
  judgeMove(`${kind} · 落点那一拍在别的章`, movesBook(), pick("b1", "c1", "b3"));
  judgeMove(`${kind} · payload 没有 afterId`, movesBook(), item(kind, { beatId: "b1" }, { beatId: "b1", chapterId: "c1" }, C1));
  judgeMove(`${kind} · chapterId 是空串`, movesBook(), pick("b1", "", null));

  groupOrder(`${kind} · 挪到另一拍后面`, movesBook(), later);
  groupOrder(`${kind} · 挪到本章最前`, movesBook(), front);

  const after = movesBook((work) => beatsAt(work, "c1", ["b2", "b1", "b4"]));
  const rec = moveRecord(`${kind} · 记录`, later as ChangeApply, movesBook(), after);
  moveRecord(`${kind} · 记录 · 按下那一刻节拍已经不在`, { to: "beatMove", beatId: "b8", chapterId: "c1", afterId: null }, movesBook(), movesBook());
  const one = () => adoptedMove(kind, { beatId: "b1" }, { beatId: "b1", chapterId: "c1", afterId: "b2" }, C1, rec);
  const back = revertMove(`${kind} · 撤得回`, one(), after);
  revertMove(`${kind} · 撤不回 · 采纳之后本章又排过`, one(), movesBook((work) => beatsAt(work, "c1", ["b4", "b2", "b1"])));
  revertMove(`${kind} · 撤不回 · 那一章已经不在`, one(), movesBook((work) => dropChapter(work, "c1")));
  groupOrder(`${kind} · 撤回`, after, back);
}

// --- volume.move / story_line.move / material.move / card_category.move -----

{
  const kind = "volume.move";
  const base = { siblings: ["v1", "v2", "v3"] };
  const pick = (volumeId: string, afterId: string | null) => item(kind, { volumeId }, { volumeId, afterId }, base);
  const later = judgeMove(`${kind} · 挪到另一卷后面`, movesBook(), pick("v1", "v2"));
  const front = judgeMove(`${kind} · 挪到最前`, movesBook(), pick("v3", null));
  judgeMove(`${kind} · 卷已经不在`, movesBook(), pick("v9", null));
  judgeMove(`${kind} · 排在它自己后面`, movesBook(), pick("v2", "v2"));
  judgeMove(`${kind} · 落点那一卷已经不在`, movesBook(), pick("v1", "v9"));
  judgeMove(`${kind} · payload 没有 afterId`, movesBook(), item(kind, { volumeId: "v1" }, { volumeId: "v1" }, base));
  judgeMove(`${kind} · volumeId 是空串`, movesBook(), pick("", null));
  groupOrder(`${kind} · 挪到另一卷后面`, movesBook(), later);
  groupOrder(`${kind} · 挪到最前`, movesBook(), front);

  const after = movesBook((work) => placeRows(work.volumes, ["v2", "v1", "v3"]));
  const rec = moveRecord(`${kind} · 记录`, later as ChangeApply, movesBook(), after);
  moveRecord(`${kind} · 记录 · 按下那一刻卷已经不在`, { to: "volumeMove", volumeId: "v9", afterId: null }, movesBook(), movesBook());
  const one = () => adoptedMove(kind, { volumeId: "v1" }, { volumeId: "v1", afterId: "v2" }, base, rec);
  const back = revertMove(`${kind} · 撤得回`, one(), after);
  revertMove(`${kind} · 撤不回 · 采纳之后又排过`, one(), movesBook((work) => placeRows(work.volumes, ["v2", "v3", "v1"])));
  revertMove(`${kind} · 撤不回 · 后来又多了一卷`, one(), movesBook((work) => {
    placeRows(work.volumes, ["v2", "v1", "v3"]);
    work.volumes.push({ id: "v4", position: 3, title: "第四卷", outline: "" });
  }));
  groupOrder(`${kind} · 撤回`, after, back);
}

{
  const kind = "story_line.move";
  const base = { siblings: ["L1", "L2", "L3"] };
  const pick = (id: string, afterId: string | null) => item(kind, { id }, { after_id: afterId }, base);
  const later = judgeMove(`${kind} · 挪到另一条后面`, movesBook(), pick("L1", "L3"));
  const front = judgeMove(`${kind} · 挪到最前`, movesBook(), pick("L3", null));
  judgeMove(`${kind} · 线已经不在`, movesBook(), pick("L9", null));
  judgeMove(`${kind} · 排在它自己后面`, movesBook(), pick("L2", "L2"));
  judgeMove(`${kind} · 落点那一条已经不在`, movesBook(), pick("L1", "L9"));
  judgeMove(`${kind} · payload 没有 after_id`, movesBook(), item(kind, { id: "L1" }, {}, base));
  judgeMove(`${kind} · target 没有 id`, movesBook(), item(kind, {}, { after_id: null }, base));
  groupOrder(`${kind} · 挪到另一条后面`, movesBook(), later);
  groupOrder(`${kind} · 挪到最前`, movesBook(), front);

  const after = movesBook((work) => placeRows(work.lines, ["L2", "L3", "L1"]));
  const rec = moveRecord(`${kind} · 记录`, later as ChangeApply, movesBook(), after);
  moveRecord(`${kind} · 记录 · 按下那一刻线已经不在`, { to: "storyLineMove", id: "L9", afterId: null }, movesBook(), movesBook());
  const one = () => adoptedMove(kind, { id: "L1" }, { after_id: "L3" }, base, rec);
  const back = revertMove(`${kind} · 撤得回`, one(), after);
  revertMove(`${kind} · 撤不回 · 采纳之后又排过`, one(), movesBook((work) => placeRows(work.lines, ["L3", "L2", "L1"])));
  revertMove(`${kind} · 撤不回 · 后来又多了一条线`, one(), movesBook((work) => {
    placeRows(work.lines, ["L2", "L3", "L1"]);
    work.lines.push(line("L4", 3, "支线", "#d4679a"));
  }));
  groupOrder(`${kind} · 撤回`, after, back);
}

{
  const kind = "material.move";
  const base = { exists: true, siblings: ["m1", "m2", "m3"] };
  const pick = (materialId: string, afterId: string | null) => item(kind, { materialId }, { materialId, afterId }, base);
  const later = judgeMove(`${kind} · 挪到另一份后面`, movesBook(), pick("m3", "m1"));
  const front = judgeMove(`${kind} · 挪到最前`, movesBook(), pick("m2", null));
  judgeMove(`${kind} · 资料已经不在`, movesBook(), pick("m9", null));
  judgeMove(`${kind} · 排在它自己后面`, movesBook(), pick("m1", "m1"));
  judgeMove(`${kind} · 落点那一份已经不在`, movesBook(), pick("m1", "m9"));
  judgeMove(`${kind} · payload 没有 afterId`, movesBook(), item(kind, { materialId: "m1" }, { materialId: "m1" }, base));
  groupOrder(`${kind} · 挪到另一份后面`, movesBook(), later);
  groupOrder(`${kind} · 挪到最前`, movesBook(), front);

  const after = movesBook((work) => placeRows(work.materials, ["m1", "m3", "m2"]));
  const rec = moveRecord(`${kind} · 记录`, later as ChangeApply, movesBook(), after);
  moveRecord(`${kind} · 记录 · 按下那一刻资料已经不在`, { to: "materialMove", materialId: "m9", afterId: null }, movesBook(), movesBook());
  const one = () => adoptedMove(kind, { materialId: "m3" }, { materialId: "m3", afterId: "m1" }, base, rec);
  const back = revertMove(`${kind} · 撤得回`, one(), after);
  revertMove(`${kind} · 撤不回 · 采纳之后又排过`, one(), movesBook((work) => placeRows(work.materials, ["m3", "m1", "m2"])));
  revertMove(`${kind} · 撤不回 · 后来又多了一份`, one(), movesBook((work) => {
    placeRows(work.materials, ["m1", "m3", "m2"]);
    work.materials.push(material("m4", 3, "航线图"));
  }));
  groupOrder(`${kind} · 撤回`, after, back);
}

{
  const kind = "card_category.move";
  const base = { siblings: ["cat-a", "cat-b", "cat-c"], name: "人物" };
  const pick = (id: string, afterId: string | null) => item(kind, { id, card_kind: "concept" }, { after_id: afterId }, base);
  const later = judgeMove(`${kind} · 挪到同一类另一个后面`, movesBook(), pick("cat-a", "cat-c"));
  const front = judgeMove(`${kind} · 挪到这一类最前`, movesBook(), pick("cat-c", null));
  judgeMove(`${kind} · 分类已经不在`, movesBook(), pick("cat-9", null));
  judgeMove(`${kind} · 排在它自己后面`, movesBook(), pick("cat-b", "cat-b"));
  judgeMove(`${kind} · 落点是另一类的分类`, movesBook(), pick("cat-a", "cat-r"));
  judgeMove(`${kind} · 落点那一个已经不在`, movesBook(), pick("cat-a", "cat-9"));
  judgeMove(`${kind} · payload 没有 after_id`, movesBook(), item(kind, { id: "cat-a", card_kind: "concept" }, {}, base));
  judgeMove(`${kind} · id 是空串`, movesBook(), pick("", null));
  groupOrder(`${kind} · 挪到同一类另一个后面`, movesBook(), later);
  groupOrder(`${kind} · 挪到这一类最前`, movesBook(), front);

  const after = movesBook((work) => placeRows(work.cardCategories.filter((one) => one.kind === "concept"), ["cat-b", "cat-c", "cat-a"]));
  const rec = moveRecord(`${kind} · 记录`, later as ChangeApply, movesBook(), after);
  moveRecord(`${kind} · 记录 · 按下那一刻分类已经不在`, { to: "cardCategoryMove", id: "cat-9", afterId: null }, movesBook(), movesBook());
  const one = () => adoptedMove(kind, { id: "cat-a", card_kind: "concept" }, { after_id: "cat-c" }, base, rec);
  const back = revertMove(`${kind} · 撤得回`, one(), after);
  revertMove(`${kind} · 撤不回 · 采纳之后又排过`, one(), movesBook((work) =>
    placeRows(work.cardCategories.filter((row) => row.kind === "concept"), ["cat-c", "cat-b", "cat-a"])));
  revertMove(`${kind} · 撤不回 · 后来这一类多了一个分类`, one(), movesBook((work) => {
    placeRows(work.cardCategories.filter((row) => row.kind === "concept"), ["cat-b", "cat-c", "cat-a"]);
    work.cardCategories.push(category("cat-d", "concept", "势力", 3));
  }));
  revertMove(`${kind} · 撤不回 · 分类已经不在`, one(), movesBook((work) => {
    work.cardCategories = work.cardCategories.filter((row) => row.id !== "cat-a");
    placeRows(work.cardCategories.filter((row) => row.kind === "concept"), ["cat-b", "cat-c"]);
  }));
  groupOrder(`${kind} · 撤回`, after, back);
}

// --- time.point.move ------------------------------------------------------

{
  const kind = "time.point.move";
  const pick = (id: string, parentId: string | null, afterId: string | null, base: Record<string, unknown>) =>
    item(kind, { id }, { parent_id: parentId, after_id: afterId }, { exists: true, ...base });
  const t2Base = { parent_id: "f1", after_id: "t1" };
  const t3Base = { parent_id: null, after_id: "f1" };
  const front = judgeMove(`${kind} · 同一个分组里挪到最前`, movesBook(), pick("t2", "f1", null, t2Base));
  const into = judgeMove(`${kind} · 挪进另一个分组`, movesBook(), pick("t3", "f1", "t1", t3Base));
  const outward = judgeMove(`${kind} · 挪出分组到最外层`, movesBook(), pick("t1", null, "t3", { parent_id: "f1", after_id: null }));
  judgeMove(`${kind} · 提议之后它换过上级`, movesBook(), pick("t2", null, null, { parent_id: null, after_id: "t1" }));
  judgeMove(`${kind} · 提议之后它前面那一个换过`, movesBook(), pick("t2", "f1", null, { parent_id: "f1", after_id: null }));
  judgeMove(`${kind} · 时间点已经不在`, movesBook(), pick("t9", "f1", null, t2Base));
  judgeMove(`${kind} · 提议那一刻就没有它`, movesBook(), item(kind, { id: "t2" }, { parent_id: "f1", after_id: null }, { exists: false }));
  judgeMove(`${kind} · 要放进的是时间点、不是分组`, movesBook(), pick("t2", "t3", null, t2Base));
  judgeMove(`${kind} · 要放进的分组已经不在`, movesBook(), pick("t2", "f9", null, t2Base));
  judgeMove(`${kind} · 落点那一个不在那一层`, movesBook(), pick("t2", "f1", "t3", t2Base));
  judgeMove(`${kind} · payload 没有 after_id`, movesBook(), item(kind, { id: "t2" }, { parent_id: "f1" }, { exists: true, ...t2Base }));
  judgeMove(`${kind} · target.id 是空串`, movesBook(), pick("", "f1", null, t2Base));

  groupOrder(`${kind} · 同一个分组里挪到最前`, movesBook(), front);
  groupOrder(`${kind} · 挪进另一个分组`, movesBook(), into);
  groupOrder(`${kind} · 挪出分组到最外层`, movesBook(), outward);

  const frontAfter = movesBook((work) => timeAt(work, "f1", ["t2", "t1"]));
  const frontRec = moveRecord(`${kind} · 记录 · 同一个分组里`, front as ChangeApply, movesBook(), frontAfter);
  const intoAfter = movesBook((work) => {
    timeAt(work, "f1", ["t1", "t3", "t2"]);
    timeAt(work, null, ["f1", "f2"]);
  });
  const intoRec = moveRecord(`${kind} · 记录 · 挪进另一个分组`, into as ChangeApply, movesBook(), intoAfter);
  const swappedRec = moveRecord(`${kind} · 记录 · 当场对调了一张卡的在场区间`, into as ChangeApply, movesBook(), intoAfter,
    { createdId: null, swapped: [{ kind: "concept", id: "k2" }] });
  moveRecord(`${kind} · 记录 · 按下那一刻时间点已经不在`, { to: "timePointMove", id: "t9", parentId: "f1", afterId: null }, movesBook(), movesBook());
  const leaveF2: ChangeApply = { to: "timePointMove", id: "t4", parentId: null, afterId: "f2" };
  const f2Emptied = movesBook((work) => timeAt(work, null, ["f1", "t3", "f2", "t4"]));
  const leaveRec = moveRecord(`${kind} · 记录 · 挪空了原来那个分组`, leaveF2, movesBook(), f2Emptied);

  const one = (rec: Record<string, unknown> | null, id = "t2") => adoptedMove(kind, { id }, { parent_id: "f1", after_id: null }, { exists: true, ...t2Base }, rec);
  const back = revertMove(`${kind} · 撤得回 · 同一个分组里`, one(frontRec), frontAfter);
  revertMove(`${kind} · 撤不回 · 采纳之后那个分组又排过`, one(frontRec), movesBook());
  revertMove(`${kind} · 撤不回 · 时间点已经不在`, one(frontRec), movesBook((work) => dropTime(work, "t2")));
  const intoBack = revertMove(`${kind} · 撤得回 · 挪进另一个分组`, one(intoRec, "t3"), intoAfter);
  revertMove(`${kind} · 撤得回 · 带着当场对调的那几张卡`, one(swappedRec, "t3"), intoAfter);
  revertMove(`${kind} · 撤不回 · 原来那一层后来又排过`, one(intoRec, "t3"), movesBook((work) => {
    timeAt(work, "f1", ["t1", "t3", "t2"]);
    timeAt(work, null, ["f2", "f1"]);
  }));
  revertMove(`${kind} · 撤不回 · 原来那个分组删掉了`, one(leaveRec, "t4"), movesBook((work) => {
    timeAt(work, null, ["f1", "t3", "f2", "t4"]);
    dropTime(work, "f2");
    timeAt(work, null, ["f1", "t3", "t4"]);
  }));
  groupOrder(`${kind} · 撤回 · 同一个分组里挪回去`, frontAfter, back);
  groupOrder(`${kind} · 撤回 · 挪回原来那一层`, intoAfter, intoBack);
}

// --- plan.node.move -------------------------------------------------------

{
  const kind = "plan.node.move";
  const n3Base = { exists: true, line_id: "L1", parent_id: null, after_id: "n1" };
  const spot = (id: string, lineId: string, parentId: string | null, afterId: string | null, base: Record<string, unknown> = n3Base) =>
    item(kind, { id }, { line_id: lineId, parent_id: parentId, after_id: afterId }, base);
  judgeMove(`${kind} · 同一层挪到最前`, movesBook(), spot("n3", "L1", null, null));
  const under = judgeMove(`${kind} · 缩进到另一个节点底下`, movesBook(), spot("n3", "L1", "n1", "n2"));
  judgeMove(`${kind} · 挪到另一条线上`, movesBook(), spot("n3", "L2", null, "n4"));
  judgeMove(`${kind} · 老形状 · 同一层换先后`, movesBook(), item(kind, { id: "n3" }, { after_id: null }, { exists: true, parent_id: null, after_id: "n1" }));
  judgeMove(`${kind} · 老形状 · 落点那一个不在这一层`, movesBook(), item(kind, { id: "n3" }, { after_id: "n2" }, { exists: true, parent_id: null, after_id: "n1" }));
  judgeMove(`${kind} · 提议之后它换过线`, movesBook(), spot("n3", "L1", null, null, { ...n3Base, line_id: "L2" }));
  judgeMove(`${kind} · 提议之后它换过上级`, movesBook(), spot("n3", "L1", null, null, { ...n3Base, parent_id: "n1" }));
  judgeMove(`${kind} · 提议之后它前面那一个换过`, movesBook(), spot("n3", "L1", null, null, { ...n3Base, after_id: null }));
  judgeMove(`${kind} · 老提议的 base 没有 line_id、不比线`, movesBook(), spot("n3", "L2", null, null, { exists: true, parent_id: null, after_id: "n1" }));
  judgeMove(`${kind} · 要挂到的上级现在在它自己底下（不给采纳）`, movesBook(), spot("n1", "L1", "n2", null, { exists: true, line_id: "L1", parent_id: null, after_id: null }));
  judgeMove(`${kind} · 节点已经不在`, movesBook(), spot("n9", "L1", null, null));
  judgeMove(`${kind} · 提议那一刻就没有它`, movesBook(), spot("n3", "L1", null, null, { exists: false }));
  judgeMove(`${kind} · 那条线已经不在`, movesBook(), spot("n3", "L9", null, null));
  judgeMove(`${kind} · 上级不在那条线上`, movesBook(), spot("n3", "L1", "n4", null));
  judgeMove(`${kind} · 排在它自己后面`, movesBook(), spot("n3", "L1", null, "n3"));
  judgeMove(`${kind} · 落点那一个不在那一组`, movesBook(), spot("n3", "L1", null, "n2"));
  judgeMove(`${kind} · line_id 是空串`, movesBook(), spot("n3", "", null, null));
  judgeMove(`${kind} · 老形状 · 没有 after_id`, movesBook(), item(kind, { id: "n3" }, {}, n3Base));
  judgeMove(`${kind} · target 没有 id`, movesBook(), item(kind, {}, { line_id: "L1", parent_id: null, after_id: null }, n3Base));

  const underAfter = movesBook((work) => planAt(work, "L1", "n1", ["n2", "n3"]));
  const rec = moveRecord(`${kind} · 记录`, under as ChangeApply, movesBook(), underAfter);
  moveRecord(`${kind} · 记录 · 按下那一刻节点已经不在`, { to: "planNodeMove", id: "n9", lineId: "L1", parentId: null, afterId: null }, movesBook(), movesBook());
  const one = (application: Record<string, unknown> | null, id = "n3") =>
    adoptedMove(kind, { id }, { line_id: "L1", parent_id: "n1", after_id: "n2" }, n3Base, application);
  revertMove(`${kind} · 撤得回`, one(rec), underAfter);
  revertMove(`${kind} · 撤不回 · 采纳之后又挪过`, one(rec), movesBook((work) => planAt(work, "L1", "n1", ["n3", "n2"])));
  revertMove(`${kind} · 撤不回 · 原来那条线删掉了`, one({ kind: "planNodeMove", planNodeId: "n4",
    before: { lineId: "L2", parentId: null, afterId: null }, after: { lineId: "L1", parentId: null, afterId: "n3" } }, "n4"),
  movesBook((work) => {
    planAt(work, "L1", null, ["n1", "n3", "n4"]);
    work.lines = work.lines.filter((row) => row.id !== "L2");
  }));
  revertMove(`${kind} · 撤不回 · 原来的上级现在挂在它底下`, one({ kind: "planNodeMove", planNodeId: "n2",
    before: { lineId: "L1", parentId: "n1", afterId: null }, after: { lineId: "L1", parentId: null, afterId: "n3" } }, "n2"),
  movesBook((work) => {
    planAt(work, "L1", null, ["n3", "n2"]);
    planAt(work, "L1", "n2", ["n1"]);
    // 上级先进库（建书时逐行插、外键当场查）。
    work.nodes = [nodeIn(work, "n2"), ...work.nodes.filter((row) => row.id !== "n2")];
  }));
  revertMove(`${kind} · 撤不回 · 原来排在它前面的那一个删掉了`, one({ kind: "planNodeMove", planNodeId: "n3",
    before: { lineId: "L1", parentId: null, afterId: "n1" }, after: { lineId: "L2", parentId: null, afterId: "n4" } }),
  movesBook((work) => {
    planAt(work, "L2", null, ["n4", "n3"]);
    dropNode(work, "n1");
  }));
  const legacy = { kind: "planNodeMove", planNodeId: "n3", parentId: null, before: { siblings: ["n1", "n3"] }, after: { siblings: ["n3", "n1"] } };
  revertMove(`${kind} · 老形状记录 · 撤得回`, one(legacy), movesBook((work) => planAt(work, "L1", null, ["n3", "n1"])));
  revertMove(`${kind} · 老形状记录 · 撤不回`, one(legacy), movesBook());
}

// --- note.move / note.folder.move -----------------------------------------

{
  const kind = "note.move";
  const pick = (noteId: string, folderId: string | null, was: string | null = "nf1") =>
    item(kind, { noteId }, { noteId, folderId }, { exists: true, noteId, folderId: was });
  const ready = judgeMove(`${kind} · 挪进另一个文件夹`, movesBook(), pick("no1", "nf3"));
  judgeMove(`${kind} · 从最外层挪进文件夹`, movesBook(), pick("no2", "nf1", null));
  judgeMove(`${kind} · 挪到最外层`, movesBook(), pick("no1", null));
  judgeMove(`${kind} · 提议之后它换过文件夹`, movesBook(), pick("no1", "nf3", "nf2"));
  judgeMove(`${kind} · 笔记已经不在`, movesBook(), pick("no9", "nf3"));
  judgeMove(`${kind} · 要放进的文件夹已经不在`, movesBook(), pick("no1", "nf9"));
  judgeMove(`${kind} · payload 没有 folderId`, movesBook(), item(kind, { noteId: "no1" }, { noteId: "no1" }, { exists: true, noteId: "no1", folderId: "nf1" }));
  judgeMove(`${kind} · noteId 是空串`, movesBook(), pick("", "nf3"));

  const after = movesBook((work) => { work.notes[0].folderId = "nf3"; });
  const rec = moveRecord(`${kind} · 记录`, ready as ChangeApply, movesBook(), after);
  moveRecord(`${kind} · 记录 · 按下那一刻笔记已经不在`, { to: "noteMove", noteId: "no9", folderId: null }, movesBook(), movesBook());
  const one = () => adoptedMove(kind, { noteId: "no1" }, { noteId: "no1", folderId: "nf3" }, { exists: true, noteId: "no1", folderId: "nf1" }, rec);
  revertMove(`${kind} · 撤得回`, one(), after);
  revertMove(`${kind} · 撤不回 · 采纳之后又挪过`, one(), movesBook((work) => { work.notes[0].folderId = "nf2"; }));
  revertMove(`${kind} · 撤不回 · 原来那个文件夹删掉了`, one(), movesBook((work) => {
    work.notes[0].folderId = "nf3";
    work.noteFolders = work.noteFolders.filter((row) => row.id !== "nf1" && row.id !== "nf2");
  }));
}

{
  const kind = "note.folder.move";
  const pick = (folderId: string, parentId: string | null, was: string | null) =>
    item(kind, { folderId }, { folderId, parentId }, { exists: true, folderId, parentId: was });
  const ready = judgeMove(`${kind} · 挪到最外层`, movesBook(), pick("nf2", null, "nf1"));
  judgeMove(`${kind} · 挪进另一个文件夹`, movesBook(), pick("nf3", "nf1", null));
  judgeMove(`${kind} · 挪进它自己下面的文件夹（判定不查套圈，写那一层拒）`, movesBook(), pick("nf1", "nf2", null));
  judgeMove(`${kind} · 提议之后它换过上级`, movesBook(), pick("nf2", null, "nf3"));
  judgeMove(`${kind} · 文件夹已经不在`, movesBook(), pick("nf9", null, null));
  judgeMove(`${kind} · 要挂到的上级已经不在`, movesBook(), pick("nf3", "nf9", null));
  judgeMove(`${kind} · payload 没有 parentId`, movesBook(), item(kind, { folderId: "nf2" }, { folderId: "nf2" }, { exists: true, folderId: "nf2", parentId: "nf1" }));

  const at = (work: Work, id: string, parentId: string | null) => {
    const one = work.noteFolders.find((row) => row.id === id);
    if (one === undefined) throw new Error(`no folder ${id}`);
    one.parentId = parentId;
  };
  const after = movesBook((work) => at(work, "nf2", null));
  const rec = moveRecord(`${kind} · 记录`, ready as ChangeApply, movesBook(), after);
  moveRecord(`${kind} · 记录 · 按下那一刻文件夹已经不在`, { to: "noteFolderMove", folderId: "nf9", parentId: null }, movesBook(), movesBook());
  const one = () => adoptedMove(kind, { folderId: "nf2" }, { folderId: "nf2", parentId: null }, { exists: true, folderId: "nf2", parentId: "nf1" }, rec);
  revertMove(`${kind} · 撤得回`, one(), after);
  revertMove(`${kind} · 撤不回 · 采纳之后又挪过`, one(), movesBook((work) => at(work, "nf2", "nf3")));
  revertMove(`${kind} · 撤不回 · 原来的上级删掉了`, one(), movesBook((work) => {
    at(work, "nf2", null);
    work.notes = work.notes.filter((row) => row.folderId !== "nf1");
    work.noteFolders = work.noteFolders.filter((row) => row.id !== "nf1");
  }));
  revertMove(`${kind} · 撤不回 · 原来的上级现在挂在它底下`, one(), movesBook((work) => {
    at(work, "nf2", null);
    at(work, "nf1", "nf2");
  }));
}

// --- beat.range -----------------------------------------------------------

{
  const kind = "beat.range";
  const pick = (beatId: string, start: number | null, end: number | null, base: Record<string, unknown>) =>
    item(kind, { beatId }, { beatId, rangeStart: start, rangeEnd: end }, base);
  const b1Base = { chapterId: "c1", rangeStart: 0, rangeEnd: 6 };
  const b3Base = { chapterId: "c2", rangeStart: null, rangeEnd: null };
  const set = judgeMove(`${kind} · 给没定范围的那一拍定范围`, movesBook(), pick("b3", 0, 4, b3Base));
  const clear = judgeMove(`${kind} · 清掉范围`, movesBook(), pick("b1", null, null, b1Base));
  const shrink = judgeMove(`${kind} · 缩短范围`, movesBook(), pick("b1", 0, 5, b1Base));
  judgeMove(`${kind} · 新范围只压到它自己原来那一段`, movesBook(), pick("b2", 7, 13, { chapterId: "c1", rangeStart: 6, rangeEnd: 13 }));
  judgeMove(`${kind} · 提议之后范围又拖过`, movesBook(), pick("b1", 0, 4, { chapterId: "c1", rangeStart: 0, rangeEnd: 5 }));
  judgeMove(`${kind} · 新范围超出这一章正文`, movesBook(), pick("b3", 0, 50, b3Base));
  judgeMove(`${kind} · 新范围压到本章别的节拍`, movesBook(), pick("b1", 0, 8, b1Base));
  judgeMove(`${kind} · 节拍已经不在`, movesBook(), pick("b8", 0, 4, b1Base));
  judgeMove(`${kind} · 起点不小于终点`, movesBook(), pick("b1", 5, 5, b1Base));
  judgeMove(`${kind} · 一头是空的`, movesBook(), pick("b1", 0, null, b1Base));
  judgeMove(`${kind} · payload 没有 beatId`, movesBook(), item(kind, { beatId: "b1" }, { rangeStart: 0, rangeEnd: 4 }, b1Base));
  judgeMove(`${kind} · base 的范围认不出`, movesBook(), pick("b1", 0, 4, { chapterId: "c1", rangeStart: "0", rangeEnd: 6 }));

  const shrinkAfter = movesBook((work) => { beatIn(work, "b1").range = { start: 0, end: 5 }; });
  const shrinkRec = moveRecord(`${kind} · 记录 · 缩短范围`, shrink as ChangeApply, movesBook(), shrinkAfter);
  const setAfter = movesBook((work) => { beatIn(work, "b3").range = { start: 0, end: 4 }; });
  const setRec = moveRecord(`${kind} · 记录 · 定范围`, set as ChangeApply, movesBook(), setAfter);
  moveRecord(`${kind} · 记录 · 清掉范围`, clear as ChangeApply, movesBook(), movesBook((work) => { beatIn(work, "b1").range = null; }));
  moveRecord(`${kind} · 记录 · 按下那一刻节拍已经不在`, { to: "beatRange", beatId: "b8", rangeStart: null, rangeEnd: null }, movesBook(), movesBook());
  const one = (rec: Record<string, unknown> | null, beatId = "b1") => adoptedMove(kind, { beatId }, { beatId, rangeStart: 0, rangeEnd: 5 }, b1Base, rec);
  revertMove(`${kind} · 撤得回`, one(shrinkRec), shrinkAfter);
  revertMove(`${kind} · 撤得回 · 退回没定范围`, one(setRec, "b3"), setAfter);
  revertMove(`${kind} · 撤不回 · 采纳之后范围又拖过`, one(shrinkRec), movesBook((work) => { beatIn(work, "b1").range = { start: 0, end: 4 }; }));
  // 采纳把 b1 缩成前三个字，之后作者把这一章删短到四个字：原来那 6 个字放不回去。
  const tinyAfter = movesBook((work) => { beatIn(work, "b1").range = { start: 0, end: 3 }; });
  const tinyRec = moveRecord(`${kind} · 记录 · 缩到前三个字`, { to: "beatRange", beatId: "b1", rangeStart: 0, rangeEnd: 3 }, movesBook(), tinyAfter);
  revertMove(`${kind} · 撤不回 · 原来那一段放不进现在的正文`, one(tinyRec), movesBook((work) => {
    const holder = chapterIn(work, "c1");
    holder.text = "雨下了。";
    holder.wordCount = holder.text.length;
    holder.beats = [beat("b1", 0, "等信", 0, 3), beat("b2", 1, "敲门", null, null), beat("b4", 2, "回信", null, null)];
  }));
  revertMove(`${kind} · 撤不回 · 原来那一段会压到别的节拍`, one(shrinkRec), movesBook((work) => {
    beatIn(work, "b1").range = { start: 0, end: 5 };
    beatIn(work, "b2").range = { start: 5, end: 13 };
  }));
  revertMove(`${kind} · 撤不回 · 节拍已经不在`, one(shrinkRec), movesBook((work) => dropBeat(work, "b1")));
}

// ---- 第 5 批 · 设置 / 删除（agent-rest）---------------------------------------
//
// 采纳搬到后端第 5 批（单子 order-adopt-b5）设置两类（story_line.settings、card_category.settings）和八类删除（writing.rule.remove、material.remove、
// note.remove、note.folder.remove、story_line.remove、card_category.remove、volume.remove、time.folder.dissolve）。判定照前端 `assess` 现算；记录、撤回两种：
//
// - 八类删除改走墓碑（CONTROL 11-27 定 ①，同第 1 批）：后端记 `{kind, targetId, tombstoneId}`（类名照旧），撤回放回墓碑。前端 `applicationOf` / `assessUndo`
//   那几支还是照记录重建的老形状（前端那一边第 4 步再改），墓碑形状的记录、撤回期望值由这里照第 1 批那条规矩现算：`removalRecord`（墓碑 id 没拿到就记不下来）、
//   `removalUndo`（墓碑对得上、照后端 `tombstone_more.validate` 那几条核得过才撤，撤 = `restoreRemoved`）；墓碑照后端 `tombstone_more.capture` 拼（库里那几列
//   的蛇形原样，`restTomb`）。老形状（前端老路记的、库里已经有的）照旧撤得回：那几条撤回用例照前端 `assessUndo` 现算，记录照前端 `applicationOf` 老那几支拼——
//   只拿来搭已采纳的条目，不进 `records`（后端不再记老形状）。
// - 两类设置：记录照前端 `applicationOf` 现算（这两支还在；同名冻住的那一条照新算的替换，现算是 `null` 了就留着冻住的，同挪动那一段），后端照用例给的
//   `before` 现算 `droppedValues`（同一个算法；真采纳时 Receipt 里交的是写事务里算的那一份）。撤回照前端 `assessUndo` 现算。CONTROL 11-27 定 ③（挂到别的线上的
//   节点、换到别的分类的卡上被清掉的那几格，撤回也写回）后端照做、前端 `undoLineSettings` / `undoCategorySettings` 还跳过那几格：那一种两边不一样，这里不放
//   （后端那一份由 `backend/tests/test_adopt_b5_rest.py` 钉住），前端那两支改了再补。

/** 字段、选项的 id 要是 ULID 的样子：后端 `field_templates.normalize_template` 照它核，撤回判定先拿它核一遍记录的形状（`_validate_application`）。 */
const r5 = (n: number): string => `01JD5R${String(n).padStart(20, "0")}`;
const LF = { mood: r5(1), note: r5(2), tags: r5(3), pace: r5(4), up: r5(11), down: r5(12), x: r5(13), y: r5(14), z: r5(15) };
const CF = { note: r5(21), camp: r5(22), tags: r5(23), rank: r5(24), a: r5(31), b: r5(32), x: r5(33), y: r5(34), q: r5(35) };

/** 节点模板：情绪（单选）、备注（任意值）、标签（多选）。 */
const LINE_FIELDS: FieldDef[] = [
  { id: LF.mood, name: "情绪", type: "single", options: [{ id: LF.up, label: "上扬" }, { id: LF.down, label: "低落" }] },
  { id: LF.note, name: "备注", type: "text", options: [] },
  { id: LF.tags, name: "标签", type: "multi", options: [{ id: LF.x, label: "伏笔" }, { id: LF.y, label: "主线" }] },
];
/** 换模板那一份：去掉「备注」、「标签」去掉「主线」那个选项、新加一格「节奏」。 */
const LINE_FIELDS_NEXT: FieldDef[] = [
  LINE_FIELDS[0],
  { ...LINE_FIELDS[2], options: [LINE_FIELDS[2].options[0]] },
  { id: LF.pace, name: "节奏", type: "text", options: [] },
];
/** 「人物」那个分类的字段表：备注（任意值）、阵营（单选）、标签（多选）。 */
const CATEGORY_FIELDS: FieldDef[] = [
  { id: CF.note, name: "备注", type: "text", options: [] },
  { id: CF.camp, name: "阵营", type: "single", options: [{ id: CF.a, label: "正派" }, { id: CF.b, label: "反派" }] },
  { id: CF.tags, name: "标签", type: "multi", options: [{ id: CF.x, label: "伏笔" }, { id: CF.y, label: "主线" }] },
];
/** 分类字段表换那一份：去掉「备注」、「阵营」去掉「反派」那个选项、新加一格「境界」。 */
const CATEGORY_FIELDS_NEXT: FieldDef[] = [
  { ...CATEGORY_FIELDS[1], options: [CATEGORY_FIELDS[1].options[0]] },
  CATEGORY_FIELDS[2],
  { id: CF.rank, name: "境界", type: "text", options: [] },
];

/**
 * 这一段的那一本书：原书加第三卷（空的）、主线带作用描述和节点模板（n1、n3 填了值）、一条空线 L2、一个空的时间分组 f2、四个分类（人物带字段表，k1、k2 填了值；
 * 地点没有卡用）、两份参考资料、三个笔记文件夹（nf1 里有一条笔记和子文件夹 nf3，nf2 空着）、两条笔记、两条守则。分类名照卡上用着的那几个起（人物、物件、
 * 人物关系）：后端建书时会给卡上用到、清单里没有的名字补一个分类，名字对上就不补。
 */
function restBook(edit: (work: Work) => void = () => {}): Work {
  return book((work) => {
    work.volumes.push({ id: "v3", position: 2, title: "第三卷", outline: "空着的一卷。" });
    work.lines[0] = { ...work.lines[0], description: "她等信那一条。", fields: structuredClone(LINE_FIELDS) };
    work.lines.push(line("L2", 1, "空线", "#3cb371", { description: "还没挂节点。" }));
    nodeIn(work, "n1").fieldValues = { [LF.mood]: LF.up, [LF.tags]: [LF.x, LF.y] };
    nodeIn(work, "n3").fieldValues = { [LF.note]: "要快", [LF.mood]: LF.down };
    work.timeNodes.push({ id: "f2", parentId: null, position: 2, kind: "folder", title: "暮春", description: "" });
    work.cardCategories.push(
      category("cat-a", "concept", "人物", 0, { description: "人。", template: "外貌：", fields: structuredClone(CATEGORY_FIELDS) }),
      category("cat-b", "concept", "物件", 1),
      category("cat-c", "concept", "地点", 2, { description: "地方。" }),
      category("cat-r", "relation", "人物关系", 0),
    );
    work.concepts[0].fieldValues = { [CF.note]: { "": "旧识" }, [CF.camp]: { "": CF.a, t2: CF.b }, [CF.tags]: { "": [CF.x, CF.y] } };
    work.concepts[1].fieldValues = { [CF.camp]: { "": CF.b } };
    work.materials.push(material("m1", 0, "港口图", "写码头时", "北岸三个泊位。"), material("m2", 1, "潮汐表"));
    work.noteFolders.push(noteFolder("nf1", null, "人物"), noteFolder("nf2", null, "空夹"), noteFolder("nf3", "nf1", "沈砚"));
    work.notes.push(note("no1", "nf1", "沈砚怕水。"), note("no2", null, "雾港在北。"));
    work.writingRules.push(writingRule("w1", "少用形容词。"), writingRule("w2", "别写天气。", { enabled: false, scope: ["text"] }));
    edit(work);
  });
}

/** 一组照 `position` 排好、从 0 重新编号（删掉一样以后后端整组重编号那一下）。 */
function renumberRows<T extends { id: string; position: number }>(rows: T[]): void {
  byPosition(rows).forEach((one, index) => {
    one.position = index;
  });
}

// 删掉之后那一份（照后端那几个删的连带）

function restDrop(work: Work, kind: string, id: string): void {
  switch (kind) {
    case "writingRuleRemove":
      work.writingRules = work.writingRules.filter((one) => one.id !== id);
      return;
    case "materialRemove":
      work.materials = work.materials.filter((one) => one.id !== id);
      renumberRows(work.materials);
      return;
    case "noteRemove":
      work.notes = work.notes.filter((one) => one.id !== id);
      return;
    case "noteFolderRemove":
      work.noteFolders = work.noteFolders.filter((one) => one.id !== id);
      return;
    case "storyLineRemove":
      work.lines = work.lines.filter((one) => one.id !== id);
      renumberRows(work.lines);
      return;
    case "cardCategoryRemove": {
      const gone = work.cardCategories.find((one) => one.id === id);
      work.cardCategories = work.cardCategories.filter((one) => one.id !== id);
      if (gone !== undefined) renumberRows(work.cardCategories.filter((one) => one.kind === gone.kind));
      return;
    }
    case "volumeRemove":
      work.volumes = work.volumes.filter((one) => one.id !== id);
      renumberRows(work.volumes);
      return;
    case "timeFolderDissolve": {
      const folder = work.timeNodes.find((one) => one.id === id);
      if (folder === undefined) throw new Error(`no time folder ${id}`);
      const layer = byPosition(work.timeNodes.filter((one) => one.parentId === folder.parentId));
      const children = byPosition(work.timeNodes.filter((one) => one.parentId === id));
      const order = layer.flatMap((one) => (one.id === id ? children : [one]));
      work.timeNodes = work.timeNodes.filter((one) => one.id !== id);
      order.forEach((one, index) => {
        one.parentId = folder.parentId;
        one.position = index;
      });
      return;
    }
    default:
      throw new Error(`不是第 5 批那八类删除：${kind}`);
  }
}

/** 删的那一份墓碑（照后端 `tombstone_more.capture`，从删之前那一份现算；库里那几列的蛇形原样）。删卷带墓碑记成 `volumeDissolve`。 */
function restTomb(work: Work, kind: string, id: string): TombstoneRead {
  switch (kind) {
    case "writingRuleRemove": {
      const rule = work.writingRules.find((one) => one.id === id);
      if (rule === undefined) throw new Error(`no rule ${id}`);
      return tomb(kind, id, {
        rule: {
          id, text: rule.text, enabled: rule.enabled ? 1 : 0, created_at: rule.createdAt, updated_at: rule.updatedAt,
          source_change_item_id: rule.sourceChangeItemId, scope: JSON.stringify(rule.scope),
        },
      });
    }
    case "materialRemove": {
      const found = work.materials.find((one) => one.id === id);
      if (found === undefined) throw new Error(`no material ${id}`);
      return tomb(kind, id, { material: { id, position: found.position, title: found.title, use_when: found.useWhen, body: found.body }, locks: [] });
    }
    case "noteRemove": {
      const found = work.notes.find((one) => one.id === id);
      if (found === undefined) throw new Error(`no note ${id}`);
      return tomb(kind, id, { note: { id, body: found.body, created_at: found.createdAt, updated_at: found.updatedAt, folder_id: found.folderId } });
    }
    case "noteFolderRemove": {
      const inside = [id];
      for (let index = 0; index < inside.length; index += 1) {
        work.noteFolders.filter((one) => one.parentId === inside[index]).forEach((one) => inside.push(one.id));
      }
      const folders = inside.map((one) => work.noteFolders.find((row) => row.id === one)).filter((one): one is NoteFolder => one !== undefined);
      return tomb(kind, id, {
        root: id,
        folders: folders.map((one) => ({ id: one.id, parent_id: one.parentId, title: one.title })),
        notes: work.notes
          .filter((one) => one.folderId !== null && inside.includes(one.folderId))
          .sort((a, b) => (a.id < b.id ? -1 : 1))
          .map((one) => ({ id: one.id, body: one.body, created_at: one.createdAt, updated_at: one.updatedAt, folder_id: one.folderId })),
      });
    }
    case "storyLineRemove": {
      const found = work.lines.find((one) => one.id === id);
      if (found === undefined) throw new Error(`no line ${id}`);
      return tomb(kind, id, {
        line: {
          id, position: found.position, title: found.title, color: found.color, description: found.description ?? "",
          fields: JSON.stringify(found.fields ?? []),
        },
        nodes: [], textRefs: [], locks: [],
      });
    }
    case "cardCategoryRemove": {
      const found = work.cardCategories.find((one) => one.id === id);
      if (found === undefined) throw new Error(`no category ${id}`);
      return tomb(kind, id, {
        category: {
          id, kind: found.kind, name: found.name, template: found.template, position: found.position, description: found.description,
          fields: JSON.stringify(found.fields),
        },
        cleared: [],
      });
    }
    case "volumeRemove": {
      const found = work.volumes.find((one) => one.id === id);
      if (found === undefined) throw new Error(`no volume ${id}`);
      const chapters = byPosition(work.chapters.filter((one) => one.volumeId === id));
      return tomb("volumeDissolve", id, {
        volume: { id, position: found.position, title: found.title, outline: found.outline },
        chapters: chapters.map((one) => one.id), chapterTitles: chapters.map((one) => one.title), locks: [],
      });
    }
    case "timeFolderDissolve": {
      const found = work.timeNodes.find((one) => one.id === id);
      if (found === undefined) throw new Error(`no time folder ${id}`);
      return tomb(kind, id, {
        folder: { id, parent_id: found.parentId, position: found.position, kind: found.kind, title: found.title, description: found.description },
        children: byPosition(work.timeNodes.filter((one) => one.parentId === id)).map((one) => one.id), locks: [],
      });
    }
    default:
      throw new Error(`不是第 5 批那八类删除：${kind}`);
  }
}

/** 墓碑形状的记录（同第 1 批那七类，见这一段抬头）：墓碑 id 没拿到就记不下来。 */
function removalRecord(kind: string, targetId: string, receipt: { tombstoneId: string | null }): Record<string, unknown> | null {
  return receipt.tombstoneId === null ? null : { kind, targetId, tombstoneId: receipt.tombstoneId };
}

/** 后端 `tombstone_more.validate` 那几条（这八类），照 `now` 那一份书核：有一条就拿不回。 */
function restTombReasons(tombstone: TombstoneRead, now: Work): string[] {
  const part = (key: string): Record<string, unknown> => (tombstone.payload[key] ?? {}) as Record<string, unknown>;
  const list = <T,>(key: string): T[] => (tombstone.payload[key] ?? []) as T[];
  const has = (rows: readonly { id: string }[], id: unknown) => rows.some((one) => one.id === id);
  const reasons: string[] = [];
  switch (tombstone.kind) {
    case "volumeDissolve": {
      if (has(now.volumes, part("volume").id)) reasons.push("volume still exists");
      const chapters = list<string>("chapters");
      const found = now.chapters.filter((one) => chapters.includes(one.id));
      if (found.length !== chapters.length || new Set(found.map((one) => one.volumeId)).size > 1) reasons.push("volume chapters moved");
      break;
    }
    case "timeFolderDissolve": {
      const folder = part("folder");
      if (has(now.timeNodes, folder.id)) reasons.push("folder still exists");
      const parentId = folder.parent_id as string | null;
      if (parentId !== null && !now.timeNodes.some((one) => one.id === parentId && one.kind === "folder")) {
        reasons.push("folder parent is missing");
      } else {
        const layer = byPosition(now.timeNodes.filter((one) => one.parentId === parentId)).map((one) => one.id);
        const children = list<string>("children");
        const position = folder.position as number;
        if (children.length > 0 && layer.slice(position, position + children.length).join(" ") !== children.join(" ")) {
          reasons.push("folder children moved");
        }
      }
      break;
    }
    case "cardCategoryRemove": {
      const category = part("category");
      if (has(now.cardCategories, category.id)) reasons.push("category still exists");
      if (now.cardCategories.some((one) => one.kind === category.kind && one.name === category.name)) reasons.push("category name taken");
      break;
    }
    case "storyLineRemove":
      if (has(now.lines, part("line").id)) reasons.push("story line still exists");
      break;
    case "materialRemove":
      if (has(now.materials, part("material").id)) reasons.push("material still exists");
      break;
    case "noteRemove": {
      const held = part("note");
      if (has(now.notes, held.id)) reasons.push("note still exists");
      if (held.folder_id !== null && !has(now.noteFolders, held.folder_id)) reasons.push("note folder is missing");
      break;
    }
    case "noteFolderRemove": {
      const folders = list<{ id: string; parent_id: string | null }>("folders");
      const notes = list<{ id: string }>("notes");
      if (folders.some((one) => has(now.noteFolders, one.id)) || notes.some((one) => has(now.notes, one.id))) reasons.push("note folder still exists");
      const root = folders.find((one) => one.id === tombstone.payload.root);
      if (root !== undefined && root.parent_id !== null && !has(now.noteFolders, root.parent_id)) reasons.push("note folder parent is missing");
      break;
    }
    case "writingRuleRemove":
      if (has(now.writingRules, part("rule").id)) reasons.push("writing rule still exists");
      break;
    default:
      reasons.push("unsupported tombstone kind");
  }
  return reasons;
}

/** 墓碑形状的撤回（见这一段抬头）：墓碑对得上（种类、删的是哪一样）、照 `now` 核得过才撤，撤 = 放回墓碑。 */
function removalUndo(name: string, one: ChangeItemView, now: Work, tombstone: TombstoneRead | null): void {
  const application = one.application as { kind: string; targetId: string };
  const kind = application.kind === "volumeRemove" ? "volumeDissolve" : application.kind;
  const revertible =
    tombstone !== null && tombstone.kind === kind && tombstone.targetId === application.targetId && restTombReasons(tombstone, now).length === 0;
  undo.push({
    name, item: one, now, tombstone,
    expect: revertible ? { outcome: "revertible", apply: { to: "restoreRemoved", itemId: one.id } as UndoApply } : { outcome: "modified", apply: null },
  });
}

const tombAdopted = (kind: string, applicationKind: string, targetId: string, target: Record<string, unknown>, payload: Record<string, unknown>,
  base: Record<string, unknown>): ChangeItemView =>
  item(kind, target, payload, base, {
    status: "adopted",
    application: { kind: applicationKind, targetId, tombstoneId: "tomb-1" },
    adoptedAt: "2026-11-27T00:00:00Z",
  });

const legacyAdopted = (kind: string, target: Record<string, unknown>, payload: Record<string, unknown>, base: Record<string, unknown>,
  application: unknown): ChangeItemView => {
  if (application === null) throw new Error(`${kind}：老形状的记录拼不出来`);
  return item(kind, target, payload, base, { status: "adopted", application: application as ChangeItemView["application"], adoptedAt: "2026-11-20T00:00:00Z" });
};

/** 老形状记录：只拿来搭已采纳的条目（测后端对旧库老记录的撤回兼容），不进 `records`。 */
function legacyRecord(apply: ChangeApply, before: Work, after: Work): unknown {
  return legacyDeleteRecordOf(apply, undoWorkOf(before)) ?? applicationOf(apply, undoWorkOf(before), undoWorkOf(after), { createdId: null });
}

/** 设置两类的记录：照前端 `applicationOf` 现算，同名冻住的那一条换成新算的；现算出来是 `null`、冻住的那一条不是（前端那两支删了）就留着冻住的。 */
function settingsRecord(name: string, apply: ChangeApply, before: Work, after: Work): Record<string, unknown> | null {
  const fresh = applicationOf(apply, undoWorkOf(before), undoWorkOf(after), { createdId: null }) as Record<string, unknown> | null;
  const at = records.findIndex((old) => old.name === name);
  if (at >= 0 && fresh === null && records[at].expect !== null) return records[at].expect as Record<string, unknown>;
  const row: RecordCase = { name, apply, before, after, receipt: { createdId: null, tombstoneId: null }, expect: fresh };
  if (at >= 0) records[at] = row;
  else records.push(row);
  return fresh;
}

/** 墓碑形状的记录用例：同名冻住的那一条换成这里现算的。 */
function removalRecordCase(name: string, apply: ChangeApply, before: Work, after: Work, kind: string, targetId: string, tombstoneId: string | null): void {
  const receipt = { createdId: null, tombstoneId };
  const row: RecordCase = { name, apply, before, after, receipt, expect: removalRecord(kind, targetId, receipt) };
  const at = records.findIndex((old) => old.name === name);
  if (at >= 0) records[at] = row;
  else records.push(row);
}

/** 判一条，交回它的 `apply`。 */
function judgeRest(name: string, work: Work, one: ChangeItemView): ChangeApply | null {
  judge(name, work, one);
  return cases[cases.length - 1].expect.apply;
}

/**
 * 八类删除共用的那一套：判定之外的记录（拿到 / 没拿到墓碑）、墓碑形状撤回（撤得回、那一样的 id 又被占了、没读到墓碑）、老形状撤回（撤得回、id 又被占了）。
 * `taken` 是「那一样又回来了」的那一份书（同 id 建回来的），`more` 是这一类自己另有的撤回用例。
 */
function removalTrio(spec: {
  kind: string;
  applicationKind: string;
  id: string;
  apply: ChangeApply;
  target: Record<string, unknown>;
  payload: Record<string, unknown>;
  base: Record<string, unknown>;
  more?: (adopted: ChangeItemView, tombstone: TombstoneRead, after: Work) => void;
}): void {
  const { kind, applicationKind, id, apply, target, payload, base } = spec;
  const before = restBook();
  const after = restBook((work) => restDrop(work, applicationKind, id));
  removalRecordCase(`${kind} · 记录 · 拿到墓碑`, apply, before, after, applicationKind, id, "tomb-1");
  removalRecordCase(`${kind} · 记录 · 没拿到墓碑`, apply, before, after, applicationKind, id, null);
  const tombstone = restTomb(before, applicationKind, id);
  const adopted = tombAdopted(kind, applicationKind, id, target, payload, base);
  removalUndo(`${kind} · 墓碑 · 撤得回`, adopted, after, tombstone);
  removalUndo(`${kind} · 墓碑 · 那一样的 id 又被占了`, adopted, before, tombstone);
  removalUndo(`${kind} · 墓碑 · 没读到墓碑`, adopted, after, null);
  removalUndo(`${kind} · 墓碑 · 墓碑记的是别的那一样`, adopted, after, { ...tombstone, targetId: `${id}-x` });
  spec.more?.(adopted, tombstone, after);
  // 老形状（前端老路记的）：照前端 `assessUndo` 现算。
  const legacy = legacyAdopted(kind, target, payload, base, legacyRecord(apply, before, after));
  revert(`${kind} · 老形状 · 撤得回`, legacy, after, null);
  revert(`${kind} · 老形状 · 那一样的 id 又被占了`, legacy, before, null);
}

// --- writing.rule.remove --------------------------------------------------

{
  const kind = "writing.rule.remove";
  const w1 = restBook().writingRules[0];
  const base = { exists: true, text: w1.text, enabled: w1.enabled, createdAt: w1.createdAt, updatedAt: w1.updatedAt, sourceChangeItemId: null, scope: [] };
  const pick = (ruleId: string) => item(kind, { ruleId }, { ruleId }, base);
  const ready = judgeRest(`${kind} · 守则在`, restBook(), pick("w1"));
  judgeRest(`${kind} · 停用着的也照删`, restBook(), pick("w2"));
  judgeRest(`${kind} · 提议之后作者改过正文（不比 base，照样能删）`, restBook((work) => { work.writingRules[0].text = "作者改过的守则。"; }), pick("w1"));
  judgeRest(`${kind} · 守则已经不在`, restBook(), pick("w9"));
  judgeRest(`${kind} · payload 没有 ruleId`, restBook(), item(kind, { ruleId: "w1" }, {}, base));
  judgeRest(`${kind} · ruleId 是空串`, restBook(), pick(""));
  removalTrio({ kind, applicationKind: "writingRuleRemove", id: "w1", apply: ready as ChangeApply, target: { ruleId: "w1" }, payload: { ruleId: "w1" }, base });
}

// --- material.remove ------------------------------------------------------

{
  const kind = "material.remove";
  const base = { exists: true, title: "港口图", body: "北岸三个泊位。", useWhen: "写码头时", position: 0 };
  const pick = (materialId: string) => item(kind, { materialId }, { materialId }, base);
  const ready = judgeRest(`${kind} · 资料在`, restBook(), pick("m1"));
  judgeRest(`${kind} · 资料已经不在`, restBook(), pick("m9"));
  judgeRest(`${kind} · materialId 是空串`, restBook(), pick(""));
  removalTrio({ kind, applicationKind: "materialRemove", id: "m1", apply: ready as ChangeApply, target: { materialId: "m1" }, payload: { materialId: "m1" }, base });
}

// --- note.remove ----------------------------------------------------------

{
  const kind = "note.remove";
  const no1 = restBook().notes[0];
  const base = (body = no1.body) => ({ exists: true, noteId: "no1", body, folderId: "nf1", createdAt: no1.createdAt, updatedAt: no1.updatedAt });
  const pick = (noteId: string, was = base()) => item(kind, { noteId }, {}, was);
  const ready = judgeRest(`${kind} · 笔记在`, restBook(), pick("no1"));
  judgeRest(`${kind} · 提议之后作者改过正文`, restBook(), pick("no1", base("提议那一刻的正文。")));
  judgeRest(`${kind} · 提议时没记正文（老条目）`, restBook(), item(kind, { noteId: "no1" }, {}, { exists: true }));
  judgeRest(`${kind} · 笔记已经不在`, restBook(), pick("no9"));
  judgeRest(`${kind} · target 没有 noteId`, restBook(), item(kind, {}, {}, base()));
  removalTrio({
    kind, applicationKind: "noteRemove", id: "no1", apply: ready as ChangeApply, target: { noteId: "no1" }, payload: {}, base: base(),
    more: (adopted, tombstone) => {
      const gone = restBook((work) => {
        restDrop(work, "noteRemove", "no1");
        work.noteFolders = work.noteFolders.filter((one) => one.id !== "nf1" && one.id !== "nf3");
      });
      removalUndo(`${kind} · 墓碑 · 原来那个文件夹已经不在了`, adopted, gone, tombstone);
    },
  });
  // 老形状：原来那个文件夹已经不在了（`NOTE_FOLDER_GONE`）。
  const before = restBook();
  const after = restBook((work) => restDrop(work, "noteRemove", "no1"));
  const legacy = legacyAdopted(kind, { noteId: "no1" }, {}, base(), legacyRecord(ready as ChangeApply, before, after));
  revert(`${kind} · 老形状 · 原来那个文件夹已经不在了`, legacy, restBook((work) => {
    restDrop(work, "noteRemove", "no1");
    work.noteFolders = work.noteFolders.filter((one) => one.id !== "nf1" && one.id !== "nf3");
  }), null);
}

// --- note.folder.remove ---------------------------------------------------

{
  const kind = "note.folder.remove";
  const base = (folderId: string, title: string, parentId: string | null) => ({ exists: true, folderId, title, parentId });
  const pick = (folderId: string, was = base(folderId, "空夹", null)) => item(kind, { folderId }, {}, was);
  const ready = judgeRest(`${kind} · 空文件夹`, restBook(), pick("nf2"));
  judgeRest(`${kind} · 里面有笔记和子文件夹`, restBook(), pick("nf1", base("nf1", "人物", null)));
  judgeRest(`${kind} · 里面只有一个子文件夹`, restBook((work) => { work.notes = work.notes.filter((one) => one.id !== "no1"); }), pick("nf1", base("nf1", "人物", null)));
  judgeRest(`${kind} · 文件夹已经不在`, restBook(), pick("nf9"));
  judgeRest(`${kind} · folderId 是空串`, restBook(), pick(""));
  removalTrio({ kind, applicationKind: "noteFolderRemove", id: "nf2", apply: ready as ChangeApply, target: { folderId: "nf2" }, payload: {}, base: base("nf2", "空夹", null) });
  // 子文件夹（nf3 挂在 nf1 底下）：删了它、上级后来也删了，墓碑和老形状都放不回去。
  const nested = restBook();
  const nestedApply = judgeRest(`${kind} · 空的子文件夹`, nested, pick("nf3", base("nf3", "沈砚", "nf1")));
  const nestedAfter = restBook((work) => restDrop(work, "noteFolderRemove", "nf3"));
  const parentGone = restBook((work) => {
    work.notes = work.notes.filter((one) => one.folderId !== "nf1");
    work.noteFolders = work.noteFolders.filter((one) => one.id !== "nf1" && one.id !== "nf3");
  });
  const nestedTomb = restTomb(nested, "noteFolderRemove", "nf3");
  const nestedAdopted = tombAdopted(kind, "noteFolderRemove", "nf3", { folderId: "nf3" }, {}, base("nf3", "沈砚", "nf1"));
  removalUndo(`${kind} · 墓碑 · 子文件夹撤得回`, nestedAdopted, nestedAfter, nestedTomb);
  removalUndo(`${kind} · 墓碑 · 原来的上级已经不在了`, nestedAdopted, parentGone, nestedTomb);
  const nestedLegacy = legacyAdopted(kind, { folderId: "nf3" }, {}, base("nf3", "沈砚", "nf1"), legacyRecord(nestedApply as ChangeApply, nested, nestedAfter));
  revert(`${kind} · 老形状 · 原来的上级已经不在了`, nestedLegacy, parentGone, null);
}

// --- story_line.remove ----------------------------------------------------

{
  const kind = "story_line.remove";
  const base = (title: string, position: number) => ({ exists: true, title, color: "#3cb371", position, description: "还没挂节点。", fields: [] });
  const pick = (id: string, was = base("空线", 1)) => item(kind, { id }, {}, was);
  const ready = judgeRest(`${kind} · 空线`, restBook(), pick("L2"));
  judgeRest(`${kind} · 线下挂着节点`, restBook(), pick("L1", base("主线", 0)));
  judgeRest(`${kind} · 线已经不在`, restBook(), pick("L9"));
  judgeRest(`${kind} · target 没有 id`, restBook(), item(kind, {}, {}, base("空线", 1)));
  removalTrio({ kind, applicationKind: "storyLineRemove", id: "L2", apply: ready as ChangeApply, target: { id: "L2" }, payload: {}, base: base("空线", 1) });
  // 老形状：那一格插不进去了（删线之后作者又删了一条，现在一条都没有，原来排第 2 条）。
  const before = restBook();
  const after = restBook((work) => restDrop(work, "storyLineRemove", "L2"));
  const legacy = legacyAdopted(kind, { id: "L2" }, {}, base("空线", 1), legacyRecord(ready as ChangeApply, before, after));
  revert(`${kind} · 老形状 · 原来那一格插不进去了`, legacy, restBook((work) => { work.lines = []; work.nodes = []; }), null);
}

// --- card_category.remove -------------------------------------------------

{
  const kind = "card_category.remove";
  const base = (name: string, position: number) => ({ exists: true, name, description: "地方。", template: "", fields: [], position });
  const pick = (id: string, was = base("地点", 2)) => item(kind, { id, card_kind: "concept" }, {}, was);
  const ready = judgeRest(`${kind} · 没有卡在用的分类`, restBook(), pick("cat-c"));
  judgeRest(`${kind} · 还有卡在用`, restBook(), pick("cat-a", base("人物", 0)));
  judgeRest(`${kind} · 分类已经不在`, restBook(), pick("cat-9"));
  judgeRest(`${kind} · target 没有 id`, restBook(), item(kind, { card_kind: "concept" }, {}, base("地点", 2)));
  const taken = restBook((work) => {
    restDrop(work, "cardCategoryRemove", "cat-c");
    work.cardCategories.push(category("cat-z", "concept", "地点", 2));
  });
  removalTrio({
    kind, applicationKind: "cardCategoryRemove", id: "cat-c", apply: ready as ChangeApply, target: { id: "cat-c", card_kind: "concept" }, payload: {},
    base: base("地点", 2),
    more: (adopted, tombstone) => removalUndo(`${kind} · 墓碑 · 同一类里又有了叫这个名字的分类`, adopted, taken, tombstone),
  });
  const before = restBook();
  const after = restBook((work) => restDrop(work, "cardCategoryRemove", "cat-c"));
  const legacy = legacyAdopted(kind, { id: "cat-c", card_kind: "concept" }, {}, base("地点", 2), legacyRecord(ready as ChangeApply, before, after));
  revert(`${kind} · 老形状 · 同一类里又有了叫这个名字的分类`, legacy, taken, null);
}

// --- volume.remove --------------------------------------------------------

{
  const kind = "volume.remove";
  const base = (title: string, position: number, outline = "") => ({ exists: true, title, outline, position });
  const pick = (volumeId: string, was = base("第三卷", 2, "空着的一卷。")) => item(kind, { volumeId }, { volumeId }, was);
  const ready = judgeRest(`${kind} · 空卷`, restBook(), pick("v3"));
  judgeRest(`${kind} · 卷里有章`, restBook(), pick("v1", base("第一卷", 0)));
  judgeRest(`${kind} · 卷已经不在`, restBook(), pick("v9"));
  judgeRest(`${kind} · payload 没有 volumeId`, restBook(), item(kind, { volumeId: "v3" }, {}, base("第三卷", 2)));
  removalTrio({ kind, applicationKind: "volumeRemove", id: "v3", apply: ready as ChangeApply, target: { volumeId: "v3" }, payload: { volumeId: "v3" },
    base: base("第三卷", 2, "空着的一卷。") });
}

// --- time.folder.dissolve -------------------------------------------------

{
  const kind = "time.folder.dissolve";
  const base = (title: string, parentId: string | null, position: number, childIds: string[]) =>
    ({ exists: true, title, description: "", parentId, position, childIds, children: childIds.map((id) => ({ id, title: id })) });
  const pick = (folderId: string, was = base("初春", null, 0, ["t1", "t2"])) => item(kind, { folderId }, { folderId }, was);
  const ready = judgeRest(`${kind} · 分组在`, restBook(), pick("f1"));
  judgeRest(`${kind} · 提议之后作者把分组掏空了（不看空不空，照样能应用）`, restBook(), pick("f2", base("暮春", null, 2, ["t9"])));
  judgeRest(`${kind} · 分组已经不在`, restBook(), pick("f9"));
  judgeRest(`${kind} · 那一个是时间点、不是分组`, restBook(), pick("t3"));
  judgeRest(`${kind} · payload 没有 folderId`, restBook(), item(kind, { folderId: "f1" }, {}, base("初春", null, 0, ["t1", "t2"])));
  const moved = restBook((work) => {
    restDrop(work, "timeFolderDissolve", "f1");
    const t3 = work.timeNodes.find((one) => one.id === "t3");
    const t2 = work.timeNodes.find((one) => one.id === "t2");
    if (t3 === undefined || t2 === undefined) throw new Error("t2 / t3");
    [t2.position, t3.position] = [t3.position, t2.position];
  });
  removalTrio({
    kind, applicationKind: "timeFolderDissolve", id: "f1", apply: ready as ChangeApply, target: { folderId: "f1" }, payload: { folderId: "f1" },
    base: base("初春", null, 0, ["t1", "t2"]),
    more: (adopted, tombstone) => removalUndo(`${kind} · 墓碑 · 原来里面那几个后来挪过了`, adopted, moved, tombstone),
  });
  const before = restBook();
  const after = restBook((work) => restDrop(work, "timeFolderDissolve", "f1"));
  const legacy = legacyAdopted(kind, { folderId: "f1" }, { folderId: "f1" }, base("初春", null, 0, ["t1", "t2"]), legacyRecord(ready as ChangeApply, before, after));
  revert(`${kind} · 老形状 · 原来里面那几个后来挪过了`, legacy, moved, null);
}

// --- story_line.settings --------------------------------------------------

{
  const kind = "story_line.settings";
  const base = (extra: Record<string, unknown> = {}) => ({ exists: true, title: "主线", description: "她等信那一条。", fields: LINE_FIELDS, ...extra });
  const pick = (payload: Record<string, unknown>, was: Record<string, unknown> = base(), id = "L1") => item(kind, { id }, payload, was);
  const describe = judgeRest(`${kind} · 改作用描述`, restBook(), pick({ description: "她等信、也等人。" }));
  judgeRest(`${kind} · 改作用描述 · 提议之后作者改过描述`, restBook(), pick({ description: "她等信、也等人。" }, base({ description: "提议那一刻的描述。" })));
  const template = judgeRest(`${kind} · 换节点模板（会清掉两个节点上的值）`, restBook(), pick({ fields: LINE_FIELDS_NEXT }));
  judgeRest(`${kind} · 换节点模板 · 提议之后作者改过模板`, restBook(), pick({ fields: LINE_FIELDS_NEXT }, base({ fields: [LINE_FIELDS[0]] })));
  judgeRest(`${kind} · 换节点模板 · 任意值那一格没写选项（照模板规矩补成空的）`, restBook(),
    pick({ fields: [LINE_FIELDS[0], { id: LF.pace, name: "节奏", type: "text" }] }));
  judgeRest(`${kind} · 换节点模板 · 同一格换了类型`, restBook(), pick({ fields: [{ ...LINE_FIELDS[1], type: "single", options: [{ id: LF.z, label: "快" }] }] }));
  judgeRest(`${kind} · 线已经不在`, restBook(), pick({ description: "x" }, base(), "L9"));
  judgeRest(`${kind} · 提议那一刻就没有这条线`, restBook(), pick({ description: "x" }, { exists: false }));
  judgeRest(`${kind} · payload 是空的`, restBook(), pick({}));
  judgeRest(`${kind} · payload 改的不是这两样`, restBook(), pick({ title: "改名" }));
  judgeRest(`${kind} · 模板里两格同一个 id`, restBook(), pick({ fields: [LINE_FIELDS[0], { ...LINE_FIELDS[1], id: LF.mood }] }));

  // 记录：换模板那一条（按下那一刻全书节点上的值现算清掉了哪些）、改描述那一条、按下那一刻线已经不在。
  const before = restBook();
  const after = restBook((work) => {
    work.lines[0].fields = structuredClone(LINE_FIELDS_NEXT);
    nodeIn(work, "n1").fieldValues = { [LF.mood]: LF.up, [LF.tags]: [LF.x] };
    nodeIn(work, "n3").fieldValues = { [LF.mood]: LF.down };
  });
  const templateRec = settingsRecord(`${kind} · 记录 · 换节点模板`, template as ChangeApply, before, after);
  const describedAfter = restBook((work) => { work.lines[0].description = "她等信、也等人。"; });
  const describeRec = settingsRecord(`${kind} · 记录 · 改作用描述`, describe as ChangeApply, before, describedAfter);
  settingsRecord(`${kind} · 记录 · 按下那一刻线已经不在`, { to: "storyLineSettings", id: "L9", description: "x" }, before, before);

  const adopted = (rec: Record<string, unknown> | null, payload: Record<string, unknown>) => {
    if (rec === null) throw new Error(`${kind}：记录是 null`);
    return item(kind, { id: "L1" }, payload, base(), { status: "adopted", application: rec as ChangeItemView["application"], adoptedAt: "2026-11-27T00:00:00Z" });
  };
  const templateOne = adopted(templateRec, { fields: LINE_FIELDS_NEXT });
  revert(`${kind} · 换模板 · 撤得回（清掉的那两格写回）`, templateOne, after, null);
  revert(`${kind} · 换模板 · 撤得回 · 作者后来改过 n1 那一格（那一格不写回）`, templateOne, restBook((work) => {
    work.lines[0].fields = structuredClone(LINE_FIELDS_NEXT);
    nodeIn(work, "n1").fieldValues = { [LF.mood]: LF.up };
    nodeIn(work, "n3").fieldValues = { [LF.mood]: LF.down };
  }), null);
  revert(`${kind} · 换模板 · 采纳之后模板又改过`, templateOne, restBook((work) => { work.lines[0].fields = [LINE_FIELDS[0]]; }), null);
  revert(`${kind} · 换模板 · 撤回会清掉作者后来在新那一格填的值`, templateOne, restBook((work) => {
    work.lines[0].fields = structuredClone(LINE_FIELDS_NEXT);
    nodeIn(work, "n1").fieldValues = { [LF.mood]: LF.up, [LF.tags]: [LF.x], [LF.pace]: "慢" };
    nodeIn(work, "n3").fieldValues = { [LF.mood]: LF.down };
  }), null);
  revert(`${kind} · 线已经不在`, templateOne, restBook((work) => { work.lines = [work.lines[1]]; work.nodes = []; }), null);
  const describeOne = adopted(describeRec, { description: "她等信、也等人。" });
  revert(`${kind} · 改描述 · 撤得回`, describeOne, describedAfter, null);
  revert(`${kind} · 改描述 · 采纳之后描述又改过`, describeOne, restBook((work) => { work.lines[0].description = "作者又写的。"; }), null);
}

// --- card_category.settings -----------------------------------------------

{
  const kind = "card_category.settings";
  const base = (extra: Record<string, unknown> = {}) => ({ exists: true, name: "人物", description: "人。", template: "外貌：", fields: CATEGORY_FIELDS, ...extra });
  const pick = (payload: Record<string, unknown>, was: Record<string, unknown> = base(), id = "cat-a") => item(kind, { id, card_kind: "concept" }, payload, was);
  const describe = judgeRest(`${kind} · 改描述`, restBook(), pick({ description: "书里的人。" }));
  judgeRest(`${kind} · 改描述 · 提议之后作者改过描述`, restBook(), pick({ description: "书里的人。" }, base({ description: "提议那一刻的。" })));
  const template = judgeRest(`${kind} · 改正文模板`, restBook(), pick({ template: "外貌：\n性格：" }));
  judgeRest(`${kind} · 改正文模板 · 提议之后作者改过模板`, restBook((work) => { work.cardCategories[0].template = "作者改的："; }), pick({ template: "外貌：\n性格：" }));
  const fields = judgeRest(`${kind} · 换字段表（会清掉两张卡上的值）`, restBook(), pick({ fields: CATEGORY_FIELDS_NEXT }));
  judgeRest(`${kind} · 换字段表 · 提议之后作者改过字段表`, restBook(), pick({ fields: CATEGORY_FIELDS_NEXT }, base({ fields: [CATEGORY_FIELDS[0]] })));
  judgeRest(`${kind} · 换字段表 · 同一格换了类型`, restBook(), pick({ fields: [{ ...CATEGORY_FIELDS[0], type: "single", options: [{ id: CF.q, label: "甲" }] }] }));
  judgeRest(`${kind} · 改描述 · 分类已经不在`, restBook(), pick({ description: "x" }, base(), "cat-9"));
  judgeRest(`${kind} · 换字段表 · 分类已经不在`, restBook(), pick({ fields: CATEGORY_FIELDS_NEXT }, base(), "cat-9"));
  judgeRest(`${kind} · 提议那一刻就没有这个分类`, restBook(), pick({ template: "x" }, { exists: false }));
  judgeRest(`${kind} · 一条改了两样`, restBook(), pick({ description: "x", template: "y" }));
  judgeRest(`${kind} · payload 改的不是这三样`, restBook(), pick({ name: "改名" }));

  const before = restBook();
  const after = restBook((work) => {
    work.cardCategories[0].fields = structuredClone(CATEGORY_FIELDS_NEXT);
    work.concepts[0].fieldValues = { [CF.camp]: { "": CF.a, t2: null }, [CF.tags]: { "": [CF.x, CF.y] } };
    work.concepts[1].fieldValues = {};
  });
  const fieldsRec = settingsRecord(`${kind} · 记录 · 换字段表`, fields as ChangeApply, before, after);
  const describedAfter = restBook((work) => { work.cardCategories[0].description = "书里的人。"; });
  const describeRec = settingsRecord(`${kind} · 记录 · 改描述`, describe as ChangeApply, before, describedAfter);
  settingsRecord(`${kind} · 记录 · 改正文模板`, template as ChangeApply, before, restBook((work) => { work.cardCategories[0].template = "外貌：\n性格："; }));
  settingsRecord(`${kind} · 记录 · 按下那一刻分类已经不在`, { to: "cardCategorySettings", id: "cat-9", description: "x" }, before, before);

  const adopted = (rec: Record<string, unknown> | null, payload: Record<string, unknown>) => {
    if (rec === null) throw new Error(`${kind}：记录是 null`);
    return item(kind, { id: "cat-a", card_kind: "concept" }, payload, base(),
      { status: "adopted", application: rec as ChangeItemView["application"], adoptedAt: "2026-11-27T00:00:00Z" });
  };
  const fieldsOne = adopted(fieldsRec, { fields: CATEGORY_FIELDS_NEXT });
  revert(`${kind} · 换字段表 · 撤得回（清掉的那三格写回）`, fieldsOne, after, null);
  revert(`${kind} · 换字段表 · 撤得回 · 作者后来在 t2 那一刻又填了值（那一格不写回）`, fieldsOne, restBook((work) => {
    work.cardCategories[0].fields = structuredClone(CATEGORY_FIELDS_NEXT);
    work.concepts[0].fieldValues = { [CF.camp]: { "": CF.a, t2: CF.a }, [CF.tags]: { "": [CF.x, CF.y] } };
    work.concepts[1].fieldValues = {};
  }), null);
  revert(`${kind} · 换字段表 · 采纳之后字段表又改过`, fieldsOne, restBook((work) => { work.cardCategories[0].fields = [CATEGORY_FIELDS[1]]; }), null);
  revert(`${kind} · 换字段表 · 撤回会清掉作者后来在新那一格填的值`, fieldsOne, restBook((work) => {
    work.cardCategories[0].fields = structuredClone(CATEGORY_FIELDS_NEXT);
    work.concepts[0].fieldValues = { [CF.camp]: { "": CF.a, t2: null }, [CF.tags]: { "": [CF.x, CF.y] }, [CF.rank]: { "": "金丹" } };
    work.concepts[1].fieldValues = {};
  }), null);
  revert(`${kind} · 分类已经不在`, fieldsOne, restBook((work) => { work.cardCategories = work.cardCategories.filter((one) => one.id !== "cat-a"); }), null);
  const describeOne = adopted(describeRec, { description: "书里的人。" });
  revert(`${kind} · 改描述 · 撤得回`, describeOne, describedAfter, null);
  revert(`${kind} · 改描述 · 采纳之后描述又改过`, describeOne, restBook((work) => { work.cardCategories[0].description = "作者又写的。"; }), null);
}

// ===========================================================================
// 第 6 批（收官，order-adopt-b6）：拆章 / 并章 / 拆节拍 / 并节拍 4 类
// ===========================================================================

function structBook(edit: (work: Work) => void = () => {}): Work {
  return book((work) => {
    const c1 = chapterIn(work, "c1");
    c1.text = "第一段雨夜。\n第二段敲门。\n第三段天亮。";
    c1.wordCount = c1.text.length;
    c1.beats = [beat("b1", 0, "等信", 0, 6), beat("b2", 1, "敲门", 7, 20)];
    const c2 = chapterIn(work, "c2");
    c2.text = "船到渡口。";
    c2.wordCount = c2.text.length;
    c2.beats = [beat("b3", 0, "上岸", 0, 5)];
    edit(work);
  });
}

function structureRecord(
  name: string,
  apply: ChangeApply,
  before: Work,
  after: Work,
  receipt: Record<string, unknown>,
): Record<string, unknown> | null {
  const fullReceipt = { createdId: null, ...receipt } as ApplyReceipt;
  const fresh = applicationOf(apply, undoWorkOf(before), undoWorkOf(after), fullReceipt) as Record<string, unknown> | null;
  const at = records.findIndex((old) => old.name === name);
  if (at >= 0 && fresh === null && records[at].expect !== null) return records[at].expect as Record<string, unknown>;
  const row: RecordCase = { name, apply, before, after, receipt, expect: fresh };
  if (at >= 0) records[at] = row;
  else records.push(row);
  return fresh;
}

{
  // --- chapter.split -------------------------------------------------------
  const kind = "chapter.split";
  const beforeWork = structBook();
  const beforeStruct = chapterStructureNow(undoWorkOf(beforeWork), ["c1"]) as ChapterStructure;
  const afterWork = structBook((work) => {
    const c1 = chapterIn(work, "c1");
    c1.text = "第一段雨夜。\n";
    c1.wordCount = c1.text.length;
    c1.beats = [beat("b1", 0, "等信", 0, 6)];
    chapterIn(work, "c2").position = 2;
    chapterIn(work, "c3").position = 3;
    work.chapters.splice(1, 0, chapter("c_new", 1, "后半夜", "第二段敲门。\n第三段天亮。", "t1", [beat("b2", 0, "敲门", 0, 13)], "v1"));
    nodeIn(work, "n1").textRefs[0].to.chapterId = "c_new";
  });
  const afterStruct = chapterStructureNow(undoWorkOf(afterWork), ["c1", "c_new"]) as ChapterStructure;
  const payload = {
    chapterId: "c1", newChapterId: "c_new", offset: 7, newTitle: "后半夜",
    preview: { before: beforeStruct, after: afterStruct },
  };
  const pick = (overrides: Record<string, unknown> = {}, base: Record<string, unknown> = beforeStruct) =>
    item(kind, { chapterId: "c1" }, { ...payload, ...overrides }, base);

  const ready = judgeRest(`${kind} · 现状与 base 一致`, beforeWork, pick());
  judgeRest(`${kind} · 提议后正文改过（不给覆盖）`, structBook((work) => { chapterIn(work, "c1").text += "！"; }), pick());
  judgeRest(`${kind} · 提议后同卷章次序变了（不给覆盖）`, structBook((work) => {
    chapterIn(work, "c2").position = 2;
    chapterIn(work, "c3").position = 1;
  }), pick());
  judgeRest(`${kind} · 目标章已删`, structBook((work) => dropChapter(work, "c1")), pick());
  judgeRest(`${kind} · offset 不合法`, beforeWork, pick({ offset: 0 }));
  judgeRest(`${kind} · base 结构不合法`, beforeWork, pick({}, { bad: true }));

  const rec = structureRecord(`${kind} · 记录 · 正常`, ready as ChangeApply, beforeWork, afterWork,
    { createdId: "c_new", tombstoneId: null, structure: { before: beforeStruct, after: afterStruct } });
  structureRecord(`${kind} · 记录 · 回包没带 structure`, ready as ChangeApply, beforeWork, afterWork, { createdId: "c_new", tombstoneId: null });
  const beatShape = beatStructureNow(undoWorkOf(beforeWork), "c1", ["b2"]) as BeatStructure;
  structureRecord(`${kind} · 记录 · 回包错带节拍结构`, ready as ChangeApply, beforeWork, afterWork,
    { createdId: "c_new", tombstoneId: null, structure: { before: beatShape, after: beatShape } });

  const adoptedItem = item(kind, { chapterId: "c1" }, payload, beforeStruct,
    { status: "adopted", application: rec as ChangeItemView["application"], adoptedAt: "2026-11-27T00:00:00Z" });
  revert(`${kind} · 撤得回`, adoptedItem, afterWork, null);
  revert(`${kind} · 新章正文被动过`, adoptedItem, structBook((work) => {
    const c1 = chapterIn(work, "c1");
    c1.text = "第一段雨夜。\n";
    c1.beats = [beat("b1", 0, "等信", 0, 6)];
    chapterIn(work, "c2").position = 2;
    chapterIn(work, "c3").position = 3;
    work.chapters.splice(1, 0, chapter("c_new", 1, "后半夜", "作者改过的新章", "t1", [beat("b2", 0, "敲门", 0, 13)], "v1"));
    nodeIn(work, "n1").textRefs[0].to.chapterId = "c_new";
  }), null);
  revert(`${kind} · 新章已被删除`, adoptedItem, beforeWork, null);
}

{
  // --- chapter.merge -------------------------------------------------------
  const kind = "chapter.merge";
  const beforeWork = structBook();
  const beforeStruct = chapterStructureNow(undoWorkOf(beforeWork), ["c1", "c2"]) as ChapterStructure;
  const afterWork = structBook((work) => {
    const c1 = chapterIn(work, "c1");
    c1.text = "第一段雨夜。\n第二段敲门。\n第三段天亮。\n船到渡口。";
    c1.wordCount = c1.text.length;
    c1.beats = [beat("b1", 0, "等信", 0, 6), beat("b2", 1, "敲门", 7, 20), beat("b3", 2, "上岸", 21, 26)];
    work.chapters = work.chapters.filter((one) => one.id !== "c2");
    chapterIn(work, "c3").position = 1;
    nodeIn(work, "n1").textRefs[1].from = { chapterId: "c1", beatId: "b3" };
    nodeIn(work, "n2").textRefs[0].from = { chapterId: "c1", beatId: "b3" };
    nodeIn(work, "n2").textRefs[0].to = { chapterId: "c1", beatId: null };
  });
  const afterStruct = chapterStructureNow(undoWorkOf(afterWork), ["c1"]) as ChapterStructure;
  const payload = {
    chapterIds: ["c1", "c2"], keepChapterId: "c1",
    preview: { before: beforeStruct, after: afterStruct, droppedTimePoints: [] },
  };
  const pick = (overrides: Record<string, unknown> = {}, base: Record<string, unknown> = beforeStruct) =>
    item(kind, { chapterIds: ["c1", "c2"] }, { ...payload, ...overrides }, base);

  const ready = judgeRest(`${kind} · 现状与 base 一致`, beforeWork, pick());
  judgeRest(`${kind} · 提议后章名改过（不给覆盖）`, structBook((work) => { chapterIn(work, "c2").title = "新渡口"; }), pick());
  judgeRest(`${kind} · 提议后拆到不同卷（算不出结构）`, structBook((work) => {
    chapterIn(work, "c2").volumeId = "v2";
    chapterIn(work, "c2").position = 1;
  }), pick());
  judgeRest(`${kind} · 参与章已删`, structBook((work) => dropChapter(work, "c2")), pick());
  judgeRest(`${kind} · 少于两章`, beforeWork, pick({ chapterIds: ["c1"] }));
  judgeRest(`${kind} · keepChapterId 不在列表里`, beforeWork, pick({ keepChapterId: "c3" }));

  const rec = structureRecord(`${kind} · 记录 · 正常`, ready as ChangeApply, beforeWork, afterWork,
    { createdId: null, tombstoneId: null, structure: { before: beforeStruct, after: afterStruct } });
  structureRecord(`${kind} · 记录 · 回包没带 structure`, ready as ChangeApply, beforeWork, afterWork, { createdId: null, tombstoneId: null });

  const adoptedItem = item(kind, { chapterIds: ["c1", "c2"] }, payload, beforeStruct,
    { status: "adopted", application: rec as ChangeItemView["application"], adoptedAt: "2026-11-27T00:00:00Z" });
  revert(`${kind} · 撤得回`, adoptedItem, afterWork, null);
  revert(`${kind} · 保留章正文被动过`, adoptedItem, structuredClone({
    ...afterWork,
    chapters: afterWork.chapters.map((one) => (one.id === "c1" ? { ...one, text: `${one.text}！` } : one)),
  }), null);
  revert(`${kind} · 被并掉的章 id 在另一卷又出现了`, adoptedItem, structuredClone({
    ...afterWork,
    chapters: [...afterWork.chapters, chapter("c2", 1, "同名占位", "", null, [], "v2")],
  }), null);
}

{
  // --- beat.split ----------------------------------------------------------
  const kind = "beat.split";
  const beforeWork = structBook();
  const beforeStruct = beatStructureNow(undoWorkOf(beforeWork), "c1", ["b2"]) as BeatStructure;
  const afterWork = structBook((work) => {
    chapterIn(work, "c1").beats = [beat("b1", 0, "等信", 0, 6), beat("b2", 1, "敲门", 7, 14), beat("b_new", 2, "天亮", 14, 20)];
    nodeIn(work, "n1").textRefs[0].to.beatId = "b_new";
  });
  const afterStruct = beatStructureNow(undoWorkOf(afterWork), "c1", ["b2", "b_new"]) as BeatStructure;
  const payload = {
    beatId: "b2", newBeatId: "b_new", offset: 14, newTitle: "天亮",
    preview: { before: beforeStruct, after: afterStruct },
  };
  const pick = (overrides: Record<string, unknown> = {}, base: Record<string, unknown> = beforeStruct) =>
    item(kind, { beatId: "b2" }, { ...payload, ...overrides }, base);

  const ready = judgeRest(`${kind} · 现状与 base 一致`, beforeWork, pick());
  judgeRest(`${kind} · 提议后节拍名改过（不给覆盖）`, structBook((work) => { chapterIn(work, "c1").beats[1].title = "改过名"; }), pick());
  judgeRest(`${kind} · 节拍已删`, structBook((work) => dropBeat(work, "b2")), pick());
  judgeRest(`${kind} · offset 不合法`, beforeWork, pick({ offset: 0 }));
  judgeRest(`${kind} · base 结构不合法`, beforeWork, pick({}, { bad: true }));

  const rec = structureRecord(`${kind} · 记录 · 正常`, ready as ChangeApply, beforeWork, afterWork,
    { createdId: "b_new", tombstoneId: null, structure: { before: beforeStruct, after: afterStruct } });
  structureRecord(`${kind} · 记录 · 回包没带 structure`, ready as ChangeApply, beforeWork, afterWork, { createdId: "b_new", tombstoneId: null });
  const chapterShape = chapterStructureNow(undoWorkOf(beforeWork), ["c1"]) as ChapterStructure;
  structureRecord(`${kind} · 记录 · 回包错带章结构`, ready as ChangeApply, beforeWork, afterWork,
    { createdId: "b_new", tombstoneId: null, structure: { before: chapterShape, after: chapterShape } });

  const adoptedItem = item(kind, { beatId: "b2" }, payload, beforeStruct,
    { status: "adopted", application: rec as ChangeItemView["application"], adoptedAt: "2026-11-27T00:00:00Z" });
  revert(`${kind} · 撤得回`, adoptedItem, afterWork, null);
  revert(`${kind} · 拆出的新节拍改过名`, adoptedItem, structuredClone({
    ...afterWork,
    chapters: afterWork.chapters.map((one) =>
      one.id === "c1" ? { ...one, beats: one.beats.map((b) => (b.id === "b_new" ? { ...b, title: "拂晓" } : b)) } : one,
    ),
  }), null);
  revert(`${kind} · 拆出的新节拍已删`, adoptedItem, beforeWork, null);
}

{
  // --- beat.merge ----------------------------------------------------------
  const kind = "beat.merge";
  const beforeWork = structBook();
  const beforeStruct = beatStructureNow(undoWorkOf(beforeWork), "c1", ["b1", "b2"]) as BeatStructure;
  const afterWork = structBook((work) => {
    chapterIn(work, "c1").beats = [beat("b1", 0, "等信", 0, 20)];
    nodeIn(work, "n1").textRefs[0].to.beatId = "b1";
  });
  const afterStruct = beatStructureNow(undoWorkOf(afterWork), "c1", ["b1"]) as BeatStructure;
  const payload = {
    beatIds: ["b1", "b2"], keepBeatId: "b1",
    preview: { before: beforeStruct, after: afterStruct },
  };
  const pick = (overrides: Record<string, unknown> = {}, base: Record<string, unknown> = beforeStruct) =>
    item(kind, { beatIds: ["b1", "b2"] }, { ...payload, ...overrides }, base);

  const ready = judgeRest(`${kind} · 现状与 base 一致`, beforeWork, pick());
  judgeRest(`${kind} · 提议后节拍范围改过（不给覆盖）`, structBook((work) => {
    chapterIn(work, "c1").beats[1].range = { start: 8, end: 20 };
  }), pick());
  judgeRest(`${kind} · 参与节拍挪到了另一章`, structBook((work) => {
    const moved = chapterIn(work, "c1").beats.pop() as Beat;
    moved.position = 1;
    chapterIn(work, "c2").beats.push(moved);
  }), pick());
  judgeRest(`${kind} · 参与节拍已删`, structBook((work) => dropBeat(work, "b2")), pick());
  judgeRest(`${kind} · beatIds 有重复`, beforeWork, pick({ beatIds: ["b1", "b1"] }));
  judgeRest(`${kind} · keepBeatId 不在列表里`, beforeWork, pick({ keepBeatId: "b3" }));

  const rec = structureRecord(`${kind} · 记录 · 正常`, ready as ChangeApply, beforeWork, afterWork,
    { createdId: null, tombstoneId: null, structure: { before: beforeStruct, after: afterStruct } });
  structureRecord(`${kind} · 记录 · 回包没带 structure`, ready as ChangeApply, beforeWork, afterWork, { createdId: null, tombstoneId: null });

  const adoptedItem = item(kind, { beatIds: ["b1", "b2"] }, payload, beforeStruct,
    { status: "adopted", application: rec as ChangeItemView["application"], adoptedAt: "2026-11-27T00:00:00Z" });
  revert(`${kind} · 撤得回`, adoptedItem, afterWork, null);
  revert(`${kind} · 保留节拍改过名`, adoptedItem, structuredClone({
    ...afterWork,
    chapters: afterWork.chapters.map((one) =>
      one.id === "c1" ? { ...one, beats: one.beats.map((b) => (b.id === "b1" ? { ...b, title: "长夜" } : b)) } : one,
    ),
  }), null);
  revert(`${kind} · 被并掉的节拍 id 在另一章又出现了`, adoptedItem, structuredClone({
    ...afterWork,
    chapters: afterWork.chapters.map((one) =>
      one.id === "c2" ? { ...one, beats: [...one.beats, beat("b2", 1, "占位", null, null)] } : one,
    ),
  }), null);
}

// ---------------------------------------------------------------------------
// 落盘：上面三层逐行展开，再往里（作品、条目、墓碑里的每一格）一行写完
// ---------------------------------------------------------------------------

function format(value: unknown, depth: number, indent = ""): string {
  if (depth === 0 || value === null || typeof value !== "object") return JSON.stringify(value);
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    return `[\n${value.map((one) => inner + format(one, depth - 1, inner)).join(",\n")}\n${indent}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return "{}";
  return `{\n${entries.map(([key, one]) => `${inner}${JSON.stringify(key)}: ${format(one, depth - 1, inner)}`).join(",\n")}\n${indent}}`;
}

const WHY =
  "采纳搬到后端（设计 docs/ai-decide/design-adopt-on-backend.md 2.1）的对拍用例：判定（cases）、采纳记录（records）、撤回判定（undo）。" +
  "期望值是前端现在的判定跑出来冻住的（生成脚本 frontend/src/adoptCases.generate.test.ts，不许手改这份 json）；前端 adoptCases.contract.test.ts、" +
  "后端各拿同一份逐条比。kinds 是全部 69 类（= 前端 changeKinds()）；三段只写已经搬到后端的那几类（第 1 批：七类带墓碑的删除；第 2 批：十五类新增；第 3 批：二十类整格改字；第 4 批：正文替换 / 插入两类）。" +
  "chapterWrites：正文两类（第 4 批）每一条能写的 apply 写完以后那一章整组节拍范围，由前端 shiftBeatRangesAtEdits 现算（同 setDraftText 那一下），后端 adopt_text.ranges_after 逐条比。" +
  "groupOrders：挪动那几类（第 5 批）每一条能写的 apply 挪完以后整组的新先后，由前端拼整组那几个函数现算（chapterOrderFor / beatOrderFor / orderAfter / slotFor + planTimeMove），后端写事务里现拼的那一份逐条比。" +
  "作品（work / before / after / now）是 GET /work 那一份的形状；条目是 ChangeItemView；墓碑是 GET /tombstones/{id} 回的 {kind, targetId, payload}。" +
  "只比 outcome + apply：卡面上摆的字（detail、why、changedField）不进合同。records 里 expect 为 null = 记不下来（没拿到墓碑 id 或新增 id）。";

describe.runIf(process.env.WRITE_ADOPT_CASES === "1")("生成 contracts/adopt-cases.json", () => {
  it("写盘", () => {
    for (const section of [cases, records, undo, chapterWrites, groupOrders]) {
      const names = section.map((one) => one.name);
      expect(new Set(names).size).toBe(names.length);
    }
    const body = { why: WHY, kinds: changeKinds().map((one) => one.kind), cases, records, undo, chapterWrites, groupOrders };
    writeFileSync(OUT, `${format(body, 5)}\n`, "utf8");
  });
});
